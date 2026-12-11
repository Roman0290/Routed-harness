// Fake OpenAI-compatible chat-completions server (streaming). No real model, no key.
// Turn logic: fewer than 2 tool results in the request -> ask to run `bash echo hello`; else answer "done".
// Every request is logged to /out/mock-requests.jsonl with the model it was sent to.
import http from "node:http";
import { appendFileSync } from "node:fs";

const OUT = process.env.MOCK_LOG ?? "/out/mock-requests.jsonl";
let n = 0;

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const j = JSON.parse(body || "{}");
      const msgs = j.messages ?? [];
      const toolResults = msgs.filter((m) => m.role === "tool").length;
      const promptChars = JSON.stringify(msgs).length;
      n++;
      // Optional: MOCK_FAIL_FIRST="429:3" answers the first request with HTTP 429 and Retry-After: 3.
      const [failStatus, failRetryAfter] = (process.env.MOCK_FAIL_FIRST ?? "").split(":");
      if (n === 1 && failStatus) {
        appendFileSync(OUT, JSON.stringify({ request: n, model: j.model, status: Number(failStatus), t: new Date().toISOString() }) + "\n");
        res.writeHead(Number(failStatus), { "content-type": "application/json", ...(failRetryAfter ? { "retry-after": failRetryAfter } : {}) });
        res.end(JSON.stringify({ error: { message: "mock: rate limit exceeded", type: "rate_limit_error" } }));
        return;
      }
      appendFileSync(OUT, JSON.stringify({ request: n, model: j.model, toolResultsInPrompt: toolResults, messages: msgs.length, reasoning_effort: j.reasoning_effort ?? null, t: new Date().toISOString() }) + "\n");

      const promptTokens = Math.ceil(promptChars / 4);
      // Pretend everything but the last message was cached when the model did not change.
      const usage = { prompt_tokens: promptTokens, completion_tokens: 20, total_tokens: promptTokens + 20, prompt_tokens_details: { cached_tokens: n > 1 ? Math.floor(promptTokens * 0.8) : 0 } };
      const base = { id: `mock-${n}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: j.model };
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o) => res.write(`data: ${JSON.stringify({ ...base, ...o })}\n\n`);
      // Optional: MOCK_SCRIPT='[{"name":"write","args":{...}}, ...]' plays these tool calls in order
      // (one per turn), then answers "done". Default: two `echo hello` calls.
      const script = process.env.MOCK_SCRIPT ? JSON.parse(process.env.MOCK_SCRIPT) : null;
      const step = script ? script[toolResults] : toolResults < 2 ? { name: "bash", args: { command: `echo hello ${n}` } } : null;
      if (step) {
        send({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }, finish_reason: null }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        send({ choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      send({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    });
  })
  .listen(8080, "127.0.0.1", () => console.error("[mock] listening on 8080"));
