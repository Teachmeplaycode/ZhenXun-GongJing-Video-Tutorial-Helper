import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from modules.study.recall.ai_import import AiImportService, create_ai_router, normalize_question_row


SECRET = "model-fixture-token"


@pytest.fixture
def suggestion_api(tmp_path):
    def create(upstream, **settings):
        service = AiImportService(tmp_path / "ai.sqlite", transport=httpx.MockTransport(upstream))
        service.store.save({
            "provider": "openai", "generator": "api", "baseUrl": "https://model.test/v1",
            "model": "fixture-model", "apiKey": SECRET, **settings,
        })
        app = FastAPI()
        app.include_router(create_ai_router(service))
        return TestClient(app)

    return create


def question(question_id, stem="3 和 5 哪个更大？"):
    return {"id": question_id, "stem": stem, "options": [{"label": "A", "text": "3"}, {"label": "B", "text": "5"}]}


def solve(client, *questions):
    return client.post("/api/ai/answers/suggest", json={"questions": list(questions)})


def model_response(repairs):
    return httpx.Response(200, json={"choices": [{
        "message": {"content": json.dumps({"repairs": repairs}, ensure_ascii=False)},
        "finish_reason": "stop",
    }]})


def test_solves_from_question_and_passage_without_rewriting_choices(suggestion_api):
    numeric = question("numeric")
    context = {**question("context", "表中显示的人数是多少？"), "passage": "选手共 5 人。"}
    missing_figure = question("missing-figure", "根据下图，哪一个值最大？")
    ambiguous = question("ambiguous", "哪一个选项是作者所说的数字？")
    edited = question("edited")

    def upstream(request):
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["authorization"] == f"Bearer {SECRET}"
        body = json.loads(request.content)
        assert body["model"] == "fixture-model"
        system, user = body["messages"]
        assert "直接依据题干" in system["content"]
        assert "缺少必要图表" in system["content"]
        assert json.loads(user["content"][0]["text"]) == [numeric, context, ambiguous, edited]
        return model_response([
            {"id": "numeric", "answer": "Ｂ", "note": "5 大于 3。"},
            {"id": "context", "answer": "5", "note": "原文给出的总人数为 5。"},
            {"id": "missing-figure", "answer": "B"},
            {"id": "unsolicited", "answer": "A"},
            {"id": "edited", "answer": "B", "options": [{"label": "B", "text": "另一个数字"}]},
        ])

    with suggestion_api(upstream) as client:
        response = solve(client, numeric, context, missing_figure, ambiguous, edited)
    assert response.status_code == 200
    assert response.json() == {"suggestions": {
        "numeric": {"suggestedAnswer": "B", "answerRepairNote": "5 大于 3。"},
        "context": {"suggestedAnswer": "B", "answerRepairNote": "原文给出的总人数为 5。"},
    }}


def unexpected_upstream(_request):
    pytest.fail("Request must be handled before accessing the model")


def test_abstains_without_model_access_if_every_question_needs_a_figure(suggestion_api):
    with suggestion_api(unexpected_upstream, apiKey="") as client:
        response = solve(client, question("reference", "如图所示，哪一个结果正确？"),
                         question("docx-marker", "选择对应数值。〔DOCX 题图 F1〕"))
    assert response.status_code == 200
    assert response.json() == {"suggestions": {}}


@pytest.mark.parametrize("questions", [
    [],
    [question(f"q{i}") for i in range(13)],
    [question("repeat"), question("repeat")],
    [question(" ", "非空题干")],
    [question("empty-stem", "   ")],
    [{**question("single-option"), "options": [{"label": "A", "text": "3"}]}],
    [{**question("repeat-label"), "options": [{"label": "A", "text": "3"}, {"label": "Ａ", "text": "5"}]}],
    [{**question("blank-option"), "options": [{"label": "A", "text": "3"}, {"label": "B", "text": "  "}]}],
])
def test_rejects_incomplete_options_and_invalid_batches_before_model_access(suggestion_api, questions):
    with suggestion_api(unexpected_upstream) as client:
        response = solve(client, *questions)
    assert response.status_code == 422


def test_uses_the_saved_local_generator_without_an_api_key(suggestion_api):
    def upstream(request):
        assert request.url == httpx.URL("http://127.0.0.1:11435/api/chat")
        body = json.loads(request.content)
        assert body["model"] == "fixture-ollama"
        assert body["stream"] is False
        assert "authorization" not in request.headers
        return httpx.Response(200, json={"done_reason": "stop", "message": {
            "content": '{"repairs":[{"id":"local","answer":"B"}]}',
        }})

    with suggestion_api(upstream, apiKey="", generator="ollama",
                        ollamaUrl="http://127.0.0.1:11435", ollamaModel="fixture-ollama") as client:
        response = solve(client, question("local"))
    assert response.status_code == 200
    assert response.json() == {"suggestions": {"local": {"suggestedAnswer": "B"}}}


def test_does_not_return_upstream_error_content(suggestion_api):
    def upstream(_request):
        return httpx.Response(401, json={"error": {"message": f"Invalid token: {SECRET}"}})

    with suggestion_api(upstream) as client:
        response = solve(client, question("server-error"))
    assert response.status_code == 502
    assert SECRET not in response.text
    assert "Invalid token" not in response.text


def test_reports_model_timeout_without_returning_model_address(suggestion_api):
    def upstream(request):
        raise httpx.ReadTimeout("Private model transport error", request=request)

    with suggestion_api(upstream) as client:
        response = solve(client, question("timeout"))
    assert response.status_code == 504
    assert response.json() == {"detail": "AI 答案建议超时，请稍后重试"}



def test_explains_the_existing_key_without_returning_a_replacement(suggestion_api):
    existing = {"stem": "下列哪项表示多项作业同时驻留在主存？", "answer": "B",
                "options": [{"label": "A", "text": "实时处理"}, {"label": "B", "text": "多道程序设计"}],
                "passage": "多道程序通过共享处理器和外围设备提升资源利用率。"}
    rationale = "多道程序设计让多项作业同时驻留在主存，通过调度共享系统资源。"

    def upstream(request):
        assert request.url.path == "/v1/chat/completions"
        system, user = json.loads(request.content)["messages"]
        assert "不得改写题目、选项或标准答案" in system["content"]
        assert json.loads(user["content"][0]["text"]) == existing
        return httpx.Response(200, json={"choices": [{
            "message": {"content": json.dumps({"explanation": f"  {rationale}  ", "answer": "A"})},
            "finish_reason": "stop",
        }]})

    with suggestion_api(upstream) as client:
        response = client.post("/api/ai/answers/explain", json=existing)
    assert response.status_code == 200
    assert response.json() == {"explanation": rationale}


@pytest.mark.parametrize("question", [
    {"stem": "选择连接符。", "answer": "×", "hasQuestionFigure": True},
    {"stem": "根据下图判断节点关系。", "answer": "不相邻"},
    {"stem": "阅读原文再判断。", "answer": "成立", "passage": "资料：〔DOCX 题图 F1〕"},
])
def test_explanation_abstains_when_required_images_are_unavailable(suggestion_api, question):
    with suggestion_api(unexpected_upstream, apiKey="") as client:
        response = client.post("/api/ai/answers/explain", json=question)
    assert response.status_code == 200
    assert response.json() == {"explanation": ""}


def test_explanation_supports_open_answers_and_can_abstain(suggestion_api):
    existing = {"stem": "What was the author's motivation?", "options": [], "answer": "To help her sister."}

    def upstream(request):
        _, user = json.loads(request.content)["messages"]
        assert json.loads(user["content"][0]["text"]) == existing
        return httpx.Response(200, json={"choices": [{
            "message": {"content": '{"explanation":""}'}, "finish_reason": "stop",
        }]})

    with suggestion_api(upstream) as client:
        response = client.post("/api/ai/answers/explain", json=existing)
    assert response.status_code == 200
    assert response.json() == {"explanation": ""}


def test_explanation_rejects_invalid_choice_key_without_accessing_the_model(suggestion_api):
    existing = {"stem": "选择选项。", "answer": "C",
                "options": [{"label": "A", "text": "3"}, {"label": "B", "text": "5"}]}
    with suggestion_api(unexpected_upstream) as client:
        response = client.post("/api/ai/answers/explain", json=existing)
    assert response.status_code == 422


def test_import_preserves_an_explicit_ai_explanation_source_only_for_present_explanations():
    row = {"type": "short", "stem": "说明作用。", "options": [], "answer": "减少处理时间。",
           "answerSource": "source", "explanation": "省去重复读取步骤。"}
    original = normalize_question_row(row, 0, False, False)
    generated = normalize_question_row({**row, "explanationSource": "ai"}, 0, False, False)
    empty = normalize_question_row({**row, "explanationSource": "ai", "explanation": " "}, 0, False, False)
    assert "explanationSource" not in original
    assert generated["explanationSource"] == "ai"
    assert generated["answerSource"] == "source"
    assert "explanationSource" not in empty
