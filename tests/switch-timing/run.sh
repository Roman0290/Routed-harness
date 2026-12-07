#!/usr/bin/env bash
# Does a model change made DURING an agent run take effect at the next LLM call?
# Runs Pi 1.8.0 in the pi-sandbox container against a local fake model server (no API key, no cost).
# Usage: tests/switch-timing/run.sh [turn_end|tool_execution_end]
set -euo pipefail
HOOK="${1:-turn_end}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/tests/switch-timing/out/$HOOK"
rm -rf "$OUT" && mkdir -p "$OUT"
docker run --rm \
  -v "$ROOT/tests/switch-timing:/t:ro" \
  -v "$ROOT/plugin/router:/router:ro" \
  -v "$OUT:/out" \
  -e PI_CODING_AGENT_DIR=/tmp/agent -e PI_ROUTER_TRACE_DIR=/out -e PROBE_HOOK="$HOOK" \
  --entrypoint bash pi-sandbox:1.8.0 -c '
    mkdir -p /tmp/agent && cp /t/agent/models.json /tmp/agent/
    node /t/mock-server.mjs & sleep 1
    pi --print --provider mock --model mock-big \
       --extension /router/index.ts --extension /t/switch-probe.ts \
       "Run echo hello twice, then say done." > /out/pi-output.txt 2> /out/pi-stderr.txt || echo "pi exit $?"
  '
echo "== mock server: model per request"; cat "$OUT/mock-requests.jsonl"
echo "== router trace: request records"; grep -h '"kind":"request"\|"kind":"model_select"' "$OUT"/trace-*.jsonl
echo "== probe"; grep switch-probe "$OUT/pi-stderr.txt" || true
