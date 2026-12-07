// Test extension: switch model in the middle of an agent run, at the hook named by PROBE_HOOK.
//   PROBE_HOOK=turn_end            -> setModel after turn 0 has finished (after its tool ran)
//   PROBE_HOOK=tool_execution_end  -> setModel while turn 0's tool result is being finalised
// The router plugin's "request" records + the mock server log show which model each request used.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const hook = process.env.PROBE_HOOK ?? "turn_end";
  const target = process.env.PROBE_TARGET ?? "mock/mock-small";
  let done = false;
  const switchNow = async (ctx: any, where: string) => {
    if (done) return;
    done = true;
    const [p, id] = target.split("/");
    const m = ctx.modelRegistry.find(p, id);
    const ok = m ? await pi.setModel(m) : false;
    process.stderr.write(`[switch-probe] setModel(${target}) at ${where} -> ${ok}; ctx.model now ${ctx.model?.provider}/${ctx.model?.id}\n`);
  };
  if (hook === "turn_end") pi.on("turn_end", async (e: any, ctx) => { if (e.turnIndex === 0) await switchNow(ctx, "turn_end#0"); });
  if (hook === "tool_execution_end") pi.on("tool_execution_end", async (_e, ctx) => switchNow(ctx, "tool_execution_end#0"));
}
