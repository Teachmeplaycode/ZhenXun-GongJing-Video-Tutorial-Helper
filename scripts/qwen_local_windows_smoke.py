"""Validate real offline Qwen3-ASR on a Unicode checkout and media path."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

import httpx

from local_launcher_smoke import closed, free_port


ROOT = Path(__file__).resolve().parents[1]
MODELS = {
    "asr": ("Qwen/Qwen3-ASR-0.6B", "5eb144179a02acc5e5ba31e748d22b0cf3e303b0"),
    "aligner": ("Qwen/Qwen3-ForcedAligner-0.6B", "c7cbfc2048c462b0d63a45797104fc9db3ad62b7"),
}
# Mandarin audio from the official Qwen3-ASR usage example. The file is fetched, not vendored.
AUDIO_URL = "https://qianwen-res.oss-cn-beijing.aliyuncs.com/Qwen3-ASR-Repo/asr_zh.wav"
AUDIO_SHA256 = "46dbc998c9d1d48111267c40741dd3200f2e5bcf4075f8c4c97f4451160dce50"
FRAMES = 8


def prepare(assets: Path) -> None:
    from huggingface_hub import snapshot_download

    assets.mkdir(parents=True, exist_ok=True)
    with urlopen(AUDIO_URL, timeout=40) as response:
        audio = response.read()
    assert hashlib.sha256(audio).hexdigest() == AUDIO_SHA256, "Official sample checksum changed"
    (assets / "asr_zh.wav").write_bytes(audio)
    for field, (repo, revision) in MODELS.items():
        print(f"Preparing {repo} at {revision}", flush=True)
        snapshot_download(repo, revision=revision, local_dir=assets / field, token=False,
                          allow_patterns=["*.json", "*.safetensors", "merges.txt"])


def runtime_receipt(data: Path, job_id: str) -> dict:
    for log in sorted((data / "logs").glob("*.jsonl"), reverse=True):
        for line in reversed(log.read_text(encoding="utf-8").splitlines()):
            row = json.loads(line)
            if row.get("event") == "transcript" and row.get("job_id") == job_id:
                return row
    raise AssertionError("Transcription did not write its runtime receipt")


def diagnose_runtime(sample: Path, env: dict[str, str]) -> None:
    """Reveal an offline model error that the user-facing status deliberately abbreviates."""
    source = (
        "import asyncio, sys; from pathlib import Path; "
        "from modules.transcript import asr; "
        "print(asr.backend_name(), asr.model_name(), flush=True); "
        "print(asyncio.run(asr.transcribe(Path(sys.argv[1]))))"
    )
    print("Repeating the public sample directly to diagnose the offline ASR failure", flush=True)
    subprocess.run([sys.executable, "-c", source, str(sample)], cwd=ROOT / "backend", env=env, timeout=180)


def exercise(assets: Path) -> None:
    sample = assets / "asr_zh.wav"
    assert hashlib.sha256(sample.read_bytes()).hexdigest() == AUDIO_SHA256, "Unexpected audio fixture"
    with tempfile.TemporaryDirectory(prefix="帧寻 ASR 验收 ") as temporary:
        directory = Path(temporary)
        movie = directory / "中文 本机识别.mp4"
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi",
            "-i", "color=c=blue:s=160x120:r=8:d=10", "-i", str(sample), "-shortest",
            "-c:v", "mpeg4", "-c:a", "aac", str(movie),
        ], check=True, timeout=20)
        duration = float(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(movie),
        ], text=True))
        api, web = free_port(), free_port()
        while api == web:
            web = free_port()
        data = directory / "中文 数据"
        env = {
            **os.environ, "API_PORT": str(api), "WEB_PORT": str(web), "GONGJING_DATA_DIR": str(data),
            "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "ASR_BACKEND": "auto",
            "ASR_LANGUAGE": "zh", "ASR_CPU_THREADS": "4", "QWEN_LOCAL_RUNTIME": "torch",
            "QWEN_LOCAL_MODEL": str(assets / "asr"), "QWEN_LOCAL_ALIGNER": str(assets / "aligner"),
            "DECISION": "off", "KEEP_UPLOADS": "off",
        }
        options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {}
        with (directory / "services.log").open("w+", encoding="utf-8") as log:
            process = subprocess.Popen([sys.executable, str(ROOT / "start.py"), "--skip-install", "--no-browser"],
                                       cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, **options)
            try:
                with httpx.Client(base_url=f"http://127.0.0.1:{web}", trust_env=False, timeout=10) as client:
                    deadline = time.monotonic() + 90
                    while time.monotonic() < deadline:
                        assert process.poll() is None, "Launcher exited before health check"
                        try:
                            if client.get("/api/health").raise_for_status().json()["ok"]:
                                break
                        except httpx.HTTPError:
                            pass
                        time.sleep(.3)
                    else:
                        raise AssertionError("Launcher did not start the frontend and API proxy")
                    started = time.monotonic()
                    with movie.open("rb") as stream:
                        job = client.post("/api/videos", files={"file": (movie.name, stream, "video/mp4")},
                                          data={"sampling": json.dumps({"frames": FRAMES, "shots": False})},
                                          ).raise_for_status().json()
                    job_id = job["job_id"]
                    route = f"/api/link-jobs/{job_id}"
                    deadline = started + 180
                    while time.monotonic() < deadline:
                        state = client.get(route).raise_for_status().json()
                        if state["transcript"]["status"] not in {"pending", "running"} and not state["running"]:
                            break
                        time.sleep(.5)
                    else:
                        raise AssertionError("Upload did not finish frame sampling and speech transcription")
                    speech = client.get(f"{route}/transcript").raise_for_status().json()
                    if speech["status"] != "done":
                        diagnose_runtime(sample, env)
                    assert speech["status"] == "done", speech["message"]
                    assert state["coverage"]["ok"] == FRAMES and state["screentext"]["status"] == "disabled", state
                    rows = speech["segments"]
                    words = "".join(row["text"] for row in rows)
                    assert "交易" in words and "停滞" in words, rows
                    previous = 0.0
                    for row in rows:
                        assert previous <= row["start"] < row["end"] <= duration + .08, row
                        previous = row["start"]
                    receipt = runtime_receipt(data, job_id)
                    assert receipt["local_runtime"] == "torch" and receipt["parts"] > 0, receipt
                    print(json.dumps({
                        "platform": platform.platform(), "machine": platform.machine(), "torch_threads": 4,
                        "models": MODELS, "audio_sha256": AUDIO_SHA256, "elapsed_s": round(time.monotonic() - started, 2),
                        "audio_s": receipt.get("audio_s"), "asr_ms": receipt.get("asr_ms"), "frames": FRAMES,
                        "segments": rows,
                    }, ensure_ascii=False), flush=True)
            except BaseException:
                log.seek(0)
                print(log.read())
                raise
            finally:
                if process.poll() is None:
                    if os.name == "nt":
                        process.terminate()
                    else:
                        process.send_signal(signal.SIGTERM)
                    process.wait(timeout=30)
                deadline = time.monotonic() + 12
                while not (closed(api) and closed(web)) and time.monotonic() < deadline:
                    time.sleep(.2)
                assert closed(api) and closed(web), "Launcher left a service running"


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("prepare", "run"))
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    (prepare if args.phase == "prepare" else exercise)(args.assets.resolve())
