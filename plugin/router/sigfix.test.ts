import { test } from "node:test";
import assert from "node:assert/strict";
import { addMissingSignatures, SKIP_SIGNATURE } from "./sigfix.ts";

test("adds the placeholder only to unsigned functionCall parts of model turns", () => {
  const input = {
    model: "x",
    contents: [
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ text: "ok" }, { functionCall: { name: "bash", args: {} } }] },
      { role: "user", parts: [{ functionResponse: { name: "bash", response: {} } }] },
      { role: "model", parts: [{ functionCall: { name: "read", args: {} }, thoughtSignature: "REAL" }] },
    ],
  };
  const before = JSON.stringify(input);
  const { payload, added } = addMissingSignatures(input);
  assert.equal(added, 1);
  const c = (payload as any).contents;
  assert.equal(c[1].parts[1].thoughtSignature, SKIP_SIGNATURE);
  assert.equal(c[1].parts[0].thoughtSignature, undefined, "text part untouched");
  assert.equal(c[3].parts[0].thoughtSignature, "REAL", "real signature kept");
  assert.equal(JSON.stringify(input), before, "input not mutated");
});

test("returns the same object when nothing is missing or payload is not Google-shaped", () => {
  const ok = { contents: [{ role: "model", parts: [{ functionCall: { name: "a" }, thoughtSignature: "s" }] }] };
  assert.equal(addMissingSignatures(ok).payload, ok);
  assert.equal(addMissingSignatures(ok).added, 0);
  const openai = { messages: [] };
  assert.equal(addMissingSignatures(openai).payload, openai);
  assert.equal(addMissingSignatures(null).added, 0);
});
