#!/usr/bin/env bash
# Offline check of the two config-D fixes against a fake Google API (mock-google.mjs). No key, no cost.
# Uses the REAL policy.yaml (tiers flash-lite -> hydrogen). Pi's google provider is pointed at the mock.
#   switch-nofix:  same, signature fix turned off -> hydrogen must get the 400 (the mock reproduces the bug).
#   switch-fixed:  write, failing tests, failing command -> step-up to hydrogen. Hydrogen must get a 200
#                  (before the fix: 400 missing thought_signature, and the agent stopped).
#   503-default:   requests 2-5 answer 503 (4 in a row), Pi default retry (3) -> agent gives up.
#   503-settings:  same 503s, with the Harbor agent's settings.json (8 retries) -> agent finishes.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/tests/google-mock"
SCRIPT='[{"name":"write","args":{"path":"/tmp/fix.py","content":"x = 1\n"}},{"name":"bash","args":{"command":"printf \"FAILED test_x.py::test_a\\n===== 1 failed, 3 passed in 0.1s =====\\n\"; exit 1"}},{"name":"bash","args":{"command":"nosuchcommand_xyz"}}]'
SETTINGS="$("$ROOT/.venv/bin/python" -c 'import json,sys; sys.path.insert(0,sys.argv[1]); from harbor_agent.routed_pi import PI_SETTINGS; print(json.dumps(PI_SETTINGS))' "$ROOT")"
run_case() {
  local name=$1 m503=$2 settings=$3 nofix=${4:-0}
  local out="$T/out/$name"; rm -rf "$out"; mkdir -p "$out"
  local start=$(date +%s)
  docker run --rm --network none \
    -v "$T:/g:ro" -v "$ROOT/plugin/router:/router:ro" -v "$out:/out" \
    -e PI_CODING_AGENT_DIR=/tmp/agent -e PI_ROUTER_TRACE_DIR=/out -e PI_ROUTER_MODE=route \
    -e GEMINI_API_KEY=mock-key -e MOCK_SCRIPT="$SCRIPT" -e MOCK_503="$m503" -e SETTINGS="$settings" -e PI_ROUTER_NO_SIGFIX="$nofix" \
    --entrypoint bash pi-sandbox:1.8.0 -c '
      mkdir -p /tmp/agent
      echo "{\"providers\":{\"google\":{\"baseUrl\":\"http://127.0.0.1:8091\"}}}" > /tmp/agent/models.json
      [ -n "$SETTINGS" ] && echo "$SETTINGS" > /tmp/agent/settings.json
      node /g/mock-google.mjs 2>/out/mock-stderr.txt & sleep 1
      pi --print --provider google --model gemini-3.5-flash-lite --extension /router/index.ts "Fix the bug in fix.py" > /out/pi-output.txt 2> /out/pi-stderr.txt || echo "pi exit $?"
    '
  echo "== $name ($(( $(date +%s) - start ))s): requests (fake Google server)"
  python3 -c 'import json,sys; rs=[json.loads(l) for l in open(sys.argv[1])]; [print("  ", r["request"], r["model"], r["status"], "placeholders="+str(r.get("placeholderSignatures","-"))) for r in rs]' "$out/mock-requests.jsonl"
  python3 - "$out" <<'PY'
import json,sys,glob
for f in glob.glob(sys.argv[1]+"/trace-0*.jsonl"):
    for l in open(f):
        r=json.loads(l)
        if r["kind"]=="decision" and r.get("switch"): print("   switch:", r["rule"], r["from"], "->", r["to"], "turn", r["turn"])
        if r["kind"]=="request" and r.get("signaturesAdded"): print("   signaturesAdded:", r["signaturesAdded"], "on", r["ctxModel"], "turn", r["turn"])
        if r["kind"]=="receipt": print("   receipt: switches", r["switches"], "mix", r["modelMix"])
PY
  echo "   pi final text: $(tail -c 200 "$out/pi-output.txt" | tr '\n' ' ')"
}
run_case switch-nofix "0:0" "" 1
run_case switch-fixed "0:0" ""
run_case 503-default  "2:4" ""
run_case 503-settings "2:4" "$SETTINGS"
