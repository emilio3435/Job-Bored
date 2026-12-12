/**
 * C4: RC-8 reads the PDF browser's own network log (pdf-netlog-hook.mjs).
 * These tests hold the pieces that do not need the check stack: the launch
 * options the hook gives the browser, the canary break that removes the
 * product's wall (all of it, and nothing else), the verdict read from a log,
 * the import hook itself in a real Node process, and what the driver reports.
 * The end-to-end proof is `npm run release-check` and its canary.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { PDF_BROWSER_WALL, launchOptions } from "../../server/materials-pdf.mjs";
import { assembleReport, BREAKS, CHECK_PORTS, renderSummary, sourceStackEnv } from "../../scripts/desktop-release-check.mjs";
import { CASES } from "./canary.mjs";
import { netLogLaunchOptions, PDF_NETLOG_DIR_ENV, pdfNetLogVerdict, WALL_OFF_BREAK } from "./pdf-netlog-hook.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

test("each PDF browser launch gets its own network log; the product's options are kept", () => {
  const product = launchOptions();
  const one = netLogLaunchOptions(product, { dir: "/tmp/x", wallOff: false, seq: 1, pid: 7 });
  const two = netLogLaunchOptions(product, { dir: "/tmp/x", wallOff: false, seq: 2, pid: 7 });
  assert.deepEqual(one.args.slice(0, product.args.length), product.args);
  assert.ok(one.args.includes("--log-net-log=/tmp/x/pdf-browser-7-1.json"));
  assert.ok(two.args.includes("--log-net-log=/tmp/x/pdf-browser-7-2.json"));
  assert.equal(one.headless, true);
});

test("the pdf-wall-off break removes the whole wall and nothing else", () => {
  const product = launchOptions();
  const broken = netLogLaunchOptions(product, { dir: "/tmp/x", wallOff: true, seq: 1 });
  for (const flag of PDF_BROWSER_WALL) assert.equal(broken.args.includes(flag), false, `${flag} removed`);
  assert.deepEqual(broken.args.filter((a) => !a.startsWith("--log-net-log=") && !a.startsWith("--net-log-capture-mode=")), product.args.filter((a) => !PDF_BROWSER_WALL.includes(a)));
  assert.ok(BREAKS.includes(WALL_OFF_BREAK));
  assert.deepEqual(CASES.find((c) => c.name === WALL_OFF_BREAK)?.expect, [{ check: "RC-8", tag: "[RC-8:pdf-egress]" }]);
});

/** A minimal Chrome net log with the given events. @param {[string, number, any][]} events */
function netLog(events) {
  const types = [...new Set(events.map(([type]) => type))];
  return JSON.stringify({
    constants: { logEventTypes: Object.fromEntries(types.map((t, i) => [t, i + 1])), logEventPhase: { PHASE_BEGIN: 1, PHASE_END: 2, PHASE_NONE: 0 } },
    events: events.map(([type, phase, params], i) => ({ type: types.indexOf(type) + 1, phase, source: { id: i + 1, type: 1 }, params })),
  });
}

test("RC-8's verdict: an outside connection, an outside lookup or another proxy fails; a request stopped at the wall does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-pdf-netlog-"));
  try {
    assert.match(pdfNetLogVerdict(dir, { printed: true }).problems.join("\n"), /left no network log/);
    assert.deepEqual(pdfNetLogVerdict(dir, { printed: false }).problems, []);

    writeFileSync(join(dir, "pdf-browser-1-1.json"), netLog([
      ["URL_REQUEST_START_JOB", 1, { url: "http://clients2.google.com/time/1/current?x=1" }],
      ["HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED", 0, { proxy_chain: "[127.0.0.1:0]" }],
      ["TCP_CONNECT_ATTEMPT", 1, { address: "127.0.0.1:0" }],
      ["UDP_CONNECT", 1, { address: "[2001:4860:4860::8888]:443" }],
    ]));
    const clean = pdfNetLogVerdict(dir, { printed: true });
    assert.deepEqual(clean.problems, []);
    assert.equal(clean.logs, 1);
    assert.equal(clean.stopped, 1);
    assert.match(clean.detail, /0 outside connections or lookups/);

    writeFileSync(join(dir, "pdf-browser-1-2.json"), netLog([
      ["TCP_CONNECT_ATTEMPT", 1, { address: "142.250.9.84:443" }],
      ["PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST", 0, { proxy_info: "PROXY 127.0.0.1:5555" }],
    ]));
    writeFileSync(join(dir, "pdf-browser-1-3.json"), netLog([
      ["HOST_RESOLVER_MANAGER_JOB", 1, { host: "https://www.google.com" }],
    ]));
    const dirty = pdfNetLogVerdict(dir, { printed: true });
    assert.deepEqual(dirty.problems.sort(), ["TCP_CONNECT_ATTEMPT 142.250.9.84:443", "handed requests to the proxy 127.0.0.1:5555"].sort());
    assert.match(dirty.detail, /^the PDF browser reached outside/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the hook, loaded the way the driver loads it, wraps the Playwright the product imports and only that", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-pdf-netlog-hook-"));
  try {
    const script = `
      const product = await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, "server", "materials-pdf.mjs")).href)});
      const viaProduct = await product.importPlaywright();
      const direct = await import("playwright");
      console.log(JSON.stringify({ wrapped: viaProduct.chromium !== direct.chromium, launch: typeof viaProduct.chromium.launch, name: viaProduct.chromium.name() }));`;
    const run = (/** @type {Record<string, string>} */ env) =>
      spawnSync(process.execPath, ["--import", pathToFileURL(join(REPO_ROOT, "tests", "release-check", "server-fence.mjs")).href, "--input-type=module", "-e", script], {
        cwd: REPO_ROOT,
        env: { PATH: process.env.PATH || "", HOME: dir, ...env },
        encoding: "utf8",
      });
    const on = run({ [PDF_NETLOG_DIR_ENV]: dir });
    assert.equal(on.status, 0, on.stderr);
    assert.deepEqual(JSON.parse(on.stdout.trim().split("\n").pop() || "{}"), { wrapped: true, launch: "function", name: "chromium" });
    const off = run({});
    assert.equal(off.status, 0, off.stderr);
    assert.equal(JSON.parse(off.stdout.trim().split("\n").pop() || "{}").wrapped, false, "without the setting, nothing is wrapped");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the driver passes the log folder to the stack, fails the report on a PDF browser connection, and says so", () => {
  const env = sourceStackEnv({ ports: { ...CHECK_PORTS }, proxy: {}, proxyPort: 1, egressLog: "/tmp/e", emptyEnvFile: "/tmp/empty", inherited: {}, pdfNetLogDir: "/tmp/pdf-logs" });
  assert.equal(env[PDF_NETLOG_DIR_ENV], "/tmp/pdf-logs");
  assert.equal(PDF_NETLOG_DIR_ENV in sourceStackEnv({ ports: { ...CHECK_PORTS }, proxy: {}, proxyPort: 1, egressLog: "/tmp/e", emptyEnvFile: "/tmp/empty", inherited: {} }), false);

  const network = { repointed: 0, externalBlocked: [], hostWritesStubbed: [], sheetWrites: [], livePortHits: [], externalWritesBlocked: [], serverEgress: [], pdfBrowserEgress: [] };
  const input = { mode: "source", app: {}, ports: { ...CHECK_PORTS }, seconds: 1, steps: {}, checks: [], screenshots: [], network, inbox: { ok: true, pdfBrowser: "Google Chrome", pdfNetwork: { detail: "1 PDF browser launch, 0 outside connections or lookups in its own network log; 4 outside requests it started failed at the wall" } } };
  const md = renderSummary(assembleReport(input));
  assert.match(md, /0 outside sends, 0 server-side outbound attempts and 0 outside connections or lookups by the PDF browser, from its own network log \(each of those five must be 0\)/);
  assert.match(md, /PDF browser: Google Chrome; 1 PDF browser launch, 0 outside connections or lookups/);
  const dirty = assembleReport({ ...input, network: { ...network, pdfBrowserEgress: ["TCP_CONNECT_ATTEMPT 142.250.9.84:443"] } });
  assert.ok(dirty.failures.includes("network pdfBrowserEgress: 1"));
});
