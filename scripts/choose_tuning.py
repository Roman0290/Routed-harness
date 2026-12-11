"""Choose the tuning set: a reproducible random sample from the Harbor SWE-rebench leaderboard dataset.

Rule (decided 11 Dec 2026, before any tuning):
  1. Pool: tasks of swe-rebench/swe-rebench-leaderboard (windows 2025_01..2026_03, all older than the
     held-out window 15 May - 1 Jul 2026) whose reference fix changes <= 30 lines in <= 2 files.
     (Small fixes keep a free-tier run inside the daily request budget; this biases the set toward easy
     tasks, stated in KNOWN_GAPS.)
  2. Shuffle the pool with seed 20261211.
  3. Walk the shuffled list; keep a task if its repository has < 2 kept tasks and its task-only Docker
     layers are <= 700 MB compressed (the network here is ~1 MB/s; the shared base layers are cached).
  4. macbre__sql-metadata-583 is added first, by hand: it was the smoke-test task (runs 3 and 4).
  5. Stop at 20. The ORDER is the run order: if the free tier runs out, the first N are the ones run.
Usage: python3 scripts/choose_tuning.py <dataset dir>   (needs docker for manifest sizes)
"""
import json
import os
import random
import re
import subprocess
import sys

SEED, MAX_LINES, MAX_FILES, PER_REPO, MAX_TASK_MB, N = 20261211, 30, 2, 2, 700, 20
FIRST = "macbre__sql-metadata-583"


def fix_size(task_dir):
    sol = open(os.path.join(task_dir, "solution", "solve.sh"), encoding="utf-8").read()
    lines = sum(1 for l in sol.splitlines() if l[:1] in "+-" and l[:3] not in ("+++", "---"))
    return lines, len(re.findall(r"^diff --git", sol, re.M))


def image(task_dir):
    for l in open(os.path.join(task_dir, "environment", "Dockerfile"), encoding="utf-8"):
        if l.startswith("FROM "):
            return l.split()[1]


def layers(img):
    out = subprocess.run(["docker", "manifest", "inspect", "-v", img], capture_output=True, text=True, timeout=90)
    d = json.loads(out.stdout)
    d = d[0] if isinstance(d, list) else d
    m = d.get("OCIManifest") or d.get("SchemaV2Manifest")
    return [(l["digest"], l["size"]) for l in m["layers"]]


def main(root):
    tasks = sorted(t for t in os.listdir(root) if os.path.exists(os.path.join(root, t, "solution", "solve.sh")))
    pool = [t for t in tasks if (lambda s: s[0] <= MAX_LINES and s[1] <= MAX_FILES)(fix_size(os.path.join(root, t)))]
    random.Random(SEED).shuffle(pool)
    base = {dg for dg, _ in layers(image(os.path.join(root, FIRST)))}
    chosen, per_repo, log = [], {}, []
    for t in [FIRST] + [t for t in pool if t != FIRST]:
        if len(chosen) == N:
            break
        repo = t.rsplit("-", 1)[0]
        if per_repo.get(repo, 0) >= PER_REPO:
            continue
        try:
            ls = layers(image(os.path.join(root, t)))
        except Exception as e:  # image missing from Docker Hub etc.
            log.append(f"skip {t}: no image manifest ({type(e).__name__})")
            continue
        own_mb = sum(s for dg, s in ls if dg not in base) / 1e6
        if t != FIRST and own_mb > MAX_TASK_MB:
            log.append(f"skip {t}: {own_mb:.0f} MB task layers")
            continue
        lines, files = fix_size(os.path.join(root, t))
        chosen.append({"order": len(chosen) + 1, "task": t, "repo": repo, "fix_lines": lines, "fix_files": files, "new_layers_mb": round(own_mb)})
        per_repo[repo] = per_repo.get(repo, 0) + 1
    print(json.dumps({"rule": __doc__.split("Usage:")[0].strip(), "pool_size": len(pool), "chosen": chosen, "skipped": log}, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
