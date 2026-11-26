// MCP security audit 2026-11-25: no tool here declared annotations, which clients
// use to decide what to ask the person about. Every tool now declares all four
// hints, and this table is the spec: a new tool fails here until it is classified.
import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server";

const EXPECTED: Record<string, Record<string, boolean>> = {
  fmr_lookup: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  income_limits: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  affordability_check: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  zip_crosswalk: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  mtsp_income_limits: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  state_fmr_overview: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  geo_to_zips: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_counties: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_metro_areas: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

describe("tool annotations", () => {
  it("every tool declares the hints in EXPECTED, and no tool is unclassified", async () => {
    const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer().connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const t of tools) {
      const a = t.annotations ?? {};
      for (const [k, v] of Object.entries(EXPECTED[t.name])) expect(a[k as keyof typeof a], `${t.name}.${k}`).toBe(v);
    }
  });
});
