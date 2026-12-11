#!/usr/bin/env bash
# Live check of engine 1 + policy decisions inside Pi 1.8.0 (pi-sandbox) against the local fake model
# server. No API key, no network, no cost. Policy: tests/limiter-live/policy.mock.yaml
# (tier cheap = mock/mock-small, tier strong = mock/mock-big; Pi starts on mock-small).
#   stepup-route:   edit, then tests fail, then a command errors -> 2 different signals -> step-up;
#                   the NEXT request must go to mock-big.
#   stepup-observe: same, mode observe -> decision logged as "would switch", every request stays mock-small.
#   floor-review:   "Please review this PR" -> floor review-and-plan -> the FIRST request goes to mock-big.
#   off:            ROUTER off -> pinned tier strong -> the FIRST request goes to mock-big.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/tests/routing-live"
SCRIPT='[{"name":"write","args":{"path":"/tmp/fix.py","content":"x = 1\n"}},{"name":"bash","args":{"command":"printf \"FAILED test_x.py::test_a\\n===== 1 failed, 3 passed in 0.1s =====\\n\"; exit 1"}},{"name":"bash","args":{"command":"nosuchcommand_xyz"}}]'
run_case() {
  local name=$1 mode=$2 prompt=$3 script=$4
  local out="$T/out/$name"; rm -rf "$out"; mkdir -p "$out"
  docker run --rm --network none \
    -v "$ROOT/tests/switch-timing:/t:ro" -v "$ROOT/plugin/router:/router:ro" -v "$ROOT/tests/limiter-live:/lt:ro" -v "$out:/out" \
    -e PI_CODING_AGENT_DIR=/tmp/agent -e PI_ROUTER_TRACE_DIR=/out -e PI_ROUTER_POLICY=/lt/policy.mock.yaml \
    -e PI_ROUTER_MODE="$mode" -e MOCK_SCRIPT="$script" -e PROMPT="$prompt" \
    --entrypoint bash pi-sandbox:1.8.0 -c '
      mkdir -p /tmp/agent && cp /t/agent/models.json /tmp/agent/
      node /t/mock-server.mjs 2>/dev/null & sleep 1
      pi --print --provider mock --model mock-small --extension /router/index.ts "$PROMPT" > /out/pi-output.txt 2> /out/pi-stderr.txt || echo "pi exit $?"
    '
  echo "== $name ($mode): model per request (fake server)"
  python3 -c 'import json,sys; rs=[json.loads(l) for l in open(sys.argv[1])]; print(" ".join(str(r["request"])+":"+r["model"] for r in rs))' "$out/mock-requests.jsonl"
  echo "== $name: decisions"
  python3 -c '
import json,sys,glob
for f in glob.glob(sys.argv[1]+"/trace-0*.jsonl"):
    for l in open(f):
        r=json.loads(l)
        if r["kind"] in ("decision","signal","signal_ignored","engine"):
            print(" ", r["kind"], {k:r.get(k) for k in ("turn","stage","rule","switch","applied","to","why","signal","note","taskKind","proposedTier") if r.get(k) is not None})
' "$out"
}
run_case stepup-route   route   "Fix the bug in fix.py" "$SCRIPT"
run_case stepup-observe observe "Fix the bug in fix.py" "$SCRIPT"
run_case floor-review   route   "Please review this PR for problems." ""
run_case off            off     "Fix the bug in fix.py" ""
