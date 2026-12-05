"""Read an in-progress video's evidence in the same streamed turn as its answer."""
from __future__ import annotations

import asyncio
import math
import re
from contextlib import aclosing
from dataclasses import dataclass, field

from modules.frames import FrameJob
from modules.llm import LLMError, ToolCall, Usage, assistant_message, tool_message

from .model_steps import stream_with_model_steps
from .response_plan import SummaryText
from .tools import DEFINITIONS, TRACE_NAMES, ToolResult, parse_time

STALL_TIMEOUT = 300.0
MAX_OBSERVATIONS = 4
CHECK_TIMEOUT = 15.0
HEARTBEAT = 5.0
OBSERVATION_TIMEOUT = 20.0
BATCH_OBSERVATION_TIMEOUT = 55.0
OBSERVATION_TOKENS = 320
OBSERVATION_CHARS = 220
NO_UPDATE = "[[NO_UPDATE]]"
CHECK_NAMES = {"search_transcript", "read_transcript", "view_frames"}
CHECK_TOOLS = [tool for tool in DEFINITIONS if tool["function"]["name"] in CHECK_NAMES]
FINDING_END = re.compile(
    r"(?:[。！？]+|[.!?](?=\s|$|[”’\"']))[”’\"'」』）)]*"
    r"(?:\s*\[(?:画面文字|画面|原声|知识|推断|资料)(?:[ \t][^\]\r\n]+)?\])*"
)


@dataclass(frozen=True)
class Material:
    frames: int
    total: int
    speech: int
    screen: int
    waiting: tuple[str, ...]
    settled_frames: int
    ocr_frames: int
    show_screen: bool

    @classmethod
    def from_job(cls, job: FrameJob) -> Material:
        waiting = []
        if job.running or job.filling or any(slot.status == "pending" for slot in job.slots):
            waiting.append("关键帧")
        if job.transcript and job.transcript.status in ("pending", "running"):
            waiting.append("语音转写")
        if job.screentext and job.screentext.status in ("pending", "running"):
            waiting.append("画面文字")
        return cls(sum(slot.status == "ok" for slot in job.slots), len(job.slots),
                   len(job.transcript.segments) if job.transcript else 0,
                   len(job.screentext.segments) if job.screentext else 0, tuple(waiting),
                   sum(slot.status != "pending" for slot in job.slots),
                   (getattr(job.screentext, "processing", None) or {}).get("done", 0),
                   job.screentext is not None and job.screentext.status != "disabled")

    def gained(self, previous: Material | None) -> bool:
        if previous is None:
            return self.frames >= 2 or bool(self.speech or self.screen)
        return (self.frames - previous.frames >= max(3, self.total // 4)
                or self.speech - previous.speech >= (1 if not previous.speech else 5)
                or self.screen - previous.screen >= (1 if not previous.screen else 5))

    def describe(self) -> str:
        material = f"画面 {self.frames}/{self.total} · 语音 {self.speech} 句"
        return material + f" · 画面文字 {self.screen} 段" if self.show_screen else material


@dataclass
class Reading:
    observations: list[str] = field(default_factory=list)
    checks: list[tuple[str, ToolResult]] = field(default_factory=list)
    usage: list[Usage] = field(default_factory=list)
    steps: int = 0
    tool_calls: int = 0
    remaining: tuple[str, ...] = ()


def tool(call_id: str, kind: str, **fields) -> dict:
    return {"type": f"tool_call.{kind}", "call_id": call_id, **fields}


def checked_call(calls, definitions):
    allowed = {item["function"]["name"] for item in definitions}
    for call in calls:
        name, args = call.name, call.arguments
        if name not in allowed or not isinstance(args, dict):
            continue
        if name == "search_transcript":
            query = args.get("query")
            if isinstance(query, str) and query.strip():
                return ToolCall(call.id, name, {"query": query.strip()[:160]})
            continue
        start, end = parse_time(args.get("start")), parse_time(args.get("end"))
        if start is None or end is None or not (math.isfinite(start) and math.isfinite(end)):
            continue
        start, end = sorted((max(0, start), max(0, end)))
        bounded = {"start": start, "end": min(end, start + 120)}
        if name == "view_frames":
            bounded["count"] = 3
        return ToolCall(call.id, name, bounded)
    return None


def observation_excerpt(text: str) -> str:
    """Keep up to two complete findings and any citations immediately after the sentence."""
    draft = " ".join(line for line in map(str.strip, text.splitlines())
                     if line and not line.startswith(("#", "```", "~~~", ">")))
    end = 0
    for index, match in enumerate(FINDING_END.finditer(draft)):
        if index == 2 or match.end() > OBSERVATION_CHARS:
            break
        end = match.end()
    visible = draft[:end].strip()
    for marker in ("**", "~~", "`"):
        if visible.count(marker) % 2:
            visible = visible.replace(marker, "")
    return visible


async def observe(client, messages, call_id, title, reading, agent_tools, make_images, definitions, *, timeout=None):
    reading.steps += 1
    yield tool(call_id, "started", tool_name="video.observe")
    yield tool(call_id, "input", input={"kind": "params", "params": {"label": title}})
    planning = bool(definitions and (reading.observations or reading.checks))
    text = ""
    error = ""
    for pass_no in range(2 if planning else 1):
        can_check = planning and pass_no == 0
        yield {"type": "progress.update", "step": "选择要核对的证据" if can_check else "生成阶段发现"}
        guard = SummaryText()
        usage = Usage()
        reading.usage.append(usage)
        text = ""
        prefix = ""
        pass_id = call_id if pass_no == 0 else f"{call_id}-recheck"
        visual_id = f"{pass_id}-vision"
        visual_active = False
        visual_params = {}
        try:
            async with asyncio.timeout(OBSERVATION_TIMEOUT if timeout is None else timeout):
                async with aclosing(stream_with_model_steps(client, messages, usage, call_id=pass_id,
                        max_tokens=OBSERVATION_TOKENS, tools=definitions if can_check else None)) as stream:
                    async for event in stream:
                        if not isinstance(event, str):
                            if event.get("call_id") == visual_id:
                                if event["type"] == "tool_call.started":
                                    visual_active = True
                                elif event["type"] == "tool_call.input":
                                    visual_params = event["input"]["params"]
                                elif event["type"] == "tool_call.completed":
                                    visual_active = False
                            yield event
                            continue
                        piece = guard.feed(event)
                        if guard.blocked and not piece:
                            break
                        if not text:
                            prefix += piece
                            if NO_UPDATE.startswith(prefix.lstrip()) or prefix.lstrip().startswith(NO_UPDATE):
                                continue
                            piece, prefix = prefix, ""
                        if piece:
                            text += piece
                        if guard.blocked:
                            break
                tail = guard.finish()
                if text and tail:
                    text += tail
        except (TimeoutError, LLMError):
            error = "阶段解读暂未完成，继续读取视频素材"
            if visual_active:
                yield tool(visual_id, "output", stderr="本阶段的画面识读未完成", exit_code=1, data=visual_params)
                yield tool(visual_id, "completed", result_count=visual_params.get("done", 0))

        call = checked_call(usage.tool_calls, definitions) if can_check and not error and not guard.blocked else None
        if call:
            check_id = f"{call_id}-check"
            reading.steps += 1
            reading.tool_calls += 1
            yield tool(check_id, "started", tool_name=TRACE_NAMES[call.name])
            yield tool(check_id, "input", input={"kind": "params", "params": call.arguments})
            yield {"type": "progress.update", "step": "补查视频证据"}
            try:
                async with asyncio.timeout(CHECK_TIMEOUT):
                    result = await agent_tools.run(call.name, call.arguments)
            except TimeoutError:
                result = ToolResult("这段证据暂未读到，继续等待视频素材。", "读取超时", error=True)
            yield tool(check_id, "output", stdout=result.text, data=result.data, exit_code=int(result.error))
            yield tool(check_id, "completed", result_count=result.count)
            if not result.error and result.count:
                reading.checks.append((TRACE_NAMES[call.name], result))
            messages.extend([assistant_message(text, [call], usage.reasoning), tool_message(call, result.text)])
            if result.images:
                messages.append(await asyncio.to_thread(make_images, result.images))
            messages.append({"role": "user", "content": "根据刚补查的证据，补充或修正阶段发现。没有新发现时只返回 " + NO_UPDATE})
            continue

        # Interrupted planning might have been leading to a tool call. Its text is never a finding.
        if usage.tool_calls or guard.blocked or (can_check and error):
            text = ""
        break

    visible = observation_excerpt(text)
    if visible:
        reading.observations.append(visible)
        yield {"type": "assistant.observation.delta", "id": call_id, "title": title, "delta": visible}
    yield tool(call_id, "output", stdout=error or ("已根据当前证据生成阶段观察" if visible else "继续读入素材后统一核对"),
               exit_code=1 if error else 0)
    yield tool(call_id, "completed", result_count=int(bool(visible)))
    if visible:
        complete = not error and usage.finish_reason != "length"
        yield {"type": "assistant.observation.completed", "id": call_id, "status": "done" if complete else "partial"}


async def read_video(job, client, reading, observation_messages, agent_tools, make_images, observation_tools):
    loop = asyncio.get_running_loop()
    last_change = loop.time()
    current_material = Material.from_job(job)
    previous = None
    attempts = 0
    while current_material.waiting:
        call_id = f"video-read-{attempts}"
        reading.steps += 1
        yield tool(call_id, "started", tool_name="video.read")
        next_report = 0.0
        last_waiting = None
        while True:
            cursor = len(job.events)
            material = Material.from_job(job)
            now = loop.time()
            if material != current_material:
                current_material = material
                last_change = now
            if now >= next_report or material.waiting != last_waiting:
                waiting = "、".join(material.waiting)
                yield tool(call_id, "input", input={"kind": "params", "params": {
                    "material": material.describe(), "waiting": waiting,
                }})
                if material.waiting != last_waiting:
                    yield {"type": "progress.update", "step": f"等待{waiting}" if waiting else "整理已读取素材"}
                next_report, last_waiting = now + HEARTBEAT, material.waiting
            stalled = bool(material.waiting) and now - last_change >= STALL_TIMEOUT
            if not material.waiting or stalled or (attempts < MAX_OBSERVATIONS and material.gained(previous)):
                break
            await job.wait_events(cursor, timeout=min(STALL_TIMEOUT - (now - last_change), max(.01, next_report - now)))

        description = material.describe()
        stdout = description
        if stalled:
            stdout += f"。{'、'.join(material.waiting)}长时间未更新，本轮暂停等待。"
        yield tool(call_id, "output", stdout=stdout, exit_code=int(stalled),
                   data={"material": description, "remaining": list(material.waiting), "timed_out": stalled})
        yield tool(call_id, "completed", result_count=material.frames)
        if stalled:
            reading.remaining = material.waiting
            return
        if not material.waiting:
            return

        previous = material
        messages = await asyncio.to_thread(observation_messages, reading)
        if messages is not None and Material.from_job(job).waiting:
            title = "首批素材的阶段发现" if not reading.observations else "补读后的阶段发现"
            async with aclosing(observe(client, messages, f"video-observe-{attempts}", title, reading,
                                        agent_tools, make_images, observation_tools())) as events:
                async for event in events:
                    yield event
        attempts += 1
