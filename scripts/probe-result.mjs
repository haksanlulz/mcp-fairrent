// Reads a tools/call result the way verify:mcpb must: content[0] is the
// untrusted-content label, the data is the first text block after it.
// Kept apart from mcpb-probe.mjs so the offline suite can test it: the probe's
// live step only runs with HUD_API_TOKEN set, which CI does not have, and a
// parsing bug there once hid for that reason (GAUNTLET §6, 2026-11-28).

export const LABEL_PREFIX = "[UNTRUSTED THIRD-PARTY CONTENT]";

/**
 * @param {{ content?: Array<{ type?: string, text?: string }> }} result
 * @returns {{ ok: true, body: string } | { ok: false, reason: string }}
 */
export function readLabelledResult(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const label = content[0]?.text ?? "";
  if (!label.startsWith(LABEL_PREFIX)) {
    return { ok: false, reason: `result does not open with the untrusted-content label: ${label.slice(0, 300)}` };
  }
  const body = content.slice(1).find((c) => c?.type === "text")?.text;
  if (body === undefined) return { ok: false, reason: "result carries the label but no data block after it" };
  return { ok: true, body };
}
