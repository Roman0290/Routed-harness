"""Harbor agent: Harbor's built-in Pi adapter + the Copperline router plugin.

Harbor 0.28.0's Pi adapter only passes its own extensions (MCP adapter, max-turns)
with --extension and has no option for ours. Pi auto-loads every
<agent dir>/extensions/<name>/index.ts, so this subclass uploads the plugin there
before Pi starts, then runs the unchanged Pi adapter.

Run (from the repo root, so `harbor_agent` is importable):
    ROUTER_MODE=observe harbor run --agent harbor_agent.routed_pi:RoutedPi \
        --model anthropic/claude-opus-5-5 -d <dataset> -t <task id>

Environment variables read on the host:
    ROUTER_MODE   observe (default) | off
    ROUTER_POOL   comma-separated provider/model list; first = configuration A
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "plugin" / "router"
PLUGIN_FILES = ("index.ts", "pricing.ts")
EXTENSION_NAME = "copperline-router"
# Pi's default agent dir (~/.pi/agent) and the one Harbor sets via PI_CODING_AGENT_DIR
# when it writes a custom models.json or MCP config.
HARBOR_ISOLATED_AGENT_DIR = "/tmp/harbor-pi-agent"


class RoutedPi(Pi):
    def _router_config(self) -> dict:
        cfg: dict = {
            "mode": os.environ.get("ROUTER_MODE", "observe"),
            # Trace goes into the agent logs dir, which Harbor copies into the trial output.
            "traceDir": str(self.environment_logs_dir / "router"),
        }
        if pool := os.environ.get("ROUTER_POOL"):
            cfg["pool"] = [p.strip() for p in pool.split(",") if p.strip()]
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
        for target in targets:
            for name, content in files.items():
                await self._upload_config_text(
                    environment, content=content, remote_path=f"{target}/{name}", filename=name
                )

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        await self._install_router(environment)
        await super().run(instruction, environment, context)
