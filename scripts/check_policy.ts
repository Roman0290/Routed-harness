// Host preflight: load policy.yaml with the plugin's own strict loader (the exact code Pi runs).
// Exit 0 and print the policy hash if it is valid; exit 1 with every problem if not.
// Run: docker run --rm -v $PWD/plugin/router:/router:ro -v $PWD/scripts:/s:ro --entrypoint node pi-sandbox:1.8.0 /s/check_policy.ts /router/policy.yaml
import { readFileSync } from "node:fs";
import { parsePolicy } from "/router/policy.ts";
const file = process.argv[2] ?? "/router/policy.yaml";
try {
  const p = parsePolicy(readFileSync(file, "utf8"));
  console.log(`policy OK: hash ${p.hash}, tiers ${p.tiers.map((t) => `${t.name}=${t.model}`).join(", ")}`);
} catch (e) {
  console.error(`POLICY INVALID (${file}):\n${(e as Error).message}`);
  process.exit(1);
}
