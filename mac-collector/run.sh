#!/usr/bin/env bash
# Collect Workday listings from this Mac and hand them to the next hourly run.
#
# Workday shows GitHub's addresses a bot check on nearly every board, so the
# hourly run leaves Workday out (NIGHTJAR_PAUSED_FAMILIES in poll.yml). This
# fetches the same public listings from a home connection and uploads them as one
# file; the next hourly run merges it once and deletes it. If this Mac is off,
# nothing breaks: Workday jobs stay as they were until the next collection.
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
  --collection-out collections/workday.json

healthy=$(uv run --frozen --no-dev python - <<'PY'
from pathlib import Path
from poller.collection import Collection
c = Collection.load(Path("collections/workday.json"))
print(sum(bool(r.health and r.health.healthy) for r in c.results))
PY
)
if [ "$healthy" -eq 0 ]; then
  say "no board answered, nothing uploaded"
  exit 0
fi
gzip -9 -f collections/workday.json
gh release upload "$STORE_TAG" "collections/$ASSET" --clobber
date +%s > .store/last-upload
say "uploaded $healthy boards"
