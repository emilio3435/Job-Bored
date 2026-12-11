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
  REPO_ROOT,
  assembleReport,
  checkOriginAllowance,
  loadAppConfig,
  parseArgs,
  portInUse,
  readPlaywrightResults,
  readScreenshots,
  renderSummary,
} from "../../scripts/desktop-release-check.mjs";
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

test("checkOriginAllowance: exactly one key with both loopback spellings of the dashboard", () => {
  assert.deepEqual(checkOriginAllowance({ dashboard: 18580 }), {
    COMMAND_CENTER_ALLOWED_ORIGINS: "http://localhost:18580,http://127.0.0.1:18580",
  });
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

test("canary: each break passes only when its named checks ran and failed for the injected reason", () => {
  for (const kase of CASES) assert.deepEqual(judgeCase(kase, caughtReport(kase)), [], kase.name);
});

test("canary: a skipped or not-run check, a startup failure, a passing report or a wrong reason is a canary failure", () => {
  const [switchOff, apiUnmounted, egress] = CASES;
  const skipped = caughtReport(switchOff);
  Object.assign(skipped.checks.find((c) => c.id === "RC-5"), { status: "skipped", detail: "" });
  assert.match(judgeCase(switchOff, skipped).join("\n"), /RC-5 was skipped/);

  const notRun = caughtReport(apiUnmounted);
  Object.assign(notRun.checks.find((c) => c.id === "RC-6"), { status: "not run", detail: "This check did not run." });
  assert.match(judgeCase(apiUnmounted, notRun).join("\n"), /RC-6 was not run/);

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
