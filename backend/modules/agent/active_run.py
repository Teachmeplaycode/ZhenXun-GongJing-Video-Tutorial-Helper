"""Sequential Incremental Memory + Interactive Player/Perception Tools + Two-Stage Full Review.

Implements two progressive modes selectable via `AGENT_MODE` (env or Settings panel):
  - `sequential`: Online ReAct Pass (playhead advances from 00:00 via `step_forward` / `fast_forward`,
                  pauses via `pause_at`, rewinds via `rewind_and_slowmo`, zooms via `crop_and_zoom`,
                  calibrates via `run_perception_calibration`, streams step-by-step CoT live,
                  and maintains rolling `global_impression` + monotonic `memory_chain`) → Stage 1 answer.
  - `two_stage`:  Online ReAct Pass → Stage 1 Impression Draft (`stage1_draft_answer`) →
                  Stage 2A Holistic Full-Video Review (`stage2_blind_answer`, combining chronological
                  full-video keyframes + complete speech/OCR timeline + high-res calibrated `evidence_pool`,
                  strictly isolated from Stage 1's draft & impression) →
                  Stage 2B Cross-Check & Mandatory Targeted Conflict Adjudication.
"""
from __future__ import annotations

import json
import os
import re
import time
from collections.abc import AsyncIterator
from pathlib import Path

from modules.frames import FrameJob, cuts
from modules.frames import images as picture_sets
from modules.llm import ChatClient, LLMError, OllamaClient, Usage, assistant_message, exact, tool_message
from modules.settings import settings

from .active_tools import ACTIVE_TRACE_NAMES, ActiveVideoTools, default_step_duration
from .state import VideoAgentState, clock, fine_clock, sanitize_objective_text
from .tools import TRACE_NAMES, AgentTools

ALL_TRACE_NAMES = {**TRACE_NAMES, **ACTIVE_TRACE_NAMES}

ANSWER_CHOICE_RE = re.compile(r"答案\s*[:：]\s*\**\s*([A-F])(?![a-zA-Z0-9])", re.IGNORECASE)
ANSWER_LINE_STRIP_RE = re.compile(r"(?:^|\n)\s*答案\s*[:：]\s*\**\s*[A-F]\**\s*(?=\n|$)", re.IGNORECASE)
JSON_BLOCK_RE = re.compile(r"\{[\s\S]*\}")
THINK_TAG_RE = re.compile(r"^\s*(?:<think>([\s\S]*?)</think>|【思考过程】([\s\S]*?)【初版结论】)\s*", re.IGNORECASE)

DEFAULT_STAGE2_GLOBAL_FRAMES = 12
STAGE2_MAX_TRANSCRIPT_CHARS = 12000
STAGE2_MAX_SCREEN_CHARS = 8000

ONLINE_SYSTEM_PROMPT = """你是帧寻的主动视频感知智能体。你正在通过交互式视频播放器**从 00:00 开始按时间轴逐步观看视频**，像真人学教程、看动作片一样可以随时推进、暂停定格、快进跳过、回溯慢放、局部放大或调用感知校准仪器。

核心工作纪律：
1. **边看边思考，逐步构建记忆与全局“印象”（Summary-as-State）**：
   - 在每一轮调用工具前，先用一两句简短文字写出你对刚看到画面的阶段性观察思考（这部分思维链会实时展示给用户，不要在中间过程写“答案：X”）；
   - 每次调用 `step_forward` 或 `fast_forward` 推进时，把刚刚看完片段的客观事实填入 `observation`，并更新串联全片的滚动全局印象 `impression`。
2. **像人一样灵活操控播放器与感知校准工具**：
   - `step_forward`：正常按时间顺序向后看下一段；
   - `pause_at`：看到关键界面、公式或定格瞬间时**按下暂停**，拉取单帧 1080p/4K 高清全图与当刻文字坐标；
   - `fast_forward`：遇到明显与问题无关的长片头寒暄或纯等待画面时**快进跳过**（系统会返回跳过区间的语音/切镜速览，若发现关键点可随时回溯）；
   - `rewind_and_slowmo`：遇到模糊、一闪而过或先后顺序难辨的动作时，**倒回并提高帧率慢放**；
   - `crop_and_zoom`：对看不太清的按钮小字、参数、手部接触区域做**局部高清裁剪放大**；
   - `run_perception_calibration`：遇到**重复动作计数、镜头推拉摇移方向、主要运动区域或密集屏幕小字**时，必须优先调用感知校准仪器读取量化峰值与校准可靠度，不要只凭肉眼硬数静态帧；
   - `save_evidence`：一旦确认了与问题直接相关的关键证据，立即存入 `evidence_pool`，供看完后的全局复习阶段对照。
3. **证据引用与输出规范**：
   - 看完整个视频后给出结构清晰的简体中文回答，不要使用 emoji；
   - 每个关键结论后必须标明依据：`[画面 mm:ss]`、`[画面 mm:ss-mm:ss]`、`[原声 mm:ss]`、`[画面文字 mm:ss]`、`[知识]` 或 `[推断]`；
   - 若题目要求在末尾给出单选格式（如“答案：X”），仅在最终正式结论的最后一行严格写出。"""

STAGE1_WRAPUP_PROMPT = """你已经完成了视频的第一遍逐步观看，并积累了完整的分段记忆链与全局“印象”。
请不要再调用任何工具，基于你逐步观看形成的印象给出第一遍初版总结：
1. 先写 `【思考过程】` 串联关键时间点的因果推导链；
2. 再写 `【初版结论】` 给出完整正式回答（保留 `[画面 mm:ss]` / `[原声 mm:ss]` 等引用标记；若原问题要求末尾单独一行写 `答案：X`，必须在最后一行严格写出）。"""

BLIND_FULL_REVIEW_SYSTEM_PROMPT = """你是帧寻的第二遍全局完整复习审阅员（Stage 2A Holistic Reviewer）。
在第一遍逐步取证过程中，系统已经收集齐了关键细节的局部高清放大图、慢放帧与感知校准仪器读数。现在请你**把整段视频从头到尾完整复习通览一遍**：
你手头同时拥有：
1. **整段视频按时间顺序均匀抽取的全局关键帧序列**（保证全片无死角通览，防止第一遍局部观看漏掉某处画面）；
2. **完整的全片语音转写、画面文字时间轴与镜头切分点**；
3. **第一遍采集的客观分段观察记录（`memory_chain`）与高精度证据池（`evidence_pool`：含慢放/定格/放大图及感知校准仪器的量化统计读数）**。

注意：为防止先入为主的锚定偏差，你不会看到第一遍的主观初版结论。请你结合全局画面通览与证据池的精细校准数据，**独立做出完整的全局复习总结**：
- 动作先后顺序严格对齐全局时间戳序列；重复次数、镜头运动方向优先采信感知校准仪器的量化换算并与画面核对；
- 每个关键结论后标注 `[画面 mm:ss]`、`[原声 mm:ss]`、`[画面文字 mm:ss]` 或 `[推断]`，不使用 emoji；
- 先写 `【思考过程】` 按时间线完整复盘全片证据，再写 `【初版结论】` 给出正式回答（若问题要求最后一行写 `答案：X`，必须在最后单独一行严格写出 `答案：X`）。"""

CONFLICT_LOCATOR_PROMPT = """你是两阶段视频推理的差异对照器（Stage 2B Diff Detector）。
下面给出了针对同一视频问题的两次兜底总结：
- **Stage 1（第一遍逐步观看积累的“印象”初稿）**
- **Stage 2A（第二遍结合全局关键帧 + 完整时间轴 + 证据池的独立“完整复习”总结）**

请对照两份回答在**核心事实结论（如选项字母、动作先后顺序、重复次数、目标位置或关键操作步骤）**上是否一致，并只输出一个合法 JSON 对象：
```json
{
  "agree": true 或 false,
  "start_sec": 冲突所在的起始秒数（数字，一致时填 0）,
  "end_sec": 冲突所在的结束秒数（数字，一致时填 0，跨度建议 1.5 到 6.0 秒）,
  "tool": "rewind_and_slowmo" 或 "pause_at" 或 "run_perception_calibration" 或 "crop_and_zoom",
  "calib_mode": "auto" 或 "motion_count" 或 "camera_motion" 或 "screen_ocr",
  "bbox": [0.2, 0.2, 0.8, 0.8],
  "reason": "一句话说明双方核心分歧点及为何需要复核该时段"
}
```
工具选择原则：
- 次数/频率分歧 → `"tool": "run_perception_calibration", "calib_mode": "motion_count"`
- 运镜/推拉平移分歧 → `"tool": "run_perception_calibration", "calib_mode": "camera_motion"`
- 整屏文字/界面状态分歧 → `"tool": "pause_at"`
- 局部微小文字/图标分歧 → `"tool": "crop_and_zoom"`
- 动作先后顺序/手部细节分歧 → `"tool": "rewind_and_slowmo"`"""

ARBITRATOR_SYSTEM_PROMPT = """你是帧寻的终局裁决器（Stage 2B Final Arbitrator）。
此前第一遍逐步观看的“印象总结”与第二遍完整证据通览的“复习总结”在局部细节上存在差异，系统已对分歧时间段强制执行了一次高精度定点复看/感知仪器复核。

请以**本次最新定点复核的直接画面与校准仪器读数为最高准则**，综合两次兜底分析给出面向用户的最终总结回答（正文自然流畅，不暴露内部阶段代号）：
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


def stream_cot_enabled() -> bool:
    """Whether Online step-by-step CoT & watching notes stream live into the chat response."""
    raw = (settings().get("ACTIVE_STREAM_COT") or os.environ.get("ACTIVE_STREAM_COT") or "on").strip().lower()
    return raw not in ("off", "0", "false", "no")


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


def stage2_global_frame_limit() -> int:
    try:
        return max(4, min(20, int(settings().get("STAGE2_GLOBAL_FRAMES") or os.environ.get("STAGE2_GLOBAL_FRAMES") or str(DEFAULT_STAGE2_GLOBAL_FRAMES))))
    except ValueError:
        return DEFAULT_STAGE2_GLOBAL_FRAMES


def extract_choice(text: str) -> str | None:
    found = ANSWER_CHOICE_RE.findall(text or "")
    return found[-1].upper() if found else None


def sanitize_live_cot(text: str, tool_markup_re: re.Pattern) -> str:
    """Clean interim step-by-step CoT before streaming so tool markup or premature '答案：X' never leaks."""
    if not text:
        return ""
    if tool_markup_re.search(text):
        text = tool_markup_re.split(text)[0]
    cleaned = ANSWER_LINE_STRIP_RE.sub("", text)
    cleaned = ANSWER_CHOICE_RE.sub("", cleaned).strip()
    return cleaned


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


def _build_blind_full_review_messages(
    job: FrameJob,
    state: VideoAgentState,
    question: str,
    *,
    attachments: list[dict],
) -> tuple[list[dict], int, int]:
    """Construct Stage 2A Holistic Review messages:
    1) Chronological full-video keyframes (`global_pairs`) so the reviewer re-watches the entire video;
    2) Complete timed speech transcript, on-screen captions, and shot cuts;
    3) Objective `memory_chain` + high-res calibrated `evidence_pool` (`detail_pairs`);
    4) Strictly ZERO `stage1_draft_answer`, `stage1_reasoning`, or `global_impression` (anti-anchoring).
    """
    from .run import clock as fmt_clock, frame_no, image_message, pick_screentext, pick_transcript, speech_warning, spread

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

    cut_rec = cuts.load(job.root) or {}
    if cut_rec.get("status") == "done" and cut_rec.get("cuts"):
        cut_stamps = "、".join(fine_clock(float(c)) for c in (cut_rec["cuts"] or [])[:30])
        meta.append(f"全片镜头切换时刻（共 {len(cut_rec['cuts'])} 处）：{cut_stamps}")

    # Full-video timed speech & on-screen text for holistic second-pass review
    speech_lines, speech_note = pick_transcript(job, None, summary=False)
    speech_text = "\n".join(speech_lines)[:STAGE2_MAX_TRANSCRIPT_CHARS]
    screen_lines, screen_note = pick_screentext(job, None, summary=False)
    screen_text = "\n".join(screen_lines)[:STAGE2_MAX_SCREEN_CHARS]

    # 1. Chronological full-video keyframes (even spread from 00:00 to end)
    ok_slots = [s for s in job.in_time_order() if s.status == "ok" and job.frame_path(s.index).is_file()]
    global_slots = spread(ok_slots, stage2_global_frame_limit())
    global_pairs: list[tuple[str, Path]] = []
    seen_paths: set[Path] = set()
    for s in global_slots:
        p = job.frame_path(s.index)
        seen_paths.add(p)
        global_pairs.append((f"全局复习帧 {frame_no(s.index)} · {fmt_clock(s.time)}", p))

    # 2. Pruned high-value evidence_pool (slow-mo frames, crops, paused HD frames, calibrated heatmaps/trails)
    pruned = state.pruned_evidence(max_items=6, max_images=8)
    timeline_fact_sheet = state.format_blind_timeline(pruned)

    detail_pairs: list[tuple[str, Path]] = []
    for ev in pruned:
        for lbl, p in ev.images:
            if p.is_file() and p not in seen_paths:
                seen_paths.add(p)
                detail_pairs.append((f"证据池细节 [{ev.evidence_id}] {lbl}", p))

    content: list[dict] = [{"type": "text", "text": "\n".join(meta)}]
    if speech_text:
        content.append({"type": "text", "text": f"全片完整语音转写（{speech_note}）：\n{speech_text}"})
    if screen_text:
        content.append({"type": "text", "text": f"全片画面文字时间轴（{screen_note}）：\n{screen_text}"})
    content.append({"type": "text", "text": timeline_fact_sheet})

    if global_pairs:
        content.append({"type": "text", "text": f"三、整段视频按时间顺序排列的 {len(global_pairs)} 张全局通览关键帧（从头到尾完整复习）："})
        content.extend(image_message(global_pairs)["content"])
    if detail_pairs:
        content.append({"type": "text", "text": f"四、第一遍针对重点时段采集的 {len(detail_pairs)} 张精细取证画面（慢放/定格/局部放大/运动热力图）："})
        content.extend(image_message(detail_pairs)["content"])
    if attachments:
        content.extend(attachments)
    content.append({"type": "text", "text": f"请完整通览以上全片画面、时间轴与量化校准证据，独立给出复习总结并回答问题：\n{question}"})

    return [
        {"role": "system", "content": BLIND_FULL_REVIEW_SYSTEM_PROMPT},
        {"role": "user", "content": content},
    ], len(global_pairs), len(detail_pairs)


async def _detect_conflict(
    client: ChatClient | OllamaClient,
    question: str,
    state: VideoAgentState,
) -> dict:
    """Compare Stage 1 impression draft vs Stage 2A holistic review and locate conflict window if they diverge."""
    choice1 = extract_choice(state.stage1_draft_answer)
    choice2 = extract_choice(state.stage2_blind_answer)

    if choice1 and choice2 and choice1 == choice2:
        return {
            "agree": True,
            "choice_match": choice1,
            "start_sec": 0.0,
            "end_sec": 0.0,
            "tool": "rewind_and_slowmo",
            "calib_mode": "auto",
            "bbox": [0.2, 0.2, 0.8, 0.8],
            "reason": f"逐步观看印象与全片完整复习结论一致（均选择 {choice1}）",
        }

    prompt = (
        f"视频总时长：{state.video_duration:.2f} 秒\n"
        f"用户问题：{question}\n\n"
        f"--- Stage 1（第一遍逐步观看“印象”初稿）---\n"
        f"思考摘要：{state.stage1_reasoning[:600]}\n"
        f"结论：{state.stage1_draft_answer[:1500]}\n\n"
        f"--- Stage 2A（第二遍全片关键帧+证据池“完整复习”总结）---\n"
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
    if tool_name not in ("rewind_and_slowmo", "pause_at", "run_perception_calibration", "crop_and_zoom"):
        tool_name = "rewind_and_slowmo"
    calib_mode = str(parsed.get("calib_mode") or "auto")
    if calib_mode not in ("auto", "motion_count", "camera_motion", "screen_ocr"):
        calib_mode = "auto"

    reason = str(parsed.get("reason") or (f"选项冲突（Stage 1={choice1} vs Stage 2A={choice2}）" if forced_disagree else "两次兜底结论存在细节分歧"))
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


def _format_live_step_cot(prev_window: tuple[float, float] | None, round_prose: str,
                          committed_obs: str, impression: str) -> str:
    """Format a scannable live CoT note streamed into chat as the agent watches step-by-step."""
    span_tag = f"{clock(prev_window[0])}–{clock(prev_window[1])} " if prev_window else ""
    body = round_prose.strip()
    if not body and committed_obs:
        body = sanitize_objective_text(committed_obs, limit=180)
    if not body and not impression:
        return ""
    parts = []
    if body:
        parts.append(f"> **[{span_tag}边看边记]** {body}")
    if impression:
        parts.append(f"> **当前印象**：{impression}")
    return "\n".join(parts) + "\n\n"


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
    """Execute Online Sequential ReAct Perception (+ Offline Holistic Full-Video Review when `mode == 'two_stage'`)."""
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
    live_cot = stream_cot_enabled()
    streamed_any_cot = False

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

    # Build compact Online Pass opening context (chapters outline if ready, so fast_forward knows structure)
    from modules.chapters import load as load_chapters
    ch_rec = load_chapters(job.root) or {}
    ch_outline = ""
    if ch_rec.get("status") == "done" and ch_rec.get("chapters"):
        ch_outline = "章节概览（可供 fast_forward 参考）：" + "；".join(
            f"[{clock(c['start'])}–{clock(c['end'])}] {c['title']}" for c in ch_rec["chapters"][:12]
        )

    meta_lines = [
        f"视频标题：{job.video.title}",
        f"视频总时长：{clock(vid_dur)}（{vid_dur:.1f} 秒）",
        f"推荐常规推进步长：约 {default_step_duration(vid_dur):.1f} 秒",
    ]
    if job.video.description:
        meta_lines.append(f"视频简介：{job.video.description[:600]}")
    if ch_outline:
        meta_lines.append(ch_outline)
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

    # Kickoff Step 0: auto-advance the opening window [0.0, init_span]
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

    # ==================== Phase 1: Online Sequential ReAct Loop ====================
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

        # When the video is NOT yet finished, any text emitted this round is guaranteed to be interim
        # step-by-step CoT (never the final unverified draft), so we can stream safe chunks live!
        can_live_stream_tokens = live_cot and not state.finished_watching
        streamed_this_round = False
        live_prefix_emitted = False

        usage = Usage()
        round_chunks: list[str] = []
        pending_buf = ""
        prev_window_snapshot = state.last_step_window
        try:
            async for delta in client.stream(online_messages, usage, max_tokens=output_limit, tools=tool_defs):
                round_chunks.append(delta)
                if can_live_stream_tokens:
                    pending_buf += delta
                    if TOOL_MARKUP.search(pending_buf):
                        can_live_stream_tokens = False
                        continue
                    # Flush line-by-line or every ~36 chars after sanitizing premature option labels
                    if "\n" in pending_buf or len(pending_buf) >= 36:
                        safe_piece = sanitize_live_cot(pending_buf, TOOL_MARKUP)
                        pending_buf = ""
                        if safe_piece:
                            if not live_prefix_emitted:
                                span_lbl = f"{clock(prev_window_snapshot[0])}–{clock(prev_window_snapshot[1])} " if prev_window_snapshot else ""
                                yield {"type": "assistant.message.delta", "delta": f"> **[{span_lbl}边看边想]** "}
                                live_prefix_emitted = True
                            yield {"type": "assistant.message.delta", "delta": safe_piece.replace("\n", " ")}
                            streamed_this_round = True
                            streamed_any_cot = True
            if can_live_stream_tokens and pending_buf.strip():
                safe_tail = sanitize_live_cot(pending_buf, TOOL_MARKUP)
                if safe_tail:
                    if not live_prefix_emitted:
                        span_lbl = f"{clock(prev_window_snapshot[0])}–{clock(prev_window_snapshot[1])} " if prev_window_snapshot else ""
                        yield {"type": "assistant.message.delta", "delta": f"> **[{span_lbl}边看边想]** "}
                        live_prefix_emitted = True
                    yield {"type": "assistant.message.delta", "delta": safe_tail.replace("\n", " ")}
                    streamed_this_round = True
                    streamed_any_cot = True
            if live_prefix_emitted:
                yield {"type": "assistant.message.delta", "delta": "\n\n"}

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

            if state.last_step_window is not None and not any(
                abs(n.end_sec - state.last_step_window[1]) < 0.05 for n in state.memory_chain
            ):
                prev_a, prev_b = state.last_step_window
                state.append_memory(prev_a, prev_b, round_text[:220] or "完成结尾段观看", confidence=0.8)
            stage1_raw_text = round_text
            break

        # If state.finished_watching was already True on this round yet the model STILL chose to call an
        # inspection tool (e.g., pausing or replaying the ending), flush any buffered CoT prose safely now!
        if live_cot and not streamed_this_round and round_text.strip():
            safe_prose = sanitize_live_cot(round_text, TOOL_MARKUP)
            if safe_prose:
                note = _format_live_step_cot(prev_window_snapshot, safe_prose, "", "")
                if note:
                    yield {"type": "assistant.message.delta", "delta": note}
                    streamed_this_round = True
                    streamed_any_cot = True

        online_messages.append(assistant_message(round_text, asked, usage.reasoning))
        batch_images: list[tuple[str, Path]] = []
        batch_labels: list[str] = []
        committed_obs_this_turn = ""
        impression_updated_this_turn = ""

        for call in asked:
            tool_calls += 1
            steps += 1
            tid = f"tool{tool_calls}"
            t_args = dict(call.arguments or {})
            if call.name == "step_forward":
                t_args.setdefault("start_sec", round(state.cursor_sec, 2))
                est_end = min(vid_dur, state.cursor_sec + float(t_args.get("duration") or default_step_duration(vid_dur)))
                t_args.setdefault("end_sec", round(est_end, 2))
            elif call.name == "fast_forward":
                t_args.setdefault("start_sec", round(state.cursor_sec, 2))
            yield tool_ev(tid, "started", tool_name=ALL_TRACE_NAMES.get(call.name, call.name))
            yield tool_ev(tid, "input", input={"kind": "params", "params": t_args})
            res = await active_tools.run(call.name, call.arguments or {})
            yield tool_ev(tid, "output", stdout=res.text, data=res.data, exit_code=1 if res.error else 0)
            yield tool_ev(tid, "completed", result_count=res.count)
            online_messages.append(tool_message(call, res.text))
            if res.images:
                batch_images.extend(res.images)
                batch_labels.append(res.summary)
            if call.name in ("step_forward", "fast_forward"):
                committed_obs_this_turn = str((res.data or {}).get("committed_observation") or "")
                if t_args.get("impression"):
                    impression_updated_this_turn = state.global_impression

        # If the model jumped straight to tool_calls without prose content, still stream its structured
        # step observation & evolving impression so the user always sees step-by-step thinking live!
        if live_cot and not streamed_this_round and (committed_obs_this_turn or impression_updated_this_turn):
            fallback_cot = _format_live_step_cot(prev_window_snapshot, "", committed_obs_this_turn, impression_updated_this_turn)
            if fallback_cot:
                yield {"type": "assistant.message.delta", "delta": fallback_cot}
                streamed_any_cot = True
        elif live_cot and streamed_this_round and impression_updated_this_turn:
            yield {"type": "assistant.message.delta", "delta": f"> **当前印象**：{impression_updated_this_turn}\n\n"}

        if batch_images:
            online_messages.append(image_message(batch_images))
            transient_visual_turns.append((len(online_messages) - 1, " | ".join(batch_labels)))

        # Stagnation circuit breaker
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

    # ==================== Stage 1: Impression Draft Conclusion ====================
    evict_transient_frames(online_messages, transient_visual_turns, keep_recent=1)

    if mode == "sequential":
        yield {"type": "progress.update", "step": "基于完整印象生成结论", "percent": 85}
        header = "## 最终结论\n\n" if streamed_any_cot else ""
        if stage1_raw_text and not TOOL_MARKUP.search(stage1_raw_text):
            cot, clean_ans = split_cot_and_answer(stage1_raw_text)
            state.stage1_reasoning, state.stage1_draft_answer = cot, clean_ans
            state.final_answer = clean_ans
            if live_cot and cot:
                safe_cot = sanitize_live_cot(cot, TOOL_MARKUP)
                if safe_cot:
                    yield {"type": "assistant.message.delta", "delta": f"> **[收尾推导]** {safe_cot}\n\n"}
                    header = "## 最终结论\n\n"
            yield {"type": "assistant.message.delta", "delta": header + clean_ans}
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
            if live_cot and cot:
                safe_cot = sanitize_live_cot(cot, TOOL_MARKUP)
                if safe_cot:
                    yield {"type": "assistant.message.delta", "delta": f"> **[收尾推导]** {safe_cot}\n\n"}
                    header = "## 最终结论\n\n"
            yield {"type": "assistant.message.delta", "delta": header + clean_ans}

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

    # In `two_stage` mode: finalize Stage 1 impression draft & emit trace card
    yield {"type": "progress.update", "step": "汇总第一遍逐步观看印象（Stage 1）", "percent": 70}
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
    if live_cot and s1_cot:
        safe_s1_cot = sanitize_live_cot(s1_cot, TOOL_MARKUP)
        if safe_s1_cot:
            yield {"type": "assistant.message.delta", "delta": f"> **[第一遍印象串联]** {safe_s1_cot}\n\n"}
            streamed_any_cot = True

    yield tool_ev(
        "stage1",
        "output",
        stdout=(f"【思考链】{s1_cot[:400]}\n" if s1_cot else "") + f"【初版印象结论】\n{s1_ans[:800]}",
        data={"choice": extract_choice(s1_ans), "impression": state.global_impression},
        exit_code=0,
    )
    yield tool_ev("stage1", "completed", result_count=1)

    # ==================== Stage 2A: Holistic Full-Video Blind Review ====================
    yield {"type": "progress.update", "step": "结合全片顺序关键帧与证据池完整复习（Stage 2A）", "percent": 80}
    steps += 1
    blind_messages, global_img_n, detail_img_n = _build_blind_full_review_messages(
        job, state, question, attachments=attachments
    )
    yield tool_ev("stage2a", "started", tool_name="review.stage2a_blind")
    yield tool_ev("stage2a", "input", input={"kind": "params", "params": {
        "isolated": True,
        "global_frames": global_img_n,
        "evidence_images": detail_img_n,
        "memory_nodes": len(state.memory_chain),
    }})
    try:
        stage2_raw, s2_u = await _complete_once(client, blind_messages, max_tokens=output_limit, force_exact=True)
        add_usage(s2_u.prompt_tokens, s2_u.completion_tokens, s2_u.cached_tokens)
    except LLMError as err:
        yield tool_ev("stage2a", "output", stderr=err.message, exit_code=1)
        yield tool_ev("stage2a", "completed", result_count=0)
        state.final_answer = state.stage1_draft_answer
        header = "## 最终结论\n\n" if streamed_any_cot else ""
        yield {"type": "assistant.message.delta", "delta": header + state.final_answer}
        yield {
            "type": "run.completed",
            "steps": steps,
            "elapsed_ms": round((time.perf_counter() - started) * 1000),
            "model": model,
            "usage": total_usage(),
            "tool_calls": tool_calls,
            "agent_state": state.as_summary_dict(),
            "summary": f"顺序观看（全片复习降级兜底） · 调用工具 {tool_calls} 次 · {model}",
        }
        return

    s2_cot, s2_ans = split_cot_and_answer(stage2_raw)
    state.stage2_blind_reasoning = s2_cot
    state.stage2_blind_answer = s2_ans
    yield tool_ev(
        "stage2a",
        "output",
        stdout=(f"【全片复习思考链】{s2_cot[:400]}\n" if s2_cot else "") + f"【完整复习结论】\n{s2_ans[:800]}",
        data={"choice": extract_choice(s2_ans), "global_frames": global_img_n, "evidence_images": detail_img_n},
        exit_code=0,
    )
    yield tool_ev("stage2a", "completed", result_count=1)

    # ==================== Stage 2B: Cross-Check & Conflict Adjudication ====================
    yield {"type": "progress.update", "step": "对照逐步印象与全片复习结论（Stage 2B）", "percent": 88}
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
        yield tool_ev("stage2b", "output", stdout=f"两次兜底对照一致：{diff['reason']}", data={"agree": True}, exit_code=0)
        yield tool_ev("stage2b", "completed", result_count=1)
        c1, c2 = extract_choice(state.stage1_draft_answer), extract_choice(state.stage2_blind_answer)
        chosen_ans = state.stage2_blind_answer if (state.stage2_blind_answer and (c2 or not c1)) else state.stage1_draft_answer
        state.final_answer = chosen_ans
        if live_cot:
            yield {"type": "assistant.message.delta", "delta": "> **[复盘对照]** 第一遍逐步观看印象与第二遍全片完整复习结论一致。\n\n"}
            streamed_any_cot = True
        header = "## 最终结论\n\n" if streamed_any_cot else ""
        yield {"type": "progress.update", "step": "输出最终核验结论", "percent": 95}
        yield {"type": "assistant.message.delta", "delta": header + chosen_ans}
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
                f"检测到两次总结存在分歧：{state.conflict_reason}\n"
                f"定位冲突区间：{fine_clock(c_start)}–{fine_clock(c_end)}，强制触发定点复核（{rec_tool}）"
            ),
            data={"agree": False, "conflict_window": [c_start, c_end], "tool": rec_tool, "reason": state.conflict_reason},
            exit_code=0,
        )
        yield tool_ev("stage2b", "completed", result_count=1)

        if live_cot:
            yield {
                "type": "assistant.message.delta",
                "delta": f"> **[复盘对照]** 逐步印象与全片复习在 `{clock(c_start)}–{clock(c_end)}` 存在细节分歧，正在对该区间做定点复核……\n\n",
            }
            streamed_any_cot = True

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

        if rec_tool == "pause_at":
            mid_t = round((c_start + c_end) / 2.0, 2)
            tool_calls += 1
            steps += 1
            tcid = f"tool{tool_calls}"
            t_params = {"timestamp": mid_t, "run_ocr": True, "reason": "Stage 2B 冲突定格高清复核"}
            yield tool_ev(tcid, "started", tool_name=ALL_TRACE_NAMES["pause_at"])
            yield tool_ev(tcid, "input", input={"kind": "params", "params": t_params})
            p_res = await tie_tools.pause_at(timestamp=mid_t, run_ocr=True)
            yield tool_ev(tcid, "output", stdout=p_res.text, data=p_res.data, exit_code=1 if p_res.error else 0)
            yield tool_ev(tcid, "completed", result_count=p_res.count)
            tie_texts.append(p_res.text)
            tie_images.extend(p_res.images)
        elif rec_tool == "crop_and_zoom":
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

        arb_content: list[dict] = [
            {"type": "text", "text": (
                f"视频标题：{job.video.title}（时长 {clock(vid_dur)}）\n"
                f"用户问题：{question}\n\n"
                f"【第一遍逐步观看印象总结】：\n{state.stage1_draft_answer[:1400]}\n\n"
                f"【第二遍全片关键帧+证据池完整复习总结】：\n{state.stage2_blind_answer[:1400]}\n\n"
                f"【分歧焦点】：{state.conflict_reason}（区间 {fine_clock(c_start)}–{fine_clock(c_end)}）\n\n"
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
        if streamed_any_cot:
            yield {"type": "assistant.message.delta", "delta": "## 最终结论\n\n"}
        arb_usage = Usage()
        arb_chunks: list[str] = []
        try:
            with exact():
                async for delta in client.stream(arb_messages, arb_usage, max_tokens=output_limit, tools=None):
                    arb_chunks.append(delta)
                    yield {"type": "assistant.message.delta", "delta": delta}
        except LLMError:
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
        verdict_tag = "两次总结一致"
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
            f"逐步观看 {len(state.memory_chain)} 段 · 全片复习+证据池 {len(state.evidence_pool)} 条 · {verdict_tag}"
            f" · 工具 {tool_calls} 次 · {model} · 输入 {shown_p} · 输出 {shown_c} tokens"
        ),
    }
