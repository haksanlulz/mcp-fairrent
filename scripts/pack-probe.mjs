#!/usr/bin/env node
/**
 * CHANNEL RUNG — the npm package, exercised the way a stranger consumes it.
 *
 * A test suite is one channel; it is never the artifact's channel. This one
 * packs the real tarball, installs it into a throwaway project with no clone
 * and no source on disk, spawns the installed binary as a child process, and
 * speaks MCP JSON-RPC to it over stdio.
 *
 * It exists because on 2026-07-29 this package had a green suite, a passing
 * smoke, and a binary that could not start: index.ts carried a
 * `#!/usr/bin/env -S npx tsx` shebang, and npm's generated shim resolved
 * `npx-cli.js` inside the CONSUMER's node_modules, which does not exist.
 * Nothing in the repo could have caught that, because nothing ran the artifact.
 *
 * Run: npm run verify:pack
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProbeTranscript } from "./probe-result.mjs";

// fileURLToPath, not import.meta.dirname: the latter is Node 20.11+ and is
// `undefined` on 18, where resolve() then throws ERR_INVALID_ARG_TYPE before
// this script reaches the tarball at all. That made consume(18) fail on the
// PROBE and read as "the package does not support Node 18" — a measurement
// about the instrument, not the artifact (2026-07-30).
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
// Teardown has to run on BOTH paths, and neither ran. process.exit() inside
// fail() abandons the stack rather than unwinding it, so the `finally` at the
// bottom was dead code on every FAIL; and on a PASS, child.kill() under
// shell:true kills the shell, not the node grandchild, which still holds `dir`
// as its cwd -- rmSync then throws EBUSY into a bare catch. Measured 2026-09-15
// on a clean PASS: packprobe- directories in tmpdir 45 -> 46. Same pair
// GAUNTLET §6 records for scripts/mcpb-probe.mjs; this is the copy the sweep
// missed. `cleanup` is widened as the probe acquires things to clean up.
let cleanup = () => {};
const fail = (m) => { console.error(`FAIL: ${m}`); cleanup(); process.exit(1); };
const ok = (m) => console.log(`  ok  ${m}`);

console.log(`pack-probe: ${pkg.name}@${pkg.version}`);

// CONSUME-ONLY MODE. With PACK_PROBE_TARBALL set, skip build+pack and exercise a
// tarball someone else produced. This exists so the published package can be
// tested on a Node the BUILD cannot run on: vitest 4 pulls vite 8 (Node
// ^20.19 || >=22.12), so `npm ci` dies on 18 -- but the shipped tarball is only
// dist/ plus the MCP SDK and may well run there. A single-stage probe conflated
// the toolchain's floor with the package's, and asserting a floor nobody has
// measured is exactly what this repo keeps catching elsewhere.
const provided = process.env.PACK_PROBE_TARBALL;
let tgz;
if (provided) {
  if (!existsSync(provided)) fail(`PACK_PROBE_TARBALL does not exist: ${provided}`);
  tgz = resolve(provided);
  ok(`consuming prebuilt tarball on node ${process.version}`);
} else {
// --- 1. build + pack -------------------------------------------------------
if (spawnSync("npm", ["run", "build"], { cwd: repo, shell: true }).status !== 0) fail("build");
const packed = spawnSync("npm", ["pack", "--silent"], { cwd: repo, shell: true, encoding: "utf8" });
if (packed.status !== 0) fail("npm pack");
  tgz = packed.stdout.trim().split("\n").pop().trim();
ok(`packed ${tgz}`);
// Armed here, not at the try below: the listing checks between this line and
// there also call fail(), and a tarball stranded in the clone lands untracked
// in `git status` -- .gitignore has no *.tgz rule. Only ever removes a tarball
// WE created; in consume mode it belongs to the caller.
cleanup = () => { try { rmSync(join(repo, tgz), { force: true }); } catch { /* ignore */ } };

// The tarball must not carry sources, tests or tooling.
const listing = spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd: repo, shell: true, encoding: "utf8" });
// npm's --json shape differs by version: an ARRAY of results on older npm,
// an OBJECT keyed by package name on newer (observed npm 11, 2026-08-22).
// Some configs also wrap stdout in notice lines. Parse the JSON span and
// accept either shape.
const rawListing = listing.stdout;
const jsonStart = Math.min(...["[", "{"].map((c) => rawListing.indexOf(c)).filter((i) => i >= 0));
const jsonEnd = Math.max(rawListing.lastIndexOf("]"), rawListing.lastIndexOf("}"));
if (!Number.isFinite(jsonStart) || jsonEnd < 0) fail("npm pack --dry-run --json produced no JSON");
const parsedListing = JSON.parse(rawListing.slice(jsonStart, jsonEnd + 1));
const listingEntry = Array.isArray(parsedListing) ? parsedListing[0] : Object.values(parsedListing)[0];
const files = listingEntry.files.map((f) => f.path);
const leaked = files.filter((f) => /^(test|smoke|tsconfig|\.env|server\.ts|index\.ts)/.test(f));
if (leaked.length) fail(`tarball leaks non-shippable files: ${leaked.join(", ")}`);
ok(`tarball is ${files.length} files, no sources or tests`);
}

// --- 2. install cold, no clone --------------------------------------------
const dir = mkdtempSync(join(tmpdir(), "packprobe-"));
let child;
cleanup = () => {
  // Kill the TREE: shell:true means child.pid is the shell's, and the node
  // grandchild is what holds `dir` open as its cwd.
  if (child?.pid) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  }
  // Teardown never decides the verdict -- an EBUSY on a temp directory is not a
  // failure of the artifact under test -- but a removal that fails says so
  // rather than vanishing into a bare catch.
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); }
  catch (e) { console.error(`  warn  could not remove ${dir}: ${e.code}`); }
  if (!provided && tgz) { try { rmSync(join(repo, tgz), { force: true }); } catch { /* ignore */ } }
};
try {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "packprobe", version: "1.0.0", private: true }));
  // Quoted for the reason build-mcpb.mjs states: shell:true re-splits, and this
  // argument is an absolute path into the clone. A clone under a path with a
  // space otherwise fails the cold install and reads as a bad tarball.
  const tarball = provided ? tgz : join(repo, tgz);
  // --loglevel error, not --silent: --silent writes nothing on failure (measured
  // 2026-09-15: status 1, 0 bytes on both streams), so the FAIL printed no cause.
  const inst = spawnSync("npm", ["install", "--loglevel", "error", `"${tarball}"`], { cwd: dir, shell: true, encoding: "utf8" });
  if (inst.status !== 0) {
    const cause = (inst.stderr?.trim() || inst.stdout?.trim() || "npm printed nothing").replace(/\s*\r?\n\s*/g, " | ");
    fail(`cold install failed (status ${inst.status}): ${cause.slice(0, 400)}`);
  }
  ok("installed into a clean project");

  const binName = Object.keys(pkg.bin ?? {})[0];
  if (!binName) fail("package declares no bin — npx cannot run it");

  // Launch through the INSTALLED BIN SHIM, not `node <path>`. This is the whole
  // point: the 2026-07-29 defect lived in the shim, and a probe that spawns the
  // entry file directly bypasses the shebang and passes against a broken package.
  // (That toothless version was written first and caught by mutation-probing it.)
  const isWin = process.platform === "win32";
  const shim = resolve(dir, "node_modules", ".bin", isWin ? `${binName}.cmd` : binName);
  // Launch with a DELIBERATELY MALFORMED knob. The server's only console write
  // is the line that rejects one, and a typo in a client's env block is the one
  // input a user gets wrong by accident. On stdout that line interleaves with
  // JSON-RPC and the session dies. The offline suite runs over an in-memory
  // transport with no stdout to corrupt, so this process is the only place the
  // real file descriptors are under test -- and it was launching with valid
  // knobs, so the warning never fired here either.
  //
  // HUD_CACHE_TTL_MS, not HUD_HTTP_ATTEMPTS: knobs are read per call, never at
  // import, so nothing is validated until a request path runs. The TTL is read
  // by the cache lookup at the top of hudGet, which is the first thing any tool
  // does. Measured here first -- a probe set on HUD_HTTP_ATTEMPTS produced no
  // diagnostic at all through initialize + tools/list, neither of which touches
  // a request path.
  //
  // HUD_API_TOKEN is REMOVED rather than passed through. The tool call below
  // then fails at the token check, which happens while the request headers are
  // built and therefore before any socket opens: the probe stays offline and
  // deterministic, and still runs far enough to read the knob.
  const BAD_KNOB = "pack-probe-malformed";
  const childEnv = { ...process.env, HUD_CACHE_TTL_MS: BAD_KNOB, HUD_HTTP_ATTEMPTS: "1" };
  delete childEnv.HUD_API_TOKEN;
  child = spawn(`"${shim}"`, [], {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: dir,
    shell: true,
    env: childEnv,
  });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");

  send({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "pack-probe", version: "1.0.0" } } });
  await new Promise((r) => setTimeout(r, 1200));
  // The lifecycle the requested protocol version defines: initialized follows
  // the initialize response, before any other request.
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  await new Promise((r) => setTimeout(r, 2000));
  // Reaches a request path, which is where the knobs are read. It answers with
  // the missing-token error, and that is the intended result: what is under
  // test is the channel the rejected knob is announced on, not the lookup.
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_metro_areas", arguments: {} } });
  await new Promise((r) => setTimeout(r, 1500));
  child.kill();
  // Windows keeps a lock on the install dir until the child is really gone;
  // without this wait, teardown throws EBUSY and masks the probe's own verdict.
  await new Promise((r) => { child.once("exit", r); setTimeout(r, 3000); });

  // Every line on stdout must be a JSON-RPC message. This used to drop
  // unparseable lines silently, so a diagnostic written to stdout would have
  // been swallowed by the probe and the framing break never seen. Checked
  // BEFORE the stderr assertion below so that a diagnostic on the wrong channel
  // is reported as what it is, quoting the line, rather than as an absence.
  const stdoutLines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const msgs = [];
  const junk = [];
  for (const line of stdoutLines) {
    try { msgs.push(JSON.parse(line)); } catch { junk.push(line); }
  }
  if (junk.length) fail(`stdout carries non-JSON-RPC lines, which breaks framing: ${junk.slice(0, 3).join(" | ").slice(0, 400)}`);
  ok(`stdout is ${stdoutLines.length} lines, all JSON-RPC`);

  // And the knob had to actually be rejected, or the check above is vacuous: a
  // probe that cannot produce the diagnostic cannot prove where it went.
  if (!/HUD_CACHE_TTL_MS/.test(err)) {
    fail(`the malformed knob produced no diagnostic at all — this probe cannot see where one goes. stderr: ${err.slice(0, 500)}`);
  }
  ok("a malformed knob is reported, and reported on stderr");

  const init = msgs.find((m) => m.id === 1);
  const tools = msgs.find((m) => m.id === 2);

  if (!init?.result) fail(`no initialize response. stderr: ${err.slice(0, 500)}`);
  ok(`initialize -> ${init.result.serverInfo?.name}@${init.result.serverInfo?.version}`);

  const list = tools?.result?.tools;
  if (!Array.isArray(list) || list.length === 0) fail(`tools/list returned nothing. stderr: ${err.slice(0, 500)}`);
  const malformed = list.filter((t) => !t.name || !t.description || !t.inputSchema);
  if (malformed.length) fail(`tools missing name/description/inputSchema: ${malformed.map((t) => t.name).join(", ")}`);
  ok(`tools/list -> ${list.length}: ${list.map((t) => t.name).join(", ")}`);

  // A non-empty list from any server would have passed the lines above. Hold the
  // transcript to this package: its name and version, exactly the tools the
  // manifest declares, and the missing-token answer to the tool call.
  const manifest = JSON.parse(readFileSync(join(repo, "manifest.json"), "utf8"));
  const problems = checkProbeTranscript(msgs, {
    name: manifest.name,
    version: pkg.version,
    tools: (manifest.tools ?? []).map((t) => t.name),
  });
  if (problems.length) fail(`the installed server is not the one this package declares:\n  ${problems.join("\n  ")}`);
  ok(`${manifest.name}@${pkg.version}, the ${manifest.tools.length} declared tools, and a tools/call reply`);

  console.log("PASS — the published artifact starts and serves its tools.");
} finally {
  cleanup();
}
