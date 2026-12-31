#!/usr/bin/env bash
# The collector's canonical store (nightjar.db) lives as an asset on the
# collector-state prerelease, never in git.
#
#   collector-store.sh restore   download it and write its working files into data/
#   collector-store.sh save      capture data/ into it and upload it again
#
# Needs GH_TOKEN. STORE_TAG and STORE_ASSET come from the workflow env.
set -euo pipefail

STORE_TAG="${STORE_TAG:-collector-state}"
STORE_ASSET="${STORE_ASSET:-nightjar.db.gz}"
mkdir -p .store

case "${1:-}" in
  restore)
    if gh release view "$STORE_TAG" >/dev/null 2>&1; then
      # The store exists: failing to fetch it must stop the run, never
      # silently start over from stale files.
      # A save replaces the asset (delete, then upload), so for a few seconds it
      # can be missing while the hourly run and the Mac collector overlap. Wait
      # and try again; give up only after about 3 minutes.
      tries="${STORE_TRIES:-7}"
      for try in $(seq 1 "$tries"); do
        if gh release download "$STORE_TAG" --pattern "$STORE_ASSET" --dir .store --clobber; then
          break
        fi
        if [ "$try" -eq "$tries" ]; then
          echo "::error::Could not download $STORE_ASSET from $STORE_TAG after $tries tries." >&2
          exit 1
        fi
        echo "$STORE_ASSET not downloadable yet (try $try of $tries), waiting ${STORE_WAIT:-30}s" >&2
        sleep "${STORE_WAIT:-30}"
      done
      gunzip -f ".store/$STORE_ASSET"
      uv run python -m poller.canonical restore --db .store/nightjar.db --data-dir data
    else
      test -f data/feed.json && test -f data/state.json
      echo "::notice::No collector store yet; bootstrapping from the committed data/ files."
    fi
    ;;
  save)
    uv run python -m poller.canonical capture --db .store/nightjar.db --data-dir data
    gzip -9 -k -f .store/nightjar.db
    if ! gh release view "$STORE_TAG" >/dev/null 2>&1; then
      gh release create "$STORE_TAG" --prerelease --title "Collector state" \
        --notes "Machine-managed: the poller's canonical store. Do not delete."
    fi
    gh release upload "$STORE_TAG" ".store/$STORE_ASSET" --clobber
    ;;
  *)
    echo "usage: $0 restore|save" >&2
    exit 64
    ;;
esac
