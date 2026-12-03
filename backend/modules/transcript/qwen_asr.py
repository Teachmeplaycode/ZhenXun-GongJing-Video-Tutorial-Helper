"""Recorded-audio transcription with Qwen AI Platform's Qwen-Audio-ASR."""
from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path

import httpx

from .. import spend
from ..llm.client import LLMConfig, LLMError, origin_of
from ..llm_protocol import PRESETS, endpoint_parts, preset_name
from . import paraformer, timing
from .audio import RATE
from .cloud import Chunk, CloudASRError, recognize_wav

BASE_URL = "https://maas.qianwenaiapi.com"
ENDPOINT = "/api/v1/services/aigc/multimodal-generation/generation"
DEFAULT_MODEL = "qwen-audio-3.1-asr-flash"
DURATION_MODEL = "qwen-audio-3.0-asr-flash"
MISSING_KEY = "请在设置中填写千问语音转写 API Key，或配置同一千问平台的问答或视觉密钥"
RETRY_DELAY = 0.5
MAX_RETRY_DELAY = 3
TRANSIENT_STATUS = {408, 429, 500, 502, 503, 504}
HTTP_MESSAGES = {
    400: "千问拒绝了音频或请求参数（HTTP 400），请检查模型和语种设置后重试",
    401: "千问语音转写鉴权失败，请检查 API Key 或模型权限",
    403: "千问语音转写鉴权失败，请检查 API Key 或模型权限",
    404: "千问语音转写模型不可用（HTTP 404），请检查模型设置",
    429: "千问语音转写请求受限，请稍后重试",
}


class QwenASRError(CloudASRError):
    """A safe, provider-specific transcription error."""

    def __init__(self, message: str, *, retry_after: float | None = None,
                 http_status: int | None = None, chunk_offset: float | None = None):
        super().__init__(message)
        self.retry_after = retry_after
        self.http_status = http_status
        self.chunk_offset = chunk_offset


def _retry_delay(response: httpx.Response) -> float | None:
    if response.status_code not in TRANSIENT_STATUS:
        return None
    try:
        delay = float(response.headers.get("retry-after", RETRY_DELAY))
    except ValueError:
        return None  # leave longer or unrecognized provider waits to a later manual retry
    return max(RETRY_DELAY, delay) if 0 <= delay <= MAX_RETRY_DELAY else None


def _model_key(config: dict[str, str], prefix: str) -> str:
    preset = PRESETS.get(preset_name(config, prefix))
    base = config.get(f"{prefix}_BASE_URL", "").strip() or (preset[1] if preset else "")
    try:
        endpoint, _ = endpoint_parts(base, allow_api_version=True)
        if origin_of(endpoint) != origin_of(BASE_URL):
            return ""
        # Suppress the chat client's legacy fall-through to a DeepSeek key.
        llm = LLMConfig.from_env({**config, "DEEPSEEK_API_KEY": ""}, prefix=prefix, require_model=False)
    except (LLMError, OSError, ValueError):
        return ""
    return llm.api_key if llm.provider == "openai" else ""


def key(config: dict[str, str]) -> str:
    dedicated = config.get("QWEN_ASR_API_KEY", "").strip()
    if dedicated:
        return dedicated
    chat = _model_key(config, "LLM")
    if chat or config.get("VISION_MODE", "").strip().lower() != "separate":
        return chat
    return _model_key(config, "VISION")


def model_name(config: dict[str, str]) -> str:
    return config.get("QWEN_ASR_MODEL", "").strip() or DEFAULT_MODEL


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


async def _recognize(client: httpx.AsyncClient, model: str, language: str, chunk: Chunk) -> list[dict]:
    encoded = (await asyncio.to_thread(base64.b64encode, chunk.wav)).decode("ascii")
    parameters = {"format": "wav", "sample_rate": str(RATE)}
    if language and language != "auto":
        parameters["language_hints"] = [language]
    body = {
        "model": model, "parameters": parameters,
        "input": {"messages": [{"role": "user", "content": [
            {"type": "input_audio", "input_audio": {"data": f"data:audio/wav;base64,{encoded}"}},
        ]}]},
    }
    try:
        return await _request(client, model, chunk, body)
    except QwenASRError as exc:
        if exc.retry_after is None:
            raise
        await asyncio.sleep(exc.retry_after)
    return await _request(client, model, chunk, body)


async def _request(client: httpx.AsyncClient, model: str, chunk: Chunk, body: dict) -> list[dict]:
    finals, pending, usage = {}, set(), {}
    saw_output = saw_speech = False
    try:
        async with asyncio.timeout(180), client.stream("POST", ENDPOINT, json=body) as response:
            if not response.is_success:
                status = response.status_code
                message = HTTP_MESSAGES.get(status, f"千问语音转写请求失败（HTTP {status}）")
                raise QwenASRError(message, retry_after=_retry_delay(response),
                                   http_status=status, chunk_offset=chunk.offset)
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
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
        raise QwenASRError("无法连接千问语音转写，请重试", retry_after=RETRY_DELAY) from None
    except (TimeoutError, httpx.TimeoutException):
        raise QwenASRError("千问语音转写超时，请重试") from None
    except (httpx.HTTPError, ValueError, TypeError):
        raise QwenASRError("千问语音转写连接中断或返回无效结果，请重试") from None
    _record_usage(model, usage, chunk.duration)
    if not saw_output or pending or (saw_speech and not finals):
        raise QwenASRError("千问语音转写返回的结果不完整，请重试")
    segments = []
    for sentence in finals.values():
        segments.extend({"start": chunk.offset + start, "end": chunk.offset + end, "text": text}
                        for start, end, text in _split_sentence(sentence, chunk.duration))
    return sorted(segments, key=lambda segment: segment["start"])


async def transcribe(path: Path, *, config: dict[str, str], transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    api_key = key(config)
    if not api_key:
        raise QwenASRError(MISSING_KEY)
    model = model_name(config)
    if model not in {DEFAULT_MODEL, DURATION_MODEL}:
        raise QwenASRError("请选择帧寻支持的千问语音转写模型")
    language = config.get("ASR_LANGUAGE", "auto").strip()
    silent_chunks = 0
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=120, transport=transport,
                                 headers={"Authorization": f"Bearer {api_key}", "X-DashScope-SSE": "enable"}) as client:
        async def recognize(chunk: Chunk) -> list[dict]:
            nonlocal silent_chunks
            # recognize_wav provides monaural 16-bit PCM with the samples at the end of the WAV.
            # Exact digital silence can get HTTP 400 from Qwen in place of an empty transcript.
            pcm_bytes = chunk.frames * 2
            if chunk.wav.count(b"\0", -pcm_bytes) == pcm_bytes:
                silent_chunks += 1
                return []
            return await _recognize(client, model, language, chunk)

        try:
            return await recognize_wav(path, recognize)
        except QwenASRError as exc:
            if exc.http_status is not None:
                timing.note(qwen_http_status=exc.http_status, qwen_failed_chunk_offset_s=exc.chunk_offset)
            raise
        finally:
            if silent_chunks:
                timing.note(qwen_silent_chunks=silent_chunks)
