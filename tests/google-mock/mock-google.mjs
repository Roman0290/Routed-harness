// Fake Google Gemini API (streamGenerateContent, SSE). No real model, no key, no network.
// Acts like the real service in the two ways that broke config D (11 Dec 2026):
//  1. HTTP 400 "Function call is missing a thought_signature" when any functionCall part in the
//     history has no thoughtSignature (real Gemini 3+ behaviour).
//  2. MOCK_503="from:count" answers requests from..from+count-1 with 503 UNAVAILABLE.
// Each answer carries a base64 thoughtSignature tied to the model, like the real one (Pi keeps only valid
// base64 signatures, and only for the model that made them).
// Tool calls come from MOCK_SCRIPT (a JSON list, one per turn), then the model answers "done".
// Every request is logged to MOCK_LOG with its model and status.
import http from "node:http";
import { appendFileSync } from "node:fs";

const OUT = process.env.MOCK_LOG ?? "/out/mock-requests.jsonl";
const [f503, c503] = (process.env.MOCK_503 ?? "0:0").split(":").map(Number);
const script = JSON.parse(process.env.MOCK_SCRIPT ?? "[]");
let n = 0;

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    n++;
    const model = (req.url.match(/models\/([^:/?]+)/) ?? [])[1] ?? "?";
    const j = JSON.parse(body || "{}");
    const contents = j.contents ?? [];
    const log = (o) => appendFileSync(OUT, JSON.stringify({ request: n, model, t: new Date().toISOString(), ...o }) + "\n");
    const fail = (status, code, message) => {
      log({ status });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: status, message, status: code } }));
    };
    if (n >= f503 && n < f503 + c503) return fail(503, "UNAVAILABLE", "The model is overloaded. Please try again later.");
    const unsigned = contents.flatMap((c, ci) => (c.role === "model" ? (c.parts ?? []).map((p, pi) => ({ p, ci, pi })) : []))
      .filter((x) => x.p.functionCall && !x.p.thoughtSignature);
    const placeholders = contents.flatMap((c) => (c.parts ?? []).filter((p) => p.thoughtSignature === "skip_thought_signature_validator")).length;
    if (unsigned.length) return fail(400, "INVALID_ARGUMENT", `Function call is missing a thought_signature in functionCall parts. (mock) position ${unsigned[0].pi}`);
    const toolResults = contents.reduce((a, c) => a + (c.parts ?? []).filter((p) => p.functionResponse).length, 0);
    log({ status: 200, toolResults, placeholderSignatures: placeholders });
    const step = script[toolResults];
    const sig = Buffer.from(`sig:${model}:${n}`.padEnd(24, ".")).toString("base64");
    const part = step ? { functionCall: { name: step.name, args: step.args }, thoughtSignature: sig } : { text: "done", thoughtSignature: sig };
    const promptTokens = Math.ceil(JSON.stringify(contents).length / 4);
    const chunk = { candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }],
      usageMetadata: { promptTokenCount: promptTokens, candidatesTokenCount: 20, totalTokenCount: promptTokens + 20 }, modelVersion: model };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify(chunk)}\n\n`);
  });
}).listen(8091, "127.0.0.1");
