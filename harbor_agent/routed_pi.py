"""Harbor agent: Harbor's built-in Pi adapter + the Copperline router plugin.

Harbor 0.28.0's Pi adapter only passes its own extensions (MCP adapter, max-turns)
with --extension and has no option for ours. Pi auto-loads every
<agent dir>/extensions/<name>/index.ts, so this subclass uploads the plugin there
before Pi starts, then runs the unchanged Pi adapter.

Run (from the repo root, so `harbor_agent` is importable):
    ROUTER_MODE=observe harbor run --agent harbor_agent.routed_pi:RoutedPi \
        --model gemini/gemini-3.5-flash-lite -d <dataset> -i <task name>

Model names: give Harbor "gemini/<id>". Harbor 0.28.0 only passes GEMINI_API_KEY into the
container for its provider name "gemini", but Pi 1.8.0 only knows that provider as "google"
("Unknown provider \"gemini\"", tested 10 Dec 2026). model_connection below renames it for Pi.

Environment variables read on the host:
    ROUTER_MODE   observe (default) | route | off
The model pool, floors and rate limits come from plugin/router/policy.yaml (uploaded with the plugin).
"""

from __future__ import annotations

import glob
import json
import os
import shlex
from collections import Counter
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugin" / "router"
PLUGIN_FILES = ("index.ts", "pricing.ts", "policy.ts", "miniyaml.ts", "limiter.ts", "engine.ts", "decide.ts", "sigfix.ts", "subtask.ts", "policy.yaml")
EXTENSION_NAME = "copperline-router"
# Pi's default agent dir (~/.pi/agent) and the one Harbor sets via PI_CODING_AGENT_DIR
# when it writes a custom models.json or MCP config.
HARBOR_ISOLATED_AGENT_DIR = "/tmp/harbor-pi-agent"

# Pi's retry settings (written as settings.json next to the extension). Pi's default is 3 retries at
# 2, 4, 8 s, i.e. it gives up after ~15 s of waits; Google free-tier 503 "UNAVAILABLE" bursts last longer,
# and in config D (11 Dec) 6 of 9 tasks ended on 503s, not on a model decision. With these values Pi waits
# 5, 10, 20, 40, 60, 60, 60, 60 s (~5 min) before giving up. Same for every config, so comparisons stay fair.
PI_SETTINGS = {"retry": {"enabled": True, "maxRetries": 8, "baseDelayMs": 5000, "maxAgentDelayMs": 60000}}


# Where earlier trials' router traces are (the daily-quota ledger reads them).
LEDGER_DIR = os.environ.get("ROUTER_LEDGER_DIR", "runs/harbor-jobs")


def used_today(ledger_dir: str = LEDGER_DIR, now: datetime | None = None) -> dict[str, int]:
    """Requests per model sent since the last midnight US Pacific time (when Google's free-tier daily
    quota resets), counted from the `request` records of earlier trials' router traces.
    Each Harbor trial is a fresh container, so the plugin alone cannot know this."""
    now = now or datetime.now(timezone.utc)
    pt = now.astimezone(ZoneInfo("America/Los_Angeles"))
    day_start = pt.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    counts: Counter[str] = Counter()
    # "*trace-*" also counts sub-task children ("subtrace-d1-...jsonl"): they spend the same daily quota.
    for f in glob.glob(os.path.join(ledger_dir, "**", "agent", "router", "*trace-*.jsonl"), recursive=True):
        with open(f, encoding="utf-8") as fh:
            for line in fh:
                if '"kind":"request"' not in line:
                    continue
                r = json.loads(line)
                t = datetime.fromisoformat(r["t"].replace("Z", "+00:00"))
                if t >= day_start and r.get("ctxModel"):
                    counts[r["ctxModel"]] += 1
    return dict(counts)


# Harbor provider name -> Pi provider name, where they differ.
PI_PROVIDER_NAMES = {"gemini": "google"}


class RoutedPi(Pi):
    @property
    def model_connection(self):
        conn = super().model_connection
        if conn.provider in PI_PROVIDER_NAMES:
            conn = replace(conn, provider=PI_PROVIDER_NAMES[conn.provider])
        return conn

    def _router_config(self) -> dict:
        cfg: dict = {
            "mode": os.environ.get("ROUTER_MODE", "observe"),
            # Decision engine by name (plugin/router/engine.ts): rules-v1 (configs D/D2) or features-v1 (config E).
            "engine": os.environ.get("ROUTER_ENGINE", "rules-v1"),
            # Trace goes into the agent logs dir, which Harbor copies into the trial output.
            "traceDir": str(self.environment_logs_dir / "router"),
            "usedToday": used_today(),
        }
        return cfg

    async def _install_router(self, environment: BaseEnvironment) -> None:
        home = (await self.exec_as_agent(environment, command='printf %s "$HOME"')).stdout.strip()
        targets = [f"{home}/.pi/agent/extensions/{EXTENSION_NAME}",
                   f"{HARBOR_ISOLATED_AGENT_DIR}/extensions/{EXTENSION_NAME}"]
        await self.exec_as_agent(
            environment,
            command="mkdir -p " + " ".join(shlex.quote(t) for t in targets)
            + " " + shlex.quote(str(self.environment_logs_dir / "router")),
        )
        files = {name: (PLUGIN_DIR / name).read_text(encoding="utf-8") for name in PLUGIN_FILES}
        files["router.config.json"] = json.dumps(self._router_config(), indent=2) + "\n"
        settings = json.dumps(PI_SETTINGS, indent=2) + "\n"
        for agent_dir in (f"{home}/.pi/agent", HARBOR_ISOLATED_AGENT_DIR):
            await self._upload_config_text(
                environment, content=settings, remote_path=f"{agent_dir}/settings.json", filename="settings.json"
            )
        for target in targets:
            for name, content in files.items():
                await self._upload_config_text(
                    environment, content=content, remote_path=f"{target}/{name}", filename=name
                )

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        await self._install_router(environment)
        await super().run(instruction, environment, context)
