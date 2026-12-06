"""Speech recognition with local Qwen3-ASR or Whisper and optional cloud providers.

  ASR_BACKEND   auto (installed Qwen3-ASR, otherwise platform Whisper), qwen-local,
                mlx, faster-whisper, paraformer, qwen-cloud, or groq
  ASR_MODEL     mlx-community/whisper-large-v3-turbo on Mac, small on Linux
  ASR_LANGUAGE  default zh; set to `auto` for automatic language detection
"""
from __future__ import annotations

import asyncio
import re
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from ..settings import settings, settings_int
from .cloud import CloudASRError

DEFAULT_MODEL = "mlx-community/whisper-large-v3-turbo"
# Steers Chinese output to simplified characters with punctuation.
ZH_PROMPT = "以下是普通话的句子，使用简体中文。"
# Phrases Whisper is known to invent over music or silence (from subtitle-laden training data).
# "字幕志愿者 李宗盛" / "作词 李宗盛" came up on every silent or music-only video in the eval set (2026-10-16).
HALLUCINATIONS = re.compile(r"请不吝点赞|订阅.{0,4}转发|打赏支持|明镜与点点|字幕由.{0,20}提供|字幕\s*by|Amara\.org|优优独播剧场|以下是普通话的句子"
                            r"|字幕志愿者|^(作词|作曲|词曲|编曲)\s*[:：]?\s*李宗盛$")


def hallucinated(text: str) -> bool:
    return bool(HALLUCINATIONS.search(text.strip()))

_lock = asyncio.Lock()  # serialize recognition to bound memory and CPU usage


@dataclass
class Segment:
    start: float
    end: float
    text: str

    def as_dict(self) -> dict:
        return {"start": round(self.start, 2), "end": round(self.end, 2), "text": self.text}


def backend_name(config: dict[str, str] | None = None) -> str:
    if config is None:
        config = settings()
    backend = config.get("ASR_BACKEND", "").strip()
    if backend and backend != "auto":
        return backend
    from . import qwen_local

    if qwen_local.available(config):
        return "qwen-local"
    return _platform_whisper()


def _platform_whisper() -> str:
    return "mlx" if sys.platform == "darwin" else "faster-whisper"


def _whisper_available(backend: str) -> bool:
    try:
        if backend == "faster-whisper":
            import faster_whisper  # noqa: F401
        else:
            import mlx_whisper  # noqa: F401
    except ImportError:
        return False
    return True


def available() -> bool:
    config = settings()
    backend = backend_name(config)
    if backend == "paraformer":
        from . import paraformer

        return bool(paraformer.key(config))
    if backend == "qwen-cloud":
        from . import qwen_asr

        return bool(qwen_asr.key(config))
    if backend == "groq":
        from . import groq_asr

        return bool(groq_asr.key(config))
    if backend == "qwen-local":
        from . import qwen_local

        return qwen_local.available(config)
    return backend in {"mlx", "faster-whisper"} and _whisper_available(backend)


def model_name(config: dict[str, str] | None = None) -> str:
    if config is None:
        config = settings()
    backend = backend_name(config)
    if backend == "qwen-cloud":
        from . import qwen_asr

        return qwen_asr.model_name(config)
    if backend == "groq":
        from . import groq_asr

        return groq_asr.model_name(config)
    if backend == "qwen-local":
        from . import qwen_local

        return qwen_local.model_name(config)
    default = "small" if backend in ("faster-whisper", "paraformer") else DEFAULT_MODEL
    return config.get("ASR_MODEL", default)


@lru_cache(maxsize=1)
def _cpu_model(name: str, threads: int):
    from faster_whisper import WhisperModel

    return WhisperModel(name, device="cpu", compute_type="int8",
                        cpu_threads=threads, num_workers=1)


def clean(raw: list[dict]) -> list[Segment]:
    """Drop likely non-speech and hallucinated segments; merge immediate repeats."""
    out: list[Segment] = []
    for s in raw:
        text = (s.get("text") or "").strip()
        if not text or hallucinated(text):
            continue
        if s.get("no_speech_prob", 0) > 0.6 and s.get("avg_logprob", 0) < -1.0:
            continue
        if s.get("compression_ratio", 0) > 2.4:  # a phrase looping on itself
            continue
        if out and out[-1].text == text and s["start"] - out[-1].end < 1.0:
            out[-1].end = s["end"]
            continue
        out.append(Segment(float(s["start"]), float(s["end"]), text))
    return out


def _run(path: Path, config: dict[str, str] | None = None, on_progress=None, *, use_internal_vad: bool = True) -> list[Segment]:
    if config is None:
        config = settings()
    language = config.get("ASR_LANGUAGE", "zh")
    name = model_name(config)
    if backend_name(config) in ("faster-whisper", "paraformer"):  # paraformer here: its local fallback
        threads = settings_int("ASR_CPU_THREADS", 4, minimum=1, config=config)
        beam = settings_int("ASR_BEAM_SIZE", 2, minimum=1, config=config)
        segments, _ = _cpu_model(name, threads).transcribe(
            str(path), language=None if language == "auto" else language,
            initial_prompt=ZH_PROMPT if language == "zh" else None,
            condition_on_previous_text=False, vad_filter=use_internal_vad, beam_size=beam,
        )
        raw: list[dict] = []
        for s in segments:
            raw.append({"start": s.start, "end": s.end, "text": s.text,
                        "no_speech_prob": s.no_speech_prob, "avg_logprob": s.avg_logprob,
                        "compression_ratio": s.compression_ratio})
            if on_progress is not None and len(raw) % 15 == 0:
                on_progress(clean(raw))
        return clean(raw)

    import mlx_whisper

    result = mlx_whisper.transcribe(
        str(path), path_or_hf_repo=name,
        language=None if language == "auto" else language,
        initial_prompt=ZH_PROMPT if language == "zh" else None,
        condition_on_previous_text=False,  # keeps one bad segment from derailing the rest
    )
    return clean(result.get("segments") or [])


_BACKEND_MAX_SECONDS = {
    "qwen-cloud": 180.0,
    "groq": 180.0,
    "paraformer": 180.0,
    "qwen-local": 180.0,
    "faster-whisper": 60.0,
    "mlx": 60.0,
}


def _run_segments(path: Path, config: dict[str, str], spans, on_progress=None) -> list[Segment]:
    from . import vad

    all_segments: list[Segment] = []
    part_path = path.with_suffix(".vad_part.wav")
    try:
        for span in spans:
            frames = vad.slice_wav_file(path, span.start, span.end, part_path)
            if frames <= 0:
                continue
            part_segs = _run(part_path, config, use_internal_vad=False)
            for seg in part_segs:
                all_segments.append(Segment(round(seg.start + span.start, 3), round(seg.end + span.start, 3), seg.text))
            if on_progress is not None and all_segments:
                on_progress(list(all_segments))
    finally:
        part_path.unlink(missing_ok=True)
    return all_segments


async def _local_transcribe(path: Path, config: dict[str, str], backend: str, on_progress=None, *, spans=None) -> list[Segment]:
    async with _lock:
        if backend == "qwen-local":
            from . import qwen_local

            seg_tuples = [(s.start, s.end) for s in spans] if spans else None
            return clean(await qwen_local.transcribe(path, config=config, segments=seg_tuples))
        cfg = {**config, "ASR_BACKEND": backend}
        if spans:
            return await asyncio.to_thread(_run_segments, path, cfg, spans, on_progress)
        return await (asyncio.to_thread(_run, path, cfg) if on_progress is None
                      else asyncio.to_thread(_run, path, cfg, on_progress))


async def _local_fallback(path: Path, config: dict[str, str], failed_backend: str, on_progress=None, *, spans=None) -> list[Segment] | None:
    from modules import log
    from . import qwen_local, timing

    whisper = "faster-whisper" if failed_backend == "paraformer" else _platform_whisper()
    if qwen_local.available(config):
        backend = "qwen-local"
    elif await asyncio.to_thread(_whisper_available, whisper):
        backend = whisper
    else:
        return None
    log.event("asr.fallback", source=failed_backend, backend=backend)
    result = await _local_transcribe(path, config, backend, on_progress, spans=spans)
    timing.note(asr_fallback=backend)
    return result


async def transcribe(path: Path, *, on_progress=None) -> list[Segment]:
    from . import vad

    config = settings()
    backend = backend_name(config)
    max_seconds = _BACKEND_MAX_SECONDS.get(backend, 180.0)
    vad_result = await asyncio.to_thread(vad.detect_speech, path, config=config, max_seconds=max_seconds)
    if vad_result.available and not vad_result.spans:
        return []
    spans = vad_result.spans if vad_result.available else None
    seg_tuples = [(s.start, s.end) for s in spans] if spans else None

    if backend == "qwen-cloud":
        from . import qwen_asr

        try:
            return clean(await qwen_asr.transcribe(path, config=config, segments=seg_tuples))
        except CloudASRError as error:
            try:
                local_result = await _local_fallback(path, config, backend, on_progress, spans=spans)
            except Exception:
                raise CloudASRError(f"{error}，本机回退识别也未完成") from None
            if local_result is None:
                raise
            return local_result
    if backend == "groq":
        from . import groq_asr

        return clean(await groq_asr.transcribe(path, config=config, segments=seg_tuples))
    if backend == "paraformer":
        from . import paraformer

        try:  # a cloud call: no need to queue behind the lock
            return clean(await paraformer.transcribe(path, config=config))
        except Exception:  # noqa: BLE001 — a cloud failure can use an installed local backend
            local_result = await _local_fallback(path, config, backend, on_progress, spans=spans)
            if local_result is None:
                raise
            return local_result
    return await _local_transcribe(path, config, backend, on_progress, spans=spans)
