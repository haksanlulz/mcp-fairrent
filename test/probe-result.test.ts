import { describe, expect, it } from "vitest";
import { LABEL_PREFIX, readLabelledResult } from "../scripts/probe-result.mjs";
import { UNTRUSTED_LABEL } from "../server.js";

// verify:mcpb's live step only runs with HUD_API_TOKEN set, which CI lacks.
// These cases pin the parser it uses, so a regression to reading content[0]
// as the data fails here, offline, on every push (GAUNTLET §6, 2026-11-28).
describe("verify:mcpb result parser", () => {
  const data = JSON.stringify([{ cbsa_code: "METRO35620M35620" }]);

  it("uses the same label prefix the server emits", () => {
    expect(UNTRUSTED_LABEL.startsWith(LABEL_PREFIX)).toBe(true);
  });

  it("returns the block after the label, not the label", () => {
    const read = readLabelledResult({
      content: [
        { type: "text", text: UNTRUSTED_LABEL },
        { type: "text", text: data },
      ],
    });
    expect(read).toEqual({ ok: true, body: data });
  });

  it("refuses a result whose data sits at content[0] with no label", () => {
    const read = readLabelledResult({ content: [{ type: "text", text: data }] });
    expect(read.ok).toBe(false);
  });

  it("refuses a label with no data block after it", () => {
    const read = readLabelledResult({ content: [{ type: "text", text: UNTRUSTED_LABEL }] });
    expect(read.ok).toBe(false);
  });

  it("skips a non-text block between the label and the data", () => {
    const read = readLabelledResult({
      content: [
        { type: "text", text: UNTRUSTED_LABEL },
        { type: "image" },
        { type: "text", text: data },
      ],
    });
    expect(read).toEqual({ ok: true, body: data });
  });
});
