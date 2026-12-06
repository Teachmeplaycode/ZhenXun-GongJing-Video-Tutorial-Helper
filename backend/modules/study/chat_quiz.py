"""Translate a source-scoped study run to the video conversation's replayable event stream."""
from __future__ import annotations

import asyncio
import json
import time
from contextlib import aclosing
from uuid import UUID, uuid4

from fastapi import HTTPException

from modules.llm import LLMError
from .router import AgentRequest, STUDY_AGENT_TIMEOUT, generate_question_events


def quiz_path(job, quiz_id: UUID):
    return job.root / "study-quizzes" / f"{quiz_id}.json"


def save_quiz(job, quiz_id, quiz):
    path = quiz_path(job, quiz_id)
    # A result belongs to its source. Do not recreate a session deleted during generation.
    path.parent.mkdir(exist_ok=True)
    draft = path.with_suffix(".tmp")
    try:
        draft.write_text(json.dumps(quiz, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        draft.replace(path)
    finally:
        draft.unlink(missing_ok=True)


async def run_chat_quiz(job, client, instruction, count, history, include_images):
    started = time.monotonic()
    request = AgentRequest(session_id=job.id, instruction=instruction, question_count=count)
    histories = [(job.video.title or "视频", history)]
    steps = 0
    try:
        async with asyncio.timeout(STUDY_AGENT_TIMEOUT), aclosing(
            generate_question_events(request, [job], histories, client, include_images)
        ) as events:
            async for kind, data in events:
                if kind == "step":
                    call = {"call_id": f"quiz-{data['id']}"}
                    if data["status"] == "running":
                        yield {"type": "tool_call.started", **call, "tool_name": f"study.{data['tool']}"}
                        yield {"type": "tool_call.input", **call, "input": {"kind": "params", "params": {"label": data["text"]}}}
                    else:
                        steps += 1
                        yield {"type": "tool_call.output", **call, "stdout": data["text"], "exit_code": 0}
                        yield {"type": "tool_call.completed", **call, "result_count": 1}
                elif kind == "observation":
                    yield {"type": "assistant.observation.delta", "id": data["id"], "title": "出题进展", "delta": data["text"]}
                    frames = []
                    if frame := data.get("frame"):
                        frames.append({"src": f"/api/link-jobs/{frame['jobId']}/frames/{frame['index']}.jpg", "time": frame["time"]})
                    yield {"type": "assistant.observation.completed", "id": data["id"], "status": "done", "frames": frames}
                elif kind == "result":
                    quiz_id = uuid4()
                    await asyncio.to_thread(save_quiz, job, quiz_id, data)
                    rows = data["questions"]
                    yield {"type": "study.quiz", "persistId": str(quiz_id), "title": data["title"], "count": len(rows),
                           "url": f"/api/link-jobs/{job.id}/study-quizzes/{quiz_id}", "preview": [r["stem"][:180] for r in rows[:3]]}
                    yield {"type": "assistant.message.delta", "delta": f"已根据《{data['title']}》生成 {len(rows)} 道练习题。"}
                    yield {"type": "run.completed", "steps": steps, "elapsed_ms": round((time.monotonic() - started) * 1000)}
    except HTTPException as exc:
        yield {"type": "run.error", "code": "study_quiz", "message": str(exc.detail)}
    except LLMError as exc:
        yield {"type": "run.error", **exc.as_dict()}
    except TimeoutError:
        yield {"type": "run.error", "code": "timeout", "message": "本次出题超时，请减少题数后重试。"}
