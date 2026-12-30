#!/usr/bin/env bash
# Back up the hourly run's Workday collection from this Mac.
#
# The hourly run reads Workday through the relay (relay/), but some boards show
# Cloudflare's network a bot check too, and without the relay it can't read
# Workday at all. This reads, from a home connection, only the boards the hourly
# run hasn't read in 3 hours or that refused it, and uploads them as one file;
# the next hourly run merges it once and deletes it. If this Mac is off, nothing
# breaks: those boards' jobs stay as they were until someone reads them.
#
# A board that shows this Mac a bot check is left alone for the run.
set -euo pipefail

REPO="${NIGHTJAR_REPO:-skptre/nightjar}"
export STORE_TAG="${STORE_TAG:-collector-state}"
ASSET="workday.json.gz"
MIN_GAP_SECONDS=$((2 * 60 * 60))
export GH_REPO="$REPO" GH_PROMPT_DISABLED=1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$(dirname "$0")/.."

say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

mkdir -p .store
last=$(cat .store/last-upload 2>/dev/null || echo 0)
if [ "${1:-}" != "--now" ] && [ $(($(date +%s) - last)) -lt "$MIN_GAP_SECONDS" ]; then
  say "collected recently, skipping"
  exit 0
fi

# Right after waking up the network can take a moment.
for try in 1 2 3 4 5 6; do
  curl -sfI -m 10 https://api.github.com >/dev/null && break
  [ "$try" = 6 ] && { say "no network, trying again next time"; exit 0; }
  sleep 20
done

say "collecting Workday"
uv sync --frozen --no-dev --quiet
bash .github/scripts/collector-store.sh restore
rm -f "collections/workday.json" "collections/$ASSET"
uv run --frozen --no-dev python -m poller --collect workday --force --describe \
  --only-stale 180 --collection-out collections/workday.json

read -r boards healthy < <(uv run --frozen --no-dev python - <<'PY'
from pathlib import Path
from poller.collection import Collection
c = Collection.load(Path("collections/workday.json"))
print(len(c.results), sum(bool(r.health and r.health.healthy) for r in c.results))
PY
)
if [ "$boards" -eq 0 ]; then
  say "the hourly run has read every board lately, nothing to back up"
  date +%s > .store/last-upload
  exit 0
fi
if [ "$healthy" -eq 0 ]; then
  say "no board answered, nothing uploaded"
  exit 0
fi
gzip -9 -f collections/workday.json
gh release upload "$STORE_TAG" "collections/$ASSET" --clobber
date +%s > .store/last-upload
say "uploaded $healthy boards"
