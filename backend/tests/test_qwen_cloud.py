import asyncio
import json

import httpx
import pytest

from modules.transcript import asr, qwen_cloud, qwen_local


def test_submit_poll_and_download_follow_qwen_contract(monkeypatch):
    monkeypatch.setattr(qwen_cloud, "POLL_SECONDS", 0)
    calls = []

    def serve(request):
        calls.append((request.method, request.url.path))
        if request.url.path == qwen_cloud.TRANSCRIBE:
            assert request.headers["X-DashScope-OssResourceResolve"] == "enable"
            assert json.loads(request.content) == {"model": qwen_cloud.MODEL, "input": {"file_url": "oss://demo"},
                                                  "parameters": {"enable_words": True}}
            return httpx.Response(200, json={"output": {"task_id": "test-task"}})
        if request.url.path == "/api/v1/tasks/test-task":
            if calls.count(("GET", request.url.path)) == 1:
                return httpx.Response(200, json={"output": {"task_status": "RUNNING"}})
            return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED",
                  "result": {"transcription_url": "https://cdn.test/result"}}, "usage": {"seconds": 2}})
        assert request.url.host == "cdn.test" and "authorization" not in request.headers
        return httpx.Response(200, json={"transcripts": [{"sentences": []}]})

    async def run():
        transport = httpx.MockTransport(serve)
        async with (httpx.AsyncClient(base_url=qwen_cloud.BASE, transport=transport,
                                     headers={"Authorization": "Bearer fixture-only"}) as client,
                    httpx.AsyncClient(transport=transport) as download):
            result, seconds = await qwen_cloud.recognize(client, download, "oss://demo", qwen_cloud.MODEL, {"enable_words": True})
            assert result["transcripts"] and seconds == 2

    asyncio.run(run())
    assert [method for method, _ in calls] == ["POST", "GET", "GET", "GET"]


@pytest.mark.parametrize("stage", ["submit", "poll", "failed", "timeout"])
def test_upstream_errors_are_actionable_and_do_not_echo_secrets(stage, monkeypatch):
    monkeypatch.setattr(qwen_cloud, "TIMEOUT_SECONDS", 0.005)
    monkeypatch.setattr(qwen_cloud, "POLL_SECONDS", 1)

    def serve(request):
        if request.url.path == qwen_cloud.TRANSCRIBE:
            if stage == "submit":
                return httpx.Response(403, json={"message": "fixture-only"})
            return httpx.Response(200, json={"output": {"task_id": "x"}})
        if stage == "poll":
            return httpx.Response(503, json={"message": "fixture-only"})
        return httpx.Response(200, json={"output": {"task_status": "FAILED" if stage == "failed" else "RUNNING",
                                                  "message": "fixture-only"}})

    async def run():
        async with httpx.AsyncClient(base_url=qwen_cloud.BASE, transport=httpx.MockTransport(serve)) as client:
            with pytest.raises((qwen_cloud.QwenCloudError, TimeoutError)) as err:
                await qwen_cloud.recognize(client, client, "oss://demo", qwen_cloud.MODEL, {})
            assert "fixture-only" not in str(err.value)
    asyncio.run(run())


def test_no_speech_status_yields_an_empty_result():
    def serve(request):
        output = ({"task_id": "sample"} if request.method == "POST"
                  else {"task_status": "FAILED", "code": "SUCCESS_WITH_NO_VALID_FRAGMENT"})
        return httpx.Response(200, json={"output": output})

    async def run():
        async with httpx.AsyncClient(base_url=qwen_cloud.BASE, transport=httpx.MockTransport(serve)) as client:
            result, seconds = await qwen_cloud.recognize(client, client, "oss://demo", qwen_cloud.MODEL, {})
            assert result == {"transcripts": []} and seconds is None

    asyncio.run(run())


def test_parts_shift_and_clean_timestamps(tmp_path, monkeypatch):
    wav = tmp_path / "input.wav"
    monkeypatch.setattr(qwen_cloud.paraformer, "pieces", lambda path, _: [(11, path), (0, path)])
    monkeypatch.setattr(qwen_cloud.paraformer, "_seconds", lambda _: 3.0)
    monkeypatch.setattr(qwen_cloud.paraformer, "squeeze", lambda _, output: output)
    billed = []
    monkeypatch.setattr(qwen_cloud.spend, "qwen_asr", lambda seconds, *_: billed.append(seconds))

    async def upload(*_):
        return "oss://path"

    async def recognize(*_):
        return {"transcripts": [{"sentences": [
            {"begin_time": 1000, "end_time": 1500, "text": "上一段"},
            {"begin_time": 2000, "end_time": 2200, "text": "字幕志愿者 李宗盛"},
            {"begin_time": 2400, "end_time": 2400, "text": "零时长重复"},
            {"begin_time": 2800, "end_time": 5000, "text": "切分边界"},
            {"begin_time": 3100, "end_time": 3300, "text": "在音频之外"},
        ]}]}, 4

    monkeypatch.setattr(qwen_cloud.paraformer, "_upload", upload)
    monkeypatch.setattr(qwen_cloud, "recognize", recognize)
    monkeypatch.setenv("ASR_BACKEND", "qwen-cloud")
    monkeypatch.setenv("QWEN_API_KEY", "fixture-only")
    segments = asyncio.run(asr.transcribe(wav))
    assert [(s.start, s.end, s.text) for s in segments] == [
        (1, 1.5, "上一段"), (2.8, 3, "切分边界"),
        (12, 12.5, "上一段"), (13.8, 14, "切分边界"),
    ]
    assert billed == [4, 4]


def test_availability_and_local_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("ASR_BACKEND", "qwen-cloud")
    monkeypatch.setenv("QWEN_API_KEY", "")
    assert not asr.available()
    monkeypatch.setenv("QWEN_API_KEY", "fixture-only")
    assert asr.available()

    async def fail(*_):
        raise qwen_cloud.QwenCloudError("千问转写超时")

    monkeypatch.setattr(qwen_cloud, "transcribe", fail)
    monkeypatch.setattr(qwen_local, "available", lambda: False)
    monkeypatch.setattr(asr, "_local_whisper", lambda: True)
    monkeypatch.setattr(asr, "_run", lambda path, config: [asr.Segment(0, 1, config["ASR_BACKEND"])])
    assert asyncio.run(asr.transcribe(tmp_path / "a.wav"))[0].text == "faster-whisper"
