// Live smoke: one real call per tool against the HUD USER API.
// Run it as `npm run smoke` (tsx). No shebang: this file is never compiled
// (tsconfig excludes it) and never published (`files` is ["dist"]), and the
// npx-tsx shebang that used to sit here is the exact line that made the
// published package unable to launch -- see GAUNTLET section 6, 2026-07-29.
// `node smoke.ts` cannot work from source either way: it resolves ./server.js,
// which only exists under dist/ after a build.
// Needs HUD_API_TOKEN (free, one-screen signup at huduser.gov). Skips if unset.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./server.js";

if (!process.env.HUD_API_TOKEN) {
  console.log("skip: HUD_API_TOKEN not set (get one free at huduser.gov). No live smoke.");
  process.exit(0);
}

const server = createServer();
const client = new Client({ name: "smoke", version: "1.0.0" }, { capabilities: {} });
const [ct, st] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(st), client.connect(ct)]);

let failed = 0;
async function check(name: string, args: Record<string, unknown>, ok: (b: any) => boolean) {
  try {
    const res: any = await client.callTool({ name, arguments: args });
    const body = JSON.parse(res.content[1].text);
    if (ok(body)) console.log(`ok   ${name}`);
    else { failed++; console.error(`FAIL ${name}: unexpected shape\n${JSON.stringify(body).slice(0, 300)}`); }
  } catch (e: any) {
    failed++;
    console.error(`FAIL ${name}: ${e.message}`);
  }
}

// Bronx: ZIP 10451 -> county GEOID 36005 -> FMR + income limits.
await check("zip_crosswalk", { zip: "10451", to: "county" }, (b) => Array.isArray(b.matches) && b.matches.length > 0);
await check("list_counties", { state: "NY" }, (b) => Array.isArray(b.counties) && b.counties.length > 0);
await check("list_metro_areas", {}, (b) => Array.isArray(b.metros) && b.metros.length > 0);

const bronxFips = await (async () => {
  try {
    const res: any = await client.callTool({ name: "list_counties", arguments: { state: "NY" } });
    const rows = JSON.parse(res.content[1].text).counties as any[];
    return rows.find((c) => /bronx/i.test(c.county_name))?.fips_code;
  } catch { return undefined; }
})();

if (bronxFips) {
  await check("fmr_lookup", { entityid: bronxFips }, (b) => !!b.fair_market_rents);
  await check("income_limits", { entityid: bronxFips, household_size: 3 }, (b) => b.very_low_50pct !== undefined);
  // the README worked example, answered server-side
  await check(
    "affordability_check",
    { entityid: bronxFips, rent: 2350, monthly_utilities: 150, bedrooms: 2, income: 51000, household_size: 3 },
    (b) => typeof b.rent_check?.delta === "number" && !!b.rent_check?.verdict && !!b.income_check?.verdict &&
      b.rent_check.gross_rent === 2500 && b.housing_budget?.housing_cost_pct === 58.82 && b.housing_budget?.max_rent_at_30pct === 1125,
  );
} else {
  failed++;
  console.error("FAIL fmr_lookup/income_limits/affordability_check: could not resolve a Bronx FIPS from list_counties");
}

if (bronxFips) {
  await check("mtsp_income_limits", { entityid: bronxFips, household_size: 3 }, (b) => b.pct_60 !== undefined || b.pct_50 !== undefined);
}
await check("state_fmr_overview", { state: "NY" }, (b) => Array.isArray(b.counties) && b.counties.length > 0);
await check("geo_to_zips", { from: "county", geoid: "36005" }, (b) => Array.isArray(b.zips) && b.zips.length > 0 && b.zips[0].zip);

console.log(failed === 0 ? "smoke: all passed" : `smoke: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
