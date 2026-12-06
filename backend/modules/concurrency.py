"""Process-wide and per-account concurrency gates for video import pipelines."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from weakref import WeakKeyDictionary


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    try:
        return max(minimum, int(os.environ.get(name, str(default))))
    except ValueError:
        return default


def ffmpeg_threads() -> int:
    """Thread cap per ffmpeg subprocess to avoid CPU oversubscription across parallel jobs."""
    return _env_int("FFMPEG_THREADS", 1)


def frame_slots_limit() -> int:
    return _env_int("FRAME_FFMPEG_SLOTS", 6)


def scan_slots_limit() -> int:
    default = os.environ.get("OCR_READ_SLOTS", "2")
    return _env_int("STREAM_SCAN_SLOTS", int(default) if default.isdigit() else 2)


def alcedo_slots_limit() -> int:
    return _env_int("ALCEDO_CLI_SLOTS", 2)


def account_imports_limit() -> int:
    return _env_int("ACCOUNT_ACTIVE_IMPORTS", 2)


class _LoopState:
    def __init__(self) -> None:
        self.frame_sem = asyncio.Semaphore(frame_slots_limit())
        self.scan_sem = asyncio.Semaphore(scan_slots_limit())
        self.alcedo_sem = asyncio.Semaphore(alcedo_slots_limit())
        self.account_sems: dict[str, asyncio.Semaphore] = {}
        self.account_queues: dict[str, list[object]] = {}


_states: WeakKeyDictionary[asyncio.AbstractEventLoop, _LoopState] = WeakKeyDictionary()


def _state() -> _LoopState:
    loop = asyncio.get_running_loop()
    state = _states.get(loop)
    if state is None:
        state = _LoopState()
        _states[loop] = state
    return state


def reset() -> None:
    """Clear cached semaphores (used by tests after changing environment limits)."""
    _states.clear()


@asynccontextmanager
async def frame_slot():
    """Bound total concurrent frame-seeking ffmpeg subprocesses across all active jobs."""
    async with _state().frame_sem:
        yield


@asynccontextmanager
async def scan_slot():
    """Bound total concurrent full-stream ffmpeg scans (cuts, screentext, audio)."""
    async with _state().scan_sem:
        yield


@asynccontextmanager
async def alcedo_slot():
    """Bound concurrent alcedo CLI subprocesses when ALCEDO_URL is not configured."""
    async with _state().alcedo_sem:
        yield


def _announce_account_queue(queue: list[object]) -> None:
    for ahead, job in enumerate(queue, start=1):
        emit = getattr(job, "emit", None)
        if callable(emit):
            emit({"type": "status", "message": f"同账号有其他视频正在读取，当前排队中（前面还有 {ahead} 个）"})


@asynccontextmanager
async def account_import_slot(owner: str, job: object = None):
    """Limit concurrent heavy video imports for the same account and emit queue status while waiting."""
    key = owner or "__local__"
    state = _state()
    sem = state.account_sems.get(key)
    if sem is None:
        sem = asyncio.Semaphore(account_imports_limit())
        state.account_sems[key] = sem
    queue = state.account_queues.setdefault(key, [])
    queued = False
    if sem.locked() and job is not None and job not in queue:
        queue.append(job)
        queued = True
        _announce_account_queue(queue)
    try:
        async with sem:
            if queued and job in queue:
                queue.remove(job)
                _announce_account_queue(queue)
            if queued and callable(getattr(job, "emit", None)):
                job.emit({"type": "status", "message": "已轮到当前视频，开始读取"})
            yield
    finally:
        if queued and job in queue:
            queue.remove(job)
            _announce_account_queue(queue)
