"""Check that our strict YAML-subset parser (miniyaml.ts) reads policy.yaml exactly as PyYAML does.

Needs: python3 with PyYAML on the host, Docker image pi-sandbox:1.8.0. Run via plugin/router/test.sh.
"""
import json
import pathlib
import subprocess
import sys

import yaml

here = pathlib.Path(__file__).resolve().parent
policy = here / "policy.yaml"
ours = subprocess.run(
    ["docker", "run", "--rm", "--network", "none", "-v", f"{here}:/router:ro", "--entrypoint", "node",
     "pi-sandbox:1.8.0", "--input-type=module", "-e",
     "import {parseYaml} from '/router/miniyaml.ts'; import {readFileSync} from 'node:fs';"
     "process.stdout.write(JSON.stringify(parseYaml(readFileSync('/router/policy.yaml','utf8'))))"],
    check=True, capture_output=True, text=True,
).stdout
theirs = yaml.safe_load(policy.read_text(encoding="utf-8"))
if json.loads(ours) != theirs:
    print("MISMATCH between miniyaml.ts and PyYAML on policy.yaml")
    print("ours:  ", ours)
    print("pyyaml:", json.dumps(theirs))
    sys.exit(1)
print("ok: miniyaml.ts and PyYAML read policy.yaml the same way")
