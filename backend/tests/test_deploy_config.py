"""The linyi.work deployment files agree with each other and with the lock (deploy/linyi/)."""
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LINYI = ROOT / "deploy" / "linyi"
DOCKERFILE = (LINYI / "Dockerfile").read_text()
COMPOSE = (LINYI / "compose.yaml").read_text()


def app_env() -> dict[str, str]:
    lines = (LINYI / "app.env").read_text().splitlines()
    return dict(ln.split("=", 1) for ln in lines if ln.strip() and not ln.lstrip().startswith("#"))


def dockerfile_env() -> set[str]:
    names = set()
    for block in re.findall(r"^ENV (.+?)(?<!\\)$", DOCKERFILE, flags=re.M | re.S):
        names.update(re.findall(r"([A-Z_]+)=", block))
    return names


def test_the_browser_baked_in_early_is_the_version_the_lock_pins():
    lock = tomllib.loads((ROOT / "backend" / "uv.lock").read_text())
    locked = next(p["version"] for p in lock["package"] if p["name"] == "playwright")
    assert f"ARG PLAYWRIGHT_VERSION={locked}" in DOCKERFILE, "update PLAYWRIGHT_VERSION in deploy/linyi/Dockerfile"


def test_each_setting_has_one_home():
    """Deployment settings live in app.env; the image only sets paths. A name in both is a conflict waiting."""
    image, settings = dockerfile_env(), set(app_env())
    assert not image & settings, f"set in both the Dockerfile and app.env: {image & settings}"
    compose_env = set(re.findall(r"^      ([A-Z_]+):", COMPOSE, flags=re.M))
    assert not compose_env & settings, f"set in both compose.yaml and app.env: {compose_env & settings}"
    assert {"PUBLIC_DEMO", "ASR_BACKEND", "OCR_BACKEND",
            "ASR_CPU_THREADS", "OCR_THREADS", "OCR_SLOTS", "OCR_READ_SLOTS",
            "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "KEEP_UPLOADS"} <= settings
    assert "PUBLIC_DEMO" not in image


def test_only_the_gateway_may_forward_and_shutdown_waits_for_answers():
    assert '"*"' not in DOCKERFILE and "forwarded-allow-ips" not in DOCKERFILE
    allowed = app_env()["FORWARDED_ALLOW_IPS"].split(",")
    assert "*" not in allowed and "127.0.0.1" in allowed
    graceful = int(re.search(r'"--timeout-graceful-shutdown", "(\d+)"', DOCKERFILE)[1])
    stop = int(re.search(r"stop_grace_period: (\d+)s", COMPOSE)[1])
    assert graceful >= 30 and stop > graceful
    assert 'max-size: "20m"' in COMPOSE


def test_the_build_context_keeps_secrets_and_local_installs_out():
    ignored = (ROOT / ".dockerignore").read_text().split()
    for path in ("**/.env", "**/.env.*", "backend/data", "backend/.venv", "front/node_modules", ".git"):
        assert path in ignored, path
