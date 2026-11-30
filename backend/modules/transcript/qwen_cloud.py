"""Qwen3-ASR-Flash-Filetrans through the documented DashScope REST API."""
import asyncio
import math
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import httpx

from .. import spend
from . import paraformer, timing

MODEL = "qwen3-asr-flash-filetrans"
BASE = "https://dashscope.aliyuncs.com"
TASKS = "/api/v1/tasks/"
TRANSCRIBE = "/api/v1/services/audio/asr/transcription"
WORD_LANGUAGES = {"zh", "en", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"}
LANGUAGES = WORD_LANGUAGES | set("yue ar hi id th tr uk vi cs da fil fi is ms no pl sv".split())
POLL_SECONDS = 2
TIMEOUT_SECONDS = 900


class QwenCloudError(RuntimeError):
    pass


def key(config) -> str:
    return config.get("QWEN_API_KEY", "").strip()


def parameters(config):
    language = config.get("ASR_LANGUAGE", "zh").strip().lower()
    payload = {"channel_id": [0], "enable_words": language in WORD_LANGUAGES or language == "auto"}
    if language in LANGUAGES:
        payload["language"] = language
    return payload


def read_json(response, stage):
    if not response.is_success:
        raise QwenCloudError(f"千问转写{stage}失败（HTTP {response.status_code}）")
    data = response.json()
    if not isinstance(data, dict):
        raise QwenCloudError(f"千问转写{stage}返回格式无效")
    return data


async def recognize(client, download, url, model, options):
    response = await client.post(TRANSCRIBE, headers={"X-DashScope-Async": "enable",
                                                     "X-DashScope-OssResourceResolve": "enable"},
                                 json={"model": model, "input": {"file_url": url}, "parameters": options})
    task = (read_json(response, "提交").get("output") or {}).get("task_id")
    if not isinstance(task, str) or not re.fullmatch(r"[-a-zA-Z0-9_]{1,128}", task):
        raise QwenCloudError("千问没有返回有效的转写任务编号")
    async with asyncio.timeout(TIMEOUT_SECONDS):
        while True:
            response = await client.get(TASKS + task)
            data = read_json(response, "查询")
            output = data.get("output") or {}
            status = output.get("task_status")
            if status in {"PENDING", "RUNNING"}:
                await asyncio.sleep(POLL_SECONDS)
                continue
            seconds = (data.get("usage") or {}).get("seconds")
            # Model Studio reports a completed no-speech analysis as a special FAILED task.
            if status == "FAILED" and (output.get("code") or data.get("code")) == "SUCCESS_WITH_NO_VALID_FRAGMENT":
                return {"transcripts": []}, seconds
            if status != "SUCCEEDED":
                raise QwenCloudError("千问转写任务失败或已失效")
            url = (output.get("result") or {}).get("transcription_url")
            if not isinstance(url, str) or not url.startswith(("https://", "http://")):
                raise QwenCloudError("千问没有返回可下载的识别结果")
            result = read_json(await download.get(url), "下载")
            return result, seconds


def clip_segments(result: dict, offset: float, duration: float) -> list[dict]:
    rows = []
    for row in paraformer.segments(result):
        start = round(offset + max(row["start"], 0), 3)
        end = round(offset + min(row["end"], duration), 3)
        if start < end:
            rows.append({**row, "start": start, "end": end})
    return rows


async def transcribe(wav: Path, config: dict[str, str]) -> list[dict]:
    api_key = key(config)
    if not api_key:
        raise QwenCloudError("请在设置中填写千问转写 API Key")
    base = config.get("QWEN_ASR_BASE", BASE).strip().rstrip("/").removesuffix("/api/v1")
    model = config.get("QWEN_ASR_MODEL", MODEL).strip()
    options = parameters(config)
    try:
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            parts = await asyncio.to_thread(paraformer.pieces, wav, folder)
            timing.note(parts=len(parts))
            gate = asyncio.Semaphore(4)
            async with (httpx.AsyncClient(base_url=base, timeout=40, trust_env=False,
                                          headers={"Authorization": f"Bearer {api_key}"}) as client,
                        httpx.AsyncClient(timeout=40, trust_env=False, follow_redirects=True) as download):
                async def part(offset, path):
                    async with gate:
                        duration = paraformer._seconds(path)
                        audio = await asyncio.to_thread(paraformer.squeeze, path, folder / f"{uuid4().hex}.opus")
                        url = await paraformer._upload(client, audio, model)
                        result, seconds = await recognize(client, download, url, model, options)
                        if isinstance(seconds, (float, int)) and math.isfinite(seconds) and seconds >= 0:
                            spend.qwen_asr(seconds, base, model)
                        return clip_segments(result, offset, duration)

                with timing.stage("recognize"):
                    async with asyncio.TaskGroup() as tasks:
                        pending = [tasks.create_task(part(offset, path)) for offset, path in parts]
                return sorted((row for task in pending for row in task.result()), key=lambda row: row["start"])
    except ExceptionGroup as group:
        exc = group.exceptions[0]
        if isinstance(exc, QwenCloudError):
            raise QwenCloudError(str(exc)) from None
        if isinstance(exc, TimeoutError):
            raise QwenCloudError("千问转写超时，请稍后重试") from None
        if isinstance(exc, paraformer.ParaformerError):
            raise QwenCloudError(str(exc)) from None  # shared uploader only reports status codes
        raise QwenCloudError("千问转写的上传、识别或读取失败，请检查网络和模型设置") from None
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, OSError):
        raise QwenCloudError("千问转写无法开始，请检查服务地址和本地音频") from None
