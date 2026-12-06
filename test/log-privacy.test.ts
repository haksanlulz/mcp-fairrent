import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// The planted phone is in the fictional 555-01xx range; it is built from parts so a phone-shape leak scanner does not flag this file itself.
const planted = [
  "Plantedname Zzyxq", ["+1", "555", "010", "4477"].join(" "), "planted.zzyxq@example.invalid",
  "4477 Plantedname Ave", "PLANTED-BODY-7c1e",
];
const secret = "sk-PLANTED-0000-not-a-real-key";
const input = planted.join(" | ");
let lines: string[];
let client: Client | undefined;
let server: ReturnType<typeof import("../server")["createServer"]> | undefined;

function assertPrivate() {
  const output = lines.join("\n").toLowerCase();
  for (const value of [...planted, secret]) expect(output).not.toContain(value.toLowerCase());
  // Also catches formatted numbers and a logger that removes punctuation.
  expect(output.replace(/[^0-9]/g, "")).not.toContain("15550104477");
}

beforeEach(() => {
  vi.resetModules(); // Includes knobWarn's once-per-value warning deduplication.
  lines = [];
  for (const method of ["log", "info", "warn", "debug", "error", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => { lines.push(format(...args)); });
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation(((chunk: any) => {
      lines.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
      return true;
    }) as typeof stream.write);
  }
  vi.stubEnv("HUD_API_TOKEN", secret);
  vi.stubEnv("HUD_HTTP_ATTEMPTS", "1");
  vi.stubEnv("HUD_RETRY_BACKOFF_MS", "0");
  vi.stubEnv("HUD_CACHE_TTL_MS", "0");
  vi.stubEnv("HUD_CACHE_MAX", "300");
  vi.stubEnv("HUD_CONTACT", "log-privacy-test");
});

afterEach(async () => {
  try {
    await client?.close();
    await server?.close();
  } finally {
    client = undefined;
    server = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

async function connect() {
  const { createServer } = await import("../server");
  server = createServer();
  client = new Client({ name: "log-privacy", version: "1" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return client;
}

const cases = [
  { name: "fmr_lookup", args: { entityid: "3600599999", year: "2026" }, fields: ["entityid", "year"] },
  { name: "income_limits", args: { entityid: "3600599999", year: "2026" }, fields: ["entityid", "year"] },
  { name: "mtsp_income_limits", args: { entityid: "3600599999", year: "2026" }, fields: ["entityid", "year"] },
  { name: "affordability_check", args: { entityid: "3600599999", year: "2026", rent: 1000, bedrooms: 2 }, fields: ["entityid", "year"] },
  { name: "zip_crosswalk", args: { zip: "10451", to: "county", year: "2026" }, fields: ["zip", "to", "year"] },
  { name: "geo_to_zips", args: { from: "county", geoid: "36005", year: "2026" }, fields: ["from", "geoid", "year"] },
  { name: "state_fmr_overview", args: { state: "NY", year: "2026" }, fields: ["state", "year"] },
  { name: "list_counties", args: { state: "NY" }, fields: ["state"] },
  { name: "list_metro_areas", args: {}, fields: [] },
];

// Minimal valid shapes, carrying external text in fields a real HUD reply can contain.
function payload(name: string) {
  // Each row also carries the identifier the response check requires of its endpoint.
  const row = { county_name: input, area_name: input, city: input, town_name: input,
    fips_code: "3600599999", cbsa_code: "35620", geoid: "36005", code: "3600599999" };
  if (name === "list_counties" || name === "list_metro_areas") return { data: [row] };
  return { data: { ...row, basicdata: { "Two-Bedroom": "1200" },
    extremely_low: { il30_p1: "20000" }, very_low: { il50_p1: "30000" },
    low: { il80_p1: "50000" }, "20percent": { il20_p1: "10000" },
    results: [row], metroareas: [row], counties: [row] } };
}

describe("ALL-5 log privacy", () => {
  it.each(cases)("$name keeps successful and failed external text out of diagnostics", async ({ name, args, fields }) => {
    let failing = false;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(
      failing ? { error: `${input} ${secret}` } : payload(name),
    ), { status: failing ? 403 : 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const connected = await connect();
    // Assert the inventory covers every published string argument and every tool.
    const { tools } = await connected.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(cases.map((t) => t.name).sort());
    const properties = tools.find((t) => t.name === name)!.inputSchema.properties!;
    expect(Object.entries(properties).filter(([, schema]) => (schema as any).type === "string")
      .map(([key]) => key).sort()).toEqual([...fields].sort());

    expect((await connected.callTool({ name, arguments: args })).isError).not.toBe(true);
    assertPrivate();
    failing = true;
    expect((await connected.callTool({ name, arguments: args })).isError).toBe(true);
    assertPrivate();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    for (const field of fields) {
      // Fixed-format state/ZIP/GEOID/enums must refuse personal text. Unconstrained
      // entityid/year strings can reach mocked HUD, so exercise both outcomes there.
      const constrained = ["state", "zip", "geoid", "from", "to"].includes(field);
      const plantedArgs = { ...args, [field]: input };
      failing = false;
      const success = await connected.callTool({ name, arguments: plantedArgs });
      expect(success.isError).toBe(constrained ? true : undefined);
      assertPrivate();
      failing = true;
      expect((await connected.callTool({ name, arguments: plantedArgs })).isError).toBe(true);
      assertPrivate();
    }
  });

  it.each(["HUD_HTTP_ATTEMPTS", "HUD_RETRY_BACKOFF_MS", "HUD_CACHE_TTL_MS", "HUD_CACHE_MAX"])(
    "%s warning drops rejected personal data and tokens", async (name) => {
      vi.stubEnv(name, `${input} ${secret}`);
      const { hudConfig } = await import("../server");
      hudConfig();
      assertPrivate();
      expect(lines.length).toBe(1); // A silent/unreached sink cannot pass this test.
      expect(lines[0]).toContain(name);
      expect(JSON.parse(lines[0])).toMatchObject({ event: "config_fallback", setting: name });
    },
  );

  it("HUD_CONTACT warning drops rejected personal data and tokens", async () => {
    vi.stubEnv("HUD_CONTACT", `${input} ${secret}\n` + "x".repeat(201));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload("fmr_lookup")))));
    const connected = await connect();
    expect((await connected.callTool({ name: "fmr_lookup", arguments: { entityid: "3600599999" } })).isError).not.toBe(true);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("HUD_CONTACT");
    assertPrivate();
    expect(JSON.parse(lines[0])).toMatchObject({ event: "config_fallback", setting: "HUD_CONTACT" });
  });
});
