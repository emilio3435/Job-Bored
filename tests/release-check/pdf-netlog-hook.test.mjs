/**
 * C4: RC-8 reads the PDF browser's own network log (pdf-netlog-hook.mjs).
 * These tests hold the pieces that do not need the check stack: the launch
 * options the hook gives the browser, the canary break that removes the
 * product's wall (all of it, and nothing else), the verdict read from a log,
 * the import hook itself in a real Node process, and what the driver reports.
 * C5: the verdict's positive half (each launch's log shows the wall in force,
 * from the hook's probe request), with a real browser launched the product's
 * way, with the wall and without it. The end-to-end proof is
 * `npm run release-check` and its canary.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { ensureBrowsersPath, importPlaywright, launchOptions, launchPdfBrowser, PDF_BROWSER_WALL } from "../../server/materials-pdf.mjs";
import { assembleReport, BREAKS, CHECK_PORTS, renderSummary, sourceStackEnv } from "../../scripts/desktop-release-check.mjs";
import { CASES } from "./canary.mjs";
import { WALL_PROBE_PATH } from "../pdf-browser-netlog.mjs";
import { netLogLaunchOptions, PDF_NETLOG_DIR_ENV, pdfNetLogVerdict, WALL_OFF_BREAK, wrapChromium } from "./pdf-netlog-hook.mjs";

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
  assert.deepEqual(CASES.find((c) => c.name === WALL_OFF_BREAK)?.expect, [{ check: "RC-8", tag: "[RC-8:pdf-egress]", says: "ran without the wall" }]);
});

/** A minimal Chrome net log with the given events. @param {[string, number, any][]} events */
function netLog(events) {
  const types = [...new Set(events.map(([type]) => type))];
  return JSON.stringify({
    constants: { logEventTypes: Object.fromEntries(types.map((t, i) => [t, i + 1])), logEventPhase: { PHASE_BEGIN: 1, PHASE_END: 2, PHASE_NONE: 0 } },
    events: events.map(([type, phase, params], i) => ({ type: types.indexOf(type) + 1, phase, source: { id: i + 1, type: 1 }, params })),
  });
}

/**
 * What a walled launch's log holds after the hook's probe, as measured with
 * Playwright's headless shell (macOS and Linux) and Google Chrome (macOS).
 * @param {number} [port]
 * @returns {[string, number, any][]}
 */
function walledProbe(port = 40001) {
  return [
    ["URL_REQUEST_START_JOB", 1, { url: `http://127.0.0.1:${port}${WALL_PROBE_PATH}`, method: "GET" }],
    ["PROXY_CONFIG_CHANGED", 0, { new_config: { bypass_list: ["<-loopback>"], single_proxy: ["[127.0.0.1:0]"] } }],
    ["PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST", 0, { proxy_info: "PROXY 127.0.0.1:0" }],
    ["HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED", 0, { proxy_chain: "[127.0.0.1:0]" }],
    ["HOST_RESOLVER_MANAGER_REQUEST", 1, { host: "http://~notfound" }],
  ];
}

/** Same as netLog, with one END event for the resolver request (same source id as its BEGIN). @param {[string, number, any][]} events */
function netLogWithResolverEnd(events) {
  const parsed = JSON.parse(netLog(events));
  const begin = parsed.events.find((/** @type {any} */ e) => e.params?.host === "http://~notfound");
  if (begin) parsed.events.push({ type: begin.type, phase: 2, source: begin.source, params: { net_error: -105 } });
  return JSON.stringify(parsed);
}

test("RC-8's verdict: an outside connection, an outside lookup or another proxy fails; a request stopped at the wall does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-pdf-netlog-"));
  try {
    assert.match(pdfNetLogVerdict(dir, { printed: true }).problems.join("\n"), /left no network log/);
    assert.deepEqual(pdfNetLogVerdict(dir, { printed: false }).problems, []);

    writeFileSync(join(dir, "pdf-browser-1-1.json"), netLogWithResolverEnd([
      ...walledProbe(),
      ["URL_REQUEST_START_JOB", 1, { url: "http://clients2.google.com/time/1/current?x=1" }],
      ["TCP_CONNECT_ATTEMPT", 1, { address: "127.0.0.1:0" }],
      ["UDP_CONNECT", 1, { address: "[2001:4860:4860::8888]:443" }],
    ]));
    const clean = pdfNetLogVerdict(dir, { printed: true });
    assert.deepEqual(clean.problems, []);
    assert.equal(clean.logs, 1);
    assert.equal(clean.stopped, 1);
    assert.match(clean.detail, /each with the wall in force by its own network log/);
    assert.match(clean.detail, /0 outside connections or lookups/);

    writeFileSync(join(dir, "pdf-browser-1-2.json"), netLogWithResolverEnd([
      ...walledProbe(),
      ["TCP_CONNECT_ATTEMPT", 1, { address: "142.250.9.84:443" }],
    ]));
    writeFileSync(join(dir, "pdf-browser-1-3.json"), netLogWithResolverEnd([
      ...walledProbe(),
      ["HOST_RESOLVER_MANAGER_JOB", 1, { host: "https://www.google.com" }],
      ["PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST", 0, { proxy_info: "PROXY 127.0.0.1:5555" }],
    ]));
    const dirty = pdfNetLogVerdict(dir, { printed: true });
    assert.deepEqual(dirty.problems.sort(), [
      "TCP_CONNECT_ATTEMPT 142.250.9.84:443",
      "handed requests to the proxy 127.0.0.1:5555",
      "launch 1-3: a request was sent PROXY 127.0.0.1:5555, not to the wall's dead proxy 127.0.0.1:0",
    ].sort());
    assert.match(dirty.detail, /^1 of 3 PDF browser launches ran without the wall/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("RC-8's verdict needs every launch to show its wall: a quiet log without it fails, whatever the browser (C5)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-pdf-netlog-"));
  try {
    // Playwright's headless shell with the wall removed, on the Linux runner
    // (run 49003265803): no background traffic, so nothing "outside" to see.
    // Measured shape: the environment's proxy (HTTP_PROXY) or none, the probe
    // sent direct to its loopback listener, no resolver rule.
    writeFileSync(join(dir, "pdf-browser-2-1.json"), netLog([
      ["URL_REQUEST_START_JOB", 1, { url: `http://127.0.0.1:40002${WALL_PROBE_PATH}` }],
      ["PROXY_CONFIG_CHANGED", 0, { new_config: { proxy_per_scheme: { http: ["[127.0.0.1:9]"], https: ["[127.0.0.1:9]"] } } }],
      ["PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST", 0, { proxy_info: "DIRECT" }],
      ["TCP_CONNECT_ATTEMPT", 1, { address: "127.0.0.1:40002" }],
    ]));
    const off = pdfNetLogVerdict(dir, { printed: true });
    assert.deepEqual(off.problems, [
      'launch 2-1: its proxy settings were {"proxy_per_scheme":{"http":["[127.0.0.1:9]"],"https":["[127.0.0.1:9]"]}}, not the wall\'s dead proxy 127.0.0.1:0 with <-loopback>',
      "launch 2-1: a request was sent DIRECT, not to the wall's dead proxy 127.0.0.1:0",
      "launch 2-1: its resolver did not answer every name with not-found (the wall's resolver rule was not in effect)",
      "launch 2-1: the wall probe reached its listener on this computer, around the wall",
    ]);
    assert.match(off.detail, /^1 of 1 PDF browser launch ran without the wall, by its own network log/);

    // A log with nothing in it (no probe ran) proves nothing, so it fails too.
    writeFileSync(join(dir, "pdf-browser-2-1.json"), netLog([["COOKIE_STORE_ALIVE", 1, {}]]));
    assert.match(pdfNetLogVerdict(dir, { printed: true }).problems.join("\n"), /the wall probe is not in its log/);

    // Half a wall is no wall: the right proxy with Chrome's direct list kept, or no resolver rule.
    writeFileSync(join(dir, "pdf-browser-2-1.json"), netLog([
      ...walledProbe().map(([t, ph, p]) => /** @type {[string, number, any]} */ ([t, ph, t === "PROXY_CONFIG_CHANGED" ? { new_config: { single_proxy: ["[127.0.0.1:0]"] } } : p])),
    ]));
    const half = pdfNetLogVerdict(dir, { printed: true }).problems.join("\n");
    assert.match(half, /proxy settings were \{"single_proxy"/);
    assert.match(half, /resolver rule was not in effect/);

    // A launch that failed (the product then tries another browser) is read for outside traffic only.
    rmSync(join(dir, "pdf-browser-2-1.json"));
    writeFileSync(join(dir, "pdf-browser-2-2.json"), netLogWithResolverEnd(walledProbe()));
    writeFileSync(join(dir, "failed-launch-2-1.json"), netLog([["COOKIE_STORE_ALIVE", 1, {}]]));
    assert.deepEqual(pdfNetLogVerdict(dir, { printed: true }).problems, []);
    writeFileSync(join(dir, "failed-launch-2-1.json"), netLog([["TCP_CONNECT_ATTEMPT", 1, { address: "142.250.9.84:443" }]]));
    assert.deepEqual(pdfNetLogVerdict(dir, { printed: true }).problems, ["TCP_CONNECT_ATTEMPT 142.250.9.84:443"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Can this machine start a browser the product would print with? */
async function hasPdfBrowser() {
  ensureBrowsersPath();
  try {
    await importPlaywright();
  } catch {
    return false;
  }
  return true;
}

/**
 * The walled launch goes through the product's own launchPdfBrowser (any
 * browser it picks). The launch without the wall uses Playwright's own build
 * only, which makes no background requests: an installed Chrome without its
 * wall would phone home from every test run. Without that build it skips.
 */
for (const wallOff of [false, true]) {
  test(`a real launch through the hook: ${wallOff ? "without the wall, RC-8 fails it" : "with the wall, the product's way, RC-8 sees it in force"} (C5)`, { timeout: 60_000, skip: (await hasPdfBrowser()) ? false : "playwright is not installed" }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "rc-pdf-netlog-real-"));
    try {
      const env = { [PDF_NETLOG_DIR_ENV]: dir, ...(wallOff ? { JOBBORED_RELEASE_CHECK_BREAK: WALL_OFF_BREAK } : {}) };
      const chromium = wrapChromium((await importPlaywright()).chromium, env);
      /** @type {{ browser: any, found: { name: string } }} */
      let launched;
      if (!wallOff) {
        try {
          launched = await launchPdfBrowser(chromium);
        } catch (error) {
          t.skip(`no browser JobBored could print with (${/** @type {Error} */ (error).message.split("\n")[0]})`);
          return;
        }
      } else {
        const { executablePath, ...playwrightBuild } = launchOptions();
        void executablePath;
        try {
          launched = { browser: await chromium.launch(playwrightBuild), found: { name: "Playwright Chromium" } };
        } catch (error) {
          t.skip(`Playwright's own build is not installed (${/** @type {Error} */ (error).message.split("\n")[0]})`);
          return;
        }
      }
      const { browser, found } = launched;
      try {
        assert.deepEqual(browser.contexts().length, 0, "the probe's context is closed before the product sees the browser");
        const page = await browser.newPage();
        await page.setContent("<p>sample</p>");
        assert.equal((await page.pdf()).subarray(0, 5).toString("latin1"), "%PDF-");
      } finally {
        await browser.close();
      }
      const verdict = pdfNetLogVerdict(dir, { printed: true });
      process.stdout.write(`# ${found.name}, wall ${wallOff ? "removed" : "in place"}: ${verdict.detail}\n`);
      if (!wallOff) {
        assert.deepEqual(verdict.problems, []);
      } else {
        assert.match(verdict.detail, /^1 of 1 PDF browser launch ran without the wall/);
        assert.ok(verdict.problems.some((p) => /proxy settings were .*not the wall's/.test(p)), verdict.problems.join("\n"));
        assert.ok(verdict.problems.some((p) => /resolver rule was not in effect/.test(p)), verdict.problems.join("\n"));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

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
  assert.match(md, /0 outside sends, 0 server-side outbound attempts and 0 problems in the PDF browser's own network log \(an outside connection or lookup, or a launch without its wall\) \(each of those five must be 0\)/);
  assert.match(md, /PDF browser: Google Chrome; 1 PDF browser launch, 0 outside connections or lookups/);
  const dirty = assembleReport({ ...input, network: { ...network, pdfBrowserEgress: ["TCP_CONNECT_ATTEMPT 142.250.9.84:443"] } });
  assert.ok(dirty.failures.includes("network pdfBrowserEgress: 1"));
});
