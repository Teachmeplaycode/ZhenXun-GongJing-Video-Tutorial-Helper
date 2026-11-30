import asyncio
from types import SimpleNamespace
import wave

import numpy as np

from modules.transcript import asr, paraformer, qwen_local


def item(text, start, end):
    return SimpleNamespace(text=text, start_time=start, end_time=end)


def test_word_boundaries_preserve_text_and_timestamp():
    words = [item("先", 0.2, 0.5), item("开", 0.5, 0.7), item("Ctrl", 1.6, 1.8),
             item("S", 1.8, 2), item("明", 2.5, 3)]
    assert qwen_local.sentence_fragments("先开。Ctrl+S！明", words, 3) == [
        {"start": 0.2, "end": 0.7, "text": "先开。"},
        {"start": 1.6, "end": 2, "text": "Ctrl+S！"},
        {"start": 2.5, "end": 3, "text": "明"},
    ]


def test_local_chunking_preserves_short_alignment_windows():
    rate = 160
    samples = np.zeros(260 * rate, dtype=np.int16)
    cuts = paraformer.cut_points(samples, rate, 260, split_over=45, part_seconds=35, max_parts=None)
    assert len(cuts) == 7
    assert all(0 < end - start < 45 for start, end in zip([0, *cuts], [*cuts, 260]))


def test_no_recognition_engine_for_a_silent_wave(tmp_path, monkeypatch):
    path = tmp_path / "silent.wav"
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\0" * 32000)

    def fail(*_):
        raise AssertionError("A silent wave does not need a model")
    monkeypatch.setattr(qwen_local, "mlx_models", fail)
    monkeypatch.setattr(qwen_local, "cpu_models", fail)
    assert qwen_local.recognize(path, {}) == []


def test_local_qwen_adapts_results_and_keeps_cleanup(tmp_path, monkeypatch):
    monkeypatch.setenv("ASR_BACKEND", "qwen")
    monkeypatch.setattr(qwen_local, "available", lambda: True)
    monkeypatch.setattr(qwen_local, "recognize", lambda *_: [
        {"start": 1, "end": 2, "text": "打开设置"},
        {"start": 3, "end": 4, "text": "字幕志愿者 李宗盛"},
    ])
    assert asr.available()
    assert asyncio.run(asr.transcribe(tmp_path / "input.wav")) == [asr.Segment(1, 2, "打开设置")]
