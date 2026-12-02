"""Read an in-progress video's evidence in the same streamed turn as its answer."""
from __future__ import annotations

import asyncio
import math
from contextlib import aclosing
from dataclasses import dataclass, field

from modules.frames import FrameJob
from modules.llm import LLMError, ToolCall, Usage, assistant_message, tool_message

from .response_plan import SummaryText
from .tools import DEFINITIONS, TRACE_NAMES, ToolResult, parse_time

STALL_TIMEOUT = 300.0
MAX_OBSERVATIONS = 4
CHECK_TIMEOUT = 15.0
HEARTBEAT = 5.0
OBSERVATION_TIMEOUT = 20.0
OBSERVATION_TOKENS = 320
NO_UPDATE = "[[NO_UPDATE]]"
CHECK_NAMES = {"search_transcript", "read_transcript", "view_frames"}
CHECK_TOOLS = [tool for tool in DEFINITIONS if tool["function"]["name"] in CHECK_NAMES]


@dataclass(frozen=True)
class Material:
    frames: int
    total: int
    speech: int
    screen: int
    waiting: tuple[str, ...]
    settled_frames: int
    ocr_frames: int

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
                   (getattr(job.screentext, "processing", None) or {}).get("done", 0))

    def gained(self, previous: Material | None) -> bool:
        if previous is None:
            return self.frames >= 2 or bool(self.speech or self.screen)
        return (self.frames - previous.frames >= max(3, self.total // 4)
                or self.speech - previous.speech >= (1 if not previous.speech else 5)
                or self.screen - previous.screen >= (1 if not previous.screen else 5))

    def describe(self) -> str:
        return f"画面 {self.frames}/{self.total} · 语音 {self.speech} 句 · 画面文字 {self.screen} 段"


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


async def observe(client, messages, call_id, title, reading, agent_tools, make_images, definitions):
    reading.steps += 1
    yield tool(call_id, "started", tool_name="video.observe")
    yield tool(call_id, "input", input={"kind": "params", "params": {"label": title}})
    planning = bool(definitions and (reading.observations or reading.checks))
    text = ""
    error = ""
    complete = False
    for pass_no in range(2 if planning else 1):
        can_check = planning and pass_no == 0
        guard = SummaryText()
        usage = Usage()
        reading.usage.append(usage)
        text = ""
        prefix = ""
        try:
            async with asyncio.timeout(OBSERVATION_TIMEOUT):
                async with aclosing(client.stream(messages, usage, max_tokens=OBSERVATION_TOKENS,
                                                  tools=definitions if can_check else None)) as stream:
                    async for delta in stream:
                        piece = guard.feed(delta)
                        if guard.blocked and not piece:
                            break
                        if not text:
                            prefix += piece
                            if NO_UPDATE.startswith(prefix.lstrip()) or prefix.lstrip().startswith(NO_UPDATE):
                                continue
                            piece, prefix = prefix, ""
                        if piece:
                            text += piece
                            if not can_check:
                                yield {"type": "assistant.observation.delta", "id": call_id, "title": title, "delta": piece}
                        if guard.blocked:
                            break
                tail = guard.finish()
                if text and tail:
                    text += tail
                    if not can_check:
                        yield {"type": "assistant.observation.delta", "id": call_id, "title": title, "delta": tail}
        except (TimeoutError, LLMError):
            error = "阶段解读暂未完成，继续读取视频素材"

        call = checked_call(usage.tool_calls, definitions) if can_check and not error and not guard.blocked else None
        if call:
            check_id = f"{call_id}-check"
            reading.steps += 1
            reading.tool_calls += 1
            yield tool(check_id, "started", tool_name=TRACE_NAMES[call.name])
            yield tool(check_id, "input", input={"kind": "params", "params": call.arguments})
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
                messages.append(make_images(result.images))
            messages.append({"role": "user", "content": "根据刚补查的证据，补充或修正阶段发现。没有新发现时只返回 " + NO_UPDATE})
            continue

        if can_check:
            # Tool-planning text is only published if the provider returned an observation without tool calls.
            if usage.tool_calls or error or guard.blocked:
                text = ""
            if text.strip():
                yield {"type": "assistant.observation.delta", "id": call_id, "title": title, "delta": text}
        complete = bool(text.strip()) and not error and not guard.blocked and usage.finish_reason != "length"
        break

    if complete:
        reading.observations.append(text)
    yield tool(call_id, "output", stdout="已根据当前证据生成阶段观察" if complete else error or "继续读入素材后统一核对",
               exit_code=1 if error else 0)
    yield tool(call_id, "completed", result_count=int(complete))
    if text.strip():
        yield {"type": "assistant.observation.completed", "id": call_id, "status": "done" if complete else "partial"}


async def read_video(job, client, reading, observation_messages, agent_tools, make_images, definitions):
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
        last_waiting = ()
        while True:
            cursor = len(job.events)
            material = Material.from_job(job)
            now = loop.time()
            if material != current_material:
                current_material = material
                last_change = now
            if now >= next_report or material.waiting != last_waiting:
                yield tool(call_id, "input", input={"kind": "params", "params": {
                    "material": material.describe(), "waiting": "、".join(material.waiting),
                }})
                next_report, last_waiting = now + HEARTBEAT, material.waiting
            stalled = bool(material.waiting) and now - last_change >= STALL_TIMEOUT
            if not material.waiting or stalled or (attempts < MAX_OBSERVATIONS and material.gained(previous)):
                break
            await job.wait_events(cursor, timeout=min(STALL_TIMEOUT - (now - last_change), max(.01, next_report - now)))

        stdout = material.describe()
        if stalled:
            stdout += f"。{'、'.join(material.waiting)}长时间未更新，本轮暂停等待。"
        yield tool(call_id, "output", stdout=stdout, exit_code=int(stalled),
                   data={"remaining": list(material.waiting), "timed_out": stalled})
        yield tool(call_id, "completed", result_count=material.frames)
        if stalled:
            reading.remaining = material.waiting
            return
        if not material.waiting:
            return

        previous = material
        messages = observation_messages(reading)
        if messages is not None and Material.from_job(job).waiting:
            title = "首批素材的阶段发现" if not reading.observations else "补读后的阶段发现"
            async for event in observe(client, messages, f"video-observe-{attempts}", title, reading,
                                       agent_tools, make_images, definitions):
                yield event
        attempts += 1
