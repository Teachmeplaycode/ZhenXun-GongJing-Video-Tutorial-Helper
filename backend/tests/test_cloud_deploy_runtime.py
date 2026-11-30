"""Exercise the actual bundle and ASR download scripts without external downloads."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

import pytest

ROOT = Path(__file__).resolve().parents[2]


def test_actual_bundle_includes_loadable_runtime_rules_but_no_private_files(tmp_path):
    output = tmp_path / "new-parent" / "source.tar.gz"
    subprocess.run([sys.executable, str(ROOT / "deploy/huawei/bundle.py"), "--output", str(output)], check=True)
    with tarfile.open(output) as archive:
        names = archive.getnames()
        assert {"gongjing/backend/modules/antifraud/rules.json", "gongjing/deploy/huawei/app.env"} <= set(names)
        # the runtime files the old allowlist of file types missed (2026-11-30): the build failed without the first
        for need in ("front/scripts/prepare-ocr-assets.mjs", "backend/modules/math_render/vendor/katex.min.js",
                     "backend/modules/math_render/vendor/fonts/KaTeX_Main-Regular.woff2",
                     "backend/modules/knowledge/blender_nodes.json", "front/public/brand/guide/idle.webp",
                     "front/public/ocr/LICENSE-PaddleOCR.txt"):
            assert f"gongjing/{need}" in names, need
        assert not any("/backend/data/" in n or "/node_modules/" in n or "/.git/" in n or "/.venv/" in n
                       or Path(n).name.startswith(".env") or Path(n).name == "wechat.txt" for n in names)
        assert not any(n.startswith(("gongjing/backend/tests/", "gongjing/front/e2e/")) for n in names)
        raw = archive.extractfile("gongjing/backend/modules/antifraud/rules.json").read()
    rules = tmp_path / "rules.json"
    rules.write_bytes(raw)
    from modules.antifraud.rules import RuleLibrary
    assert RuleLibrary.load(rules).rules


def test_every_tracked_runtime_file_goes_in(tmp_path):
    """New runtime files get in by themselves: the bundle is what git tracks, less tests and private files."""
    sys.path.insert(0, str(ROOT / "deploy/huawei"))
    import bundle

    output = tmp_path / "b.tar.gz"
    bundle.build_bundle(ROOT, output)
    with tarfile.open(output) as archive:
        names = {n.removeprefix("gongjing/") for n in archive.getnames()}
    runtime = {p for p in bundle.tracked(ROOT)
               if not p.startswith(bundle.SKIP_DIRS) and p != "backend/.env.example"}
    assert runtime - names == set()
    assert not bundle.wanted("backend/.env.local") and not bundle.wanted("backend/data/x.sqlite3")
    assert not bundle.wanted("front/node_modules/a.js") and bundle.wanted("front/scripts/prepare-ocr-assets.mjs")


def test_bundle_default_respects_system_temp_directory(tmp_path):
    env = {"PATH": os.defpath, "TMPDIR": str(tmp_path)}
    subprocess.run([sys.executable, str(ROOT / "deploy/huawei/bundle.py")], env=env, check=True)
    assert (tmp_path / "gongjing-cloud-source.tar.gz").is_file()


def test_download_script_uses_a_throwaway_venv_a_pinned_revision_and_checks_the_files(tmp_path):
    """modelscope never enters the app's venv; the download is pinned and every file checked (no network here)."""
    root = tmp_path / "project"
    (root / "deploy/huawei").mkdir(parents=True)
    for name in ("download-asr.sh", "asr-model.sha256"):
        shutil.copyfile(ROOT / "deploy/huawei" / name, root / "deploy/huawei" / name)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for tool in ("dirname", "mktemp", "rm", "sha256sum", "cat"):
        if shutil.which(tool):
            (bin_dir / tool).symlink_to(shutil.which(tool))
    log, dest = tmp_path / "calls.jsonl", tmp_path / "models" / "small"
    # python3 -m venv makes a venv whose python records each call; the download writes the model files.
    fake = f"""#!{sys.executable}
import json, os, sys
from pathlib import Path
with open({str(log)!r}, 'a') as f: f.write(json.dumps(sys.argv) + '\\n')
if sys.argv[1:3] == ['-m', 'venv']:
    target = Path(sys.argv[3]) / 'bin'; target.mkdir(parents=True)
    (target / 'python').write_text(open(__file__).read()); (target / 'python').chmod(0o755)
elif sys.argv[1:2] == ['-']:
    repo, revision, out = sys.argv[2:]
    Path(out).mkdir(parents=True, exist_ok=True)
    for line in open({str(root / "deploy/huawei/asr-model.sha256")!r}):
        (Path(out) / line.split()[1]).write_text('stand-in')
"""
    (bin_dir / "python3").write_text(fake)
    (bin_dir / "python3").chmod(0o755)
    if not shutil.which("sha256sum"):
        pytest.skip("needs sha256sum")
    done = subprocess.run(["/bin/bash", str(root / "deploy/huawei/download-asr.sh"), str(dest)],
                          env={"PATH": str(bin_dir)}, capture_output=True, text=True)
    calls = [json.loads(line) for line in log.read_text().splitlines()]
    assert calls[0][1:3] == ["-m", "venv"] and "/project/backend/" not in calls[0][3]  # a throwaway venv
    install = next(c for c in calls if "install" in c)
    assert install[-1] == "modelscope" and str(root / "backend") not in install[0]
    download = next(c for c in calls if c[1:2] == ["-"])
    assert download[2:] == ["pengzhendong/faster-whisper-small", "64d190b68b8763d051c645fb876ee6d41e73637b", str(dest)]
    assert done.returncode != 0 and "FAILED" in done.stdout + done.stderr  # the stand-in files don't match the checksums


@pytest.mark.parametrize("downloaded, explicit", [(True, None), (True, "custom-model"), (False, None), (False, "custom-model")])
def test_normal_start_prefers_downloaded_model_and_preserves_override(tmp_path, downloaded, explicit):
    root = tmp_path / "project"
    script = root / "deploy/huawei/start.sh"
    script.parent.mkdir(parents=True)
    shutil.copyfile(ROOT / "deploy/huawei/start.sh", script)
    shutil.copyfile(ROOT / "deploy/huawei/app.env", script.with_name("app.env"))
    local = tmp_path / "downloaded-model"
    if downloaded:
        local.mkdir()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "dirname").symlink_to(shutil.which("dirname"))
    executable = root / "backend/.venv/bin/uvicorn"
    executable.parent.mkdir(parents=True)
    executable.write_text(f"""#!{sys.executable}
import json
import os
import sys
from pathlib import Path

names = ("ASR_MODEL", "ASR_CPU_THREADS", "OCR_THREADS", "KEEP_UPLOADS")
Path(os.environ["CALL_LOG"]).write_text(json.dumps({{"env": {{k: os.environ[k] for k in names}}, "args": sys.argv[1:]}}))
""")
    executable.chmod(0o755)
    log = tmp_path / "started.json"
    env = {"PATH": str(bin_dir), "CALL_LOG": str(log), "ASR_LOCAL_MODEL_DIR": str(local),
           "ASR_CPU_THREADS": "2", "PORT": "17701"}
    if explicit is not None:
        env["ASR_MODEL"] = explicit
    subprocess.run(["/bin/bash", str(script)], env=env, check=True)
    result = json.loads(log.read_text())
    assert result["env"] == {"ASR_MODEL": explicit or (str(local) if downloaded else "small"),
                             "ASR_CPU_THREADS": "2", "OCR_THREADS": "3", "KEEP_UPLOADS": "on"}
    assert result["args"] == ["cloud_app:app", "--host", "0.0.0.0", "--port", "17701"]
