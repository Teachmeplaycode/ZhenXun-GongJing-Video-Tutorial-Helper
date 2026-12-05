"""Keep recent Agent events available across independent HTTP connections."""
from __future__ import annotations

import asyncio
import json
import time
from collections import OrderedDict
from contextlib import aclosing
from uuid import UUID

from fastapi import HTTPException

from modules import log


REPLAY_TTL = 15 * 60
MAX_RUNS = 48
MAX_ACTIVE_RUNS = 16
MAX_EVENTS = 1024
MAX_BYTES = 2 * 1024 * 1024
HEARTBEAT_SECONDS = 15


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": message})


def _data(event: dict) -> bytes:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode()


class ReplayRun:
    def __init__(self, run_id: str, signature: str) -> None:
        self.run_id = run_id
        self.signature = signature
        self.task: asyncio.Task | None = None
        self.finished_at: float | None = None
        self.stopping = False
        self.terminal = False
        self.next_seq = 0
        self._size = 0
        self._events: OrderedDict[int, bytes] = OrderedDict()
        self._changed = asyncio.Event()

    @property
    def first_seq(self) -> int:
        return self.next_seq - len(self._events)

    def _notify(self) -> None:
        changed, self._changed = self._changed, asyncio.Event()
        changed.set()

    def append(self, event: dict) -> None:
        kind = event["type"]
        self.terminal = self.terminal or kind in {"run.completed", "run.error"}
        payload = _data({**event, "seq": self.next_seq})
        if len(payload) > MAX_BYTES:
            # A large optional trace should not evict the entire history or prevent the answer finishing.
            brief = {"type": "progress.update", "step": "已略过过大的过程记录"}
            if kind == "run.completed":
                brief = {"type": kind}
            if kind == "run.error":
                brief = {"type": kind, "code": event.get("code"), "message": "分析服务未能完成回答"}
            payload = _data({**brief, "run_id": self.run_id, "seq": self.next_seq})
        self._events[self.next_seq] = payload
        self.next_seq += 1
        self._size += len(payload)
        while len(self._events) > MAX_EVENTS or self._size > MAX_BYTES:
            self._size -= len(self._events.popitem(last=False)[1])
        self._notify()

    def finish(self) -> None:
        if self.finished_at is not None:
            return
        if not self.terminal:
            code, message = ("stopped", "已停止") if self.stopping else ("internal", "分析服务未能完成回答")
            self.append({"type": "run.error", "run_id": self.run_id, "code": code, "message": message})
        self.finished_at = time.monotonic()
        self._notify()

    def cancel(self) -> None:
        if self.finished_at is None and not self.stopping and not self.terminal:
            self.stopping = True
            if self.task is not None:
                self.task.cancel()

    async def stream(self, cursor: int):
        while True:
            if cursor < self.first_seq:
                yield _data({"type": "run.error", "code": "replay_expired", "run_id": self.run_id, "seq": cursor,
                             "message": "部分分析进度已过期，可重新打开会话查看已保存的回答"})
                return
            if cursor < self.next_seq:
                payload = self._events[cursor]
                cursor += 1
                yield payload
            elif self.finished_at is not None:
                return
            else:
                try:
                    await asyncio.wait_for(self._changed.wait(), HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield b": keep-alive\n\n"


class AgentRuns:
    def __init__(self) -> None:
        self._runs: dict[tuple[str, UUID], ReplayRun] = {}

    def _expire(self) -> None:
        cutoff = time.monotonic() - REPLAY_TTL
        for key, run in list(self._runs.items()):
            if run.finished_at is not None and run.finished_at <= cutoff:
                del self._runs[key]

    def attach(self, owner: str, request_id: UUID, signature: str, run_id: str, events, *,
               cursor: int, resume: bool) -> ReplayRun:
        self._expire()
        key = owner, request_id
        run = self._runs.get(key)
        if run is not None:
            if run.signature != signature:
                raise _error(409, "request_conflict", "这次分析的请求内容与原请求不一致")
            if cursor < run.first_seq:
                raise _error(410, "replay_expired", "部分分析进度已过期，可重新打开会话查看已保存的回答")
            if cursor > run.next_seq:
                raise _error(409, "invalid_cursor", "分析进度位置无效")
            return run
        if resume:
            raise _error(404, "run_not_found", "没有可恢复的分析任务，任务可能已结束并过期")
        if cursor:
            raise _error(409, "invalid_cursor", "新的分析任务必须从头连接")
        active = sum(run.finished_at is None for run in self._runs.values())
        if active >= MAX_ACTIVE_RUNS:
            raise _error(503, "run_capacity", "当前分析任务较多，请稍后重试")
        if len(self._runs) >= MAX_RUNS:
            completed = [key for key, run in self._runs.items() if run.finished_at is not None]
            if not completed:
                raise _error(503, "run_capacity", "当前分析任务较多，请稍后重试")
            oldest = min(completed, key=lambda key: self._runs[key].finished_at)
            del self._runs[oldest]
        run = self._runs[key] = ReplayRun(run_id, signature)
        run.task = asyncio.create_task(self._produce(run, events))
        # Handles cancellation before the coroutine has entered its own finally block.
        run.task.add_done_callback(lambda _: run.finish())
        return run

    @staticmethod
    async def _produce(run: ReplayRun, events) -> None:
        try:
            async with aclosing(events()) as stream:
                async for event in stream:
                    run.append(event)
        except Exception as exc:
            log.error("answer.recovery", exc, run_id=run.run_id)
        finally:
            run.finish()

    async def stop(self, owner: str, request_id: UUID) -> None:
        self._expire()
        run = self._runs.get((owner, request_id))
        if run is None:
            raise _error(404, "run_not_found", "没有可停止的分析任务")
        run.cancel()
        if run.stopping and run.task is not None:
            await asyncio.shield(asyncio.gather(run.task, return_exceptions=True))

    async def shutdown(self) -> None:
        runs = list(self._runs.values())
        for run in runs:
            run.cancel()
        await asyncio.gather(*(run.task for run in runs if run.task is not None), return_exceptions=True)
        self._runs.clear()
