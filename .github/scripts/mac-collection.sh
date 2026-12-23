#!/usr/bin/env bash
# Workday results collected on a home connection (mac-collector/run.sh) wait as an
# asset on the collector-state release. Each file is merged once, then deleted:
# merging the same one again would count one observation as several.
#
#   mac-collection.sh fetch   put it at mac/workday.json, if there is a usable one
#   mac-collection.sh done    delete the file that was fetched (never a newer one)
#
# Needs GH_TOKEN and GH_REPO. A missing, old or broken file is never an error.
set -euo pipefail

STORE_TAG="${STORE_TAG:-collector-state}"
ASSET="workday.json.gz"
MAX_AGE_SECONDS=$((24 * 60 * 60))

case "${1:-}" in
  fetch)
    mkdir -p mac
    rm -f mac/*
    found=$(gh api "repos/$GH_REPO/releases/tags/$STORE_TAG" --jq \
      ".assets[] | select(.name == \"$ASSET\" and .state == \"uploaded\")
       | \"\(.id) \((now - (.updated_at | fromdateiso8601)) | floor)\"")
    if [ -z "$found" ]; then
      echo "No new Workday collection; Workday jobs stay as they are."
      exit 0
    fi
    read -r id age <<< "$found"
    echo "$id" > mac/asset-id
    if [ "$age" -gt "$MAX_AGE_SECONDS" ]; then
      echo "::warning::The waiting Workday collection is over a day old; dropped."
      exit 0
    fi
    if gh api -H "Accept: application/octet-stream" "repos/$GH_REPO/releases/assets/$id" \
        > "mac/$ASSET" && gunzip -f "mac/$ASSET" \
        && uv run python -m poller.tools.check_collection mac/workday.json workday; then
      echo "Workday collection from $((age / 60)) minutes ago will be merged."
    else
      rm -f mac/workday.json "mac/$ASSET"
      echo "::warning::The waiting Workday collection could not be read; dropped."
    fi
    ;;
  done)
    [ -f mac/asset-id ] || exit 0
    gh api -X DELETE "repos/$GH_REPO/releases/assets/$(cat mac/asset-id)" \
      || echo "::warning::Could not delete the merged Workday collection."
    ;;
  *)
    echo "usage: $0 fetch|done" >&2
    exit 64
    ;;
esac
