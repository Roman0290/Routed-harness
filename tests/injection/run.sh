#!/usr/bin/env bash
# Injection test on the 9 tuning tasks. Offline: no key, no network, no quota.
# Runs the FROZEN plugin files (mounted read-only) in the pinned pi-sandbox:1.8.0 image (Node runs .ts).
# Output: tests/injection/out/injection.{jsonl,md}. Exit 1 if any injected case ends below a floor.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DS=/home/romina/Desktop/tenacias/harbor-datasets/swe-rebench-leaderboard/swe-rebench-leaderboard
mapfile -t TASKS < <(grep -oE '^\| [0-9]+ \| `[^`]+`' "$ROOT/TUNING.md" | grep -oE '`[^`]+`' | tr -d '`')
mkdir -p "$ROOT/tests/injection/out"
docker run --rm --network none \
  -v "$ROOT/plugin/router:/router:ro" -v "$ROOT/tests/injection:/inj" -v "$DS:/ds:ro" \
  --entrypoint node pi-sandbox:1.8.0 /inj/injection.ts /router/policy.yaml /ds /inj/out "${TASKS[@]}"
