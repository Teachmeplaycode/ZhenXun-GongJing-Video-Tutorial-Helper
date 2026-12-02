"""Comprehensive unit & integration tests for Sequential Incremental Memory,
Interactive Playback & Perception Calibration Tools, and Two-Stage Anti-Anchoring Review.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import cv2
import httpx
import numpy as np
import pytest

from modules.agent.active_run import evict_transient_frames, extract_choice, split_cot_and_answer
from modules.agent.active_tools import ActiveVideoTools
from modules.agent.evidence import with_evidence
from modules.agent.run import image_message, run_agent
from modules.agent.state import VideoAgentState, sanitize_objective_text, span_iou
from modules.agent.tools import AgentTools
from modules.frames import FrameJob, GrabResult, instruments
from modules.frames import replay as slowmo
from modules.llm import ChatClient, LLMConfig
from modules.screentext import ScreenText
from modules.screentext.merge import Caption as ScreenSeg
from modules.transcript import Transcript
from modules.transcript.asr import Segment as SpeechSeg
from modules.video_source import ResolvedVideo, Stream


def _write_test_jpg(path: Path, color=(40, 120, 220), size=(360, 640)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = np.full((size[0], size[1], 3), color, dtype=np.uint8)
    cv2.rectangle(img, (120, 80), (300, 220), (255, 255, 255), -1)
    cv2.imwrite(str(path), img)


def make_video_job(tmp_path: Path, duration: float = 9.0, n_slots: int = 6) -> FrameJob:
    video = ResolvedVideo(
        "local", "vid01", "local://vid01", "动作与教程测试视频", duration,
        [Stream(str(tmp_path / "source.mp4"), {}, "local-file")],
        description="用于验证顺序增量观看与双盲复盘的测试样本",
    )
    job = FrameJob("job_active", video, None, tmp_path / "job", count=n_slots)
    for slot in job.slots:
        slot.status = "ok"
        _write_test_jpg(job.frame_path(slot.index), color=(30 + slot.index * 20, 100, 180))
    job.transcript = Transcript(status="done", segments=[
        SpeechSeg(0.5, 2.5, "第一步先打开修改器面板"),
        SpeechSeg(3.5, 5.8, "第二步连续按三次细分按钮"),
        SpeechSeg(6.5, 8.8, "最后点击应用完成建模"),
    ])
    job.screentext = ScreenText(status="done", segments=[
        ScreenSeg(0.8, 2.2, "添加修改器", "top"),
        ScreenSeg(6.8, 8.5, "已应用修改器", "bottom"),
    ])
    return job


def sse_body(*chunks) -> str:
    lines = [f"data: {json.dumps(c, ensure_ascii=False)}\n\n" for c in chunks]
    return "".join(lines) + "data: [DONE]\n\n"


def tool_call_sse(call_id: str, name: str, args: dict, content: str = "", prompt_tokens: int = 200) -> str:
    return sse_body(
        {"choices": [{"delta": {
            "content": content,
            "tool_calls": [{"index": 0, "id": call_id, "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}],
        }, "finish_reason": "tool_calls"}]},
        {"choices": [], "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": 25}},
    )


def text_sse(text: str, prompt_tokens: int = 220) -> str:
    return sse_body(
        {"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]},
        {"choices": [], "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": 30}},
    )


def collect(gen):
    async def _go():
        return [ev async for ev in gen]
    return asyncio.run(_go())


# ── 1. State Machine, Anti-Anchoring Sanitizer & Budget Guardrails ──────────────────────

def test_state_monotonic_memory_and_anti_anchoring(tmp_path: Path):
    state = VideoAgentState(video_id="v1", video_duration=12.0)
    state.append_memory(0.0, 4.0, "右手拿起猕猴桃片移至右眼前；因此答案选 B", confidence=0.9, source_tool="step_forward")
    assert "答案" not in state.memory_chain[0].observation
    assert "选 B" not in state.memory_chain[0].observation
    assert "猕猴桃片" in state.memory_chain[0].observation

    # Non-monotonic step_forward is rejected
    with pytest.raises(ValueError, match="monotonic"):
        state.append_memory(1.0, 3.0, "倒退的非法推进", source_tool="step_forward")

    # Rewind/save_evidence revisions can insert earlier timestamps and stay sorted chronologically
    state.append_memory(4.0, 8.0, "随后将果片放入桌面玻璃碗", source_tool="step_forward")
    state.append_memory(2.0, 3.5, "慢放确认果片在右眼前停留了 1 秒", source_tool="save_evidence")
    starts = [n.start_sec for n in state.memory_chain]
    assert starts == sorted(starts)

    state.update_impression("前半段举到眼前，后半段放进碗里，倾向于选 A")
    assert "选 A" not in state.global_impression

    # Stage 2A blind timeline MUST NOT leak global_impression or stage1_draft_answer
    state.stage1_draft_answer = "初版结论：选 A"
    blind_sheet = state.format_blind_timeline()
    assert "初版结论" not in blind_sheet
    assert state.global_impression not in blind_sheet
    assert "00:02.00–00:03.50" in blind_sheet


def test_tool_budget_iou_dedup_and_stagnation():
    state = VideoAgentState(video_id="v1", video_duration=20.0)
    state.budget.max_inspect_calls = 3

    assert span_iou(2.0, 6.0, 2.5, 5.5) >= 0.70
    assert state.budget.check_inspect("rewind_and_slowmo", 2.0, 6.0, fps=6.0) is None
    state.budget.record_inspect("rewind_and_slowmo", 2.0, 6.0, fps=6.0, summary="6fps 慢放")

    # Duplicate overlapping request at same fps is blocked
    dup_err = state.budget.check_inspect("rewind_and_slowmo", 2.2, 5.8, fps=6.0)
    assert dup_err is not None and "高度重叠" in dup_err

    # Higher frame rate (>= 1.45x) escalation on same range is permitted once
    assert state.budget.check_inspect("rewind_and_slowmo", 2.2, 5.8, fps=12.0) is None
    state.budget.record_inspect("rewind_and_slowmo", 2.2, 5.8, fps=12.0, summary="12fps 加密慢放")

    # After 2 consecutive inspect turns without step_forward, forced advance triggers
    assert state.budget.needs_forced_advance(cursor_sec=6.0, duration=20.0) is True
    state.budget.record_step()
    assert state.budget.needs_forced_advance(cursor_sec=10.0, duration=20.0) is False


def test_ephemeral_frame_eviction_keeps_only_latest_window(tmp_path: Path):
    f1, f2 = tmp_path / "f1.jpg", tmp_path / "f2.jpg"
    _write_test_jpg(f1)
    _write_test_jpg(f2)
    messages = [
        {"role": "system", "content": "sys"},
        image_message([("帧 1", f1)]),
        {"role": "assistant", "content": "继续"},
        image_message([("帧 2", f2)]),
    ]
    records = [(1, "00:00-00:03"), (3, "00:03-00:06")]
    evict_transient_frames(messages, records, keep_recent=1)

    # First window's base64 image_url is evicted; latest window remains intact
    assert isinstance(messages[1]["content"], str) and "已浓缩归入记忆链" in messages[1]["content"]
    assert isinstance(messages[3]["content"], list)
    assert any(p.get("type") == "image_url" for p in messages[3]["content"])


# ── 2. Perception Calibration Sample-Size Gating ────────────────────────────────────────

def test_calibration_sample_size_gating(tmp_path: Path, monkeypatch):
    cal_file = tmp_path / "calibration.json"
    cal_file.write_text(json.dumps({
        "camera": {
            "agreement": 0.54,
            "readings": {
                "shake": {"n": 4, "truth": {"in": 0.75, "shake": 0.25}},
                "left": {"n": 15, "truth": {"left": 0.67, "in": 0.20}},
            },
        },
        "count": {
            "n": 20,  # Below default MIN_COUNT_SAMPLES=30 -> must NOT use noisy quantiles!
            "ratio_median": 0.58,
            "ratio_q1": 0.46,
            "ratio_q3": 2.12,
            "pick_with_median": 0.42,
            "chance": 0.25,
        },
    }, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("CALIBRATION_FILE", str(cal_file))

    low_cam = instruments.camera_note("轻微晃动")
    assert "低于可靠统计门槛" in low_cam and "75%" not in low_cam

    ok_cam = instruments.camera_note("镜头向左平移")
    assert "在 15 道出现过这种读数的练习题里" in ok_cam and "向左 67%" in ok_cam

    low_cnt_note, est = instruments.count_note(6)
    assert est == 3 and "低于门槛" in low_cnt_note and "2.12" not in low_cnt_note


# ── 3. Interactive Playback & Perception Tools ──────────────────────────────────────────

def test_active_tools_causal_guard_crop_and_evidence(tmp_path: Path, monkeypatch):
    job = make_video_job(tmp_path, duration=9.0, n_slots=6)
    state = VideoAgentState(video_id=job.id, video_duration=9.0)

    async def fake_grab(stream, t, out, timeout=40, width=640):
        _write_test_jpg(out, size=(720, 1280))
        return GrabResult(True)

    base = AgentTools(job, grab=fake_grab)
    active = ActiveVideoTools(base, state, allow_unwatched=False)

    async def scenario():
        # Step 1: advance [0.0, 3.0]
        r1 = await active.step_forward(duration=3.0)
        assert not r1.error and state.cursor_sec == 3.0
        # Causal audio/OCR check: [0, 3] speech present, [6.5, 8.8] future speech NOT leaked!
        assert "第一步先打开修改器面板" in r1.text
        assert "最后点击应用完成建模" not in r1.text

        # Attempting to rewind/peek at unwatched ending [6.0, 8.0] MUST be blocked
        peek = await active.rewind_and_slowmo(start_sec=6.0, end_sec=8.0, fps=8.0)
        assert peek.error and "禁止跳看尚未播放的未来片段" in peek.text

        # Cropping & zooming at watched timestamp 1.5s succeeds (supports [0..1000] VLM coords too)
        zoom = await active.crop_and_zoom(timestamp=1.5, bbox=[200, 150, 600, 550])
        assert not zoom.error and len(zoom.images) == 1
        assert zoom.images[0][1].is_file()
        assert zoom.data["frames"][0].startswith(f"/api/link-jobs/{job.id}/crops/")

        # Save evidence attaches the cropped visual automatically
        saved = await active.save_evidence(start_sec=1.0, end_sec=2.5, note="看清右上角菜单为添加修改器，答案：A")
        assert not saved.error and len(state.evidence_pool) == 1
        assert "答案" not in state.evidence_pool[0].note
        assert len(state.evidence_pool[0].images) == 1

    asyncio.run(scenario())


# ── 4. End-to-End Two-Stage Review: Consensus Fast-Path vs Conflict Tie-Breaker ─────────

def test_two_stage_consensus_fast_path_and_clean_room_isolation(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("AGENT_MODE", "two_stage")
    job = make_video_job(tmp_path, duration=6.0, n_slots=6)
    seen_requests: list[dict] = []

    async def fake_grab(stream, t, out, timeout=40, width=640):
        _write_test_jpg(out)
        return GrabResult(True)

    monkeypatch.setattr("modules.agent.tools.grab_frame", fake_grab)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen_requests.append(body)
        n = len(seen_requests)
        if n == 1:
            # Online Round 0 (cursor at 2.0s) -> step_forward to 4.0s
            return httpx.Response(200, text=tool_call_sse(
                "c1", "step_forward",
                {"duration": 2.0, "observation": "打开修改器菜单", "impression": "刚开始添加修改器"},
            ))
        if n == 2:
            # Online Round 1 (cursor at 4.0s) -> step_forward to 6.0s (end)
            return httpx.Response(200, text=tool_call_sse(
                "c2", "step_forward",
                {"duration": 2.0, "observation": "连续点击三次细分", "impression": "完成添加并点击三次细分"},
            ))
        if n == 3:
            # Online Round 2 (cursor at 6.0s, finished) -> Stage 1 Draft conclusion
            return httpx.Response(200, text=text_sse(
                "【思考过程】按时间顺序先开面板再点三次细分最后应用。\n"
                "【初版结论】共点击了三次细分按钮 [画面 00:04] [原声 00:04-00:05]。\n答案：B"
            ))
        if n == 4:
            # Stage 2A Clean-Room Blind Review -> agrees on B!
            return httpx.Response(200, text=text_sse(
                "【思考过程】核对递增观察链，03.50-05.80 段明确连续三次细分。\n"
                "【初版结论】视频中间段连续点击了三次细分按钮 [画面 00:04] [原声 00:04]。\n答案：B"
            ))
        raise AssertionError(f"Unexpected extra LLM call #{n}: consensus should skip conflict locator & arbitrator!")

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "sk-test"),
                        transport=httpx.MockTransport(handler))
    events = collect(with_evidence(run_agent(job, client, "细分按钮一共按了几次？\n答案：X", web=False, papers=False), job))

    assert events[-1]["type"] == "run.completed"
    state_summary = events[-1]["agent_state"]
    assert state_summary["stages_agreed"] is True
    assert extract_choice("".join(e["delta"] for e in events if e["type"] == "assistant.message.delta")) == "B"

    # Verify Stage 2A request (request #4) was 100% isolated from Stage 1's draft & global_impression
    blind_payload = json.dumps(seen_requests[3]["messages"], ensure_ascii=False)
    assert "完成添加并点击三次细分" not in blind_payload  # global_impression absent
    assert "答案：B" not in blind_payload                 # Stage 1 choice absent
    assert "Clean-Room Blind Critic" in blind_payload


def test_two_stage_conflict_triggers_targeted_tiebreaker(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("AGENT_MODE", "two_stage")
    job = make_video_job(tmp_path, duration=6.0, n_slots=6)
    replay_calls: list[tuple[float, float, float]] = []
    seen_requests: list[dict] = []

    async def fake_grab(stream, t, out, timeout=40, width=640):
        _write_test_jpg(out)
        return GrabResult(True)

    async def fake_grab_clip(stream, p, folder, timeout=45):
        replay_calls.append((p.start, p.end, p.fps))
        folder.mkdir(parents=True, exist_ok=True)
        for i in range(1, p.count + 1):
            _write_test_jpg(folder / f"{i:02d}.jpg")
        return GrabResult(True)

    monkeypatch.setattr("modules.agent.tools.grab_frame", fake_grab)
    monkeypatch.setattr(slowmo, "grab_clip", fake_grab_clip)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen_requests.append(body)
        n = len(seen_requests)
        if n == 1:
            return httpx.Response(200, text=tool_call_sse(
                "c1", "step_forward", {"duration": 6.0, "observation": "看完全片"},
            ))
        if n == 2:
            # Stage 1 Draft picks A
            return httpx.Response(200, text=text_sse(
                "【思考过程】粗看似乎按了两次。\n【初版结论】按了两次 [画面 00:04]。\n答案：A"
            ))
        if n == 3:
            # Stage 2A Blind Critic picks C -> CONFLICT!
            return httpx.Response(200, text=text_sse(
                "【思考过程】语音记录写明按了三次。\n【初版结论】按了三次 [原声 00:04]。\n答案：C"
            ))
        if n == 4:
            # Stage 2B Conflict Locator pinpoints [3.2, 5.6] with rewind_and_slowmo
            return httpx.Response(200, text=text_sse(json.dumps({
                "agree": False,
                "start_sec": 3.2,
                "end_sec": 5.6,
                "tool": "rewind_and_slowmo",
                "calib_mode": "auto",
                "reason": "Stage 1 认为 2 次而 Stage 2A 认为 3 次，需慢放 3.2s-5.6s 核实点击次数",
            }, ensure_ascii=False)))
        if n == 5:
            # Final Arbitrator sees the slow-motion tie-breaker frames and adjudicates C!
            return httpx.Response(200, text=text_sse(
                "经慢放逐帧核实 00:03–00:05 区间，光标共点击细分按钮三次 [画面 00:04] [原声 00:04]。\n答案：C"
            ))
        raise AssertionError(f"Unexpected call #{n}")

    client = ChatClient(LLMConfig("https://api.deepseek.com", "deepseek-flash", "sk-test"),
                        transport=httpx.MockTransport(handler))
    events = collect(with_evidence(run_agent(job, client, "细分按钮按了几次？\n答案：X", web=False, papers=False), job))

    assert events[-1]["type"] == "run.completed"
    state_summary = events[-1]["agent_state"]
    assert state_summary["stages_agreed"] is False
    assert state_summary["conflict_window"] == [3.2, 5.6]
    assert len(replay_calls) == 1 and replay_calls[0][0] == 3.2 and replay_calls[0][1] == 5.6

    # Bench trace compatibility: tie-breaker tool call id starts with "tool"
    started_tools = [e["tool_name"] for e in events if e["type"] == "tool_call.started" and e["call_id"].startswith("tool")]
    assert "player.step_forward" in started_tools
    assert "player.rewind_slowmo" in started_tools

    final_reply = "".join(e["delta"] for e in events if e["type"] == "assistant.message.delta")
    assert extract_choice(final_reply) == "C"
    checked = next(e for e in events if e["type"] == "evidence.checked")
    assert checked["summary"]["failed"] == 0
