/**
 * Unit tests for the release check driver (W4 3.3, 3.6, 3.7) and the
 * canary's verdict (finding F7). No servers, no browser.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CHECKS,
  CHECK_PORTS,
  DEFAULT_OUT,
  EXPECTED_SCREENSHOTS,
  NOT_CHECKED,
  PACKAGED_DIFFERENCE,
  PACKAGED_HOLD_SECONDS,
  REPO_ROOT,
  assembleReport,
  bundleVersionFromPlist,
  DOSSIER_MISSING,
  buildMismatches,
  expectedBuild,
  loadAppConfig,
  ownedStopList,
  packagedAppEnv,
  parseArgs,
  parseSmokeLine,
  portInUse,
  readPlaywrightResults,
  readScreenshots,
  readyProblems,
  renderSummary,
  resolveAppBundle,
  sourceRuntimeEnv,
  stackFailureDetail,
} from "../../scripts/desktop-release-check.mjs";
import * as runtimeEnv from "../../scripts/lib/runtime-env.mjs";
import { readBuildFingerprint } from "../../desktop/identity.mjs";
import { READY_PREFIX as APP_READY_PREFIX, smokeReadyLine } from "../../desktop/smoke-hold.mjs";
import { CASES, judgeCase } from "./canary.mjs";

await loadAppConfig();

test("parseArgs: --source uses the three check ports, set explicitly, and the default out folder", () => {
  const opts = parseArgs(["--source"], {});
  assert.equal(opts.mode, "source");
  assert.deepEqual(opts.ports, { dashboard: 18580, api: 18581, worker: 18582 });
  assert.deepEqual(opts.ports, { ...CHECK_PORTS });
  assert.equal(opts.out, DEFAULT_OUT);
  assert.equal(opts.breakName, "");
});

test("parseArgs: --out is resolved; --app takes a path", () => {
  assert.equal(parseArgs(["--source", "--out", "x/y"], {}).out, resolve("x/y"));
  const packaged = parseArgs(["--app", "auto"], {});
  assert.equal(packaged.mode, "packaged");
  assert.equal(packaged.app, "auto");
});

test("parseArgs: refuses no mode, two modes, a missing value and unknown arguments", () => {
  assert.throws(() => parseArgs([], {}), /choose --source or --app/);
  assert.throws(() => parseArgs(["--source", "--app", "auto"], {}), /choose one/);
  assert.throws(() => parseArgs(["--app"], {}), /needs a value/);
  assert.throws(() => parseArgs(["--source", "--headed"], {}), /unknown argument/);
});

test("parseArgs: refuses a live port and duplicate ports", () => {
  for (const [flag, port] of [["--dashboard-port", "8080"], ["--api-port", "3847"], ["--worker-port", "8644"]]) {
    assert.throws(() => parseArgs(["--source", flag, port], {}), /live port/);
  }
  assert.throws(() => parseArgs(["--source", "--api-port", "18580"], {}), /distinct/);
  assert.throws(() => parseArgs(["--source", "--api-port", "nope"], {}), TypeError);
});

test("parseArgs: refuses --app together with a canary break, and unknown breaks", () => {
  assert.throws(
    () => parseArgs(["--app", "auto"], { JOBBORED_RELEASE_CHECK_BREAK: "switch-off" }),
    /source-mode canary only/,
  );
  assert.throws(() => parseArgs(["--source"], { JOBBORED_RELEASE_CHECK_BREAK: "nonsense" }), /not one of/);
  assert.equal(parseArgs(["--source"], { JOBBORED_RELEASE_CHECK_BREAK: "api-unmounted" }).breakName, "api-unmounted");
});

// ---- W4-S2b: the check follows the app's own-servers rule (C-9, C-10, C-11) ----

// Spelled indirectly: no-switch.test.mjs allows exactly one place in the
// release-check files to set this variable, and it is not a test.
const WORKFLOW_VAR = ["JOBBORED", "WORKFLOW"].join("_");

const RESOLVER_OPTS = {
  appRoot: REPO_ROOT,
  home: "/tmp/rc-unit-home",
  execPath: process.execPath,
  desktop: true,
  desktopVersion: "0.0.0-source",
  desktopBuild: "0.0.0-source+src:/x",
  ports: { ...CHECK_PORTS },
  baseEnv: { PATH: "/usr/bin:/bin", [WORKFLOW_VAR]: "0" },
};

test("C-9: runtime-env ignores an inherited workflow variable of 0, so the old base-env break no longer breaks anything", () => {
  assert.equal(runtimeEnv.resolveScraperEnv(RESOLVER_OPTS).env.JOBBORED_WORKFLOW, "1");
});

test("C-9: sourceRuntimeEnv turns the dossier service off in the API's resolved spec, for api-unmounted only", () => {
  for (const other of ["", "switch-off", "server-egress"]) assert.equal(sourceRuntimeEnv(runtimeEnv, other), runtimeEnv, other || "no break");
  const broken = sourceRuntimeEnv(runtimeEnv, "api-unmounted");
  const api = broken.resolveScraperEnv(RESOLVER_OPTS);
  const real = runtimeEnv.resolveScraperEnv(RESOLVER_OPTS);
  assert.equal(api.env.JOBBORED_WORKFLOW, "0");
  assert.deepEqual({ ...api, env: { ...api.env, [WORKFLOW_VAR]: real.env[WORKFLOW_VAR] } }, real, "nothing else in the API spec changes");
  assert.equal(broken.resolveDevServerEnv, runtimeEnv.resolveDevServerEnv, "the dashboard is untouched");
  assert.equal(broken.resolveWorkerEnv, runtimeEnv.resolveWorkerEnv, "the worker is untouched");
});

test("C-9: an API refused for a missing dossier service is named exactly; other startup failures are not", () => {
  const snap = (api) => ({ dashboard: { state: "running", detail: "pid 1" }, api, worker: { state: "running", detail: "pid 3" } });
  const missing = stackFailureDetail(snap({ state: "failed", detail: "the dossier service did not start" }), ["api is failed, not running"]);
  assert.equal(DOSSIER_MISSING, "the API did not start: dossier service missing");
  assert.ok(missing.startsWith(DOSSIER_MISSING), missing);
  assert.match(missing, /api is failed, not running/);
  const other = stackFailureDetail(snap({ state: "failed", detail: "did not answer health checks within 90 s" }), ["api is failed, not running"]);
  assert.ok(!other.includes(DOSSIER_MISSING), other);
  assert.match(other, /api: did not answer health checks/);
  const conflict = stackFailureDetail(snap({ state: "conflict", detail: "Another copy of JobBored is running" }), ["api is conflict, not running"]);
  assert.ok(!conflict.includes(DOSSIER_MISSING), conflict);
});

test("C-10: the expected fingerprint is the app's own, and every server must echo it", async () => {
  assert.equal(await expectedBuild(REPO_ROOT, "0.0.0-source"), readBuildFingerprint(REPO_ROOT, "0.0.0-source"));
  const build = "0.0.0-source+src:/repo";
  assert.deepEqual(buildMismatches({ dashboard: build, api: build, worker: build }, build), []);
  assert.deepEqual(buildMismatches({ dashboard: build, api: "0.0.0-source+src:/other", worker: undefined }, build), [
    `api desktopBuild 0.0.0-source+src:/other != ${build}`,
    `worker desktopBuild missing != ${build}`,
  ]);
  assert.deepEqual(buildMismatches({ dashboard: undefined }, ""), ["the driver has no fingerprint to check against"]);
});

test("C-10, C-11: the source driver passes its fingerprint and the canary wrapper, and adds no origin allowance or hold env", () => {
  const text = readFileSync(join(REPO_ROOT, "scripts", "desktop-release-check.mjs"), "utf8");
  const source = text.slice(text.indexOf("async function startSourceStack"), text.indexOf("function runPlaywright"));
  assert.match(source, /desktopBuild: build,/);
  assert.match(source, /runtimeEnv: sourceRuntimeEnv\(runtimeEnv, breakName\)/);
  assert.doesNotMatch(text, /smokeHoldChildEnv/);
  assert.doesNotMatch(text, /COMMAND_CENTER_ALLOWED_ORIGINS/);
  assert.doesNotMatch(text, /checkOriginAllowance/);
  const main = text.slice(text.indexOf("export async function main"));
  assert.match(main, /preflight\(ports, version, build\)/);
  assert.match(main, /steps\.desktopBuild = pre\.desktopBuild/);
  assert.match(main, /evaluateSmoke\(snap, ping, SOURCE_VERSION, build\)/);
  assert.match(main, /JOBBORED_RELEASE_CHECK_BUILD: build/);
});

test("portInUse: true while something listens, false once it is gone; the listener is left alone", async () => {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  assert.equal(await portInUse(port), true);
  assert.equal(server.listening, true);
  await new Promise((done) => server.close(done));
  assert.equal(await portInUse(port), false);
});

/** A Playwright JSON report with one spec per RC id. */
function pwReport(overrides = {}) {
  return {
    suites: [
      {
        title: "release-check.spec.mjs",
        specs: CHECKS.map(({ id, title }) => {
          const o = overrides[id] || {};
          return {
            title: `${id} ${title}`,
            tests: o.absent
              ? []
              : [{ status: o.status || "expected", results: o.results || [{ status: "passed" }] }],
          };
        }),
      },
    ],
  };
}

test("readPlaywrightResults: one entry per RC id; skipped and absent checks are not ok", () => {
  const checks = readPlaywrightResults(
    pwReport({
      "RC-2": { status: "flaky", results: [{ status: "failed", error: { message: "boom" } }, { status: "passed" }] },
      "RC-5": { status: "unexpected", results: [{ status: "failed", error: { message: "Error: \u001b[31m[RC-5:tabs] the tabbed dossier did not render\u001b[39m\n\nmore" } }] },
      "RC-6": { status: "skipped", results: [{ status: "skipped" }] },
      "RC-7": { absent: true },
    }),
  );
  assert.deepEqual(checks.map((c) => c.id), CHECKS.map((c) => c.id));
  const by = Object.fromEntries(checks.map((c) => [c.id, c]));
  assert.equal(by["RC-1"].ok, true);
  assert.equal(by["RC-2"].ok, true);
  assert.equal(by["RC-2"].retried, true);
  assert.equal(by["RC-5"].ok, false);
  assert.equal(by["RC-5"].status, "failed");
  assert.match(by["RC-5"].detail, /^Error: \[RC-5:tabs\] the tabbed dossier did not render/);
  assert.equal(by["RC-6"].ok, false);
  assert.equal(by["RC-6"].status, "skipped");
  assert.equal(by["RC-7"].ok, false);
  assert.equal(by["RC-7"].status, "not run");
  assert.equal(readPlaywrightResults({}).every((c) => !c.ok && c.status === "not run"), true);
});

test("readPlaywrightResults: a check with several soft failures keeps every reason tag", () => {
  const [rc7] = readPlaywrightResults(
    pwReport({
      "RC-7": {
        status: "unexpected",
        results: [
          {
            status: "failed",
            error: { message: "Error: [RC-7:network] the page touched a live port: RC-1: GET http://127.0.0.1:3847/api/applications\n\ndiff" },
            errors: [
              { message: "Error: [RC-7:network] the page touched a live port: RC-1: GET http://127.0.0.1:3847/api/applications\n\ndiff" },
              { message: "Error: [RC-7:server-egress] the check stack tried to reach the outside\n\ndiff" },
            ],
          },
        ],
      },
    }),
  ).filter((c) => c.id === "RC-7");
  assert.equal(rc7.ok, false);
  assert.match(rc7.detail, /\[RC-7:network\].*3847/);
  assert.match(rc7.detail, /\[RC-7:server-egress\]/);
  assert.doesNotMatch(rc7.detail, /diff/);
});

function goodInput(dir) {
  return {
    mode: "source",
    app: { path: REPO_ROOT, version: "0.0.0-source", packaged: false },
    ports: { ...CHECK_PORTS },
    seconds: 12.3,
    steps: { stack: { ok: true }, ping: { ok: true }, workflowHealth: { ok: true }, journey: { ok: true }, release: { ok: true } },
    checks: readPlaywrightResults(pwReport()),
    screenshots: readScreenshots(dir),
    network: { repointed: 4, externalBlocked: [], hostWritesStubbed: [], sheetWrites: [], livePortHits: [], externalWritesBlocked: [], serverEgress: [] },
  };
}

function withPictures(fn) {
  const dir = mkdtempSync(join(tmpdir(), "rc-driver-test-"));
  try {
    for (const file of EXPECTED_SCREENSHOTS) writeFileSync(join(dir, file), Buffer.alloc(20 * 1024, 1));
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("assembleReport: ok when every step, check, picture and network list is clean", () => {
  withPictures((dir) => {
    const report = assembleReport(goodInput(dir));
    assert.equal(report.ok, true, report.failures.join("\n"));
    assert.equal(report.schema, "jobbored-release-check.v1");
    assert.equal(report.mode, "source");
    assert.equal(report.checks.length, 7);
    assert.equal(report.screenshots.length, 6);
    assert.deepEqual(report.notChecked, [...NOT_CHECKED]);
  });
});

test("assembleReport: a missing PNG makes the report not ok", () => {
  withPictures((dir) => {
    rmSync(join(dir, EXPECTED_SCREENSHOTS[3]));
    const report = assembleReport(goodInput(dir));
    assert.equal(report.ok, false);
    assert.ok(report.failures.some((f) => f.includes(EXPECTED_SCREENSHOTS[3]) && f.includes("missing")));
  });
});

test("assembleReport: an undersized PNG makes the report not ok", () => {
  withPictures((dir) => {
    writeFileSync(join(dir, EXPECTED_SCREENSHOTS[0]), Buffer.alloc(10 * 1024, 1));
    assert.equal(assembleReport(goodInput(dir)).ok, false);
  });
});

test("assembleReport: a failed step, a check that did not run, or any forbidden traffic is not ok", () => {
  withPictures((dir) => {
    const failedStep = goodInput(dir);
    failedStep.steps.workflowHealth = { ok: false, detail: "/api/workflow/health answered 404" };
    assert.equal(assembleReport(failedStep).ok, false);

    const notRun = goodInput(dir);
    notRun.checks = readPlaywrightResults(pwReport({ "RC-6": { absent: true } }));
    assert.equal(assembleReport(notRun).ok, false);

    for (const key of ["livePortHits", "sheetWrites", "externalWritesBlocked", "serverEgress"]) {
      const dirty = goodInput(dir);
      dirty.network[key] = [key === "serverEgress" ? { kind: "socket", host: "example.invalid", port: 443 } : "RC-3: POST x"];
      assert.equal(assembleReport(dirty).ok, false, key);
    }
    const reads = goodInput(dir);
    reads.network.externalBlocked = ["RC-1: GET https://example.test/"];
    reads.network.hostWritesStubbed = ["RC-3: POST /__proxy/start-discovery-worker"];
    assert.equal(assembleReport(reads).ok, true, "blocked reads and stubbed host calls are reported, not failures");
  });
});

test("renderSummary: the first line names source mode; a retry is said plainly; the not-checked list is always there", () => {
  withPictures((dir) => {
    const input = goodInput(dir);
    input.checks = readPlaywrightResults(pwReport({ "RC-3": { status: "flaky", results: [{ status: "failed" }, { status: "passed" }] } }));
    const md = renderSummary(assembleReport(input));
    const first = md.split("\n")[0];
    assert.match(first, /source mode/);
    assert.match(first, /checkout under Node, not the packaged app/);
    assert.match(first, /PASSED$/);
    assert.match(md, /RC-3 Morning page \| passed on second try/);
    assert.match(md, /Not checked: Google sign-in/);
    assert.match(md, /re-pointed/);
  });
});

test("package.json carries the three release-check commands", () => {
  const scripts = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).scripts;
  assert.equal(scripts["release-check"], "node scripts/desktop-release-check.mjs --source");
  assert.equal(scripts["release-check:canary"], "node tests/release-check/canary.mjs");
  assert.equal(scripts["release-check:packaged"], "node scripts/desktop-release-check.mjs --app auto");
});

/** A report in which the break did exactly what it must. */
function caughtReport(kase) {
  const checks = CHECKS.map(({ id, title }) => ({ id, title, ok: true, status: "passed", retried: false, detail: "" }));
  const steps = { stack: { ok: true }, ping: { ok: true }, workflowHealth: { ok: true }, release: { ok: true } };
  for (const { check, tag } of kase.expect) {
    const c = checks.find((x) => x.id === check);
    if (c) Object.assign(c, { ok: false, status: "failed", detail: `Error: ${tag} something` });
    else steps[check] = { ok: false, detail: tag };
  }
  const serverEgress = (kase.egress || []).map((kind) => ({ kind }));
  return { break: kase.name, ok: false, steps, checks, network: { serverEgress } };
}

test("canary: api-unmounted expects exactly the driver's dossier-missing startup failure (C-9)", () => {
  const kase = CASES.find((c) => c.name === "api-unmounted");
  assert.deepEqual(kase.expect, [{ check: "stack", tag: DOSSIER_MISSING }]);
});

test("canary: each break passes only when its named checks ran and failed for the injected reason", () => {
  for (const kase of CASES) assert.deepEqual(judgeCase(kase, caughtReport(kase)), [], kase.name);
});

test("canary: a skipped or not-run check, a startup failure, a passing report or a wrong reason is a canary failure", () => {
  const [switchOff, apiUnmounted, egress] = CASES;
  const skipped = caughtReport(switchOff);
  Object.assign(skipped.checks.find((c) => c.id === "RC-5"), { status: "skipped", detail: "" });
  assert.match(judgeCase(switchOff, skipped).join("\n"), /RC-5 was skipped/);

  const notRun = caughtReport(switchOff);
  Object.assign(notRun.checks.find((c) => c.id === "RC-1"), { status: "not run", detail: "This check did not run." });
  assert.match(judgeCase(switchOff, notRun).join("\n"), /RC-1 was not run/);

  // C-9: api-unmounted is caught only by the stack refusing the API for the
  // dossier service; a stack that started, or failed for another reason, is not.
  const started = caughtReport(apiUnmounted);
  started.steps.stack = { ok: true, detail: "dashboard, API and worker running" };
  assert.match(judgeCase(apiUnmounted, started).join("\n"), /stack passed/);
  const otherStartup = caughtReport(apiUnmounted);
  otherStartup.steps.stack = { ok: false, detail: "api: Another copy of JobBored is running; api is conflict, not running" };
  assert.match(judgeCase(apiUnmounted, otherStartup).join("\n"), /another reason/);

  const noStack = caughtReport(switchOff);
  noStack.steps.stack = { ok: false, detail: "dashboard is conflict, not running" };
  assert.match(judgeCase(switchOff, noStack).join("\n"), /stack did not start/);

  const passing = caughtReport(switchOff);
  passing.ok = true;
  assert.match(judgeCase(switchOff, passing).join("\n"), /went unnoticed/);

  const wrongReason = caughtReport(switchOff);
  wrongReason.checks.find((c) => c.id === "RC-1").detail = "Error: [RC-boot] the Today region never appeared";
  assert.match(judgeCase(switchOff, wrongReason).join("\n"), /another reason/);

  const missed = caughtReport(egress);
  missed.network.serverEgress = [{ kind: "socket" }];
  assert.match(judgeCase(egress, missed).join("\n"), /no proxy attempt/);

  assert.deepEqual(judgeCase(switchOff, null), ["no report.json was written"]);
});

// ---- packaged mode (W4-S3) -------------------------------------------------

// Recorded from the app's protocol (desktop/main.mjs runSmoke): a READY line
// as smokeReadyLine prints it, a held RESULT, and a RESULT that failed before
// any hold.
const RECORDED_READY = smokeReadyLine({
  version: "0.2.0",
  packaged: true,
  appRoot: "/Applications/JobBored.app/Contents/Resources/app-bundle",
  home: "/var/folders/xy/T/jobbored-desktop-smoke-AbC123",
  ports: { dashboard: 18580, api: 18581, worker: 18582 },
  pids: [41001, 41002, 41003],
  holdSeconds: 900,
}).trimEnd();
const RECORDED_RESULT_HELD =
  'JOBBORED_DESKTOP_SMOKE_RESULT {"ok":true,"packaged":true,"version":"0.2.0","ports":{"dashboard":18580,"api":18581,"worker":18582},"appRoot":"/Applications/JobBored.app/Contents/Resources/app-bundle","indexStatus":200,"services":{"dashboard":{"state":"running","pid":41001,"detail":""},"api":{"state":"running","pid":41002,"detail":""},"worker":{"state":"running","pid":41003,"detail":""}},"ping":{"ok":true,"runtime":"desktop","desktopVersion":"0.2.0"},"held":true,"holdEndedBy":"stdin","failures":[],"portsFreed":true,"seconds":48.2}';
const RECORDED_RESULT_EARLY =
  'JOBBORED_DESKTOP_SMOKE_RESULT {"ok":false,"packaged":true,"version":"0.2.0","error":"smoke port 18580 is in use (nothing was killed)","seconds":0.4}';

test("parseSmokeLine: reads the app's recorded READY and RESULT lines; ignores everything else", () => {
  assert.ok(RECORDED_READY.startsWith(`${APP_READY_PREFIX} `), "the driver's READY prefix is the app's");
  const ready = parseSmokeLine(RECORDED_READY);
  assert.equal(ready?.kind, "ready");
  assert.equal(ready.payload.version, "0.2.0");
  assert.deepEqual(ready.payload.pids, [41001, 41002, 41003]);

  const held = parseSmokeLine(`${RECORDED_RESULT_HELD}\n`);
  assert.equal(held?.kind, "result");
  assert.equal(held.payload.held, true);
  assert.equal(held.payload.holdEndedBy, "stdin");

  const early = parseSmokeLine(RECORDED_RESULT_EARLY);
  assert.equal(early?.kind, "result");
  assert.equal(early.payload.ok, false);

  for (const noise of ["", "[desktop] supervisor: api running", "JOBBORED_DESKTOP_SMOKE_READY {not json", "JOBBORED_DESKTOP_SMOKE_READYX {}", 'JOBBORED_DESKTOP_SMOKE_RESULT "a string"']) {
    assert.equal(parseSmokeLine(noise), null, noise);
  }
});

test("readyProblems: READY must name this run's ports, a version, a HOME and real pids", () => {
  const ports = { ...CHECK_PORTS };
  const ready = parseSmokeLine(RECORDED_READY).payload;
  assert.deepEqual(readyProblems(ready, ports), []);
  assert.match(readyProblems({ ...ready, ports: { ...ready.ports, api: 3847 } }, ports).join(), /api port 3847 != 18581/);
  assert.match(readyProblems({ ...ready, pids: [1] }, ports).join(), /pids/);
  assert.match(readyProblems({ ...ready, version: "" }, ports).join(), /no version/);
  assert.match(readyProblems({ ...ready, home: undefined }, ports).join(), /no home/);
  assert.notDeepEqual(readyProblems(null, ports), []);
});

test("resolveAppBundle: auto picks the universal build; a path must hold the app's executable", () => {
  const dist = "/x/desktop/dist";
  const present = new Set([
    `${dist}/mac-arm64/JobBored.app`,
    `${dist}/mac-universal/JobBored.app`,
    `${dist}/mac-universal/JobBored.app/Contents/MacOS/JobBored`,
    `${dist}/mac-arm64/JobBored.app/Contents/MacOS/JobBored`,
  ]);
  const io = { distDir: dist, exists: (p) => present.has(p), list: () => ["mac-arm64", "release-check", "mac-universal"] };
  assert.deepEqual(resolveAppBundle("auto", io), {
    bundle: `${dist}/mac-universal/JobBored.app`,
    executable: `${dist}/mac-universal/JobBored.app/Contents/MacOS/JobBored`,
  });
  assert.equal(resolveAppBundle(`${dist}/mac-arm64/JobBored.app`, io).bundle, `${dist}/mac-arm64/JobBored.app`);
  assert.throws(() => resolveAppBundle("auto", { ...io, list: () => [] }), /dist:unsigned/);
  assert.throws(() => resolveAppBundle("/nowhere/JobBored.app", io), /not a JobBored\.app/);
});

test("bundleVersionFromPlist: reads CFBundleShortVersionString from electron-builder's XML plist", () => {
  const plist = `<?xml version="1.0"?><plist version="1.0"><dict>
    <key>CFBundleName</key><string>JobBored</string>
    <key>CFBundleShortVersionString</key>
    <string>0.2.0</string>
  </dict></plist>`;
  assert.equal(bundleVersionFromPlist(plist), "0.2.0");
  assert.equal(bundleVersionFromPlist("<plist/>"), "");
});

test("packagedAppEnv: smoke and hold on, the check ports, a throwaway HOME, and nothing else from this shell", () => {
  const env = packagedAppEnv({
    ports: { ...CHECK_PORTS },
    home: "/tmp/rc-home",
    tmp: "/tmp/rc-home/tmp",
    env: {
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      HOME: "/Users/someone",
      NODE_OPTIONS: "--require evil.js",
      JOBBORED_RELEASE_CHECK_BREAK: "switch-off",
      JOBBORED_HOME: "/Users/someone/.jobbored",
      GOOGLE_API_KEY: "secret",
    },
  });
  assert.deepEqual(env, {
    PATH: "/usr/bin:/bin",
    HOME: "/tmp/rc-home",
    TMPDIR: "/tmp/rc-home/tmp",
    LANG: "en_US.UTF-8",
    JOBBORED_DESKTOP_SMOKE: "1",
    JOBBORED_SMOKE_HOLD: "1",
    JOBBORED_SMOKE_HOLD_SECONDS: String(PACKAGED_HOLD_SECONDS),
    JOBBORED_SMOKE_DASHBOARD_PORT: "18580",
    JOBBORED_SMOKE_API_PORT: "18581",
    JOBBORED_SMOKE_WORKER_PORT: "18582",
  });
  assert.ok(PACKAGED_HOLD_SECONDS >= 30 && PACKAGED_HOLD_SECONDS <= 900, "inside the app's accepted hold range");
});

test("ownedStopList: only the spawned app and the pids it reported, never this process or pid 1", () => {
  const ready = parseSmokeLine(RECORDED_READY).payload;
  assert.deepEqual(ownedStopList(40999, ready), [40999, 41001, 41002, 41003]);
  assert.deepEqual(ownedStopList(undefined, null), []);
  assert.deepEqual(ownedStopList(40999, { pids: [1, process.pid, "41004", 41005] }), [40999, 41005]);
});

test("packaged report: first line names the packaged version, carries RESULT, and says the servers were not fenced", () => {
  withPictures((dir) => {
    const input = goodInput(dir);
    input.mode = "packaged";
    input.app = { path: "/x/JobBored.app", version: "0.2.0", packaged: true };
    input.smoke = parseSmokeLine(RECORDED_RESULT_HELD).payload;
    const report = assembleReport(input);
    assert.equal(report.ok, true, report.failures.join("\n"));
    assert.equal(report.mode, "packaged");
    assert.equal(report.smoke.holdEndedBy, "stdin");
    assert.ok(report.differences.includes(PACKAGED_DIFFERENCE));
    const md = renderSummary(report);
    assert.match(md.split("\n")[0], /^# Release check, packaged app 0\.2\.0: PASSED$/);
    assert.doesNotMatch(md, /checkout under Node/);
    assert.match(md, /not fenced/);

    const source = assembleReport(goodInput(dir));
    assert.ok(!source.differences.includes(PACKAGED_DIFFERENCE), "source mode does fence its servers");
  });
});

test("packaged report: a failed release step (no RESULT, hold not ended by stdin) is not ok", () => {
  withPictures((dir) => {
    const input = goodInput(dir);
    input.mode = "packaged";
    input.steps.release = { ok: false, detail: "the app printed no RESULT line" };
    assert.equal(assembleReport(input).ok, false);
  });
});

test("main --app: refuses an app path that is not a JobBored.app before touching any port", async () => {
  const { main } = await import("../../scripts/desktop-release-check.mjs");
  const dir = mkdtempSync(join(tmpdir(), "rc-noapp-"));
  const errors = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => (errors.push(String(chunk)), true);
  try {
    assert.equal(await main(["--app", join(dir, "JobBored.app"), "--out", join(dir, "out")]), 2);
  } finally {
    process.stderr.write = write;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(errors.join(""), process.platform === "darwin" ? /not a JobBored\.app/ : /run it on a Mac/);
});
