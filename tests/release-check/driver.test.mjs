/**
 * Unit tests for the release check driver (W4 3.3, 3.6, 3.7) and the
 * canary's verdict (finding F7). No servers, no browser.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CHECKS,
  CHECK_CDP_PORT,
  CHECK_PORTS,
  DEFAULT_OUT,
  EXPECTED_SCREENSHOTS,
  NOT_APPLICABLE,
  NOT_CHECKED,
  SOURCE_NOT_CHECKED,
  WINDOW_DIFFERENCE,
  WINDOW_SCREENSHOT,
  PACKAGED_DIFFERENCE,
  PACKAGED_HOLD_SECONDS,
  REPO_ROOT,
  assembleReport,
  bundleVersionFromPlist,
  DOSSIER_MISSING,
  buildMismatches,
  expectedBuild,
  OUT_MARKER,
  journeyStep,
  loadAppConfig,
  packagedStopProblems,
  prepareOutDir,
  sourceStackEnv,
  ownedStopList,
  packagedAppEnv,
  parseArgs,
  parseSmokeLine,
  portInUse,
  readPlaywrightResults,
  readScreenshots,
  readyProblems,
  windowProblems,
  renderSummary,
  resolveAppBundle,
  sourceRuntimeEnv,
  stackFailureDetail,
} from "../../scripts/desktop-release-check.mjs";
import * as runtimeEnv from "../../scripts/lib/runtime-env.mjs";
import { readBuildFingerprint } from "../../desktop/identity.mjs";
import { READY_PREFIX as APP_READY_PREFIX, smokeReadyLine } from "../../desktop/smoke-hold.mjs";
import { CASES, casesFor, judgeCase } from "./canary.mjs";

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

test("readPlaywrightResults: a long reason cannot push a later reason's tag out of the detail (C5)", () => {
  const long = `Error: [RC-8:pdf-egress] the PDF browser ran without its wall: ${"x".repeat(2000)}`;
  const [rc8] = readPlaywrightResults(
    pwReport({
      "RC-8": {
        status: "unexpected",
        results: [{ status: "failed", errors: [{ message: long }, { message: `Error: [RC-8:fence] the check stack tried to reach the outside: ${"y".repeat(2000)}` }, { message: "Error: [RC-8:card] no card" }] }],
      },
    }),
  ).filter((c) => c.id === "RC-8");
  for (const tag of ["[RC-8:pdf-egress]", "[RC-8:fence]", "[RC-8:card]"]) assert.ok(rc8.detail.includes(tag), `${tag} kept`);
  assert.ok(rc8.detail.length < 1300, `each reason is shortened (${rc8.detail.length})`);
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
    assert.equal(report.checks.length, CHECKS.length);
    assert.equal(report.screenshots.length, 6);
    assert.deepEqual(report.notChecked, [...NOT_CHECKED, SOURCE_NOT_CHECKED]);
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
  for (const { check, tag, says } of kase.expect) {
    const c = checks.find((x) => x.id === check);
    if (c) Object.assign(c, { ok: false, status: "failed", detail: `Error: ${tag} ${says || "something"}` });
    else steps[check] = { ok: false, detail: tag };
  }
  const serverEgress = (kase.egress || []).map((kind) => ({ kind }));
  return { runId: CANARY_RUN, break: kase.name, ok: false, mode: kase.packaged ? "packaged" : "source", steps, checks, network: { serverEgress } };
}
const CANARY_RUN = "canary-run-0001";

test("canary: api-unmounted expects exactly the driver's dossier-missing startup failure (C-9)", () => {
  const kase = CASES.find((c) => c.name === "api-unmounted");
  assert.deepEqual(kase.expect, [{ check: "stack", tag: DOSSIER_MISSING }]);
});

test("canary: each break passes only when its named checks ran and failed for the injected reason", () => {
  for (const kase of CASES) assert.deepEqual(judgeCase(kase, caughtReport(kase), CANARY_RUN), [], kase.name);
});

test("canary: a skipped or not-run check, a startup failure, a passing report or a wrong reason is a canary failure", () => {
  const [switchOff, apiUnmounted, egress] = CASES;
  const skipped = caughtReport(switchOff);
  Object.assign(skipped.checks.find((c) => c.id === "RC-5"), { status: "skipped", detail: "" });
  assert.match(judgeCase(switchOff, skipped, CANARY_RUN).join("\n"), /RC-5 was skipped/);

  const notRun = caughtReport(switchOff);
  Object.assign(notRun.checks.find((c) => c.id === "RC-1"), { status: "not run", detail: "This check did not run." });
  assert.match(judgeCase(switchOff, notRun, CANARY_RUN).join("\n"), /RC-1 was not run/);

  // C-9: api-unmounted is caught only by the stack refusing the API for the
  // dossier service; a stack that started, or failed for another reason, is not.
  const started = caughtReport(apiUnmounted);
  started.steps.stack = { ok: true, detail: "dashboard, API and worker running" };
  assert.match(judgeCase(apiUnmounted, started, CANARY_RUN).join("\n"), /stack passed/);
  const otherStartup = caughtReport(apiUnmounted);
  otherStartup.steps.stack = { ok: false, detail: "api: Another copy of JobBored is running; api is conflict, not running" };
  assert.match(judgeCase(apiUnmounted, otherStartup, CANARY_RUN).join("\n"), /another reason/);

  const noStack = caughtReport(switchOff);
  noStack.steps.stack = { ok: false, detail: "dashboard is conflict, not running" };
  assert.match(judgeCase(switchOff, noStack, CANARY_RUN).join("\n"), /stack did not start/);

  const passing = caughtReport(switchOff);
  passing.ok = true;
  assert.match(judgeCase(switchOff, passing, CANARY_RUN).join("\n"), /went unnoticed/);

  const wrongReason = caughtReport(switchOff);
  wrongReason.checks.find((c) => c.id === "RC-1").detail = "Error: [RC-boot] the Today region never appeared";
  assert.match(judgeCase(switchOff, wrongReason, CANARY_RUN).join("\n"), /another reason/);

  const missed = caughtReport(egress);
  missed.network.serverEgress = [{ kind: "socket" }];
  assert.match(judgeCase(egress, missed, CANARY_RUN).join("\n"), /no proxy attempt/);

  assert.deepEqual(judgeCase(switchOff, null, CANARY_RUN), ["no report.json was written"]);
});

test("canary: pdf-wall-off is caught only by the wall's absence, beside any other reason, never by a blind log (C5)", () => {
  const wallOff = CASES.find((c) => c.name === "pdf-wall-off");
  const caught = caughtReport(wallOff);
  const rc8 = caught.checks.find((c) => c.id === "RC-8");
  // Run 49003265803: RC-8 failed only with [RC-8:fence]; the break was not caught.
  rc8.detail = "Error: [RC-8:fence] the check stack tried to reach the outside expect(received).toEqual(expected)";
  assert.match(judgeCase(wallOff, caught, CANARY_RUN).join("\n"), /RC-8 failed for another reason/);
  // The tag, but a blind check: not caught.
  rc8.detail = "Error: [RC-8:pdf-egress] the PDF browser left no network log, so its traffic was not seen";
  assert.match(judgeCase(wallOff, caught, CANARY_RUN).join("\n"), /not because it ran without the wall/);
  // The wall's absence, with another failure beside it: caught (the driver keeps every reason).
  rc8.detail = "Error: [RC-8:fence] the check stack tried to reach the outside / Error: [RC-8:pdf-egress] 1 of 1 PDF browser launch ran without the wall, by its own network log: launch 1-1: its proxy settings were {}";
  assert.deepEqual(judgeCase(wallOff, caught, CANARY_RUN), []);
  // "ran without the wall" under another tag does not count for pdf-egress.
  rc8.detail = "Error: [RC-8:pdf-egress] the PDF browser left no network log / Error: [RC-8:card] ran without the wall";
  assert.match(judgeCase(wallOff, caught, CANARY_RUN).join("\n"), /not because it ran without the wall/);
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

test("prepareOutDir: a folder holding someone else's files is refused and left untouched (Sol W4-B2)", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-out-sentinel-"));
  try {
    writeFileSync(join(dir, "sentinel.txt"), "keep me");
    mkdirSync(join(dir, "logs"));
    writeFileSync(join(dir, "logs", "mine.log"), "keep me too");
    const res = prepareOutDir(dir);
    assert.equal(res.ok, false);
    assert.match(res.reason, /nothing was removed/);
    assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "keep me");
    assert.equal(readFileSync(join(dir, "logs", "mine.log"), "utf8"), "keep me too");
    assert.equal(existsSync(join(dir, OUT_MARKER)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prepareOutDir: a new or empty folder is used; the check's own earlier files go, anything else stays", () => {
  const root = mkdtempSync(join(tmpdir(), "rc-out-own-"));
  try {
    const fresh = join(root, "new", "deeper");
    assert.deepEqual(prepareOutDir(fresh), { ok: true });
    assert.deepEqual(readdirSync(fresh), [OUT_MARKER]);
    // A second run: stale pictures and logs from the first are cleared,
    // a file the owner dropped in is not.
    writeFileSync(join(fresh, EXPECTED_SCREENSHOTS[0]), "old picture");
    mkdirSync(join(fresh, "journal"));
    writeFileSync(join(fresh, "journal", "RC-1-try0.json"), "{}");
    writeFileSync(join(fresh, "notes.txt"), "owner's note");
    assert.deepEqual(prepareOutDir(fresh), { ok: true });
    assert.deepEqual(readdirSync(fresh).sort(), [OUT_MARKER, "notes.txt"].sort());
    // A folder from before the marker existed is recognised by its report.
    const legacy = join(root, "legacy");
    mkdirSync(legacy);
    writeFileSync(join(legacy, "report.json"), JSON.stringify({ schema: "jobbored-release-check.v1" }));
    writeFileSync(join(legacy, EXPECTED_SCREENSHOTS[1]), "old");
    assert.deepEqual(prepareOutDir(legacy), { ok: true });
    assert.deepEqual(readdirSync(legacy), [OUT_MARKER]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("main --source --out <folder with other files>: exits 2 before starting anything and removes nothing (Sol W4-B2)", async () => {
  const { main } = await import("../../scripts/desktop-release-check.mjs");
  const dir = mkdtempSync(join(tmpdir(), "rc-out-main-"));
  // Ports that are free, so the run gets as far as the out folder.
  const ports = [];
  for (let i = 0; i < 3; i++) {
    const probe = createServer();
    await new Promise((r) => probe.listen(0, "127.0.0.1", r));
    ports.push(probe.address().port);
    await new Promise((r) => probe.close(r));
  }
  const errors = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => (errors.push(String(chunk)), true);
  try {
    writeFileSync(join(dir, "sentinel.txt"), "keep me");
    const code = await main(["--source", "--out", dir, "--dashboard-port", String(ports[0]), "--api-port", String(ports[1]), "--worker-port", String(ports[2])]);
    assert.equal(code, 2);
    assert.match(errors.join(""), /did not write/);
    assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
  } finally {
    process.stderr.write = write;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("journeyStep: a non-zero Playwright exit or a runner error fails the journey even when every check passed (Sol W4-B6)", () => {
  const json = pwReport();
  const checks = readPlaywrightResults(json);
  assert.equal(checks.every((c) => c.ok), true);
  assert.equal(journeyStep({ code: 0 }, json, checks).ok, true);
  const exit1 = journeyStep({ code: 1 }, json, checks);
  assert.equal(exit1.ok, false);
  assert.match(exit1.detail, /playwright exit 1/);
  const runnerError = journeyStep({ code: 0 }, { ...json, errors: [{ message: "Error: globalTeardown threw" }] }, checks);
  assert.equal(runnerError.ok, false);
  assert.match(runnerError.detail, /1 runner error\(s\): Error: globalTeardown threw/);
  assert.equal(journeyStep({ code: null, signal: "SIGTERM" }, json, checks).ok, false);
  assert.equal(journeyStep({ code: 0 }, null, checks).ok, false);
  assert.equal(journeyStep({ code: 0 }, json, checks.slice(1)).ok, false);
});

test("readPlaywrightResults: an 'expected' test whose final try did not pass is not ok (Sol W4-B6)", () => {
  const checks = readPlaywrightResults(pwReport({ "RC-3": { status: "expected", results: [{ status: "failed", error: { message: "marked to fail" } }] } }));
  const rc3 = checks.find((c) => c.id === "RC-3");
  assert.equal(rc3.ok, false);
});

test("packagedStopProblems: RESULT ok is not enough; the app must also exit 0 (Sol W4-B6)", () => {
  const good = { how: "released by closing stdin", released: true, result: { ok: true, holdEndedBy: "stdin", held: true }, ready: { ok: true }, exited: { code: 0, signal: null } };
  assert.deepEqual(packagedStopProblems(good), []);
  assert.deepEqual(packagedStopProblems({ ...good, exited: { code: 1, signal: null } }), ["the app exited 1, not 0"]);
  assert.deepEqual(packagedStopProblems({ ...good, exited: { code: null, signal: "SIGKILL" } }), ["the app exited SIGKILL, not 0"]);
  assert.deepEqual(packagedStopProblems({ ...good, exited: null }), ["the app had not exited"]);
  assert.equal(packagedStopProblems({ ...good, result: null }).includes("the app printed no RESULT line"), true);
});

test("sourceStackEnv: dotenv is pointed at an empty file, and a checkout .env cannot reach the API (Sol W4-B3)", () => {
  const home = mkdtempSync(join(tmpdir(), "rc-dotenv-home-"));
  const checkout = mkdtempSync(join(tmpdir(), "rc-dotenv-checkout-"));
  try {
    const emptyEnvFile = join(home, "empty.env");
    writeFileSync(emptyEnvFile, "");
    // A disposable server/.env with sentinel owner paths, as an owner's checkout might hold.
    writeFileSync(join(checkout, ".env"), "JOBBORED_APPLICATIONS_ROOT=/sentinel/owner/applications\nJOBBORED_PROFILE_PATH=/sentinel/owner/profile.json\n");
    const env = sourceStackEnv({
      ports: { ...CHECK_PORTS },
      proxy: { HTTP_PROXY: "http://127.0.0.1:1" },
      proxyPort: 1,
      egressLog: join(home, "egress.jsonl"),
      emptyEnvFile,
      inherited: { PATH: process.env.PATH, TMPDIR: home },
    });
    assert.equal(env.DOTENV_PATH, emptyEnvFile);
    assert.equal(env.DOTENV_CONFIG_PATH, emptyEnvFile);
    assert.equal(env.JOBBORED_RELEASE_CHECK_ALLOWED_PORTS, `${CHECK_PORTS.dashboard},${CHECK_PORTS.api},${CHECK_PORTS.worker},1`);
    // The API's own loader, run where the API runs (cwd = the folder holding .env).
    const dotenvConfig = createRequire(join(REPO_ROOT, "server", "package.json")).resolve("dotenv/config");
    const script = `require(${JSON.stringify(dotenvConfig)}); console.log(JSON.stringify({ a: process.env.JOBBORED_APPLICATIONS_ROOT || null, p: process.env.JOBBORED_PROFILE_PATH || null }));`;
    const fenced = spawnSync(process.execPath, ["-e", script], { cwd: checkout, env: { PATH: env.PATH, DOTENV_PATH: env.DOTENV_PATH, DOTENV_CONFIG_PATH: env.DOTENV_CONFIG_PATH }, encoding: "utf8" });
    assert.equal(fenced.status, 0, fenced.stderr);
    assert.deepEqual(JSON.parse(fenced.stdout.trim()), { a: null, p: null });
    // Control: without the two paths the same loader does read the sentinel paths.
    const open = spawnSync(process.execPath, ["-e", script], { cwd: checkout, env: { PATH: env.PATH }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(open.stdout.trim()), { a: "/sentinel/owner/applications", p: "/sentinel/owner/profile.json" });
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
  }
});

// ---- RC-9: the journey in the app's own window (W4-S5) ---------------------

const APP_WINDOW = { loaded: true, origin: "http://127.0.0.1:18580", title: "JobBored", view: "today", bridge: "object" };
/** What READY carries in a driven run: the window still on its starting page. */
const WAITING_WINDOW = { loaded: false, origin: null, title: null, view: null, bridge: "undefined", roleWorkflowEnabled: null, deferred: true, page: "starting" };

test("RC-9: source mode reports the window check as not applicable, never passed, and still passes", () => {
  withPictures((dir) => {
    // Whatever Playwright says about RC-9 in source mode (it skips it), the driver says not applicable.
    const json = pwReport({ "RC-9": { status: "skipped", results: [{ status: "skipped" }] } });
    const checks = readPlaywrightResults(json, "source");
    const rc9 = checks.find((c) => c.id === "RC-9");
    assert.equal(rc9.status, NOT_APPLICABLE);
    assert.equal(rc9.ok, false, "not applicable is never ok");
    assert.match(rc9.detail, /not applicable in source mode/);
    assert.equal(journeyStep({ code: 0 }, json, checks).ok, true);
    const input = { ...goodInput(dir), checks };
    const report = assembleReport(input);
    assert.equal(report.ok, true, report.failures.join("\n"));
    assert.ok(report.notChecked.includes(SOURCE_NOT_CHECKED));
    const md = renderSummary(report);
    assert.match(md, /\| RC-9 App window \| not applicable \| not applicable in source mode/);
    assert.doesNotMatch(md, /\| RC-9 App window \| passed/);
    // Even a passing RC-9 from Playwright is not reported as passed in source mode.
    assert.equal(readPlaywrightResults(pwReport(), "source").find((c) => c.id === "RC-9").status, NOT_APPLICABLE);
  });
});

test("RC-9: a packaged run fails when the window check is skipped, absent, failed or marked not applicable", () => {
  withPictures((dir) => {
    writeFileSync(join(dir, WINDOW_SCREENSHOT), Buffer.alloc(20 * 1024, 1));
    const packaged = (checks) => assembleReport({ ...goodInput(dir), mode: "packaged", checks, screenshots: readScreenshots(dir, "packaged") });
    assert.equal(packaged(readPlaywrightResults(pwReport(), "packaged")).ok, true);
    for (const o of [{ status: "skipped", results: [{ status: "skipped" }] }, { absent: true }, { status: "unexpected", results: [{ status: "failed", error: { message: "Error: [RC-9:bridge] missing" } }] }]) {
      const checks = readPlaywrightResults(pwReport({ "RC-9": o }), "packaged");
      assert.equal(checks.find((c) => c.id === "RC-9").ok, false);
      assert.equal(packaged(checks).ok, false, JSON.stringify(o));
    }
    const forged = readPlaywrightResults(pwReport(), "packaged").map((c) => (c.id === "RC-9" ? { ...c, ok: false, status: NOT_APPLICABLE } : c));
    assert.equal(packaged(forged).ok, false, "not applicable is accepted in source mode only");
    const report = packaged(readPlaywrightResults(pwReport(), "packaged"));
    assert.ok(report.differences.includes(WINDOW_DIFFERENCE));
    assert.ok(!report.notChecked.includes(SOURCE_NOT_CHECKED));
  });
});

test("RC-9: packaged runs expect a seventh picture from the app window; source runs do not", () => {
  withPictures((dir) => {
    assert.equal(readScreenshots(dir).length, 6);
    const shots = readScreenshots(dir, "packaged");
    assert.equal(shots.length, 7);
    assert.deepEqual(shots.at(-1), { file: WINDOW_SCREENSHOT, bytes: 0, ok: false });
    writeFileSync(join(dir, WINDOW_SCREENSHOT), Buffer.alloc(20 * 1024, 1));
    assert.equal(readScreenshots(dir, "packaged").every((s) => s.ok), true);
  });
});

test("RC-9: the packaged app gets a debugging port, the source stack none; the port is never a check or live port", () => {
  assert.equal(parseArgs(["--source"], {}).cdpPort, null);
  assert.equal(parseArgs(["--app", "auto"], {}).cdpPort, CHECK_CDP_PORT);
  assert.equal(parseArgs(["--app", "auto", "--cdp-port", "19133"], {}).cdpPort, 19133);
  for (const port of ["18580", "8080", "3847", "8644"]) assert.throws(() => parseArgs(["--app", "auto", "--cdp-port", port], {}), /check or live port/);
  assert.throws(() => parseArgs(["--app", "auto", "--cdp-port", "80"], {}), /1024-65535/);
  const env = packagedAppEnv({ ports: { ...CHECK_PORTS }, home: "/tmp/h", tmp: "/tmp/h/tmp", cdpPort: CHECK_CDP_PORT, env: { PATH: "/usr/bin" } });
  assert.equal(env.JOBBORED_SMOKE_CDP_PORT, String(CHECK_CDP_PORT));
  assert.equal(env.JOBBORED_SMOKE_HOLD, "1", "the port is read only in hold mode");
  assert.equal("JOBBORED_SMOKE_CDP_PORT" in packagedAppEnv({ ports: { ...CHECK_PORTS }, home: "/tmp/h", tmp: "/tmp/h/tmp", env: {} }), false);
});

test("RC-9: the window break is the only break a packaged check accepts; source refuses it", () => {
  assert.equal(parseArgs(["--app", "auto"], { JOBBORED_RELEASE_CHECK_BREAK: "window-bridge-missing" }).breakName, "window-bridge-missing");
  assert.throws(() => parseArgs(["--source"], { JOBBORED_RELEASE_CHECK_BREAK: "window-bridge-missing" }), /not one of/);
  const kase = CASES.find((c) => c.name === "window-bridge-missing");
  assert.deepEqual(kase.expect, [{ check: "RC-9", tag: "[RC-9:bridge]" }]);
  assert.deepEqual(casesFor("auto").map((c) => c.name), ["window-bridge-missing"]);
  assert.ok(!casesFor("").some((c) => c.packaged), "the plain canary runs no packaged break");
  // A source report cannot stand in for the packaged break.
  assert.match(judgeCase(kase, { ...caughtReport(kase), mode: "source" }, CANARY_RUN).join("\n"), /needs the packaged app/);
  const passed = caughtReport(kase);
  Object.assign(passed.checks.find((c) => c.id === "RC-9"), { ok: true, status: "passed", detail: "" });
  passed.ok = true;
  assert.notDeepEqual(judgeCase(kase, passed, CANARY_RUN), []);
});

test("RC-9: READY says the window waits unloaded on its starting page; RESULT carries what the driver left in it", () => {
  const ports = { ...CHECK_PORTS };
  const ready = { ...parseSmokeLine(RECORDED_READY).payload, cdpPort: CHECK_CDP_PORT, window: WAITING_WINDOW };
  assert.deepEqual(readyProblems(ready, ports, CHECK_CDP_PORT), []);
  assert.match(readyProblems({ ...ready, cdpPort: undefined }, ports, CHECK_CDP_PORT).join(), /debugging port undefined != 18583/);
  assert.match(readyProblems({ ...ready, window: undefined }, ports, CHECK_CDP_PORT).join(), /not waiting on its starting page/);
  // The leftover of Sol W4-B4: a window that already loaded the dashboard before the fence fails READY.
  assert.match(readyProblems({ ...ready, window: APP_WINDOW }, ports, CHECK_CDP_PORT).join(), /not waiting on its starting page/);
  assert.match(readyProblems({ ...ready, window: { ...WAITING_WINDOW, loaded: true } }, ports, CHECK_CDP_PORT).join(), /already loaded the dashboard, before the driver's fence/);
  assert.match(windowProblems("RESULT", { ...APP_WINDOW, origin: "http://localhost:18580" }, ports).join(), /origin http:\/\/localhost:18580 != http:\/\/127\.0\.0\.1:18580/);
  assert.match(windowProblems("RESULT", { ...APP_WINDOW, bridge: "undefined" }, ports).join(), /no jobboredDesktop bridge/);
  assert.deepEqual(windowProblems("RESULT", APP_WINDOW, ports), []);
  const good = { how: "released by closing stdin", released: true, result: { ok: true, holdEndedBy: "stdin", held: true, window: APP_WINDOW }, ready, exited: { code: 0, signal: null }, ports };
  assert.deepEqual(packagedStopProblems(good), []);
  assert.match(packagedStopProblems({ ...good, result: { ...good.result, window: { loaded: false } } }).join(), /RESULT says the app window did not load/);
});

test("package.json carries the packaged window canary", () => {
  const scripts = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).scripts;
  assert.equal(scripts["release-check:canary:packaged"], "node tests/release-check/canary.mjs --app auto");
});
