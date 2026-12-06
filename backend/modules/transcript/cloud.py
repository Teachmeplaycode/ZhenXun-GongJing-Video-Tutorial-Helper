"""Bounded WAV chunks for providers that take the audio directly."""
from __future__ import annotations

import asyncio
import io
import wave
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from . import timing
from .audio import RATE

CHUNK_SECONDS = 180  # Under 6 MB per WAV, also below Qwen's five-minute request limit.
CONCURRENT_CHUNKS = 2


class CloudASRError(RuntimeError):
    """A user-facing error without upstream bodies, credentials or audio."""


@dataclass(frozen=True)
class Chunk:
    offset: float
    frames: int
    wav: bytes

    @property
    def duration(self) -> float:
        return self.frames / RATE


def _read_batch(path: Path, start_frame: int) -> list[Chunk]:
    batch = []
    with wave.open(str(path)) as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, RATE):
            raise CloudASRError("云端语音转写需要 16 kHz 单声道 PCM WAV")
        source.setpos(start_frame)
        for _ in range(CONCURRENT_CHUNKS):
            frames = min(CHUNK_SECONDS * RATE, source.getnframes() - source.tell())
            if not frames:
                break
            offset = source.tell() / RATE
            raw = source.readframes(frames)
            if len(raw) != 2 * frames:
                raise CloudASRError("音轨数据不完整，请重新读取音轨")
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as out:
                out.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
                out.writeframes(raw)
            batch.append(Chunk(offset, frames, buffer.getvalue()))
    return batch


def _read_segments_batch(path: Path, spans: list[tuple[float, float]]) -> list[Chunk]:
    batch = []
    with wave.open(str(path)) as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, RATE):
            raise CloudASRError("云端语音转写需要 16 kHz 单声道 PCM WAV")
        total = source.getnframes()
        for start, end in spans:
            start_frame = max(0, min(total, int(round(start * RATE))))
            end_frame = max(start_frame, min(total, int(round(end * RATE))))
            frames = end_frame - start_frame
            if frames <= 0:
                continue
            source.setpos(start_frame)
            offset = start_frame / RATE
            raw = source.readframes(frames)
            if len(raw) != 2 * frames:
                raise CloudASRError("音轨数据不完整，请重新读取音轨")
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as out:
                out.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
                out.writeframes(raw)
            batch.append(Chunk(offset, frames, buffer.getvalue()))
    return batch


async def recognize_wav(
    path: Path,
    recognize: Callable[[Chunk], Awaitable[list[dict]]],
    *,
    segments: list[tuple[float, float]] | None = None,
) -> list[dict]:
    # Only read the next batch once both requests settle. Await failed batches as well so the
    # caller can close its HTTP client without leaving another chunk request running.
    results, part_count, next_frame = [], 0, 0
    try:
        with timing.stage("recognize"):
            if segments is not None:
                for index in range(0, len(segments), CONCURRENT_CHUNKS):
                    span_batch = segments[index : index + CONCURRENT_CHUNKS]
                    batch = await asyncio.to_thread(_read_segments_batch, path, span_batch)
                    if not batch:
                        continue
                    part_count += len(batch)
                    completed = await asyncio.gather(*(recognize(chunk) for chunk in batch), return_exceptions=True)
                    for part in completed:
                        if isinstance(part, BaseException):
                            raise part
                        results.extend(part)
            else:
                while batch := await asyncio.to_thread(_read_batch, path, next_frame):
                    part_count += len(batch)
                    next_frame += sum(chunk.frames for chunk in batch)
                    completed = await asyncio.gather(*(recognize(chunk) for chunk in batch), return_exceptions=True)
                    for part in completed:
                        if isinstance(part, BaseException):
                            raise part
                        results.extend(part)
    finally:
        timing.note(parts=part_count)
    return results
