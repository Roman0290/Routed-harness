#!/usr/bin/env bash
# Unit tests for the router plugin. No API keys, no network, no cost.
#  1. node --test in the pi-sandbox container (Node 24 runs the .ts files directly).
#  2. miniyaml.check.py: PyYAML (host) must read policy.yaml exactly as our parser does.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
docker run --rm --network none -v "$DIR:/router:ro" -w /router --entrypoint node pi-sandbox:1.8.0 --test "*.test.ts"
python3 "$DIR/miniyaml.check.py"
