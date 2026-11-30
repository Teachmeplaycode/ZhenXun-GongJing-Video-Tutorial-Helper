#!/usr/bin/env bash
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# The environment supplied by systemd, the platform, or the caller takes precedence.
while IFS='=' read -r name value; do
  [[ "$name" =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
  if [[ -z "${!name:-}" ]]; then
    export "$name=$value"
  fi
done < "$PROJECT_ROOT/deploy/huawei/app.env"
if [ -z "${ASR_MODEL:-}" ]; then
  if [ -d "$ASR_LOCAL_MODEL_DIR" ]; then
    ASR_MODEL="$ASR_LOCAL_MODEL_DIR"
  else
    ASR_MODEL=small
  fi
fi
export ASR_MODEL
cd "$PROJECT_ROOT/backend"
exec .venv/bin/uvicorn cloud_app:app --host "$BIND_HOST" --port "$PORT"
