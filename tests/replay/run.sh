#!/usr/bin/env bash
# Policy replay over the valid tuning traces (config D tasks 1-9 + D2). Offline: no key, no network, no quota.
# Runs the FROZEN decide.ts/policy.ts (mounted read-only) in the pinned pi-sandbox:1.8.0 image.
# Usage: tests/replay/run.sh [key=value]   (default: min_distinct_signals=1)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
CHANGE=${1:-min_distinct_signals=1}
mapfile -t TR < <(ls runs/harbor-jobs/tuning-D/*/*/agent/router/trace-*.jsonl runs/harbor-jobs/tuning-D2/*/*/agent/router/trace-*.jsonl | grep -v infra-fail | sed 's#^#/w/#')
docker run --rm --network none -v "$ROOT/plugin/router:/router:ro" -v "$ROOT:/w" \
  --entrypoint node pi-sandbox:1.8.0 /w/tests/replay/replay.ts /router/policy.yaml "$CHANGE" /w/tests/replay/out "${TR[@]}"
