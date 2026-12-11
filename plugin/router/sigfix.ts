// Gemini 3+ models reject a request whose history has a functionCall part without a thought_signature
// (HTTP 400 "Function call is missing a thought_signature"). After a model switch, Pi drops the earlier
// model's signatures (they are only valid for the model that made them), so the first call on the new
// model fails. Google documents a placeholder for history that came from another model:
// thoughtSignature = "skip_thought_signature_validator". We add it only where a signature is missing.
export const SKIP_SIGNATURE = "skip_thought_signature_validator";

/** Returns { payload, added }: a copy of the payload with the placeholder on every unsigned functionCall
 *  part of a model turn. The input is not changed. added = 0 means nothing needed fixing. */
export function addMissingSignatures(payload: unknown): { payload: unknown; added: number } {
  const p: any = payload;
  if (!p || typeof p !== "object" || !Array.isArray(p.contents)) return { payload, added: 0 };
  let added = 0;
  const contents = p.contents.map((c: any) => {
    if (!c || c.role !== "model" || !Array.isArray(c.parts)) return c;
    let changed = false;
    const parts = c.parts.map((part: any) => {
      if (part && part.functionCall && !part.thoughtSignature) {
        changed = true;
        added++;
        return { ...part, thoughtSignature: SKIP_SIGNATURE };
      }
      return part;
    });
    return changed ? { ...c, parts } : c;
  });
  return added ? { payload: { ...p, contents }, added } : { payload, added: 0 };
}
