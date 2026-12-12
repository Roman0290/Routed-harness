#!/usr/bin/env bash
# Engine comparison on the 20 tuning + 5 held-out task texts. Offline: no key, no network, no quota.
# Runs the FROZEN plugin files read-only in the pinned pi-sandbox:1.8.0 image. Output: tests/engines/out/.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DS=/home/romina/Desktop/tenacias/harbor-datasets/swe-rebench-leaderboard/swe-rebench-leaderboard
mapfile -t TUN < <(grep -oE '^\| [0-9]+ \| `[^`]+`' "$ROOT/TUNING.md" | grep -oE '`[^`]+`' | tr -d '`' | sed 's/^/tuning:/')
mapfile -t HELD < <(grep -oE '^[0-9]+\. [A-Za-z0-9_.-]+' "$ROOT/HELDOUT.md" | awk '{print "heldout:"$2}')
docker run --rm --network none \
  -v "$ROOT/plugin/router:/router:ro" -v "$ROOT/tests/engines:/eng" -v "$DS:/ds:ro" \
  --entrypoint node pi-sandbox:1.8.0 /eng/compare.ts /router/policy.yaml /ds /eng/out "${TUN[@]}" "${HELD[@]}"
