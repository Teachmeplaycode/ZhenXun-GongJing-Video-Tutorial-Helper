"""Sequential Incremental Memory + Interactive Perception Tools + Two-Stage Anti-Anchoring Review.

Implements two progressive modes selectable via `AGENT_MODE` (env or Settings panel):
  - `sequential`: Online Pass (playhead steps forward sequentially, rolling `global_impression`,
                  monotonic `memory_chain`, transient frame eviction, interactive playback &
                  calibrated perception tools) → Stage 1 answer.
  - `two_stage`:  Online Pass → Stage 1 Draft (`stage1_draft_answer`) → Stage 2A Clean-Room Blind
                  Review (`stage2_blind_answer`, isolated from Stage 1 draft & impression) →
                  Stage 2B Diff Comparison & Mandatory Targeted Conflict Adjudication.
"""
from __future__ import annotations

import json
import os
import re
import time
from collections.abc import AsyncIterator
from pathlib import Path

from modules.frames import FrameJob
from modules.frames import images as picture_sets
from modules.llm import ChatClient, LLMError, OllamaClient, Usage, assistant_message, exact, tool_message
from modules.settings import settings

from .active_tools import ACTIVE_TRACE_NAMES, ActiveVideoTools, default_step_duration
from .state import VideoAgentState, clock, fine_clock
from .tools import TRACE_NAMES, AgentTools, ToolResult, parse_time

ALL_TRACE_NAMES = {**TRACE_NAMES, **ACTIVE_TRACE_NAMES}

ANSWER_CHOICE_RE = re.compile(r"答案\s*[:：]\s*\**\s*([A-F])(?![a-zA-Z0-9])", re.IGNORECASE)
JSON_BLOCK_RE = re.compile(r"\{[\s\S]*\}")
THINK_TAG_RE = re.compile(r"^\s*(?:<think>([\s\S]*?)</think>|【思考过程】([\s\S]*?)【初版结论】)\s*", re.IGNORECASE)

ONLINE_SYSTEM_PROMPT = """你是帧寻的主动视频感知智能体。与一次性看完全部抽帧不同，你正在通过交互式播放器**按时间轴从头到尾顺序观看**这段视频，边看边思考、边取证。

核心工作纪律：
1. **严格顺序增量观看（Summary-as-State）**：
   - 视频从 00:00 开始向后推进。每次调用 `step_forward` 推进观看下一段时，必须在参数 `observation` 中客观记录刚刚看完那一段的画面事实（人物/界面做了什么、物体位置变化、关键文字），并在 `impression` 中滚动更新串联全片的全局印象摘要。
   - **禁止未看先猜、禁止跳看未来片段**：在游标尚未推进到结尾前，不要提前下结论，也不要在 `observation` 或 `impression` 中写“答案选 X”之类的主观站队。
2. **按需主动感知与量化校准（Active Perception）**：
   - 当某一段画面出现**快速动作、先后顺序难辨、遮挡或低置信度**时，立即对该已看区间调用 `rewind_and_slowmo(start_sec, end_sec, fps)` 提高帧率慢放；
   - 当需要确认**按钮小字、参数数值、手部接触细节**时，调用 `crop_and_zoom(timestamp, bbox)` 局部高清放大；
   - 当问题涉及**重复动作计数、镜头推拉摇移方向、主要运动区域或界面文字检测**时，优先调用 `run_perception_calibration(start_sec, end_sec, mode)` 获取仪器密集测量读数与统计校准提示，结合画面核对，切勿仅凭稀疏静态帧硬数；
   - 一旦通过慢放、放大或校准仪器确认了与问题高度相关的确凿事实，调用 `save_evidence(start_sec, end_sec, note)` 将客观证据存入证据池。
3. **证据引用与输出规范**：
   - 看完整个视频后给出结构清晰的简体中文回答，不要使用 emoji；
   - 每个关键结论后必须用方括号标明可核验依据：`[画面 mm:ss]`、`[画面 mm:ss-mm:ss]`、`[原声 mm:ss]`、`[画面文字 mm:ss]`、`[知识]` 或 `[推断]`；
   - 若题目要求在末尾给出单选格式（如“答案：X”），必须严格保留该尾行格式。"""

STAGE1_WRAPUP_PROMPT = """你已经完成了视频的顺序观看（当前全局印象与记忆链已完整建立）。
请不要再调用任何工具，先用简短几句话梳理关键时间点的因果推导链，然后给出回答用户问题的结论。
格式要求：
1. 先写 `【思考过程】` 简述时间线依据；
2. 再写 `【初版结论】` 给出面向用户的完整正式回答（保留 `[画面 mm:ss]` / `[原声 mm:ss]` 等引用标记；若原问题要求末尾单独一行写 `答案：X`，必须在最后一行严格写出）。"""

BLIND_CRITIC_SYSTEM_PROMPT = """你是帧寻的独立视频复盘审阅员（Clean-Room Blind Critic）。
你没有参与第一遍观看，也不会看到任何初版结论或主观印象。你手头只有：
1. 按时间轴严格递增记录的客观画面观察链（`memory_chain`）；
2. 证据池中精选的关键画面截图与感知校准仪器的量化测量数据（`evidence_pool`）。

你的任务是**完全独立地**从零审视这些时间线证据与校准读数，回答用户的问题：
- 严格区分客观证据与过度推断：动作先后顺序严格以时间戳递增顺序为准；重复次数优先参考感知校准仪器的峰值换算与画面核对结果；
- 每个关键结论后标注 `[画面 mm:ss]`、`[原声 mm:ss]`、`[画面文字 mm:ss]` 或 `[推断]`，不要编造未提供的时间点，不要使用 emoji；
- 先写 `【思考过程】` 独立核对各时间点证据，再写 `【初版结论】` 给出完整正式回答（若问题要求最后一行写 `答案：X`，必须在最后单独一行严格写出 `答案：X`）。"""

CONFLICT_LOCATOR_PROMPT = """你是两阶段视频推理的差异对照器（Stage 2B Diff Detector）。
下面给出了针对同一视频问题的两份独立回答：
- **Stage 1（顺序流式观看初稿）**
- **Stage 2A（基于客观证据池的独立盲审稿）**

请判断两份回答在**核心事实结论（如选项字母、动作先后顺序、重复次数、目标位置或关键操作步骤）**上是否一致，并只输出一个合法 JSON 对象（不要输出 Markdown 代码块以外的多余解释）：
```json
{
  "agree": true 或 false,
  "start_sec": 冲突所在的起始秒数（数字，一致时填 0）,
  "end_sec": 冲突所在的结束秒数（数字，一致时填 0，跨度建议 1.5 到 6.0 秒）,
  "tool": "rewind_and_slowmo" 或 "run_perception_calibration" 或 "crop_and_zoom",
  "calib_mode": "auto" 或 "motion_count" 或 "camera_motion" 或 "screen_ocr",
  "bbox": [0.2, 0.2, 0.8, 0.8],
  "reason": "一句话说明双方核心分歧点及为何需要复核该时段"
}
```
工具选择原则：
- 次数/频率分歧 → `"tool": "run_perception_calibration", "calib_mode": "motion_count"`
- 运镜/推拉平移分歧 → `"tool": "run_perception_calibration", "calib_mode": "camera_motion"`
- 小字/参数/UI文字分歧 → `"tool": "run_perception_calibration", "calib_mode": "screen_ocr"`
- 动作先后顺序/手部细节分歧 → `"tool": "rewind_and_slowmo"`"""

ARBITRATOR_SYSTEM_PROMPT = """你是帧寻的终局裁决器（Stage 2B Final Arbitrator）。
此前第一遍顺序观看（Stage 1）与第二遍独立盲审（Stage 2A）在部分细节上出现了分歧，系统已针对冲突时间段强制执行了一次高精度定点复看/感知仪器复核。

请以**本次最新定点复核的逐帧画面与校准仪器读数为最高准则**，结合时间线客观事实做出最终裁决，直接输出面向用户的最终回答（不要在正文中暴露“Stage 1 / Stage 2A 内部冲突”等系统术语，直接给出清晰、有据可查的分析与结论）：
- 保留准确的 `[画面 mm:ss]`、`[原声 mm:ss]`、`[画面文字 mm:ss]` 依据标记，不使用 emoji；
- 若用户问题要求最后单独一行写 `答案：X`，必须在回答末尾单独一行严格写出 `答案：X`。"""


def active_mode() -> str:
    """Return 'classic' | 'sequential' | 'two_stage'."""
    raw = (settings().get("AGENT_MODE") or os.environ.get("AGENT_MODE") or "classic").strip().lower()
    if raw in ("sequential", "online", "stage1"):
        return "sequential"
    if raw in ("two_stage", "twostage", "active", "blind_review"):
        return "two_stage"
    return "classic"


def max_online_rounds() -> int:
    try:
        return max(3, int(settings().get("ACTIVE_MAX_ROUNDS") or os.environ.get("ACTIVE_MAX_ROUNDS") or "12"))
    except ValueError:
        return 12


def max_inspect_budget() -> int:
    try:
        return max(2, int(settings().get("ACTIVE_MAX_INSPECT") or os.environ.get("ACTIVE_MAX_INSPECT") or "8"))
    except ValueError:
        return 8


def extract_choice(text: str) -> str | None:
    found = ANSWER_CHOICE_RE.findall(text or "")
    return found[-1].upper() if found else None


def split_cot_and_answer(raw: str) -> tuple[str, str]:
    """Separate explicit `【思考过程】...【初版结论】` or `<think>...</think>` from the user-facing answer."""
    text = (raw or "").strip()
    if "【初版结论】" in text:
        before, _, after = text.partition("【初版结论】")
        cot = before.replace("【思考过程】", "").strip()
        ans = after.strip()
        return cot, (ans or text)
    m = THINK_TAG_RE.match(text)
    if m:
        cot = (m.group(1) or m.group(2) or "").strip()
        ans = text[m.end():].strip()
        return cot, (ans or text)
    return "", text


def evict_transient_frames(messages: list[dict], transient_records: list[tuple[int, str]], *, keep_recent: int = 1) -> None:
    """Replace older transient multi-frame user messages with compact text placeholders in-place."""
    if len(transient_records) <= keep_recent:
        return
    to_evict = transient_records[:-keep_recent] if keep_recent > 0 else transient_records
    for msg_idx, label in to_evict:
        if 0 <= msg_idx < len(messages):
            msg = messages[msg_idx]
            if msg.get("role") == "user" and isinstance(msg.get("content"), list):
                has_img = any(isinstance(p, dict) and p.get("type") == "image_url" for p in msg["content"])
                if has_img:
                    messages[msg_idx] = {
                        "role": "user",
                        "content": f"（历史视觉窗口 [{label}] 已浓缩归入记忆链 memory_chain，原图已从上下文释放）",
                    }


def _fallback_conflict_window(state: VideoAgentState, text_a: str, text_b: str) -> tuple[float, float]:
    """Deterministic conflict window fallback using cited timestamps or middle of video."""
    from .evidence import parse as parse_citations

    dur = max(1.0, float(state.video_duration or 10.0))
    stamps: list[float] = []
    for txt in (text_a, text_b):
        for c in parse_citations(txt):
            if c.get("start") is not None:
                stamps.append(float(c["start"]))
            if c.get("end") is not None:
                stamps.append(float(c["end"]))
    if stamps:
        mid = stamps[len(stamps) // 2]
        a = max(0.0, round(mid - 2.0, 2))
        b = min(dur, round(mid + 2.5, 2))
        if b - a >= 0.5:
            return a, b
    if state.evidence_pool:
        ev = state.evidence_pool[-1]
        return ev.start_sec, max(ev.end_sec, min(dur, ev.start_sec + 2.0))
    mid = dur / 2.0
    return round(max(0.0, mid - 2.0), 2), round(min(dur, mid + 2.0), 2)


async def _complete_once(client: ChatClient | OllamaClient, messages: list[dict], *,
                         max_tokens: int = 2048, tools: list[dict] | None = None,
                         force_exact: bool = False) -> tuple[str, Usage]:
    usage = Usage()
    chunks: list[str] = []
    if force_exact:
        with exact():
            async for delta in client.stream(messages, usage, max_tokens=max_tokens, tools=tools):
                chunks.append(delta)
    else:
        async for delta in client.stream(messages, usage, max_tokens=max_tokens, tools=tools):
            chunks.append(delta)
    return "".join(chunks), usage


def _build_blind_messages(
    job: FrameJob,
    state: VideoAgentState,
    question: str,
    *,
    attachments: list[dict],
) -> tuple[list[dict], int]:
    """Construct a 100% clean-room message list for Stage 2A without Stage 1 draft or global_impression."""
    from .run import clock as fmt_clock, frame_no, image_message, speech_warning

    video = job.video
    coverage = job.coverage()
    meta = [
        f"视频标题：{video.title}",
        f"视频总时长：{fmt_clock(video.duration)}（{video.duration:.1f}s）",
    ]
    if video.description:
        meta.append(f"简介：{video.description[:600]}")
    if coverage["missing_ranges"]:
        gaps = "、".join(f"{fmt_clock(a)}–{fmt_clock(b)}" for a, b in coverage["missing_ranges"])
        meta.append(f"未取到画面的时段：{gaps}")
    warn = speech_warning(job)
    if warn:
        meta.append(warn)

    pruned = state.pruned_evidence()
    timeline_fact_sheet = state.format_blind_timeline(pruned)

    visual_pairs: list[tuple[str, Path]] = []
    seen_paths: set[Path] = set()
    for ev in pruned:
        for lbl, p in ev.images:
            if p.is_file() and p not in seen_paths:
                seen_paths.add(p)
                visual_pairs.append((f"[{ev.evidence_id}] {lbl}", p))

    # Ensure Stage 2A always has at least 3–4 visual anchor frames even if Online Pass saved no visual evidence
    if len(visual_pairs) < 3:
        from .run import spread

        ok_slots = [s for s in job.in_time_order() if s.status == "ok" and job.frame_path(s.index).is_file()]
        for s in spread(ok_slots, 4):
            p = job.frame_path(s.index)
            if p not in seen_paths:
                seen_paths.add(p)
                visual_pairs.append((f"时间轴锚点帧 {frame_no(s.index)} · {fmt_clock(s.time)}", p))
            if len(visual_pairs) >= 6:
                break

    content: list[dict] = [
        {"type": "text", "text": "\n".join(meta)},
        {"type": "text", "text": timeline_fact_sheet},
    ]
    if visual_pairs:
        content.append({"type": "text", "text": f"附：与时间线对应的 {len(visual_pairs)} 张关键核验画面："})
        content.extend(image_message(visual_pairs)["content"])
    if attachments:
        content.extend(attachments)
    content.append({"type": "text", "text": f"请独立审阅以上客观证据并回答问题：\n{question}"})

    return [
        {"role": "system", "content": BLIND_CRITIC_SYSTEM_PROMPT},
        {"role": "user", "content": content},
    ], len(visual_pairs)


async def _detect_conflict(
    client: ChatClient | OllamaClient,
    question: str,
    state: VideoAgentState,
) -> dict:
    """Compare Stage 1 draft vs Stage 2A blind answer and locate conflict window if they diverge."""
    choice1 = extract_choice(state.stage1_draft_answer)
    choice2 = extract_choice(state.stage2_blind_answer)

    # Fast deterministic path when both answers carry explicit MCQ option picks and agree
    if choice1 and choice2 and choice1 == choice2:
        return {
            "agree": True,
            "choice_match": choice1,
            "start_sec": 0.0,
            "end_sec": 0.0,
            "tool": "rewind_and_slowmo",
            "calib_mode": "auto",
            "bbox": [0.2, 0.2, 0.8, 0.8],
            "reason": f"两阶段独立推演结论一致（均选择 {choice1}）",
        }

    prompt = (
        f"视频总时长：{state.video_duration:.2f} 秒\n"
        f"用户问题：{question}\n\n"
        f"--- Stage 1（顺序观看初稿）---\n"
        f"思考摘要：{state.stage1_reasoning[:600]}\n"
        f"结论：{state.stage1_draft_answer[:1500]}\n\n"
        f"--- Stage 2A（独立盲审稿）---\n"
        f"思考摘要：{state.stage2_blind_reasoning[:600]}\n"
        f"结论：{state.stage2_blind_answer[:1500]}\n"
    )
    if choice1 and choice2 and choice1 != choice2:
        prompt += f"\n注意：Stage 1 选择了 {choice1}，而 Stage 2A 选择了 {choice2}，已确认存在冲突（agree 必须为 false），请精准定位造成分歧的视频时间区间与复核工具。"

    messages = [
        {"role": "system", "content": CONFLICT_LOCATOR_PROMPT},
        {"role": "user", "content": prompt},
    ]
    raw, usage = await _complete_once(client, messages, max_tokens=512, force_exact=True)
    parsed: dict = {}
    m = JSON_BLOCK_RE.search(raw)
    if m:
        try:
            parsed = json.loads(m.group(0))
        except ValueError:
            parsed = {}

    forced_disagree = bool(choice1 and choice2 and choice1 != choice2)
    agree = False if forced_disagree else bool(parsed.get("agree", False))

    dur = max(1.0, float(state.video_duration or 10.0))
    try:
        a = float(parsed.get("start_sec", 0.0))
        b = float(parsed.get("end_sec", 0.0))
    except (TypeError, ValueError):
        a, b = 0.0, 0.0

    if not agree and (b <= a or a < 0 or b > dur + 1.0):
        a, b = _fallback_conflict_window(state, state.stage1_draft_answer, state.stage2_blind_answer)
    elif not agree:
        a = max(0.0, min(a, dur - 0.5))
        b = min(dur, max(a + 1.0, min(b, a + 8.0)))

    tool_name = str(parsed.get("tool") or "rewind_and_slowmo")
    if tool_name not in ("rewind_and_slowmo", "run_perception_calibration", "crop_and_zoom"):
        tool_name = "rewind_and_slowmo"
    calib_mode = str(parsed.get("calib_mode") or "auto")
    if calib_mode not in ("auto", "motion_count", "camera_motion", "screen_ocr"):
        calib_mode = "auto"

    reason = str(parsed.get("reason") or (f"选项冲突（Stage 1={choice1} vs Stage 2A={choice2}）" if forced_disagree else "两阶段结论存在细节分歧"))
    return {
        "agree": agree,
        "start_sec": round(a, 2),
        "end_sec": round(b, 2),
        "tool": tool_name,
        "calib_mode": calib_mode,
        "bbox": parsed.get("bbox") if isinstance(parsed.get("bbox"), list) and len(parsed["bbox"]) == 4 else [0.2, 0.2, 0.8, 0.8],
        "reason": reason,
        "usage": usage,
    }


async def run_active_agent(
    job: FrameJob,
    client: ChatClient | OllamaClient,
    question: str,
    *,
    mode: str = "two_stage",
    frames: list[int] | None = None,
    history: list[dict] | None = None,
    decider=None,
    web: bool = True,
    papers: bool = True,
    framed: list[tuple[float, float]] | None = None,
    images: list | None = None,
    command: str | None = None,
) -> AsyncIterator[dict]:
    """Execute Online Sequential Perception (+ Offline Two-Stage Review when `mode == 'two_stage'`)."""
    from .run import (
        CONTINUE,
        CONTINUATIONS,
        HISTORY_CHARS,
        HISTORY_MESSAGES,
        LEAKED,
        TOOL_MARKUP,
        attached_parts,
        image_message,
        locate_shots,
        located_text,
        max_output,
        speech_warning,
        wait_for_material,
    )

    started = time.perf_counter()
    steps = 0
    tool_calls = 0
    model = client.config.model
    output_limit = max_output()

    def tool_ev(call_id: str, kind: str, **payload) -> dict:
        return {"type": f"tool_call.{kind}", "call_id": call_id, **payload}

    prompt_tokens = completion_tokens = cached_tokens = 0
    usage_complete = {"prompt": True, "completion": True}

    def add_usage(prompt, completion, cached=None):
        nonlocal prompt_tokens, completion_tokens, cached_tokens
        cached_tokens += cached or 0
        if prompt is None:
            usage_complete["prompt"] = False
        else:
            prompt_tokens += prompt
        if completion is None:
            usage_complete["completion"] = False
        else:
            completion_tokens += completion

    def total_usage():
        return {
            "prompt": prompt_tokens if usage_complete["prompt"] else None,
            "completion": completion_tokens if usage_complete["completion"] else None,
            "cached": cached_tokens,
            "known_prompt": prompt_tokens,
            "known_completion": completion_tokens,
            "complete": all(usage_complete.values()),
        }

    async for event in wait_for_material(job, requested=frames, images=images):
        yield event

    # Match user-uploaded screenshots upfront if present
    located = {}
    if images and not picture_sets.is_images(job.video):
        steps += 1
        yield {"type": "progress.update", "step": "比对用户截图", "percent": 10}
        yield tool_ev("locate", "started", tool_name="screenshot.locate")
        yield tool_ev("locate", "input", input={"kind": "params", "params": {"screenshots": len(images)}})
        located = await locate_shots(job, images)
        found = [m for ms in located.values() for m in ms]
        yield tool_ev(
            "locate",
            "output",
            exit_code=0,
            stdout="\n".join(
                located_text(i, located[str(p)])
                for i, p in enumerate([p for p in images if Path(p).is_file()], 1)
                if str(p) in located
            ) or "没有找到明显相像的画面",
        )
        yield tool_ev("locate", "completed", result_count=len(found))

    attachments = attached_parts(images or [], located)

    vid_dur = float(job.video.duration or 0.0)
    max_rounds = max_online_rounds()
    inspect_cap = max_inspect_budget()
    state = VideoAgentState(video_id=job.id, video_duration=vid_dur)
    state.budget.max_inspect_calls = inspect_cap
    state.budget.max_total_calls = max_rounds + inspect_cap

    base_tools = AgentTools(job, decider=decider, llm=client)
    audience = base_tools.audience()
    active_tools = ActiveVideoTools(base_tools, state, allow_unwatched=False)
    tool_defs = active_tools.definitions(
        include_transcript_search=True,
        include_web=web,
        papers=papers,
        audience=audience,
    )

    # Build compact Online Pass initial context (NO upfront 48-frame dump; watches from 00:00!)
    meta_lines = [
        f"视频标题：{job.video.title}",
        f"视频总时长：{clock(vid_dur)}（{vid_dur:.1f} 秒）",
        f"推荐每次推进步长：约 {default_step_duration(vid_dur):.1f} 秒",
    ]
    if job.video.description:
        meta_lines.append(f"视频简介：{job.video.description[:600]}")
    coverage = job.coverage()
    if coverage["missing_ranges"]:
        gaps = "、".join(f"{clock(a)}–{clock(b)}" for a, b in coverage["missing_ranges"])
        meta_lines.append(f"未取到画面的时段：{gaps}")
    warn = speech_warning(job)
    if warn:
        meta_lines.append(warn)
    if framed:
        a_f, b_f = framed[-1]
        meta_lines.append(f"提示：用户在提问前刚在时间轴框选过 {fine_clock(a_f)}–{fine_clock(b_f)}，观看推进到该处时请重点留意。")

    past = [
        {"role": m["role"], "content": str(m["content"])[:HISTORY_CHARS]}
        for m in (history or [])[-HISTORY_MESSAGES:]
        if m.get("role") in ("user", "assistant") and m.get("content")
    ]
    user_opening: list[dict] = [
        {"type": "text", "text": "\n".join(meta_lines)},
        *attachments,
        {"type": "text", "text": f"用户问题：{question}\n\n现在开始从 00:00 顺序观看视频。"},
    ]
    online_messages: list[dict] = [
        {"role": "system", "content": ONLINE_SYSTEM_PROMPT},
        *past,
        {"role": "user", "content": user_opening},
    ]
    transient_visual_turns: list[tuple[int, str]] = []

    # Kickoff Step 0: auto-advance the first window [0.0, init_span] so Round 0 immediately sees opening frames
    init_dur = default_step_duration(vid_dur)
    tool_calls += 1
    steps += 1
    init_cid = f"tool{tool_calls}"
    init_args = {"duration": init_dur, "start_sec": 0.0, "end_sec": min(vid_dur, init_dur) if vid_dur > 0 else init_dur}
    yield {"type": "progress.update", "step": f"顺序观看 {clock(0)}–{clock(init_args['end_sec'])}", "percent": 15}
    yield tool_ev(init_cid, "started", tool_name=ALL_TRACE_NAMES["step_forward"])
    yield tool_ev(init_cid, "input", input={"kind": "params", "params": init_args})
    init_res = await active_tools.step_forward(duration=init_dur)
    yield tool_ev(init_cid, "output", stdout=init_res.text, data=init_res.data, exit_code=1 if init_res.error else 0)
    yield tool_ev(init_cid, "completed", result_count=init_res.count)

    online_messages.append({"role": "user", "content": f"【播放器初始片段】\n{init_res.text}"})
    if init_res.images:
        online_messages.append(image_message(init_res.images))
        transient_visual_turns.append((len(online_messages) - 1, init_res.summary))

    # ==================== Phase 1: Online Sequential Perception Loop ====================
    auto_advances = 0
    max_auto_advances = 6
    stage1_raw_text = ""

    for round_idx in range(max_rounds):
        evict_transient_frames(online_messages, transient_visual_turns, keep_recent=1)
        pct = min(65, 20 + round((state.cursor_sec / max(1.0, vid_dur)) * 42))
        yield {
            "type": "progress.update",
            "step": f"边看边思考（{clock(state.cursor_sec)} / {clock(vid_dur)}）",
            "percent": pct,
        }
        steps += 1
        m_cid = f"model_online_{round_idx}"
        yield tool_ev(m_cid, "started", tool_name=f"vision.{model}")
        yield tool_ev(m_cid, "input", input={"kind": "params", "params": {
            "phase": "online_pass", "round": round_idx + 1,
            "cursor": fine_clock(state.cursor_sec), "duration": fine_clock(vid_dur),
        }})
        usage = Usage()
        round_chunks: list[str] = []
        try:
            async for delta in client.stream(online_messages, usage, max_tokens=output_limit, tools=tool_defs):
                round_chunks.append(delta)
            if not round_chunks and not usage.tool_calls and usage.finish_reason is None:
                raise LLMError("empty", "模型没有返回任何内容，请稍后重试", True)
        except LLMError as err:
            add_usage(usage.prompt_tokens, usage.completion_tokens, usage.cached_tokens)
            yield tool_ev(m_cid, "output", stderr=err.message, exit_code=1)
            yield tool_ev(m_cid, "completed", result_count=0)
            yield {"type": "run.error", "code": err.code, "message": err.message,
                   "retryable": err.retryable, "model": model, "usage": total_usage()}
            return

        add_usage(usage.prompt_tokens, usage.completion_tokens, usage.cached_tokens)
        round_text = "".join(round_chunks)
        asked = usage.tool_calls
        yield tool_ev(
            m_cid,
            "output",
            stdout=(
                f"输入 {usage.prompt_tokens} · 输出 {usage.completion_tokens} tokens\n"
                + (f"请求工具：{'、'.join(c.name for c in asked)}" if asked else f"finish_reason={usage.finish_reason}")
            ),
            exit_code=0,
        )
        yield tool_ev(m_cid, "completed", result_count=len(asked))

        if not asked:
            # Guardrail: prevent premature conclusion before watching through the end of the video
            if not state.finished_watching and auto_advances < max_auto_advances:
                auto_advances += 1
                online_messages.append({"role": "assistant", "content": round_text})
                step_d = default_step_duration(vid_dur)
                a_next = state.cursor_sec
                b_next = min(vid_dur, a_next + step_d) if vid_dur > 0 else a_next + step_d
                tool_calls += 1
                steps += 1
                f_cid = f"tool{tool_calls}"
                f_params = {"duration": step_d, "start_sec": a_next, "end_sec": b_next, "reason": "未看完自动顺序推进"}
                yield tool_ev(f_cid, "started", tool_name=ALL_TRACE_NAMES["step_forward"])
                yield tool_ev(f_cid, "input", input={"kind": "params", "params": f_params})
                f_res = await active_tools.step_forward(
                    duration=step_d,
                    observation=round_text[:200] if round_text.strip() else "继续向后顺序观看",
                )
                yield tool_ev(f_cid, "output", stdout=f_res.text, data=f_res.data, exit_code=1 if f_res.error else 0)
                yield tool_ev(f_cid, "completed", result_count=f_res.count)
                online_messages.append({
                    "role": "user",
                    "content": f"你尚未看完视频（刚才仅看到 {fine_clock(a_next)}），系统已自动向前推进一段：\n{f_res.text}",
                })
                if f_res.images:
                    online_messages.append(image_message(f_res.images))
                    transient_visual_turns.append((len(online_messages) - 1, f_res.summary))
                continue

            # Video finished and model produced a direct conclusion!
            if state.last_step_window is not None and not any(
                abs(n.end_sec - state.last_step_window[1]) < 0.05 for n in state.memory_chain
            ):
                prev_a, prev_b = state.last_step_window
                state.append_memory(prev_a, prev_b, round_text[:220] or "完成结尾段观看", confidence=0.8)
            stage1_raw_text = round_text
            break

        # Execute tool calls requested by the model
        online_messages.append(assistant_message(round_text, asked, usage.reasoning))
        batch_images: list[tuple[str, Path]] = []
        batch_labels: list[str] = []
        for call in asked:
            tool_calls += 1
            steps += 1
            tid = f"tool{tool_calls}"
            t_args = dict(call.arguments or {})
            if call.name == "step_forward":
                t_args.setdefault("start_sec", round(state.cursor_sec, 2))
                est_end = min(vid_dur, state.cursor_sec + float(t_args.get("duration") or default_step_duration(vid_dur)))
                t_args.setdefault("end_sec", round(est_end, 2))
            yield tool_ev(tid, "started", tool_name=ALL_TRACE_NAMES.get(call.name, call.name))
            yield tool_ev(tid, "input", input={"kind": "params", "params": t_args})
            res = await active_tools.run(call.name, call.arguments or {})
            yield tool_ev(tid, "output", stdout=res.text, data=res.data, exit_code=1 if res.error else 0)
            yield tool_ev(tid, "completed", result_count=res.count)
            online_messages.append(tool_message(call, res.text))
            if res.images:
                batch_images.extend(res.images)
                batch_labels.append(res.summary)

        if batch_images:
            online_messages.append(image_message(batch_images))
            transient_visual_turns.append((len(online_messages) - 1, " | ".join(batch_labels)))

        # Stagnation circuit breaker: if 2+ consecutive inspect turns didn't advance the playhead, force step_forward
        if state.budget.needs_forced_advance(state.cursor_sec, vid_dur) and auto_advances < max_auto_advances:
            auto_advances += 1
            step_d = default_step_duration(vid_dur)
            a_next = state.cursor_sec
            b_next = min(vid_dur, a_next + step_d)
            tool_calls += 1
            steps += 1
            f_cid = f"tool{tool_calls}"
            yield tool_ev(f_cid, "started", tool_name=ALL_TRACE_NAMES["step_forward"])
            yield tool_ev(f_cid, "input", input={"kind": "params", "params": {
                "duration": step_d, "start_sec": a_next, "end_sec": b_next, "reason": "连续局部查看后自动推进游标",
            }})
            f_res = await active_tools.step_forward(duration=step_d)
            yield tool_ev(f_cid, "output", stdout=f_res.text, data=f_res.data, exit_code=1 if f_res.error else 0)
            yield tool_ev(f_cid, "completed", result_count=f_res.count)
            online_messages.append({"role": "user", "content": f"【自动推进游标】\n{f_res.text}"})
            if f_res.images:
                online_messages.append(image_message(f_res.images))
                transient_visual_turns.append((len(online_messages) - 1, f_res.summary))

    # ==================== Stage 1: Draft Conclusion ====================
    evict_transient_frames(online_messages, transient_visual_turns, keep_recent=1)

    if mode == "sequential":
        # Single-stage sequential mode (Config F): stream final answer directly if not yet emitted
        yield {"type": "progress.update", "step": "基于增量记忆生成回答", "percent": 82}
        if stage1_raw_text and not TOOL_MARKUP.search(stage1_raw_text):
            cot, clean_ans = split_cot_and_answer(stage1_raw_text)
            state.stage1_reasoning, state.stage1_draft_answer = cot, clean_ans
            state.final_answer = clean_ans
            yield {"type": "assistant.message.delta", "delta": clean_ans}
        else:
            online_messages.append({"role": "user", "content": STAGE1_WRAPUP_PROMPT})
            steps += 1
            s1_usage = Usage()
            buf: list[str] = []
            try:
                async for delta in client.stream(online_messages, s1_usage, max_tokens=output_limit, tools=None):
                    buf.append(delta)
            except LLMError as err:
                add_usage(s1_usage.prompt_tokens, s1_usage.completion_tokens, s1_usage.cached_tokens)
                yield {"type": "run.error", "code": err.code, "message": err.message,
                       "retryable": err.retryable, "model": model, "usage": total_usage()}
                return
            add_usage(s1_usage.prompt_tokens, s1_usage.completion_tokens, s1_usage.cached_tokens)
            raw_s1 = "".join(buf)
            if TOOL_MARKUP.search(raw_s1):
                raw_s1 = LEAKED
            cot, clean_ans = split_cot_and_answer(raw_s1)
            state.stage1_reasoning, state.stage1_draft_answer = cot, clean_ans
            state.final_answer = clean_ans
            yield {"type": "assistant.message.delta", "delta": clean_ans}

            # Handle length continuation if truncated
            for _ in range(CONTINUATIONS):
                if s1_usage.finish_reason != "length" or not buf:
                    break
                online_messages.append({"role": "assistant", "content": "".join(buf)})
                online_messages.append({"role": "user", "content": CONTINUE})
                s1_usage, buf = Usage(), []
                try:
                    async for delta in client.stream(online_messages, s1_usage, max_tokens=output_limit):
                        buf.append(delta)
                        state.final_answer += delta
                        yield {"type": "assistant.message.delta", "delta": delta}
                except LLMError:
                    add_usage(s1_usage.prompt_tokens, s1_usage.completion_tokens, s1_usage.cached_tokens)
                    break
                add_usage(s1_usage.prompt_tokens, s1_usage.completion_tokens, s1_usage.cached_tokens)

        totals = total_usage()
        shown_p = totals["prompt"] if totals["prompt"] is not None else prompt_tokens
        shown_c = totals["completion"] if totals["completion"] is not None else completion_tokens
        yield {
            "type": "run.completed",
            "steps": steps,
            "elapsed_ms": round((time.perf_counter() - started) * 1000),
            "model": model,
            "usage": totals,
            "tool_calls": tool_calls,
            "agent_state": state.as_summary_dict(),
            "summary": (
                f"顺序增量观看 {len(state.memory_chain)} 段 · 证据池 {len(state.evidence_pool)} 条"
                f" · 调用工具 {tool_calls} 次 · {model} · 输入 {shown_p} · 输出 {shown_c} tokens"
            ),
        }
        return

    # In `two_stage` mode: obtain Stage 1 draft quietly and record it as a trace card
    yield {"type": "progress.update", "step": "生成第一遍顺序观看初稿（Stage 1）", "percent": 70}
    steps += 1
    yield tool_ev("stage1", "started", tool_name="review.stage1_draft")
    yield tool_ev("stage1", "input", input={"kind": "params", "params": {
        "memory_nodes": len(state.memory_chain),
        "evidence_items": len(state.evidence_pool),
        "impression": state.global_impression[:120],
    }})
    if not stage1_raw_text or TOOL_MARKUP.search(stage1_raw_text):
        online_messages.append({"role": "user", "content": STAGE1_WRAPUP_PROMPT})
        try:
            stage1_raw_text, s1_u = await _complete_once(client, online_messages, max_tokens=output_limit, force_exact=True)
            add_usage(s1_u.prompt_tokens, s1_u.completion_tokens, s1_u.cached_tokens)
        except LLMError as err:
            yield tool_ev("stage1", "output", stderr=err.message, exit_code=1)
            yield tool_ev("stage1", "completed", result_count=0)
            yield {"type": "run.error", "code": err.code, "message": err.message,
                   "retryable": err.retryable, "model": model, "usage": total_usage()}
            return

    if state.last_step_window is not None and not state.memory_chain:
        pa, pb = state.last_step_window
        state.append_memory(pa, pb, stage1_raw_text[:220] or "全程顺序观看记录", confidence=0.75)

    s1_cot, s1_ans = split_cot_and_answer(stage1_raw_text)
    state.stage1_reasoning = s1_cot
    state.stage1_draft_answer = s1_ans
    yield tool_ev(
        "stage1",
        "output",
        stdout=(f"【思考链】{s1_cot[:400]}\n" if s1_cot else "") + f"【初版结论】\n{s1_ans[:800]}",
        data={"choice": extract_choice(s1_ans), "impression": state.global_impression},
        exit_code=0,
    )
    yield tool_ev("stage1", "completed", result_count=1)

    # ==================== Stage 2A: Offline Clean-Room Blind Review ====================
    yield {"type": "progress.update", "step": "执行防锚定独立盲审复盘（Stage 2A）", "percent": 80}
    steps += 1
    blind_messages, blind_img_count = _build_blind_messages(job, state, question, attachments=attachments)
    yield tool_ev("stage2a", "started", tool_name="review.stage2a_blind")
    yield tool_ev("stage2a", "input", input={"kind": "params", "params": {
        "isolated": True,
        "memory_nodes": len(state.memory_chain),
        "evidence_images": blind_img_count,
    }})
    try:
        stage2_raw, s2_u = await _complete_once(client, blind_messages, max_tokens=output_limit, force_exact=True)
        add_usage(s2_u.prompt_tokens, s2_u.completion_tokens, s2_u.cached_tokens)
    except LLMError as err:
        yield tool_ev("stage2a", "output", stderr=err.message, exit_code=1)
        yield tool_ev("stage2a", "completed", result_count=0)
        # Graceful fallback: if blind pass encounters transient API failure, deliver Stage 1 draft rather than failing
        state.final_answer = state.stage1_draft_answer
        yield {"type": "assistant.message.delta", "delta": state.final_answer}
        yield {
            "type": "run.completed",
            "steps": steps,
            "elapsed_ms": round((time.perf_counter() - started) * 1000),
            "model": model,
            "usage": total_usage(),
            "tool_calls": tool_calls,
            "agent_state": state.as_summary_dict(),
            "summary": f"顺序观看（盲审降级兜底） · 调用工具 {tool_calls} 次 · {model}",
        }
        return

    s2_cot, s2_ans = split_cot_and_answer(stage2_raw)
    state.stage2_blind_reasoning = s2_cot
    state.stage2_blind_answer = s2_ans
    yield tool_ev(
        "stage2a",
        "output",
        stdout=(f"【独立思考链】{s2_cot[:400]}\n" if s2_cot else "") + f"【盲审结论】\n{s2_ans[:800]}",
        data={"choice": extract_choice(s2_ans)},
        exit_code=0,
    )
    yield tool_ev("stage2a", "completed", result_count=1)

    # ==================== Stage 2B: Diff Comparison & Conflict Adjudication ====================
    yield {"type": "progress.update", "step": "对照两阶段结论并校验一致性（Stage 2B）", "percent": 88}
    steps += 1
    yield tool_ev("stage2b", "started", tool_name="review.stage2b_arbitrate")
    yield tool_ev("stage2b", "input", input={"kind": "params", "params": {
        "stage1_choice": extract_choice(state.stage1_draft_answer),
        "stage2a_choice": extract_choice(state.stage2_blind_answer),
    }})
    try:
        diff = await _detect_conflict(client, question, state)
        if diff.get("usage"):
            u_diff: Usage = diff["usage"]
            add_usage(u_diff.prompt_tokens, u_diff.completion_tokens, u_diff.cached_tokens)
    except LLMError:
        diff = {"agree": True, "reason": "差异检测超时，采用双阶段共识输出"}

    state.stages_agreed = bool(diff["agree"])
    if state.stages_agreed:
        yield tool_ev("stage2b", "output", stdout=f"一致性校验通过：{diff['reason']}", data={"agree": True}, exit_code=0)
        yield tool_ev("stage2b", "completed", result_count=1)
        # Prefer Stage 2A blind answer when well-formed (free of ordering anchor noise), else Stage 1
        c1, c2 = extract_choice(state.stage1_draft_answer), extract_choice(state.stage2_blind_answer)
        chosen_ans = state.stage2_blind_answer if (state.stage2_blind_answer and (c2 or not c1)) else state.stage1_draft_answer
        state.final_answer = chosen_ans
        yield {"type": "progress.update", "step": "输出最终核验结论", "percent": 95}
        yield {"type": "assistant.message.delta", "delta": chosen_ans}
    else:
        c_start, c_end = float(diff["start_sec"]), float(diff["end_sec"])
        state.conflict_window = (c_start, c_end)
        state.conflict_reason = str(diff["reason"])
        rec_tool = str(diff["tool"])
        calib_mode = str(diff["calib_mode"])
        yield tool_ev(
            "stage2b",
            "output",
            stdout=(
                f"检测到两阶段结论冲突：{state.conflict_reason}\n"
                f"定位冲突区间：{fine_clock(c_start)}–{fine_clock(c_end)}，强制触发定点复核（{rec_tool}）"
            ),
            data={"agree": False, "conflict_window": [c_start, c_end], "tool": rec_tool, "reason": state.conflict_reason},
            exit_code=0,
        )
        yield tool_ev("stage2b", "completed", result_count=1)

        # Mandatory targeted tie-breaker on [c_start, c_end] (allow_unwatched=True, unlocked fresh budget)
        yield {"type": "progress.update", "step": f"定点复核冲突区间 {clock(c_start)}–{clock(c_end)}", "percent": 92}
        tie_state = VideoAgentState(video_id=job.id, video_duration=vid_dur, cursor_sec=vid_dur, watched_until_sec=vid_dur)
        tie_tools = ActiveVideoTools(base_tools, tie_state, allow_unwatched=True)

        tie_texts: list[str] = []
        tie_images: list[tuple[str, Path]] = []

        if rec_tool == "run_perception_calibration":
            tool_calls += 1
            steps += 1
            tcid = f"tool{tool_calls}"
            t_params = {"start_sec": c_start, "end_sec": c_end, "mode": calib_mode, "reason": "Stage 2B 冲突强制校准"}
            yield tool_ev(tcid, "started", tool_name=ALL_TRACE_NAMES["run_perception_calibration"])
            yield tool_ev(tcid, "input", input={"kind": "params", "params": t_params})
            cal_res = await tie_tools.run_perception_calibration(start_sec=c_start, end_sec=c_end, mode=calib_mode)
            yield tool_ev(tcid, "output", stdout=cal_res.text, data=cal_res.data, exit_code=1 if cal_res.error else 0)
            yield tool_ev(tcid, "completed", result_count=cal_res.count)
            tie_texts.append(cal_res.text)
            tie_images.extend(cal_res.images)

        if rec_tool == "crop_and_zoom":
            mid_t = round((c_start + c_end) / 2.0, 2)
            tool_calls += 1
            steps += 1
            tcid = f"tool{tool_calls}"
            t_params = {"timestamp": mid_t, "bbox": diff["bbox"], "reason": "Stage 2B 冲突局部放大"}
            yield tool_ev(tcid, "started", tool_name=ALL_TRACE_NAMES["crop_and_zoom"])
            yield tool_ev(tcid, "input", input={"kind": "params", "params": t_params})
            z_res = await tie_tools.crop_and_zoom(timestamp=mid_t, bbox=diff["bbox"])
            yield tool_ev(tcid, "output", stdout=z_res.text, data=z_res.data, exit_code=1 if z_res.error else 0)
            yield tool_ev(tcid, "completed", result_count=z_res.count)
            tie_texts.append(z_res.text)
            tie_images.extend(z_res.images)
        else:
            # Always grab high-fps slow-motion frames for visual verification alongside motion/action disputes
            tool_calls += 1
            steps += 1
            tcid = f"tool{tool_calls}"
            t_params = {"start_sec": c_start, "end_sec": c_end, "fps": 10.0, "reason": "Stage 2B 冲突高帧率复核"}
            yield tool_ev(tcid, "started", tool_name=ALL_TRACE_NAMES["rewind_and_slowmo"])
            yield tool_ev(tcid, "input", input={"kind": "params", "params": t_params})
            sl_res = await tie_tools.rewind_and_slowmo(start_sec=c_start, end_sec=c_end, fps=10.0)
            yield tool_ev(tcid, "output", stdout=sl_res.text, data=sl_res.data, exit_code=1 if sl_res.error else 0)
            yield tool_ev(tcid, "completed", result_count=sl_res.count)
            tie_texts.append(sl_res.text)
            tie_images.extend(sl_res.images[:12])

        # Stream final adjudicated answer grounded in fresh tie-breaker evidence
        arb_content: list[dict] = [
            {"type": "text", "text": (
                f"视频标题：{job.video.title}（时长 {clock(vid_dur)}）\n"
                f"用户问题：{question}\n\n"
                f"【候选结论一（顺序观看初稿）】：\n{state.stage1_draft_answer[:1400]}\n\n"
                f"【候选结论二（独立证据池盲审稿）】：\n{state.stage2_blind_answer[:1400]}\n\n"
                f"【冲突焦点】：{state.conflict_reason}（区间 {fine_clock(c_start)}–{fine_clock(c_end)}）\n\n"
                f"【最新定点复核结果】：\n" + "\n\n".join(tie_texts)
            )},
        ]
        if tie_images:
            arb_content.extend(image_message(tie_images)["content"])
        if attachments:
            arb_content.extend(attachments)
        arb_content.append({"type": "text", "text": "请根据上述定点复核的直接画面与量化读数给出最终裁决回答："})

        arb_messages = [
            {"role": "system", "content": ARBITRATOR_SYSTEM_PROMPT},
            {"role": "user", "content": arb_content},
        ]
        yield {"type": "progress.update", "step": "基于定点复核证据生成终局裁决", "percent": 96}
        arb_usage = Usage()
        arb_chunks: list[str] = []
        try:
            with exact():
                async for delta in client.stream(arb_messages, arb_usage, max_tokens=output_limit, tools=None):
                    arb_chunks.append(delta)
                    yield {"type": "assistant.message.delta", "delta": delta}
        except LLMError:
            # Fallback to Stage 2A blind answer if arbitrator stream fails before producing text
            add_usage(arb_usage.prompt_tokens, arb_usage.completion_tokens, arb_usage.cached_tokens)
            if not arb_chunks:
                fallback_ans = state.stage2_blind_answer or state.stage1_draft_answer
                arb_chunks.append(fallback_ans)
                yield {"type": "assistant.message.delta", "delta": fallback_ans}
        else:
            add_usage(arb_usage.prompt_tokens, arb_usage.completion_tokens, arb_usage.cached_tokens)
        state.final_answer = "".join(arb_chunks)

    totals = total_usage()
    shown_p = totals["prompt"] if totals["prompt"] is not None else prompt_tokens
    shown_c = totals["completion"] if totals["completion"] is not None else completion_tokens
    if state.stages_agreed:
        verdict_tag = "双阶段一致"
    elif state.conflict_window:
        verdict_tag = f"冲突复核裁决（{fine_clock(state.conflict_window[0])}–{fine_clock(state.conflict_window[1])}）"
    else:
        verdict_tag = "冲突复核裁决"
    yield {
        "type": "run.completed",
        "steps": steps,
        "elapsed_ms": round((time.perf_counter() - started) * 1000),
        "model": model,
        "usage": totals,
        "tool_calls": tool_calls,
        "agent_state": state.as_summary_dict(),
        "summary": (
            f"顺序观看 {len(state.memory_chain)} 段 · 证据池 {len(state.evidence_pool)} 条 · {verdict_tag}"
            f" · 工具 {tool_calls} 次 · {model} · 输入 {shown_p} · 输出 {shown_c} tokens"
        ),
    }
