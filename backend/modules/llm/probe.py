"""Model listing and connection checks for the local settings panel."""
import base64
import struct
import zlib

import httpx

from .client import LLMConfig, LLMError, Usage, create_client, origin_of


def red_sample() -> str:
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    # Qwen-VL and other picture services enforce minimum image dimensions.
    size = 128
    image = b"\x89PNG\r\n\x1a\n"
    image += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
    image += chunk(b"IDAT", zlib.compress((b"\x00" + b"\xff\x00\x00" * size) * size))
    image += chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(image).decode("ascii")


def _client(env, saved, prefix, require_model=True):
    config = LLMConfig.from_env(env, prefix=prefix, require_model=require_model)
    field = f"{prefix}_API_KEY"
    if config.api_key and env.get(field) == saved.get(field) and env != saved:
        try:
            previous = LLMConfig.from_env(saved, prefix=prefix, require_model=False)
        except LLMError:
            previous = None
        reuse = prefix == "VISION" and env.get("VISION_REUSE_KEY") == "on"
        if not reuse and (previous is None or origin_of(previous.base_url) != origin_of(config.base_url)):
            raise LLMError("new_origin", "更换服务地址后，请输入该服务的 API Key 再测试")
    config.first_token_timeout = min(20, config.first_token_timeout)
    return create_client(config)


async def models(env, saved, prefix):
    try:
        client = _client(env, saved, prefix, require_model=False)
        try:
            native = client.config.provider == "ollama"
            response = await client.http.get("/api/tags" if native else "/models", timeout=12)
            response.raise_for_status()
            data = response.json()
            key = "name" if native else "id"
            models = [row[key] for row in data.get("models" if native else "data", [])
                      if isinstance(row, dict) and isinstance(row.get(key), str) and len(row[key]) <= 256]
            return {"models": sorted(set(models))[:500]}
        finally:
            await client.aclose()
    except (LLMError, httpx.HTTPError, ValueError, TypeError, AttributeError):
        return {"models": [], "message": "无法读取模型列表，可以手动填写模型名"}


async def probe(env, saved, prefix, *, checks):
    def result(ok: bool, message: str = "", code: str = ""):
        return {"ok": ok, "message": message, "code": code}

    client = _client(env, saved, prefix)
    # A test must be able to recheck a capability that had previously been marked unavailable.
    client.config.tools_supported = True

    async def complete(content, tools=None):
        use = Usage()
        answer = "".join([delta async for delta in client.stream(
            [{"role": "user", "content": content}], use, max_tokens=64, tools=tools)])
        return answer, use

    try:
        try:
            answer, use = await complete("只回复 OK。")
            if not answer.strip():
                raise LLMError("empty_stream", "模型没有返回可用的文本")
        except LLMError as exc:
            return {"connection": result(False, exc.message, exc.code)}
        except (httpx.HTTPError, ValueError):
            return {"connection": result(False, "无法读取模型服务的流式响应", "upstream")}

        output = {"connection": result(True, "连接正常"), "stream": result(True, "已收到流式回复"),
                  "usage": result(use.prompt_tokens is not None and use.completion_tokens is not None, "Token 用量"),
                  "reasoning": result(bool(use.reasoning), "本次响应是否包含推理字段")}

        async def capability(name, content, check, hint, tools=None):
            try:
                answer, use = await complete(content, tools)
                ok = check(answer, use)
                output[name] = result(ok, "通过" if ok else hint)
            except LLMError as exc:
                output[name] = result(False, hint + "。" + exc.message, exc.code)

        if "vision" in checks:
            await capability("vision", [
                {"type": "text", "text": "图中是什么颜色？只回复颜色名称。"},
                {"type": "image_url", "image_url": {"url": red_sample()}},
            ], lambda answer, _: "红" in answer or "red" in answer.lower(), "图片测试未识别出预期颜色")
        if prefix == "LLM" and "tools" in checks:
            echo = {"type": "function", "function": {"name": "echo", "description": "Echo a value",
                    "parameters": {"type": "object", "properties": {"value": {"type": "string"}},
                                   "required": ["value"]}}}
            await capability("tools", "调用 echo 工具，参数 value 为 hello。", lambda _, use:
                             any(call.name == "echo" and call.arguments.get("value") == "hello" for call in use.tool_calls),
                             "模型未完成工具调用", tools=[echo])
        return output
    finally:
        await client.aclose()
