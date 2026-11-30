#!/usr/bin/env bash
# Runs on the server as the forced command of the GitHub deploy key (see deploy/linyi/README.md), or by
# hand with an archive on stdin: git archive --add-virtual-file=REVISION:<sha> HEAD backend front deploy | gzip
#
#   1. build zhenxun:<sha> from the new code while the running container keeps serving (a failed build
#      changes nothing);
#   2. wait for imports and answers in flight to finish (GET /api/internal/busy inside the container),
#      at most ZHENXUN_DRAIN_WAIT seconds, then go on and say so;
#   3. point zhenxun:current at the new image and zhenxun:previous at the old one, and restart;
#   4. check it: the container's deep health check (data, database, archive, ffmpeg), then the public
#      address through the gateway must answer with this commit and serve the page's assets;
#   5. if anything fails, zhenxun:previous becomes :current again and starts: no rebuild, no download.
# Keeps deploy/linyi/.env and the data volume; logs each deployment to ~/.zhenxun-deploys.log.
set -euo pipefail
trap '' HUP PIPE  # a dropped connection must not stop a swap half way
APP="$HOME/projects/zhenxun"
NEW="$APP.new"
PREV="$APP.prev"
COMPOSE="deploy/linyi/compose.yaml"
PUBLIC="${ZHENXUN_PUBLIC_URL:-https://linyi.work/ZhenXun}"
DRAIN_WAIT="${ZHENXUN_DRAIN_WAIT:-600}"
KEEP="${ZHENXUN_KEEP_IMAGES:-5}"
HISTORY="$HOME/.zhenxun-deploys.log"
exec 9>"$HOME/.zhenxun-deploy.lock"
flock 9

say() { echo "[$(date -u +%FT%TZ)] $*"; }
compose() { local dir="$1"; shift; sudo env ZHENXUN_TAG="${ZHENXUN_TAG:-current}" APP_VERSION="$REV" docker compose -f "$dir/$COMPOSE" "$@"; }
image() { sudo docker image inspect "zhenxun:$1" >/dev/null 2>&1; }

rm -rf "$NEW"
mkdir -p "$NEW"
tar -xzf - -C "$NEW"
[ -f "$APP/deploy/linyi/.env" ] && cp -p "$APP/deploy/linyi/.env" "$NEW/deploy/linyi/.env"
REV="$(tr -d '[:space:]' < "$NEW/REVISION" 2>/dev/null || true)"
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || REV="manual-$(date -u +%Y%m%d%H%M%S)"
say "deploying $REV"

# 1. Build beside the running container.
if ! ZHENXUN_TAG="$REV" compose "$NEW" build; then
  say "build failed: nothing was switched, $(sudo docker inspect -f '{{.Config.Image}}' zhenxun 2>/dev/null || echo 'the old container') keeps running" >&2
  echo "$(date -u +%FT%TZ) build-failed $REV" >> "$HISTORY"
  exit 1
fi

# 2. Let what is in flight finish.
waited=0
while [ "$waited" -lt "$DRAIN_WAIT" ]; do
  state="$(sudo docker exec zhenxun python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/api/internal/busy', timeout=5).read().decode())" 2>/dev/null || echo '{"busy": false}')"
  case "$state" in *'"busy": true'*|*'"busy":true'*) ;; *) break ;; esac
  [ "$waited" -eq 0 ] && say "waiting for work in flight: $state"
  sleep 10
  waited=$((waited + 10))
done
[ "$waited" -ge "$DRAIN_WAIT" ] && say "still busy after ${DRAIN_WAIT}s: switching anyway" >&2

# 3. Switch.
if image current; then sudo docker tag zhenxun:current zhenxun:previous
elif image latest; then sudo docker tag zhenxun:latest zhenxun:previous  # before images carried commits
fi
sudo docker tag "zhenxun:$REV" zhenxun:current
rm -rf "$PREV"
[ -d "$APP" ] && mv "$APP" "$PREV"  # the very first deployment has nothing to keep
mv "$NEW" "$APP"

healthy() {
  for _ in $(seq 1 40); do
    [ "$(sudo docker inspect -f '{{.State.Health.Status}}' zhenxun 2>/dev/null)" = healthy ] && return 0
    sleep 3
  done
  say "the container's deep health check did not pass" >&2
  return 1
}
public() {  # through the gateway: this commit answers, and the page's assets are on the right path
  local path="${PUBLIC#*://}"; path="/${path#*/}"
  for _ in $(seq 1 10); do
    if curl -fsS --max-time 10 "$PUBLIC/api/health" | grep -q "\"version\": *\"$REV\"" \
      && curl -fsS --max-time 10 "$PUBLIC/" | grep -q "${path%/}/assets/"; then return 0; fi
    sleep 3
  done
  say "$PUBLIC does not answer as $REV" >&2
  return 1
}

if compose "$APP" up -d --no-build && healthy && public; then
  say "deployed: $REV"
  echo "$(date -u +%FT%TZ) deployed $REV" >> "$HISTORY"
  tail -n 50 "$HISTORY" > "$HISTORY.tmp" && mv "$HISTORY.tmp" "$HISTORY"
  # Keep the newest $KEEP commit images (and whatever :current / :previous point at); leave hand-made tags.
  keep="$(sudo docker image inspect -f '{{.Id}}' zhenxun:current zhenxun:previous 2>/dev/null || true)"
  sudo docker images zhenxun --format '{{.CreatedAt}}|{{.Tag}}|{{.ID}}' | sort -r \
    | awk -F'|' '$2 ~ /^([0-9a-f]{40}|manual-[0-9]+)$/' | tail -n +"$((KEEP + 1))" \
    | while IFS='|' read -r _ tag id; do
        case "$keep" in *"$id"*) ;; *) sudo docker rmi "zhenxun:$tag" >/dev/null 2>&1 || true ;; esac
      done
  sudo docker image prune -f >/dev/null
  exit 0
fi

# 5. Back to the previous image: a re-tag and a restart.
say "deploy failed: putting the previous version back" >&2
echo "$(date -u +%FT%TZ) rolled-back $REV" >> "$HISTORY"
rm -rf "$APP.failed"
mv "$APP" "$APP.failed"
[ -d "$PREV" ] || { say "no previous version to go back to (first deployment)" >&2; exit 1; }
mv "$PREV" "$APP"
image previous && sudo docker tag zhenxun:previous zhenxun:current
compose "$APP" up -d --no-build
say "previous version running again"
exit 1
