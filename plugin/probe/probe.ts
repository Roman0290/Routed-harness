// Day-1 probe: proves Pi loads our extension and shows which hooks fire.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default function (pi: ExtensionAPI) {
  const log = (m: string) => process.stderr.write(`[probe] ${new Date().toISOString()} ${m}\n`);
  log("extension loaded");
  pi.on("session_start", async (e, ctx) => log(`session_start reason=${e.reason} model=${ctx.model?.provider}/${ctx.model?.id}`));
  pi.registerCommand("probe", { description: "probe", handler: async (_a, ctx) => log("command ran") });
}
