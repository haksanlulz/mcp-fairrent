import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, clearHudCache, hudConfig, resetThrottle } from "../server";
import { checkProbeTranscript } from "../scripts/probe-result.mjs";

// Regression tests for a review of the server on its own merits. Each case
// reproduced against the code before its fix.

async function connect(): Promise<Client> {
  const server = createServer();
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}
function routes(table: Array<[fragment: string, payload: unknown]>) {
  return vi.fn(async (url: any) => {
    const u = String(url);
    const hit = table.find(([f]) => u.includes(f));
    return hit ? json(hit[1]) : json({ error: `no mock route for ${u}` }, 404);
  });
}
const bodyOf = (res: any) => JSON.parse(res.content[1].text);
const textOf = (res: any) => String(res.content[1].text);

const FMR = {
  data: {
    county_name: "Test County",
    metro_name: "Test Metro",
    basicdata: { Efficiency: "900", "One-Bedroom": "1000", "Two-Bedroom": "1200", "Three-Bedroom": "1500", "Four-Bedroom": "1700", year: "2026" },
  },
};
const IL = {
  data: {
    county_name: "Test County",
    year: "2026",
    median_income: "100000",
    extremely_low: { il30_p4: "30000" },
    very_low: { il50_p4: "50000" },
    low: { il80_p4: "80000" },
  },
};

beforeEach(() => {
  clearHudCache();
  resetThrottle();
  vi.stubEnv("HUD_API_TOKEN", "test-token");
  vi.stubEnv("HUD_RETRY_BACKOFF_MS", "0,0");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("housing_budget arithmetic", () => {
  it("a cost of exactly 30% of income is not cost burdened", async () => {
    // 1000.10 * 12 = 12001.20 = 30% of 40004 exactly; in doubles 40004 * 0.3 is 12001.199999999999.
    vi.stubGlobal("fetch", routes([["/fmr/data/", FMR], ["/il/data/", IL]]));
    const client = await connect();
    const body = bodyOf(await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", rent: 1000.1, bedrooms: 2, income: 40004, household_size: 4 },
    }));
    expect(body.housing_budget.cost_burden).toBe("at_or_below_30pct");
  });

  it("one cent a month above 30% is still cost burdened", async () => {
    vi.stubGlobal("fetch", routes([["/fmr/data/", FMR], ["/il/data/", IL]]));
    const client = await connect();
    const body = bodyOf(await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", rent: 1000.11, bedrooms: 2, income: 40004, household_size: 4 },
    }));
    expect(body.housing_budget.cost_burden).toBe("cost_burdened");
  });

  it("an income too large or too small to give finite budget figures is refused, not answered with nulls", async () => {
    vi.stubGlobal("fetch", routes([["/fmr/data/", FMR], ["/il/data/", IL]]));
    const client = await connect();
    for (const income of [1e308, 1e-308]) {
      const res: any = await client.callTool({
        name: "affordability_check",
        arguments: { entityid: "3600599999", rent: 1000, bedrooms: 2, income, household_size: 4 },
      });
      if (!res.isError) {
        const b = bodyOf(res).housing_budget;
        for (const k of ["monthly_gross_income", "monthly_budget_30pct", "housing_cost_pct"]) {
          expect(Number.isFinite(b[k]), `${income} ${k}`).toBe(true);
        }
      } else {
        expect(textOf(res)).toMatch(/income/);
      }
    }
  });
});

describe("income verdict wording", () => {
  it("does not claim a household is at or below a literal share of the median when HUD's limit is adjusted", async () => {
    // HUD's documented Autauga sample: median 65900, 4-person extremely-low limit 25750 (39% of median,
    // because that limit follows the poverty guideline). 25000 is under the limit and 38% of the median.
    vi.stubGlobal("fetch", routes([["/il/data/", {
      data: { county_name: "Autauga County", year: "2026", median_income: 65900,
        extremely_low: { il30_p4: 25750 }, very_low: { il50_p4: 32950 }, low: { il80_p4: 52700 } },
    }]]));
    const client = await connect();
    const body = bodyOf(await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "0100199999", income: 25000, household_size: 4 },
    }));
    expect(body.income_check.verdict).not.toMatch(/at or below 30% of area median/);
    expect(body.income_check.verdict).toMatch(/extremely low-income limit/);
    expect(body.income_check.categories.extremely_low_30pct.readout).not.toMatch(/\(30% of area median\)/);
  });

  it("the larger-household guidance does not apply the 8% rule to the extremely low-income line", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const res: any = await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", income: 20000, household_size: 9 },
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/extremely low/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("area labels", () => {
  it("a metro answer is labelled with HUD's FMR area name, not the parent CBSA", async () => {
    // Shape captured live from /fmr/data/METRO47900M47900.
    vi.stubGlobal("fetch", routes([["/fmr/data/", {
      data: {
        county_name: "", town_name: "", metro_status: "1.0",
        metro_name: "Washington-Arlington-Alexandria, DC-VA-MD-WV",
        area_name: "Washington-Arlington-Alexandria, DC-VA-MD HUD Metro FMR Area",
        basicdata: { Efficiency: 2111, "One-Bedroom": 2204, "Two-Bedroom": 2438, "Three-Bedroom": 3107, "Four-Bedroom": 3658, year: "2027" },
      },
    }]]));
    const client = await connect();
    const body = bodyOf(await client.callTool({ name: "fmr_lookup", arguments: { entityid: "METRO47900M47900" } }));
    expect(body.area).toBe("Washington-Arlington-Alexandria, DC-VA-MD HUD Metro FMR Area");
    expect(body.metro_name).toBe("Washington-Arlington-Alexandria, DC-VA-MD-WV");
  });
});

describe("response validation", () => {
  const malformed: Array<[string, string, Record<string, unknown>, unknown]> = [
    ["fmr basicdata with no rent lines", "fmr_lookup", { entityid: "3600599999" }, { data: { basicdata: { message: "unavailable" } } }],
    ["fmr basicdata rows with no rent lines", "fmr_lookup", { entityid: "3600599999" }, { data: { basicdata: [{ error: "unavailable" }] } }],
    ["list_counties error row", "list_counties", { state: "NY" }, { data: [{ error: "temporarily unavailable" }] }],
    ["list_metro_areas error row", "list_metro_areas", {}, { data: [{ error: "temporarily unavailable" }] }],
    ["crosswalk error row", "zip_crosswalk", { zip: "10451" }, { data: { results: [{ error: "temporarily unavailable" }] } }],
    ["reverse crosswalk error row", "geo_to_zips", { from: "county", geoid: "36005" }, { data: { results: [{ error: "x" }] } }],
    ["income table missing two of its three blocks", "income_limits", { entityid: "3600599999", household_size: 3 }, { data: { low: { il80_p1: "1" } } }],
    ["statedata error rows", "state_fmr_overview", { state: "NY" }, { data: { metroareas: [{ error: "x" }], counties: [] } }],
  ];
  it.each(malformed)("rejects %s, and does not cache it", async (_label, name, args, payload) => {
    const fetchMock = vi.fn(async () => json(payload));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const first: any = await client.callTool({ name, arguments: args });
    expect(first.isError).toBe(true);
    expect(textOf(first)).toMatch(/unexpected response shape/);
    await client.callTool({ name, arguments: args });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("an empty crosswalk answer is still an answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ data: { results: [] } })));
    const client = await connect();
    const res: any = await client.callTool({ name: "zip_crosswalk", arguments: { zip: "99999" } });
    expect(res.isError).toBeFalsy();
    expect(bodyOf(res).matches).toEqual([]);
  });
});

describe("transport errors", () => {
  it("retries a 503 whose body is not JSON", async () => {
    vi.stubEnv("HUD_HTTP_ATTEMPTS", "3");
    let n = 0;
    const fetchMock = vi.fn(async () =>
      ++n < 3 ? new Response("<html>Service Unavailable</html>", { status: 503 }) : json({ data: [{ cbsa_code: "35620", area_name: "NY" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const res: any = await client.callTool({ name: "list_metro_areas", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("a non-JSON 401 is still not retried", async () => {
    vi.stubEnv("HUD_HTTP_ATTEMPTS", "3");
    const fetchMock = vi.fn(async () => new Response("<html>Unauthorized</html>", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const res: any = await client.callTool({ name: "list_metro_areas", arguments: {} });
    expect(res.isError).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a no-data message on a 5xx is an error, not an empty crosswalk", async () => {
    vi.stubEnv("HUD_HTTP_ATTEMPTS", "1");
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "No data found using the value 10451" }, 503)));
    const client = await connect();
    const res: any = await client.callTool({ name: "zip_crosswalk", arguments: { zip: "10451" } });
    expect(res.isError).toBe(true);
  });
});

describe("rate limit and deadline", () => {
  it("holds request starts to 60 in any 60 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubEnv("HUD_CACHE_TTL_MS", "0");
    const starts: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      starts.push(Date.now());
      return json({ data: [{ cbsa_code: "35620", area_name: "NY" }] });
    }));
    const client = await connect();
    const calls = Array.from({ length: 61 }, () =>
      client.callTool({ name: "list_metro_areas", arguments: {} }, undefined, { timeout: 3_600_000 }),
    );
    let done = false;
    const all = Promise.all(calls).then(() => { done = true; });
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(1000);
    await all;
    // The 61st either starts once the first has left the window or, having
    // queued past its own deadline, never starts. Either way no 60 seconds
    // holds more than 60 starts.
    expect(starts.length).toBeGreaterThanOrEqual(60);
    for (let i = 60; i < starts.length; i++) expect(starts[i] - starts[i - 60]).toBeGreaterThanOrEqual(60_000);
  }, 30_000);

  it("a request still queued at its deadline is not started", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubEnv("HUD_HTTP_ATTEMPTS", "1");
    vi.stubEnv("HUD_CACHE_TTL_MS", "0");
    const starts: number[] = [];
    const t0 = Date.now();
    vi.stubGlobal("fetch", vi.fn(async () => {
      starts.push(Date.now() - t0);
      await new Promise((r) => setTimeout(r, 15_000));
      return json({ data: [{ cbsa_code: "35620", area_name: "NY" }] });
    }));
    const client = await connect();
    const calls = Array.from({ length: 5 }, () =>
      client.callTool({ name: "list_metro_areas", arguments: {} }, undefined, { timeout: 3_600_000 }),
    );
    let done = false;
    const all = Promise.all(calls).then((r) => { done = true; return r; });
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(1000);
    const results: any[] = await all;
    expect(starts.every((s) => s < 40_000)).toBe(true);
    expect(results.filter((r) => r.isError).length).toBeGreaterThan(0);
    expect(textOf(results.find((r) => r.isError))).toMatch(/deadline/);
  }, 30_000);
});

describe("argument validation", () => {
  it.each([false, "", 0.5, { y: 2026 }])("rejects a supplied year of %j instead of using the latest table", async (year) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const res: any = await client.callTool({ name: "income_limits", arguments: { entityid: "3600599999", household_size: 4, year } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/year/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bedrooms without rent, and household_size without income, are refused", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = await connect();
    const orphanBedrooms: any = await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", income: 40000, household_size: 4, bedrooms: 999 },
    });
    expect(orphanBedrooms.isError).toBe(true);
    expect(textOf(orphanBedrooms)).toMatch(/bedrooms requires rent/);
    const nullRent: any = await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", rent: null, bedrooms: 2, income: 40000, household_size: 4 },
    });
    expect(nullRent.isError).toBe(true);
    const orphanSize: any = await client.callTool({
      name: "affordability_check",
      arguments: { entityid: "3600599999", rent: 1000, bedrooms: 2, household_size: 4 },
    });
    expect(orphanSize.isError).toBe(true);
    expect(textOf(orphanSize)).toMatch(/household_size requires income/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["100,,400", "100,", ","])("a backoff list with an empty entry (%j) falls back whole", (raw) => {
    vi.stubEnv("HUD_RETRY_BACKOFF_MS", raw);
    expect(hudConfig().retryBackoffMs).toEqual([500, 2000]);
  });
});

describe("crosswalk vintage", () => {
  it("both crosswalk tools carry HUD's year and quarter", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      json({ data: { year: "2026", quarter: "2", input: "10451", crosswalk_type: "zip-county", results: [{ geoid: "36005", city: "BRONX", state: "NY", res_ratio: 1 }] } }),
    ));
    const client = await connect();
    const fwd = bodyOf(await client.callTool({ name: "zip_crosswalk", arguments: { zip: "10451" } }));
    expect([fwd.year, fwd.quarter]).toEqual(["2026", "2"]);
    const rev = bodyOf(await client.callTool({ name: "geo_to_zips", arguments: { from: "county", geoid: "36005" } }));
    expect([rev.year, rev.quarter]).toEqual(["2026", "2"]);
  });
});

describe("pack probe transcript check", () => {
  const TOOLS = ["affordability_check", "fmr_lookup", "geo_to_zips", "income_limits", "list_counties", "list_metro_areas", "mtsp_income_limits", "state_fmr_overview", "zip_crosswalk"];
  const expected = { name: "mcp-fairrent", version: "2.0.0", tools: TOOLS };
  const good = [
    { jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "mcp-fairrent", version: "2.0.0" } } },
    { jsonrpc: "2.0", id: 2, result: { tools: TOOLS.map((name) => ({ name, description: "d", inputSchema: { type: "object" } })) } },
    { jsonrpc: "2.0", id: 3, result: { isError: true, content: [{ type: "text", text: "[UNTRUSTED THIRD-PARTY CONTENT] x" }, { type: "text", text: "Error: HUD_API_TOKEN is not set." }] } },
  ];

  it("passes the transcript of the right server", () => {
    expect(checkProbeTranscript(good, expected)).toEqual([]);
  });

  it("fails a different server with one tool and no tools/call reply", () => {
    const wrong = [
      { jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "wrong-server", version: "0.0.0" } } },
      { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "wrong_tool", description: "d", inputSchema: { type: "object" } }] } },
    ];
    const problems = checkProbeTranscript(wrong, expected);
    expect(problems.join("\n")).toMatch(/wrong-server/);
    expect(problems.join("\n")).toMatch(/wrong_tool|nine|tools/);
    expect(problems.join("\n")).toMatch(/tools\/call/);
  });
});

describe("Node floor", () => {
  it("the advertised floor is no lower than any runtime dependency's, in package.json and manifest.json", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
    const major = (range: string) => {
      const m = /^\s*>=\s*(\d+)(?:\.\d+){0,2}\s*$/.exec(range);
      return m ? Number(m[1]) : undefined;
    };
    const pkg = read("package.json");
    const floor = major(pkg.engines.node);
    expect(floor).toBeDefined();
    const lock = read("package-lock.json");
    const above = Object.entries(lock.packages as Record<string, any>)
      .filter(([path, p]) => path && !p.dev && !p.devOptional && p.engines?.node)
      .map(([path, p]) => [path, major(p.engines.node)] as const)
      .filter(([, m]) => m !== undefined && m > floor!);
    expect(above).toEqual([]);
    expect(read("manifest.json").compatibility.runtimes.node).toBe(pkg.engines.node);
  });
});
