"""Freeze record for the held-out runs (a git tag needs a commit, and the user commits, so we record
file fingerprints instead). `freeze.py` writes runs/freeze.json; `freeze.py --check` exits 1 if any
frozen file changed, was removed, or a new plugin file appeared. scripts/run_heldout.sh runs the check
first and refuses to start if it fails."""
import hashlib, json, sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "runs" / "freeze.json"
FIXED = ["harbor_agent/routed_pi.py", "scripts/run_heldout.sh", "scripts/check_policy.ts", "HELDOUT.md"]


def files() -> list[str]:
    plugin = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "plugin" / "router").iterdir()
                    if p.suffix in (".ts", ".yaml") and not p.name.endswith(".test.ts"))
    return plugin + FIXED


def digest(rel: str) -> str:
    return hashlib.sha256((ROOT / rel).read_bytes()).hexdigest()


if "--check" in sys.argv:
    if not OUT.exists():
        sys.exit("no freeze record (runs/freeze.json): run scripts/freeze.py first")
    rec = json.loads(OUT.read_text())["files"]
    now = {f: digest(f) for f in files()}
    bad = [f"changed: {f}" for f in rec if f in now and now[f] != rec[f]]
    bad += [f"removed: {f}" for f in rec if f not in now]
    bad += [f"new, not frozen: {f}" for f in now if f not in rec]
    if bad:
        sys.exit("FREEZE BROKEN since " + json.loads(OUT.read_text())["frozen_at"] + ":\n  " + "\n  ".join(bad))
    print(f"freeze OK: {len(rec)} files match runs/freeze.json")
else:
    rec = {"frozen_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "note": "No plugin, policy or agent changes after this point. Held-out runs check this first.",
           "files": {f: digest(f) for f in files()}}
    OUT.write_text(json.dumps(rec, indent=2) + "\n")
    print(f"frozen {len(rec['files'])} files at {rec['frozen_at']} -> {OUT.relative_to(ROOT)}")
