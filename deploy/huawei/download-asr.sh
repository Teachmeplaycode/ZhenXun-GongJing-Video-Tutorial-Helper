#!/usr/bin/env bash
# Provision the faster-whisper small weights from pinned ModelScope files.
#   bash deploy/huawei/download-asr.sh [target directory]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${1:-${ASR_LOCAL_MODEL_DIR:-/root/runtime/gongjing/models/whisper-small}}"
REPO="pengzhendong/faster-whisper-small"
REVISION="64d190b68b8763d051c645fb876ee6d41e73637b"  # "upload model", 2024-07-12
MANIFEST="$HERE/asr-model.sha256"
if [ -d "$DEST" ] && (cd "$DEST" && sha256sum --status -c "$MANIFEST"); then
  echo "faster-whisper small already verified at $DEST"
  exit 0
fi
mkdir -p "$DEST"
TMP="$(mktemp -d "$DEST/.asr-download.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
# The repository endpoint takes the immutable commit directly. The SDK revision
# resolver only accepts branch or tag names on some releases.
ENDPOINT="https://modelscope.cn/api/v1/models/$REPO/repo"
while read -r _ name; do
  echo "Downloading $name"
  curl --fail --location --silent --show-error --retry 2 --connect-timeout 10 \
    --output "$TMP/$name" "$ENDPOINT?Revision=$REVISION&FilePath=$name"
done < "$MANIFEST"
(cd "$TMP" && sha256sum -c "$MANIFEST")
while read -r _ name; do
  mv "$TMP/$name" "$DEST/$name"
done < "$MANIFEST"
echo "faster-whisper small → $DEST (revision ${REVISION:0:8}, checksums ok)"
