"""The tutorial-glossary batch run (scripts/context_terms_eval.py) against a fake backend (#168)."""
import csv
import json

import httpx

from scripts import context_terms_eval

TRANSCRIPT = {
    "segments": [
        {"start": 0, "end": 3, "text": "先添加一个 BooleanModifier",
         "original_text": "先添加一个 boolean modifier",
         "corrections": [{"from": "boolean modifier", "to": "BooleanModifier", "source": "screentext"}]},
        {"start": 3, "end": 5, "text": "再执行 Extrude"},
        {"start": 5, "end": 7, "text": "把网格倒角", "corrections": [{"from": "倒角", "to": "Bevel", "source": "steps"}]},
    ],
}


def backend():
    def handle(request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        if path == "/api/link-jobs" and method == "POST":
            return httpx.Response(200, json={"job_id": "j1", "video": {"title": "Blender 教程", "duration": 60.0}})
        if path == "/api/link-jobs/j1":
            return httpx.Response(200, json={"running": False, "transcript": {"status": "done"}})
        if path == "/api/link-jobs/j1/transcript":
            return httpx.Response(200, json=TRANSCRIPT)
        return httpx.Response(404)
    return httpx.MockTransport(handle)


def test_corrected_lines_and_terms_skip_unchanged_segments():
    lines = context_terms_eval.corrected_lines(TRANSCRIPT)
    assert [line["text"] for line in lines] == ["先添加一个 BooleanModifier", "把网格倒角"]
    assert lines[0]["original"] == "先添加一个 boolean modifier"
    assert context_terms_eval.predicted_terms(TRANSCRIPT) == ["Bevel", "BooleanModifier"]
    assert context_terms_eval.corrected_lines(None) == []
    assert context_terms_eval.predicted_terms({}) == []


def test_term_stats_recall_precision_and_missing_annotation():
    stats = context_terms_eval.term_stats(["BooleanModifier", "Extrude"], ["BooleanModifier", "Bevel"])
    assert stats["recall"] == 0.5
    assert stats["precision"] == 0.5
    assert stats["matched"] == 1
    assert stats["missed"] == ["Bevel"]
    assert stats["extra"] == ["Extrude"]
    none = context_terms_eval.term_stats(["A"], None)
    assert none["recall"] is None and none["precision"] is None and none["extra"] == ["A"]


def test_load_golden_accepts_both_shapes(tmp_path):
    path = tmp_path / "golden.json"
    path.write_text(json.dumps({"V1": ["A", "B"], "V2": {"terms": ["C"]}}), encoding="utf-8")
    assert context_terms_eval.load_golden(path) == {"V1": ["A", "B"], "V2": ["C"]}
    assert context_terms_eval.load_golden(None) == {}


def test_run_one_writes_files_and_scores_the_glossary(tmp_path):
    with httpx.Client(base_url="http://x", transport=backend()) as client:
        row = context_terms_eval.run_one(client, "V1", "https://example.com/BV1", tmp_path,
                                         golden=["BooleanModifier", "Bevel", "Extrude"])
    assert row["segments"] == 3 and row["corrected"] == 2 and row["corrections"] == 2
    assert row["terms"] == "Bevel|BooleanModifier"
    assert row["recall"] == round(2 / 3, 3)
    assert row["precision"] == 1.0
    assert (tmp_path / "V1" / "transcript.json").is_file()
    context = json.loads((tmp_path / "V1" / "context.json").read_text(encoding="utf-8"))
    assert context["terms"] == ["Bevel", "BooleanModifier"]

    summary = context_terms_eval.write_summary([row], tmp_path)
    with summary.open(encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    assert rows[0]["id"] == "V1" and rows[0]["corrected"] == "2"
