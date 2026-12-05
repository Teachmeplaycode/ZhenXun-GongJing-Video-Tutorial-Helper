"""FrameSeek generates native Recall study sets using only available learning evidence."""
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from modules.frames import FrameJob
from modules.study import router
from modules.transcript import Transcript
from modules.transcript.asr import Segment
from modules.video_source import ResolvedVideo


def generated(count=3):
    return {
        "knowledge": [
            {"id": "k1", "title": "线性方程", "summary": "先消去未知数后回代",
             "keyPoints": ["消元后再回代"], "terms": ["消元", "并不存在的术语"], "related": ["k2", "missing"]},
            {"id": "k2", "title": "回代", "summary": "把求出的值代回初始方程", "prerequisites": ["k1"]},
        ],
        "questions": [
            {"type": "choice", "stem": f"哪一步能消去未知数（练习 {index}）？",
             "options": [{"label": "A", "text": "消元"}, {"label": "B", "text": "检查结果"}],
             "answer": "A", "evidenceId": "E1", "knowledgeIds": ["k1", "missing"], "explanation": "先消元再回代"}
            for index in range(count)
        ],
    }


class FakeModel:
    def __init__(self, response):
        self.response = response
        self.calls = []

    async def stream(self, prompt, _usage, *, max_tokens):
        self.calls.append((prompt, max_tokens))
        response = json.dumps(self.response, ensure_ascii=False)
        yield response[:50]
        yield response[50:]


@pytest.fixture
def setup(tmp_path, monkeypatch):
    monkeypatch.setattr(router.visitors, "enabled", lambda: False)
    video = ResolvedVideo("bilibili", "test-video", "https://www.bilibili.com/video/test", "线性方程教程", 90, [])
    job = FrameJob("session-1", video, None, tmp_path / "session-1", count=2)
    job.transcript = Transcript("done", segments=[Segment(12, 20, "先消去未知数后回代")])

    def get_job(session_id):
        if session_id != job.id:
            raise HTTPException(404, "任务不存在")
        return job

    model = FakeModel(generated())
    api = FastAPI()
    api.include_router(router.create_router(
        get_job=get_job, conversation_id=lambda _: job.id, children=lambda _: (),
        messages=lambda _: [{"role": "assistant", "content": "之后可以检查结果。", "events": [
            {"type": "assistant.observation.delta", "delta": "回代时保留原式。"},
        ]}], get_client=lambda: model, vision_enabled=lambda: True,
    ))
    return TestClient(api), model, job


def test_video_and_material_produce_a_capped_native_learning_set(setup):
    client, model, _ = setup
    result = client.post("/api/study/questions", json={
        "session_id": "session-1", "question_count": 2, "instruction": "增加回代过程的理解题",
        "material": {"title": "补充讲义", "text": "代回原式能验证解的正确性。"},
        "previous_questions": ["上轮题干"],
    })
    assert result.status_code == 200
    data = result.json()
    assert data["title"] == "线性方程教程"
    assert data["sourceFile"] == "线性方程教程.txt"
    assert len(data["questions"]) == 2 and not data["importWarnings"]
    assert "00:12 原声" in data["text"] and "补充讲义" in data["text"] and "回代时保留原式" in data["text"]
    assert len(model.calls) == 1
    prompt = json.loads(model.calls[0][0][1]["content"][0]["text"])
    assert prompt["本轮出题要求"] == "增加回代过程的理解题"
    assert prompt["上轮题干（修订时参考）"] == ["上轮题干"]
    first, second = data["knowledge"]
    assert first["related"] == [second["id"]]
    assert second["prerequisites"] == [first["id"]]
    assert first["terms"] == ["消元"]
    assert data["questions"][0]["knowledgeIds"] == [first["id"]]
    assert data["questions"][0]["reference"]["url"] == "https://www.bilibili.com/video/test"


def test_accepts_material_only_and_explicitly_reports_partial_result(setup):
    client, model, _ = setup
    model.response["questions"] = model.response["questions"][:1] * 2
    result = client.post("/api/study/questions", json={
        "question_count": 3, "material": {"title": "习题讲义", "text": "先消元再回代。"},
    })
    assert result.status_code == 200
    data = result.json()
    assert data["title"] == "习题讲义"
    assert len(data["questions"]) == 1 and "1 道" in data["importWarnings"][0]
    assert "reference" not in data["questions"][0]


@pytest.mark.parametrize("transcript", ["", "先消去未知数后回代。" * 20])
def test_video_without_screen_text_transfers_a_sampled_frame_to_the_vision_client(setup, transcript):
    client, model, job = setup
    job.transcript.segments = [Segment(12, 20, transcript)] if transcript else []
    job.slots[0].status = "ok"
    job.frame_path(0).write_bytes(b"cached test frame")
    result = client.post("/api/study/questions", json={"session_id": job.id, "question_count": 1})
    assert result.status_code == 200
    parts = model.calls[0][0][1]["content"]
    assert any(part["type"] == "image_url" and part["image_url"]["url"].startswith("data:image/jpeg;base64,") for part in parts)
    assert "画面" in result.json()["text"]


def test_rejects_unknown_evidence_and_invalid_counts(setup):
    client, model, job = setup
    assert client.post("/api/study/questions", json={"question_count": 31, "session_id": job.id}).status_code == 422
    assert client.post("/api/study/questions", json={"question_count": 0, "session_id": job.id}).status_code == 422
    assert client.post("/api/study/questions", json={"question_count": 4, "session_id": "missing"}).status_code == 404
    assert not model.calls
    for question in model.response["questions"]:
        question["evidenceId"] = "E999"
    result = client.post("/api/study/questions", json={"session_id": job.id, "question_count": 1})
    assert result.status_code == 422 and "没有生成可用" in result.json()["detail"]


def test_public_demo_does_not_expose_personal_study_generation(setup, monkeypatch):
    client, model, job = setup
    monkeypatch.setattr(router.visitors, "enabled", lambda: True)
    assert client.post("/api/study/questions", json={"question_count": 3, "session_id": job.id}).status_code == 403
    assert not model.calls
