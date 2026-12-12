#!/usr/bin/env bash
# AFTER-THE-FACT replay over the held-out D3 traces (12 Dec). Offline: no key, no network, no quota.
# Same frozen decide.ts/policy.ts as tests/replay/run.sh; only the trace set and the output folder differ.
# It shows when a changed rule WOULD have switched. It cannot show whether a task would then have passed.
# Usage: tests/replay/run_heldout.sh [key=value]   (default: min_distinct_signals=1)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
CHANGE=${1:-min_distinct_signals=1}
mkdir -p tests/replay/out-heldout
mapfile -t TR < <(ls runs/harbor-jobs/heldout-D3/*/*/agent/router/trace-*.jsonl | grep -v infra-fail | sed 's#^#/w/#')
docker run --rm --network none -v "$ROOT/plugin/router:/router:ro" -v "$ROOT:/w" \
  --entrypoint node pi-sandbox:1.8.0 /w/tests/replay/replay.ts /router/policy.yaml "$CHANGE" /w/tests/replay/out-heldout "${TR[@]}"
