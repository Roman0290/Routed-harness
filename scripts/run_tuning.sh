#!/usr/bin/env bash
# Run one configuration on the tuning tasks, one task at a time, in TUNING.md order.
# Usage: scripts/run_tuning.sh <config> <first#> <last#>      e.g. scripts/run_tuning.sh D 1 9
#   A = observe, pinned start on Hydrogen   B = observe on Flash-Lite   D = route (engine 1), starts on Flash-Lite
#   D2 = D + fixes of 11 Dec   D3 = D2 + sub-task tool + latency rule (12 Dec)   E = D3 with engine 2 (features-v1)
#   C (pi-jev-router) and F (another harness) are not supported here (KNOWN_GAPS 5c).
# Stops BEFORE a task if the start model's daily budget (policy requests_per_day minus the host ledger)
# is below MIN_LEFT, so no task is started that the free tier cannot finish.
# Same settings for every config: Pi 1.8.0, max_turns 80, 4 GB memory, prepared Node/Pi folder.
# The task image is pulled FIRST (5 tries): on this slow network Harbor's own pull timed out (TLS
# handshake timeout, 11 Dec). A task whose image will not download is skipped (no quota spent) and
# retried once after the others; a task that ran is never rerun here.
set -uo pipefail
CONFIG=$1; FIRST=$2; LAST=$3
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
DS=/home/romina/Desktop/tenacias/harbor-datasets/swe-rebench-leaderboard/swe-rebench-leaderboard
NVM=/home/romina/Desktop/tenacias/harbor-cache/nvm
MIN_LEFT=${MIN_LEFT:-90}
case $CONFIG in
  A) MODE=observe; MODEL=gemini/gemini-4-hydrogen;    KEY=google/gemini-4-hydrogen;    PER_DAY=20 ;;
  B) MODE=observe; MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;
  D) MODE=route;   MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;
  D2) MODE=route;  MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;  # D + sigfix, Pi retry settings, own turn counter (11 Dec)
  D3) MODE=route;  MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500 ;;  # D2 + sub-tasks + latency rule (12 Dec)
  E)  MODE=route;  MODEL=gemini/gemini-3.5-flash-lite; KEY=google/gemini-3.5-flash-lite; PER_DAY=500; ENGINE=features-v1 ;;
  *) echo "unknown config $CONFIG"; exit 2 ;;
esac
set -a; source ~/.config/trp/keys.env; set +a
export ROUTER_MODE=$MODE ROUTER_ENGINE=${ENGINE:-rules-v1} PYTHONPATH="$ROOT"
LOG=runs/tuning-$CONFIG.log
mapfile -t TASKS < <(python3 -I -c "import json; [print(c['task']) for c in json.load(open('runs/tuning-selection.json'))['chosen']]")
pull_image() {
  local img; img=$(grep -m1 '^FROM ' "$DS/$1/environment/Dockerfile" | awk '{print $2}')
  docker image inspect "$img" >/dev/null 2>&1 && return 0
  for try in 1 2 3 4 5; do
    timeout 3600 docker pull -q "$img" >/dev/null 2>&1 && return 0
    echo "$(date -u +%FT%TZ) pull try $try failed: $img" >> "$LOG"; sleep 30
  done
  return 1
}
ORDER=$(seq "$FIRST" "$LAST"); SKIPPED=""; PASS=1
run_list() {
for i in $1; do
  task=${TASKS[$((i-1))]}
  if ! pull_image "$task"; then
    echo "$(date -u +%FT%TZ) SKIP  #$i $task: image did not download (pass $PASS; no quota used)" | tee -a "$LOG"
    SKIPPED="$SKIPPED $i"; continue
  fi
  used=$(.venv/bin/python -c "from harbor_agent.routed_pi import used_today; print(used_today().get('$KEY', 0))")
  left=$((PER_DAY - used))
  if [ "$left" -lt "$MIN_LEFT" ]; then
    echo "$(date -u +%FT%TZ) STOP before #$i $task: $KEY has $left requests left today (< $MIN_LEFT)" | tee -a "$LOG"; return
  fi
  job="tune$CONFIG-$(printf %02d "$i")-$task"
  echo "$(date -u +%FT%TZ) START #$i $task config=$CONFIG mode=$MODE model=$MODEL ($left left today)" | tee -a "$LOG"
  # Network errors while building the task environment (Docker Hub "TLS handshake timeout" when the build
  # checks the base image tag) happen BEFORE Pi starts: no model call, no quota. Retry those (up to 4 tries).
  for attempt in 1 2 3 4; do
    jobdir="runs/harbor-jobs/tuning-$CONFIG/$job"
    [ -d "$jobdir" ] && mv "$jobdir" "$jobdir.infra-fail-$(date -u +%H%M%S)"
    .venv/bin/harbor run --agent harbor_agent.routed_pi:RoutedPi --model "$MODEL" \
      --ak version=1.8.0 --ak max_turns=80 --ak skip_install=true \
      --mounts "[{\"type\":\"bind\",\"source\":\"$NVM\",\"target\":\"/root/.nvm\",\"read_only\":true}]" \
      -p "$DS/$task" --override-memory-mb 4096 -n 1 -o "runs/harbor-jobs/tuning-$CONFIG" --job-name "$job" \
      > "runs/harbor-jobs/tuning-$CONFIG-$job.log" 2>&1
    if ls "$jobdir"/*/agent/router/trace-0*.jsonl >/dev/null 2>&1; then break; fi   # Pi ran: never retry
    if grep -qE "TLS handshake timeout|failed to resolve source metadata|i/o timeout|connection reset|EOF" "$jobdir"/*/trial.log 2>/dev/null; then
      echo "$(date -u +%FT%TZ) INFRA #$i $task attempt $attempt: network error before Pi started (no quota); retry in 60 s" | tee -a "$LOG"; sleep 60
    else break; fi
  done
  res=$(python3 -I -c "
import json,glob
f=glob.glob('runs/harbor-jobs/tuning-$CONFIG/$job/*/result.json')
r=json.load(open(f[0])) if f else {}
v=(r.get('verifier_result') or {}).get('rewards') or {}
e=(r.get('exception_info') or {}).get('exception_type')
print(f\"reward={v.get('reward')} exception={e}\")" 2>/dev/null)
  echo "$(date -u +%FT%TZ) END   #$i $task $res" | tee -a "$LOG"
done
}
run_list "$ORDER"
if [ -n "$SKIPPED" ]; then R="$SKIPPED"; SKIPPED=""; PASS=2; echo "$(date -u +%FT%TZ) RETRY skipped:$R" | tee -a "$LOG"; run_list "$R"; fi
