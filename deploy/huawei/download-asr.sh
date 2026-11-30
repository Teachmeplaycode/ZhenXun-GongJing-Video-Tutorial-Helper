#!/usr/bin/env bash
# Download the faster-whisper small weights from ModelScope (Hugging Face is unreachable from the cloud).
#   bash deploy/huawei/download-asr.sh [target directory]   (default: $ASR_LOCAL_MODEL_DIR, else the one below)
# modelscope goes into a throwaway venv, not the app's; the repository is pinned to one revision and every
# file is checked against deploy/huawei/asr-model.sha256. Model repository code is never imported or run.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${1:-${ASR_LOCAL_MODEL_DIR:-/root/runtime/gongjing/models/whisper-small}}"
REPO="pengzhendong/faster-whisper-small"
REVISION="64d190b68b8763d051c645fb876ee6d41e73637b"  # master on 2026-11-30 ("upload model", 2024-07-12)
INDEX="${GONGJING_PYPI_INDEX:-https://repo.huaweicloud.com/repository/pypi/simple/}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
python3 -m venv "$TMP/venv"
"$TMP/venv/bin/python" -m pip install --quiet --index-url "$INDEX" modelscope
"$TMP/venv/bin/python" - "$REPO" "$REVISION" "$DEST" <<'PY'
import sys
from modelscope import snapshot_download
repo, revision, dest = sys.argv[1:]
snapshot_download(repo, revision=revision, local_dir=dest, allow_patterns=["*.json", "*.bin", "*.txt"])
PY
(cd "$DEST" && sha256sum -c "$HERE/asr-model.sha256")
echo "faster-whisper small → $DEST (revision ${REVISION:0:8}, checksums ok)"
