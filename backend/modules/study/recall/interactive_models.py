"""Short model requests for hints and editor completions."""
from __future__ import annotations

from collections.abc import Awaitable, Callable

import httpx
from fastapi import HTTPException

from .ai_import import auth_headers, deepseek_options
from .settings_store import ollama_status, resolve_role_model, role_model_settings

API_KEY_MISSING = "请在设置中填写云端 API Key 后再使用 AI 辅助"


def api_readiness(settings: dict, model: str, configured: str) -> dict:
    ready = bool(settings["apiKey"])
    return {"available": ready, "reason": "ok" if ready else "api-key-missing", "provider": "api",
            "configuredProvider": configured, "apiProvider": settings["provider"], "fallback": configured == "ollama",
            "defaultModel": model, "models": [], "url": settings["baseUrl"], "error": "" if ready else API_KEY_MISSING}


async def interactive_model_status(settings: dict, role: tuple[str, str, str]) -> dict:
    selected, model = role_model_settings(settings, *role)
    if selected["generator"] == "api":
        return api_readiness(selected, model, "api")

    local = await ollama_status(settings["ollamaUrl"])
    models = [item["name"] for item in local["models"]]
    installed = model.removesuffix(":latest") in {name.removesuffix(":latest") for name in models}
    available = local["available"] and installed
    if not available and settings["apiKey"]:
        cloud, cloud_model = role_model_settings(settings, *role, via="api")
        return api_readiness(cloud, cloud_model, "ollama")

    if local["available"]:
        reason, error = ("ok", "") if installed else ("model-missing", f"Ollama 中未安装模型 {model}")
    else:
        reason, error = "ollama-down", local.get("error", "")
    return {"available": available, "reason": reason, "provider": "ollama", "configuredProvider": "ollama",
            "fallback": False, "defaultModel": model, "models": models, "modelInstalled": installed,
            "url": settings["ollamaUrl"], "version": local.get("version", ""), "error": error}


async def cloud_text(settings: dict, payload: dict, timeout: float) -> str:
    if not settings["apiKey"]:
        raise HTTPException(503, API_KEY_MISSING)
    # An interactive request needs a short completion even if deep reasoning is on for imports.
    body = deepseek_options({**payload, "model": settings["model"]}, {**settings, "reasoningEffort": "none"})
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=4)) as client:
            response = await client.post(settings["baseUrl"] + "/chat/completions", headers=auth_headers(settings), json=body)
            response.raise_for_status()
            text = response.json()["choices"][0]["message"]["content"]
            if not isinstance(text, str):
                raise ValueError("missing text completion")
    except httpx.TimeoutException as error:
        raise HTTPException(504, "云端模型响应超时，请稍后重试") from error
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        if status in (401, 403):
            raise HTTPException(502, "云端 API Key 无效或没有权限，请检查设置") from error
        if status == 402:
            raise HTTPException(502, "云端 API 账户余额不足，请检查账户") from error
        if status == 429:
            raise HTTPException(429, "云端 API 请求过于频繁，请稍后重试") from error
        raise HTTPException(502, f"云端模型请求失败（HTTP {status}），请检查模型设置") from error
    except (httpx.HTTPError, ValueError, TypeError, IndexError, KeyError) as error:
        raise HTTPException(502, "云端模型暂时不可用，请检查 API 地址或稍后重试") from error
    return text


async def interactive_text(settings: dict, role: tuple[str, str, str],
                           local_generate: Callable[[dict], Awaitable[str]], cloud_payload: dict,
                           *, cloud_timeout: float) -> tuple[str, str, str]:
    selected, model = await resolve_role_model(settings, *role)
    if selected["generator"] == "ollama":
        try:
            return await local_generate(selected), "ollama", model
        except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError) as error:
            if not settings["apiKey"]:
                if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 404:
                    raise HTTPException(503, f"Ollama 中未安装模型 {model}，请检查设置") from error
                raise HTTPException(503, "本地 Ollama 暂时不可用，请检查服务和本地模型设置") from error
            selected, model = role_model_settings(settings, *role, via="api")
    return await cloud_text(selected, cloud_payload, cloud_timeout), "api", model
