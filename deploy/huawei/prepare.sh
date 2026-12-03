#!/usr/bin/env bash
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
command -v ffmpeg >/dev/null || { echo '请先通过系统包管理器安装 ffmpeg（含 ffprobe）'; exit 1; }
INDEX="${GONGJING_PYPI_INDEX:-https://repo.huaweicloud.com/repository/pypi/simple/}"
cd "$PROJECT_ROOT/backend"
# Both paths install exactly what backend/uv.lock pins (cloud extra, no dev tools), so the cloud runs the
# versions CI and the Docker image run. [tool.uv] exclude-dependencies in pyproject.toml keeps rapidocr's
# opencv-python (needs libGL, and collides with the project's opencv-python-headless: both ship cv2) out.
if command -v uv >/dev/null; then
  # --frozen: install from the lock as it is, never re-resolve or rewrite it.
  UV_DEFAULT_INDEX="${UV_DEFAULT_INDEX:-$INDEX}" uv sync --frozen --python python3 --extra cloud --no-dev --system-certs
else
  # No uv (the Huawei sandbox): the same lock, exported to deploy/huawei/requirements-cloud.txt
  # (`uv export --frozen --extra cloud --no-dev --no-hashes --no-emit-project`; a test fails when it is stale).
  # It lists every package with its version, so --no-deps installs exactly that and nothing else —
  # rapidocr can't pull the libGL opencv-python. Verified without libGL on openEuler aarch64 (2026-10-20).
  python3 -m venv .venv
  .venv/bin/pip install --index-url "$INDEX" --progress-bar off --upgrade pip
  .venv/bin/pip install --index-url "$INDEX" --progress-bar off --no-deps -r "$PROJECT_ROOT/deploy/huawei/requirements-cloud.txt"
  .venv/bin/python -c "import cv2, rapidocr_onnxruntime, faster_whisper" || { echo '依赖装好了但导入失败，请检查上面的 pip 输出'; exit 1; }
fi
cd "$PROJECT_ROOT/front"
npm ci --no-audit --no-fund
# Served from the site root by cloud_app.py, API on the same origin: both bases empty on purpose. Every
# real session has a job, so its requests go to this backend; only the built-in offline sample (no job)
# answers from front/src/api/mock.js.
VITE_BASE=/ VITE_API_BASE= npm run build
