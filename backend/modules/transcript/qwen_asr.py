"""Recorded-audio transcription with Qwen AI Platform's Qwen-Audio-ASR."""
from __future__ import annotations

import asyncio
import base64
import io
import json
import wave
from pathlib import Path

import httpx

from .. import spend
from ..llm.client import LLMConfig, LLMError, origin_of
from ..llm_protocol import endpoint_parts
from . import paraformer, timing
from .audio import RATE

BASE_URL = "https://maas.qianwenaiapi.com"
ENDPOINT = "/api/v1/services/aigc/multimodal-generation/generation"
DEFAULT_MODEL = "qwen-audio-3.1-asr-flash"
DURATION_MODEL = "qwen-audio-3.0-asr-flash"
CHUNK_SECONDS = 180  # Under the provider's five-minute limit, with bounded request bodies.
CONCURRENT_CHUNKS = 2
MISSING_KEY = "请在设置中填写千问语音转写 API Key，或配置同地址的问答密钥"


class QwenASRError(RuntimeError):
    """User-facing failure. Do not include upstream bodies, URLs with secrets, or audio."""


def key(config: dict[str, str]) -> str:
    dedicated = config.get("QWEN_ASR_API_KEY", "").strip()
    if dedicated:
        return dedicated
    try:
        endpoint, _ = endpoint_parts(config.get("LLM_BASE_URL", "").strip(), allow_api_version=True)
        if origin_of(endpoint) != origin_of(BASE_URL):
            return ""
        # Suppress the chat client's legacy fall-through to a DeepSeek key.
        llm = LLMConfig.from_env({**config, "DEEPSEEK_API_KEY": ""}, require_model=False)
    except (LLMError, OSError, ValueError):
        return ""
    return llm.api_key if llm.provider == "openai" else ""


def model_name(config: dict[str, str]) -> str:
    return config.get("QWEN_ASR_MODEL", "").strip() or DEFAULT_MODEL


def _read_batch(path: Path, start_frame: int) -> list[tuple[float, int, str]]:
    """Read bounded chunks as (start second, frame count, encoded WAV)."""
    batch = []
    with wave.open(str(path)) as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, RATE):
            raise QwenASRError("千问语音转写需要 16 kHz 单声道 PCM WAV")
        wav.setpos(start_frame)
        for _ in range(CONCURRENT_CHUNKS):
            frames = min(CHUNK_SECONDS * RATE, wav.getnframes() - wav.tell())
            if not frames:
                break
            start = wav.tell() / RATE
            raw = wav.readframes(frames)
            if len(raw) != 2 * frames:
                raise QwenASRError("音轨数据不完整，请重新读取音轨")
            chunk = io.BytesIO()
            with wave.open(chunk, "wb") as out:
                out.setnchannels(1)
                out.setsampwidth(2)
                out.setframerate(RATE)
                out.writeframes(raw)
            batch.append((start, frames, base64.b64encode(chunk.getvalue()).decode("ascii")))
    return batch


def _split_sentence(sentence: dict, duration: float) -> list[tuple[float, float, str]]:
    text = sentence.get("text")
    if not isinstance(text, str) or not text.strip():
        return []
    start, end = sentence.get("begin_time"), sentence.get("end_time")
    if not (type(start) is int and type(end) is int and 0 <= start < end
            and start / 1000 < duration and end / 1000 <= duration + 1):
        raise QwenASRError("千问语音转写返回了无效的时间戳")
    whole = [(start / 1000, min(end / 1000, duration), text.strip())]
    if end - start <= paraformer.MAX_SECONDS * 1000:
        return whole

    # Map word timings back to the sentence itself before splitting. This preserves spaces and
    # punctuation, particularly in English, and keeps the real sentence if tokens don't align.
    cursor, words = 0, []
    for word in sentence.get("words") or []:
        if not isinstance(word, dict):
            return whole
        token = (word.get("text") or "") + (word.get("punctuation") or "")
        index = text.find(token, cursor)
        first, last = word.get("begin_time"), word.get("end_time")
        if (not token or index < 0 or text[cursor:index].strip() or word.get("fixed") is False
                or type(first) is not int or type(last) is not int or not start <= first < last <= end):
            return whole
        next_cursor = index + len(token)
        words.append({"begin_time": first, "end_time": last, "text": text[cursor:next_cursor]})
        cursor = next_cursor
    if text[cursor:].strip() or not words:
        return whole
    result = paraformer.split({**sentence, "words": words})
    return [(first, min(last, duration), line) for first, last, line in result if first < duration]


async def _payloads(response: httpx.Response):
    kind = response.headers.get("content-type", "").split(";", 1)[0]
    if kind == "application/json":
        # Qwen-Audio 3.0 answers short clips with JSON even when SSE was requested.
        await response.aread()
        yield response.json()
    elif kind == "text/event-stream":
        async for line in response.aiter_lines():
            if line.startswith("data:"):
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    break
                if data:
                    yield json.loads(data)
    else:
        raise QwenASRError("千问语音转写返回了不支持的响应格式")


def _record_usage(model: str, usage: dict, duration: float) -> None:
    seconds = usage.get("duration")
    reported_seconds = type(seconds) in (int, float) and 0 <= seconds <= 300
    if model == DURATION_MODEL:
        billable = seconds if reported_seconds else duration
        yuan = billable * 0.00022
    else:
        incoming, outgoing = usage.get("input_tokens"), usage.get("output_tokens")
        if not (type(incoming) is int and incoming >= 0 and type(outgoing) is int and outgoing >= 0):
            return  # Token-priced model. Do not estimate missing token counts.
        yuan = (incoming * 0.8 + outgoing * 2.7) / 1_000_000
    spend.record("asr", yuan, seconds if reported_seconds else duration)


async def _recognize(client: httpx.AsyncClient, model: str, language: str, chunk: tuple[float, int, str]) -> list[dict]:
    offset, frames, encoded = chunk
    duration = frames / RATE
    parameters = {"format": "wav", "sample_rate": str(RATE)}
    if language and language != "auto":
        parameters["language_hints"] = [language]
    body = {
        "model": model, "parameters": parameters,
        "input": {"messages": [{"role": "user", "content": [
            {"type": "input_audio", "input_audio": {"data": f"data:audio/wav;base64,{encoded}"}},
        ]}]},
    }
    finals, pending, usage = {}, set(), {}
    saw_output = saw_speech = False
    try:
        async with asyncio.timeout(180), client.stream("POST", ENDPOINT, json=body) as response:
            if response.status_code in (401, 403):
                raise QwenASRError("千问语音转写鉴权失败，请检查 API Key 或模型权限")
            if response.status_code == 429:
                raise QwenASRError("千问语音转写请求受限，请稍后重试")
            if not response.is_success:
                raise QwenASRError(f"千问语音转写请求失败（HTTP {response.status_code}）")
            async for event in _payloads(response):
                if not isinstance(event, dict) or event.get("code"):
                    raise QwenASRError("千问语音转写未能完成，请检查模型和 API Key")
                if isinstance(event.get("usage"), dict):
                    usage.update(event["usage"])
                output = event.get("output")
                if not isinstance(output, dict):
                    continue
                saw_output = True
                saw_speech = saw_speech or bool(output.get("text"))
                rows = output.get("sentences") or [output.get("sentence")]
                for sentence in rows:
                    if not isinstance(sentence, dict):
                        continue
                    identity = (sentence.get("channel_id", 0), sentence.get("sentence_id"))
                    if identity[1] is None:
                        identity = (identity[0], sentence.get("begin_time"))
                    if sentence.get("sentence_end") is True:
                        pending.discard(identity)
                        finals[identity] = sentence
                    elif sentence.get("text"):
                        pending.add(identity)
    except (TimeoutError, httpx.TimeoutException):
        raise QwenASRError("千问语音转写超时，请重试") from None
    except (httpx.HTTPError, ValueError, TypeError):
        raise QwenASRError("千问语音转写连接中断或返回无效结果，请重试") from None
    _record_usage(model, usage, duration)
    if not saw_output or pending or (saw_speech and not finals):
        raise QwenASRError("千问语音转写返回的结果不完整，请重试")
    segments = []
    for sentence in finals.values():
        segments.extend({"start": offset + start, "end": offset + end, "text": text}
                        for start, end, text in _split_sentence(sentence, duration))
    return sorted(segments, key=lambda segment: segment["start"])


async def transcribe(path: Path, *, config: dict[str, str], transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    api_key = key(config)
    if not api_key:
        raise QwenASRError(MISSING_KEY)
    model = model_name(config)
    if model not in {DEFAULT_MODEL, DURATION_MODEL}:
        raise QwenASRError("请选择帧寻支持的千问语音转写模型")
    language = config.get("ASR_LANGUAGE", "auto").strip()
    results, part_count, next_frame = [], 0, 0
    try:
        with timing.stage("recognize"):
            async with httpx.AsyncClient(base_url=BASE_URL, timeout=120, transport=transport,
                                         headers={"Authorization": f"Bearer {api_key}", "X-DashScope-SSE": "enable"}) as client:
                while batch := await asyncio.to_thread(_read_batch, path, next_frame):
                    part_count += len(batch)
                    next_frame += sum(frames for _, frames, _ in batch)
                    completed = await asyncio.gather(*(_recognize(client, model, language, chunk) for chunk in batch),
                                                     return_exceptions=True)
                    for part in completed:
                        if isinstance(part, BaseException):
                            raise part
                        results.extend(part)
    finally:
        timing.note(parts=part_count)
    return results
