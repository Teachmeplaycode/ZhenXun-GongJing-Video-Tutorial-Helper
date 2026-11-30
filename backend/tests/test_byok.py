import asyncio
import json

import httpx
import pytest

from modules.llm import ChatClient, LLMConfig, LLMError, Usage
from modules.llm.vision import VisionRouter
from test_settings_api import _client, files


def sse(*pieces):
    return httpx.Response(200, text="".join(
        "data: " + json.dumps({"choices": [{"delta": p}]}) + "\n\n" for p in pieces) + "data: [DONE]\n\n")


def config(**kwargs):
    return LLMConfig.from_env({"LLM_PROVIDER": "openai", "LLM_PRESET": "openai",
                               "LLM_API_KEY": "fixture-only", "LLM_MODEL": "gpt-x", **kwargs})


def test_legacy_and_preset_resolution():
    old = LLMConfig.from_env({"DEEPSEEK_API_KEY": "fixture-only"})
    assert (old.provider, old.preset, old.model) == ("openai", "deepseek", "deepseek-flash")
    assert config().base_url == "https://api.openai.com/v1"
    legacy_custom = LLMConfig.from_env({"LLM_BASE_URL": "https://legacy.test/v1", "LLM_API_KEY": "fixture-only"})
    assert legacy_custom.model == "deepseek-flash" and not legacy_custom.deepseek_protocol
    assert config(LLM_PRESET="deepseek", LLM_BASE_URL="https://trusted.test/v1").deepseek_protocol
    with pytest.raises(LLMError, match="模型名"):
        config(LLM_MODEL="")


def test_endpoint_auth_and_compatibility_flags():
    profile = config(LLM_BASE_URL="https://unit.test/deploy/q/chat/completions/?api-version=2025-01-01-preview",
                     LLM_AUTH_STYLE="api-key", LLM_MAX_TOKENS_PARAM="max_completion_tokens",
                     LLM_SEND_TEMPERATURE="off", LLM_STREAM_USAGE="off",
                     LLM_EXTRA_HEADERS='{"X-Title":"GongJing"}', LLM_PROXY="http://localhost:8118")

    def handle(request):
        assert request.url.path == "/deploy/q/chat/completions"
        assert dict(request.url.params) == {"api-version": "2025-01-01-preview"}
        assert request.headers["api-key"] == "fixture-only" and request.headers["X-Title"] == "GongJing"
        assert "authorization" not in request.headers
        body = json.loads(request.content)
        assert body["max_completion_tokens"] == 12
        assert not {"max_tokens", "temperature", "stream_options", "thinking"} & body.keys()
        return sse({"reasoning": "first"}, {"content": "<th"}, {"content": "ink>hidden</thi"}, {"content": "nk>answer"})

    async def run():
        client = ChatClient(profile, transport=httpx.MockTransport(handle))
        use = Usage()
        try:
            answer = "".join([x async for x in client.stream([{"role": "user", "content": "Hi"}], use, max_tokens=12)])
            assert answer == "answer" and use.reasoning == "firsthidden"
        finally:
            await client.aclose()

    asyncio.run(run())


@pytest.mark.parametrize(("status", "code"), [(400, "bad_request"), (401, "unauthorized"), (403, "forbidden"),
                                             (404, "not_found"), (429, "rate_limited")])
def test_http_errors_suppress_upstream_credentials(status, code):
    async def run():
        client = ChatClient(config(), transport=httpx.MockTransport(lambda _: httpx.Response(
            status, json={"error": {"message": "Bearer fixture-only"}})))
        try:
            with pytest.raises(LLMError) as exc:
                _ = [piece async for piece in client.stream([], Usage())]
            assert exc.value.code == code and "fixture-only" not in str(exc.value)
        finally:
            await client.aclose()

    asyncio.run(run())


def test_stream_error_is_reported_without_echoing_upstream_credentials():
    async def run():
        transport = httpx.MockTransport(lambda _: httpx.Response(
            200, text='event: error\ndata: {"error":{"message":"Bearer fixture-only"}}\n\n'))
        client = ChatClient(config(), transport=transport)
        try:
            with pytest.raises(LLMError, match="推理过程中断") as raised:
                _ = [piece async for piece in client.stream([], Usage())]
            assert raised.value.code == "upstream" and "fixture-only" not in str(raised.value)
        finally:
            await client.aclose()

    asyncio.run(run())


def test_independent_vision_routes_and_reuses_descriptions():
    seen = []

    def handle(role):
        def respond(request):
            body = json.loads(request.content)
            seen.append((role, body))
            return sse({"content": '画面文字：你好' if role == "vision" else "Answer"})
        return respond

    async def run():
        text = ChatClient(config(), transport=httpx.MockTransport(handle("text")))
        vision = ChatClient(config(), transport=httpx.MockTransport(handle("vision")))
        router = VisionRouter(text, vision)
        messages = [{"role": "user", "content": [
            {"type": "text", "text": "帧 F003 · 00:23"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,aW1hZ2U="}},
        ]}]
        try:
            for _ in range(2):
                assert [x async for x in router.stream(messages, Usage())] == ["Answer"]
            assert [role for role, _ in seen] == ["vision", "text", "text"]
            for _, body in seen[1:]:
                payload = json.dumps(body, ensure_ascii=False)
                assert "image_url" not in payload and "F003 · 00:23" in payload and "你好" in payload
        finally:
            await router.aclose()

    asyncio.run(run())


def test_local_probe_redirects_no_credentials_to_new_host(files, monkeypatch):
    import app
    from modules.settings import write_local

    write_local({"LLM_API_KEY": "saved-fixture", "LLM_MODEL": "m"})
    client = _client()
    upload = {"values": {"LLM_BASE_URL": "https://another.test/v1"}}
    denied = client.post("/api/settings/llm/test", json=upload).json()
    assert denied["checks"]["connection"]["code"] == "new_origin"
    blocked = client.post("/api/settings/llm/test", json=upload, headers={"Origin": "https://example.test"})
    assert blocked.status_code == 403
    monkeypatch.setenv("PUBLIC_DEMO", "1")
    assert client.get("/api/settings/llm/models").status_code == 403
    assert client.post("/api/settings/llm/test", json=upload).status_code == 403
