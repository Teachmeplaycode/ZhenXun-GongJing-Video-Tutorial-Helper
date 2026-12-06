import asyncio
import io
import json
import zipfile
from xml.sax.saxutils import escape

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
        "explanation": "依原文作答。",
    }


def serialize(questions):
    return json.dumps({"questions": questions, "hasMore": False}, ensure_ascii=False)


def upload_docx(tmp_path, paragraphs, upstream, *, request_id=None):
    docx = io.BytesIO()
    body = "".join(f"<w:p><w:r><w:t>{escape(text)}</w:t></w:r></w:p>" for text in paragraphs)
    with zipfile.ZipFile(docx, "w") as archive:
        archive.writestr("word/document.xml", (
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body>{body}</w:body></w:document>"
        ))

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
        files = {
            "file": ("test-bank.docx", docx.getvalue(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        }
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost") as client:
            if request_id is None:
                response = await client.post("/api/ai/imports", files=files)
            else:
                async def submit():
                    return await client.post("/api/ai/imports", data={"request_id": request_id}, files=files)
                response, repeated = await asyncio.gather(submit(), submit())
                assert repeated.status_code == 202
                assert response.json()["id"] == repeated.json()["id"] == request_id
            assert response.status_code == 202
            job_id = response.json()["id"]
            if task := service.tasks.get(job_id):
                await task
            response = await client.get(f"/api/ai/imports/{job_id}")
            assert response.status_code == 200
            return response.json()

    return asyncio.run(upload())


def model_response(content):
    return httpx.Response(200, json={
        "choices": [{"finish_reason": "stop", "message": {"content": content}}],
    })


def test_repeated_docx_upload_with_request_id_runs_model_once(tmp_path):
    requests = []
    request_id = "51a70509-faaa-41aa-89e6-639767e32a4e"

    def upstream(request):
        requests.append(request)
        return model_response(serialize([choice(1)]))

    job = upload_docx(tmp_path, ["可保留的题干"], upstream, request_id=request_id)
    assert job["status"] == "complete", job["error"]
    assert job["id"] == request_id
    assert len(requests) == 1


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


@pytest.mark.parametrize(("options", "readable_texts"), [
    pytest.param([], [], id="no-options"),
    pytest.param([{"label": "A", "text": "计划"}], ["计划"], id="one-option"),
    pytest.param(
        [{"label": "A", "text": "计划"}, {"label": "A", "text": "协作"}],
        ["计划", "协作"],
        id="duplicate-label",
    ),
    pytest.param(
        [{"label": "A", "text": "计划"}, {"label": "B", "text": None}, None, {"label": "C", "text": "反馈"}],
        ["计划", "反馈"],
        id="malformed-options",
    ),
])
def test_existing_bank_keeps_siblings_and_readable_options_for_review(options, readable_texts):
    originals = [choice(1), {**choice(2), "options": options}, choice(3)]
    raw = serialize(originals)
    questions = normalize_batch(raw)["questions"]

    assert [row["stem"] for row in questions] == [row["stem"] for row in originals]
    assert [row["sourceLabel"] for row in questions] == [row["sourceLabel"] for row in originals]
    assert [row["answer"] for row in questions] == ["B", "", "B"]
    assert [row["answerSource"] for row in questions] == ["source", "missing", "source"]
    assert [row["sourceLabel"] for row in questions if row.get("optionNeedsReview")] == ["选择题 2"]
    assert [row["sourceLabel"] for row in questions if row.get("answerNeedsReview")] == ["选择题 2"]
    assert [option["text"] for option in questions[1]["options"]] == readable_texts
    assert [questions[index]["options"] for index in (0, 2)] == [originals[index]["options"] for index in (0, 2)]
    with pytest.raises(ValueError, match="第 2 题"):
        normalize_batch(raw, generated=True)


@pytest.mark.parametrize("repair_outcome", ["suggested", "invalid", "upstream_error", "not_needed"])
def test_recall_docx_import_rechecks_only_conflicting_answers(tmp_path, repair_outcome):
    source = "选择题库。第 68 题原文参考答案为 B。"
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
        return model_response(content)

    job = upload_docx(tmp_path, [source], upstream)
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


@pytest.mark.parametrize("repair_outcome", ["usable", "duplicate_labels", "invalid_answer"])
def test_recall_repairs_only_deficient_choices_without_replacing_source_options(tmp_path, repair_outcome):
    # The first paragraph crosses the chunk target. The next numbered item starts a new batch.
    chapters = ["1. 第一批。" + "正文" * 3400, "2. 第二批。原文列出 A. 计划 B. 协作 C. 反馈。"]
    deficient = [{"label": "A", "text": "计划"}, {"label": "A", "text": "协作"}]
    originals = [choice(1), choice(2), {**choice(3), "options": deficient}, choice(4)]
    repaired = choice(3)["options"]
    proposal_options = deficient if repair_outcome == "duplicate_labels" else repaired
    proposal_answer = "D" if repair_outcome == "invalid_answer" else "B"
    requests = []

    def upstream(request):
        requests.append(request)
        assert request.url.path == "/v1/chat/completions"
        parts = json.loads(request.content)["messages"][1]["content"]
        if parts[0]["text"] == chapters[0]:
            return model_response(serialize(originals[:1]))
        assert parts[0]["text"] == chapters[1]
        if len(parts) == 2:
            return model_response(serialize(originals[1:]))
        [target] = json.loads(parts[-2]["text"])
        assert target["sourceLabel"] == originals[2]["sourceLabel"]
        assert target["stem"] == originals[2]["stem"]
        assert [option["text"] for option in target["options"]] == ["计划", "协作"]
        return model_response(json.dumps({"repairs": [{
            "id": target["id"], "answer": proposal_answer, "options": proposal_options, "note": "按原文件的选项恢复",
        }]}, ensure_ascii=False))

    job = upload_docx(tmp_path, chapters, upstream)
    assert job["status"] == "complete", job["error"]
    assert job["completedBatches"] == 2
    assert job["questionCount"] == 4
    questions = job["result"]["questions"]
    assert [row["stem"] for row in questions] == [row["stem"] for row in originals]
    assert [row["answer"] for row in questions] == ["B", "B", "", "B"]
    assert [row["sourceLabel"] for row in questions if row.get("optionNeedsReview")] == ["选择题 3"]
    assert [row["sourceLabel"] for row in questions if row.get("answerNeedsReview")] == ["选择题 3"]
    assert [option["text"] for option in questions[2]["options"]] == ["计划", "协作"]
    if repair_outcome == "usable":
        assert questions[2]["suggestedOptions"] == repaired
        assert questions[2]["suggestedAnswer"] == "B"
    else:
        assert not questions[2].get("suggestedOptions")
        assert not questions[2].get("suggestedAnswer")
    assert len(requests) == 3


def test_recall_docx_keeps_readable_rows_when_a_later_batch_fails_validation(tmp_path):
    chapters = ["1. 第一批。" + "正文" * 3400, "2. 无法解析。" + "正文" * 3400, "3. 第三批。"]
    requested = []

    def upstream(request):
        parts = json.loads(request.content)["messages"][1]["content"]
        chapter = chapters.index(parts[0]["text"])
        requested.append(chapter)
        if chapter == 0:
            return model_response(serialize([choice(1), None]))
        if chapter == 1:
            return model_response(serialize([{}]))
        return model_response(json.dumps({"questions": [choice(3)], "hasMore": True}, ensure_ascii=False))

    job = upload_docx(tmp_path, chapters, upstream)
    assert job["status"] == "complete", job["error"]
    assert job["totalBatches"] == 3
    assert job["completedBatches"] == 1
    assert job["questionCount"] == 2
    assert [row["sourceLabel"] for row in job["result"]["questions"]] == ["选择题 1", "选择题 3"]
    batch_warning, row_warning = job["result"]["importWarnings"]
    assert "第 2、3 批未完整整理" in batch_warning
    assert "1 个整理结果缺少可用题目字段" in row_warning
    assert requested == [0, 1, 1, 2]



def test_recall_import_backfills_a_missing_explanation_using_the_existing_key(tmp_path):
    original = "原文已经提供的解析。"
    generated = "多道程序设计允许多项作业同时驻留在内存，通过调度共享系统资源。"
    target = {**choice(1, texts=("实时处理", "多道程序设计", "多重处理")), "explanation": "",
              "stem": "多个作业同时放在主存并共享系统资源，属于哪种技术？"}
    preserved = {**choice(2), "explanation": original}
    figure_only = {**choice(3), "stem": "根据下图判断连接关系。", "explanation": ""}
    requests = []

    def upstream(request):
        system, user = json.loads(request.content)["messages"]
        requests.append(system["content"])
        if len(requests) == 1:
            return model_response(serialize([target, preserved, figure_only]))
        [candidate] = json.loads(user["content"][0]["text"])
        assert candidate["answer"] == "B"
        assert candidate["stem"] == target["stem"]
        assert candidate["options"] == target["options"]
        return model_response(json.dumps({"explanations": [
            {"id": "model-invented-id", "explanation": "不得写入。"},
            {"id": candidate["id"], "explanation": generated, "answer": "A"},
        ]}, ensure_ascii=False))

    job = upload_docx(tmp_path, [target["stem"]], upstream)
    assert job["status"] == "complete", job["error"]
    assert len(requests) == 2
    assert "只输出 JSON 对象" in requests[-1] and "explanations" in requests[-1]
    repaired, unchanged, skipped = job["result"]["questions"]
    assert repaired["answer"] == "B"
    assert repaired["answerSource"] == "source"
    assert repaired["options"] == target["options"]
    assert repaired["explanation"] == generated
    assert repaired["explanationSource"] == "ai"
    assert unchanged["explanation"] == original
    assert "explanationSource" not in unchanged
    assert skipped["explanation"] == ""


def test_recall_import_explanations_stop_soft_after_a_provider_rejection(tmp_path):
    originals = [{**choice(index), "explanation": ""} for index in range(1, 42)]
    requested_batches = []

    def upstream(request):
        system, user = json.loads(request.content)["messages"]
        if '"explanations"' not in system["content"]:
            return model_response(serialize(originals))
        candidates = json.loads(user["content"][0]["text"])
        requested_batches.append(len(candidates))
        if len(requested_batches) == 2:
            return httpx.Response(503, json={"error": {"message": "模拟解析模型暂时不可用"}})
        return model_response(json.dumps({"explanations": [
            {"id": question["id"], "explanation": "依据学科知识和题干。"} for question in candidates
        ]}, ensure_ascii=False))

    job = upload_docx(tmp_path, ["已保存题库"], upstream)
    assert job["status"] == "complete", job["error"]
    assert requested_batches == [20, 20]
    questions = job["result"]["questions"]
    assert len(questions) == 41
    assert all(question["answer"] == "B" for question in questions)
    assert all(question["explanationSource"] == "ai" for question in questions[:20])
    assert all(not question["explanation"] for question in questions[20:])
