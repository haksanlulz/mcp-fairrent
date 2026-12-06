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

/**
 * What verify:pack requires of the installed server's stdio transcript before
 * it reports PASS: the expected server and version, exactly the expected tools,
 * each well-formed, and a reply to the id-3 tools/call that is the missing-token
 * error (the probe runs without HUD_API_TOKEN, so that is the only right answer).
 * Returns the problems found; an empty list is a pass.
 *
 * @param {Array<{ id?: number, result?: any }>} msgs parsed JSON-RPC replies
 * @param {{ name: string, version: string, tools: string[] }} expected
 * @returns {string[]}
 */
export function checkProbeTranscript(msgs, expected) {
  const problems = [];
  const reply = (id) => msgs.find((m) => m && m.id === id);
  const info = reply(1)?.result?.serverInfo;
  if (!info) problems.push("no initialize response");
  else if (info.name !== expected.name || info.version !== expected.version) {
    problems.push(`initialize answered ${info.name}@${info.version}, expected ${expected.name}@${expected.version}`);
  }
  const list = reply(2)?.result?.tools;
  if (!Array.isArray(list)) problems.push("no tools/list response");
  else {
    const served = list.map((t) => t?.name).sort();
    const want = [...expected.tools].sort();
    if (JSON.stringify(served) !== JSON.stringify(want)) {
      problems.push(`tools/list served [${served.join(", ")}], expected the ${want.length} tools [${want.join(", ")}]`);
    }
    const malformed = list.filter((t) => !t?.name || !t?.description || !t?.inputSchema);
    if (malformed.length) problems.push(`tools missing name/description/inputSchema: ${malformed.map((t) => t?.name).join(", ")}`);
  }
  const called = reply(3)?.result;
  if (!called) problems.push("no tools/call reply (id 3)");
  else {
    const read = readLabelledResult(called);
    if (!read.ok) problems.push(`tools/call ${read.reason}`);
    else if (!called.isError || !/HUD_API_TOKEN is not set/.test(read.body)) {
      problems.push(`tools/call without a token should answer the missing-token error, got: ${read.body.slice(0, 200)}`);
    }
  }
  return problems;
}
