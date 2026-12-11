#!/usr/bin/env bash
# Install the router into a Pi 1.8.0 agent folder (the folder Pi loads extensions from).
# Usage: scripts/install_plugin.sh [agent dir]     default: $PI_CODING_AGENT_DIR, else ~/.pi/agent
# Copies the same files the Harbor agent uploads (harbor_agent/routed_pi.py PLUGIN_FILES). Tests are not copied.
# Then: pi ...                      routes in "observe" mode by default (logs, never switches)
#       PI_ROUTER_MODE=route pi ... switches models;  PI_ROUTER_MODE=off pi ... pins one model (also /route off)
#       PI_ROUTER_ENGINE=features-v1 pi ...  swaps the engine (rules-v1 default); traces: PI_ROUTER_TRACE_DIR
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}}/extensions/copperline-router"
mkdir -p "$DEST"
FILES=$(python3 -I -c "import ast,sys; t=open(sys.argv[1]).read(); print(' '.join(ast.literal_eval(t.split('PLUGIN_FILES = ',1)[1].split('\n',1)[0])))" "$ROOT/harbor_agent/routed_pi.py")
for f in $FILES; do cp "$ROOT/plugin/router/$f" "$DEST/"; done
echo "installed into $DEST: $FILES"
