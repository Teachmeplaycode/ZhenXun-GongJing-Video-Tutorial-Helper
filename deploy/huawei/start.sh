#!/usr/bin/env bash
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP_ENV="$(cd "$(dirname "$0")" && pwd)/app.env"

# 部署参数只写在 app.env 一处。进程环境里已经设置的变量优先，systemd / 平台启动脚本可以覆盖。
if [ -f "$APP_ENV" ]; then
  while IFS='=' read -r key value; do
    key="${key%%[[:space:]]*}"
    case "$key" in ''|'#'*) continue ;; esac
    case "$key" in *[!A-Za-z0-9_]*) continue ;; esac
    if env | grep -q "^${key}="; then continue; fi
    export "$key=$value"
  done < "$APP_ENV"
else
  echo "start.sh: $APP_ENV 不存在，按进程环境原样启动" >&2
fi

export GONGJING_DATA_DIR="${GONGJING_DATA_DIR:-/root/gongjing-data}"
ASR_LOCAL_MODEL_DIR="${ASR_LOCAL_MODEL_DIR:-/root/runtime/gongjing/models/whisper-small}"
if [ -z "${ASR_MODEL:-}" ]; then
  if [ -d "$ASR_LOCAL_MODEL_DIR" ]; then
    ASR_MODEL="$ASR_LOCAL_MODEL_DIR"
  else
    ASR_MODEL=small
  fi
fi
export ASR_MODEL
cd "$PROJECT_ROOT/backend"
exec .venv/bin/uvicorn cloud_app:app --host "${BIND_HOST:-0.0.0.0}" --port "${PORT:-17080}"
