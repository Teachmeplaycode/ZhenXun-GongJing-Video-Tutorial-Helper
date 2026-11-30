"""Local Qwen3-ASR with forced alignment. Model runtimes are loaded on first use."""
from functools import lru_cache
from importlib.util import find_spec
import math
from pathlib import Path
import platform
import re
import sys
import wave

from ..settings import settings_int
from . import paraformer

TORCH_MODEL = "Qwen/Qwen3-ASR-0.6B"
TORCH_ALIGNER = "Qwen/Qwen3-ForcedAligner-0.6B"
MLX_MODEL = "mlx-community/Qwen3-ASR-0.6B-8bit"
MLX_ALIGNER = "mlx-community/Qwen3-ForcedAligner-0.6B-8bit"
LANGUAGES = dict(zip("zh en yue fr de it ja ko pt ru es".split(),
                     "Chinese English Cantonese French German Italian Japanese Korean Portuguese Russian Spanish".split()))
SENTENCE_END = re.compile(r"[。！？.!?；;][\s”’」』\"')）]*$")


def apple_silicon() -> bool:
    return sys.platform == "darwin" and platform.machine() == "arm64"


def available() -> bool:
    return find_spec("mlx_audio" if apple_silicon() else "qwen_asr") is not None


@lru_cache(maxsize=1)
def cpu_models(model: str, aligner: str, threads: int):
    import torch
    from qwen_asr import Qwen3ASRModel

    torch.set_num_threads(threads)
    return Qwen3ASRModel.from_pretrained(
        model, dtype=torch.float32, device_map="cpu", forced_aligner=aligner,
        forced_aligner_kwargs={"dtype": torch.float32, "device_map": "cpu"},
        max_inference_batch_size=1, max_new_tokens=1536,
    )


@lru_cache(maxsize=1)
def mlx_models(model: str, aligner: str):
    from mlx_audio.stt.utils import load_model

    return load_model(model), load_model(aligner)


def sentence_fragments(text: str, aligned, duration: float) -> list[dict]:
    """Use timed word boundaries and preserve the transcript's intervening punctuation."""
    words = []
    for unit in aligned:
        start, end = float(unit.start_time), float(unit.end_time)
        word = unit.text.strip()
        if word and math.isfinite(start) and math.isfinite(end) and 0 <= start < min(end, duration):
            words.append((start, min(end, duration), word))
    if not words:
        return []

    fragments, pending = [], []
    cursor = 0
    begun = words[0][0]
    previous_end = begun
    for index, (start, end, word) in enumerate(words):
        if pending and (start - previous_end > 0.8 or end - begun > 12):
            fragments.append({"start": begun, "end": previous_end, "text": "".join(pending).strip()})
            pending = []
        if not pending:
            begun = start
        position = text.find(word, cursor)
        if position >= 0:
            following = text.find(words[index + 1][2], position + len(word)) if index + 1 < len(words) else len(text)
            stop = following if following >= 0 else position + len(word)
            token = text[cursor:stop]
            cursor = stop
        else:
            # Alignment can normalize an individual unit; preserve its text and real timestamps.
            token = (" " if pending and word.isascii() else "") + word
        pending.append(token)
        previous_end = end
        if SENTENCE_END.search(token.strip()):
            fragments.append({"start": begun, "end": end, "text": "".join(pending).strip()})
            pending = []
    if pending:
        fragments.append({"start": begun, "end": previous_end, "text": "".join(pending).strip()})
    return fragments


def recognize(path: Path, config: dict[str, str]) -> list[dict]:
    from tempfile import TemporaryDirectory

    import numpy as np

    name = config.get("QWEN_ASR_LOCAL_MODEL") or (MLX_MODEL if apple_silicon() else TORCH_MODEL)
    aligner = config.get("QWEN_ASR_ALIGNER") or (MLX_ALIGNER if apple_silicon() else TORCH_ALIGNER)
    language_name = config.get("ASR_LANGUAGE", "zh").strip().lower()
    language = LANGUAGES.get(language_name)
    if language is None and language_name != "auto":
        raise ValueError("Qwen3 ForcedAligner 不支持指定的转写语言，请改用自动检测或受支持的语言")
    is_mlx = apple_silicon()
    threads = settings_int("ASR_CPU_THREADS", 4, minimum=1, config=config)
    out = []
    with TemporaryDirectory() as tmp:
        for offset, part in paraformer.pieces(path, Path(tmp), split_over=45, part_seconds=35, max_parts=None):
            with wave.open(str(part), "rb") as audio:
                rate = audio.getframerate()
                samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")
            duration = len(samples) / rate
            if not len(samples) or not np.any(np.abs(samples.astype(np.int32)) > 16):
                continue
            if is_mlx:
                engine, align = mlx_models(name, aligner)
                result = engine.generate(str(part), language=language, max_tokens=1536, verbose=False)
                text = result.text.strip()
                if not text:
                    continue
                detected = result.language[0] if isinstance(result.language, list) else result.language
                detected = language or detected
                if not detected or detected.lower() not in {x.lower() for x in LANGUAGES.values()}:
                    raise ValueError("Qwen3 ForcedAligner 不支持自动识别出的语言")
                aligned = align.generate(audio=str(part), text=text, language=detected).items
            else:
                engine = cpu_models(name, aligner, threads)
                result = engine.transcribe(audio=str(part), language=language, return_time_stamps=True)[0]
                text, aligned = result.text.strip(), result.time_stamps
                if not text:
                    continue
            fragments = sentence_fragments(text, aligned or [], duration)
            if not fragments:
                raise ValueError("Qwen3-ASR 返回了文字但无法对齐时间戳")
            out.extend({**row, "start": round(row["start"] + offset, 3),
                        "end": round(row["end"] + offset, 3)} for row in fragments)
    return out
