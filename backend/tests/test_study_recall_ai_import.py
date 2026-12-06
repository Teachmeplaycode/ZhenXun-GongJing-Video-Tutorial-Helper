import asyncio
import io
import json
import zipfile

import httpx
import pytest
from fastapi import FastAPI

from modules.study.recall.ai_import import AiImportService, create_ai_router, normalize_batch


def choice(number, answer="B", texts=("计划", "协作", "反馈")):
    return {
        "type": "choice",
        "stem": f"练习题 {number} 的选项是什么？",
        "sourceLabel": f"选择题 {number}",
        "options": [{"label": label, "text": text} for label, text in zip("ABC", texts)],
        "answer": answer,
        "answerSource": "source",
    }


def serialize(questions):
    return json.dumps({"questions": questions, "hasMore": False}, ensure_ascii=False)


@pytest.mark.parametrize(("answer", "expected"), [("Ｂ", "B"), ("Ａ、Ｃ", "AC"), ("协作", "B")])
def test_existing_bank_choice_answers_repair_unambiguous_representations(answer, expected):
    original = choice(1, answer)
    [question] = normalize_batch(serialize([original]))["questions"]

    assert question["answer"] == expected
    assert question["answerSource"] == "source"
    assert question["options"] == original["options"]
    assert not question.get("answerNeedsReview")


@pytest.mark.parametrize(("answer", "texts"), [
    ("D", ("D", "协作", "反馈")),
    ("I", ("计划", "I", "反馈")),
    ("Z", ("计划", "协作", "Z")),
    ("重复选项", ("重复选项", "协作", "重复选项")),
])
def test_existing_bank_never_guesses_an_ambiguous_or_conflicting_answer(answer, texts):
    original = choice(1, answer, texts)
    [question] = normalize_batch(serialize([original]))["questions"]

    assert question["answer"] == ""
    assert question["answerSource"] == "missing"
    assert question["answerNeedsReview"] is True
    assert question["options"] == original["options"]
    assert question["warnings"][0].startswith("答案与选项不匹配")
    assert answer in question["warnings"][0]


def test_newly_generated_choice_still_rejects_a_conflicting_answer():
    with pytest.raises(ValueError, match="第 1 题答案与选项不匹配"):
        normalize_batch(serialize([choice(1, "D")]), generated=True)


@pytest.mark.parametrize("repair_outcome", ["suggested", "invalid", "upstream_error", "not_needed"])
def test_recall_docx_import_rechecks_only_conflicting_answers(tmp_path, repair_outcome):
    source = "选择题库。第 68 题原文参考答案为 B。"
    docx = io.BytesIO()
    with zipfile.ZipFile(docx, "w") as archive:
        archive.writestr("word/document.xml", (
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body><w:p><w:r><w:t>{source}</w:t></w:r></w:p></w:body></w:document>"
        ))

    upstream_calls = []
    has_conflict = repair_outcome != "not_needed"
    originals = [choice(number, "D" if has_conflict and number == 68 else "B") for number in range(1, 70)]
    repair_note = "原文参考答案为 B，且对应题目的选项 B。"

    def upstream(request):
        upstream_calls.append(request)
        assert request.url.path == "/v1/chat/completions"
        parts = json.loads(request.content)["messages"][1]["content"]
        assert parts[0] == {"type": "text", "text": source}
        if len(upstream_calls) == 1:
            content = serialize(originals)
        else:
            assert has_conflict
            [target] = json.loads(parts[-2]["text"])
            original = originals[67]
            assert target["stem"] == original["stem"]
            assert target["sourceLabel"] == original["sourceLabel"]
            assert target["options"] == original["options"]
            if repair_outcome == "upstream_error":
                return httpx.Response(502, json={"error": {"message": "模拟服务故障"}})
            content = json.dumps({"repairs": [{
                "id": target["id"], "answer": "B" if repair_outcome == "suggested" else "D", "note": repair_note,
            }]}, ensure_ascii=False)
        return httpx.Response(200, json={
            "choices": [{"finish_reason": "stop", "message": {"content": content}}],
        })

    service = AiImportService(tmp_path / "ai.sqlite", transport=httpx.MockTransport(upstream))
    service.store.save({
        "provider": "openai",
        "generator": "api",
        "baseUrl": "https://model.test/v1",
        "model": "mock-model",
        "apiKey": "mock-api-key",
    })
    app = FastAPI()
    app.include_router(create_ai_router(service))

    async def upload():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
            response = await client.post("/api/ai/imports", files={
                "file": ("test-bank.docx", docx.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            })
            assert response.status_code == 202
            job_id = response.json()["id"]
            if task := service.tasks.get(job_id):
                await task
            response = await client.get(f"/api/ai/imports/{job_id}")
            assert response.status_code == 200
            return response.json()

    job = asyncio.run(upload())
    assert job["status"] == "complete", job["error"]
    assert job["questionCount"] == 69
    assert job["completedBatches"] == 1
    questions = job["result"]["questions"]
    assert [row["stem"] for row in questions] == [row["stem"] for row in originals]
    assert [row["sourceLabel"] for row in questions] == [row["sourceLabel"] for row in originals]
    assert [row["options"] for row in questions] == [row["options"] for row in originals]
    assert [row["answer"] for row in questions] == ["B"] * 67 + ["" if has_conflict else "B", "B"]
    assert [row["answerSource"] for row in questions] == ["source"] * 67 + [
        "missing" if has_conflict else "source", "source",
    ]
    assert [row["sourceLabel"] for row in questions if row.get("answerNeedsReview")] == (
        ["选择题 68"] if has_conflict else []
    )
    expectations = [("选择题 68", "B")] if repair_outcome == "suggested" else []
    assert [(row["sourceLabel"], row["suggestedAnswer"]) for row in questions if row.get("suggestedAnswer")] == expectations
    if has_conflict:
        conflict = questions[67]
        assert conflict["answerSource"] == "missing"
        if repair_outcome == "suggested":
            assert conflict["answerRepairNote"] == repair_note
        [warning] = job["result"]["importWarnings"]
        assert warning.startswith("1 道题的答案与选项不匹配")
        assert "核对题目" in warning
    else:
        assert not job["result"].get("importWarnings")
    assert len(upstream_calls) == (2 if has_conflict else 1)
