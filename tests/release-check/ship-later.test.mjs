/**
 * Sol's ship-later findings on the release check and the desktop workflow
 * (W4-S1 to W4-S6). Each test fails when its fix is taken out.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  REPO_ROOT,
  RUN_ID_ENV,
  SCHEMA,
  assembleReport,
  loadAppConfig,
  main,
  packagedStopProblems,
  resolveRunId,
  startPackagedStack,
} from "../../scripts/desktop-release-check.mjs";
import { CASES, judgeCase } from "./canary.mjs";
import { describeAnswers, isRolesAnswer } from "./answers.mjs";

await loadAppConfig();

// Private ports of this lane (never the live 8080 / 3847 / 8644, never 18580-18582).
const PORTS = Object.freeze({ dashboard: 19110, api: 19111, worker: 19112 });

// ---- W4-S1: the journey waits for the row, the answer's body, and a settled page

test("W4-S1: only a 200 carrying the roles list counts as the workflow API's answer", () => {
  assert.equal(isRolesAnswer({ status: 200, body: { roles: [] } }), true);
  assert.equal(isRolesAnswer({ status: 200, body: { roles: [{ roleId: "r1" }] } }), true);
  assert.equal(isRolesAnswer({ status: 200, body: null }), false, "a 200 whose body did not parse");
  assert.equal(isRolesAnswer({ status: 200, body: {} }), false, "a 200 with no roles list");
  assert.equal(isRolesAnswer({ status: 200, body: { error: "x" } }), false);
  assert.equal(isRolesAnswer({ status: 404, body: { roles: [] } }), false);
  assert.equal(describeAnswers([]), "nothing");
  assert.equal(describeAnswers([{ status: 404, body: null }, { status: 200, body: {} }]), "404, 200 without a roles list");
});

const SPEC = readFileSync(join(REPO_ROOT, "tests", "release-check", "release-check.spec.mjs"), "utf8");
const block = (start, end) => {
  const from = SPEC.indexOf(start);
  assert.ok(from >= 0, `spec has ${start}`);
  const to = end ? SPEC.indexOf(end, from) : SPEC.length;
  return SPEC.slice(from, to);
};

test("W4-S1: openDossier polls for the sample row instead of reading the index once", () => {
  // W2 made the check label a parameter (default RC-5); the tag is built from it.
  const fn = block("async function openDossier(page", "async function tabIds");
  assert.match(fn, /await expect\s*\.poll\(/, "the row index is polled");
  assert.match(fn, /check = "RC-5"/, "RC-5 is still the default label");
  assert.match(fn, /\[\$\{check\}:row\]/, "a missing row still fails with its tag");
  assert.ok(fn.indexOf(".poll(") < fn.indexOf("findIndex"), "the lookup runs inside the poll");
  assert.ok(fn.indexOf("toBeGreaterThanOrEqual(0)") > fn.indexOf(".poll("), "the poll waits for a real index");
});

test("W4-S1: RC-6 waits for the roles body and reads offline only after the page's sync settled", () => {
  const rc6 = block('test("RC-6 Workflow service live"', "/** Records every earlier test wrote");
  assert.match(rc6, /rc\.rolesAnswers\.some\(isRolesAnswer\)/, "waits for the expected body, not any 200");
  assert.doesNotMatch(rc6, /rolesStatuses\.includes\(200\)/, "a bare 200 is no longer enough");
  assert.match(rc6, /\[RC-6:roles\]/, "the api-unmounted canary's tag is kept");
  const settle = rc6.indexOf("await window.JBRoleWorkflow.sync()");
  const read = rc6.indexOf(".offline");
  assert.ok(settle >= 0 && settle < read, "offline is read after sync() resolved");
  assert.match(rc6, /requestAnimationFrame/, "and after the page redrew");
  // The fixture records each answer's body for the poll above.
  assert.match(SPEC, /rolesAnswers\.push\(\{ status, body \}\)/);
});

test("W4-S1: role-workflow.js still offers the sync() that RC-6 settles on", () => {
  const src = readFileSync(join(REPO_ROOT, "role-workflow.js"), "utf8");
  assert.match(src, /root\.JBRoleWorkflow = \{[^}]*\bsync\b/);
  assert.match(src, /if \(runs\.has\(sid\)\) return runs\.get\(sid\);/, "a call joins the run in flight");
});

// ---- W4-S2: packaged teardown judges RESULT after stdout closed

/**
 * A stand-in for the packaged app's hold protocol: READY at start, then on
 * stdin's end the app process exits 0 at once while a child it left behind
 * still holds stdout and writes RESULT a moment later. 'exit' fires before
 * the RESULT line arrives; only 'close' comes after it.
 */
function fakeApp(dir) {
  const exe = join(dir, "JobBored");
  writeFileSync(
    exe,
    `#!/bin/bash
# The window fields READY and RESULT carry (desktop/main.mjs): READY's window
# waits on its starting page for the driver; RESULT's shows what it left there.
waiting='{"loaded":false,"deferred":true,"page":"starting","bridge":"undefined"}'
window='{"loaded":true,"deferred":true,"origin":"http://127.0.0.1:'$JOBBORED_SMOKE_DASHBOARD_PORT'","bridge":"object"}'
ready='{"ok":true,"version":"0.0.0-fake","packaged":true,"home":"${dir}/home","ports":{"dashboard":'$JOBBORED_SMOKE_DASHBOARD_PORT',"api":'$JOBBORED_SMOKE_API_PORT',"worker":'$JOBBORED_SMOKE_WORKER_PORT'},"pids":['$$'],"holdSeconds":30,"window":'$waiting'}'
echo "JOBBORED_DESKTOP_SMOKE_READY $ready"
cat >/dev/null
( sleep 0.6; echo 'JOBBORED_DESKTOP_SMOKE_RESULT {"ok":true,"held":true,"holdEndedBy":"stdin","failures":[],"window":'"$window"'}' ) &
exit 0
`,
  );
  chmodSync(exe, 0o755);
  return exe;
}

test("W4-S2: a RESULT line still draining after the app's exit is read, and the stop passes", { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-ship-later-app-"));
  try {
    const app = await startPackagedStack({ executable: fakeApp(dir), ports: PORTS, logsDir: join(dir, "logs") });
    assert.equal(app.step.ok, true, app.step.detail);
    const stopped = await app.stop();
    assert.equal(stopped.ok, true, stopped.detail);
    assert.equal(app.smoke?.ok, true, "RESULT was read");
    assert.equal(app.smoke?.holdEndedBy, "stdin");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("W4-S2: output that never closed within the deadline fails the stop", () => {
  const good = { how: "released by closing stdin", released: true, result: { ok: true, holdEndedBy: "stdin", held: true }, ready: { ok: true }, exited: { code: 0, signal: null } };
  assert.deepEqual(packagedStopProblems({ ...good, drained: true }), []);
  assert.match(packagedStopProblems({ ...good, drained: false }).join("\n"), /output did not close within the shutdown deadline/);
});

// ---- W4-S3: the canary judges only this run's report

test("W4-S3: the run id is the caller's when usable, otherwise fresh; the report carries it", () => {
  assert.equal(resolveRunId({ [RUN_ID_ENV]: "canary-abc-12345" }), "canary-abc-12345");
  const a = resolveRunId({});
  const b = resolveRunId({ [RUN_ID_ENV]: "bad id; rm -rf" });
  assert.match(a, /^[0-9a-f-]{36}$/);
  assert.notEqual(a, b);
  const report = assembleReport({ runId: "run-0001", mode: "source", app: {}, ports: PORTS, seconds: 0, steps: {}, checks: [], screenshots: [], network: {} });
  assert.equal(report.runId, "run-0001");
});

test("W4-S3: a report.json from an earlier run is refused even when it looks like a perfect catch", () => {
  const [switchOff] = CASES;
  const earlier = {
    runId: "earlier-run-0001",
    break: switchOff.name,
    ok: false,
    steps: { stack: { ok: true } },
    checks: switchOff.expect.map(({ check, tag }) => ({ id: check, ok: false, status: "failed", detail: tag })),
    network: { serverEgress: [] },
  };
  assert.deepEqual(judgeCase(switchOff, earlier, "earlier-run-0001"), [], "the same report passes for its own run");
  assert.match(judgeCase(switchOff, earlier, "this-run-0002").join("\n"), /from another run/);
  assert.match(judgeCase(switchOff, { ...earlier, runId: undefined }, "this-run-0002").join("\n"), /from another run \(no run id\)/);
});

test("W4-S3: a driver that exits before clearing --out leaves the old report, and the canary does not judge it", async () => {
  const out = mkdtempSync(join(tmpdir(), "rc-ship-later-out-"));
  const [switchOff] = CASES;
  const stale = { schema: SCHEMA, runId: "earlier-run-0001", break: switchOff.name, ok: false, steps: { stack: { ok: true } }, checks: [], network: {} };
  writeFileSync(join(out, "report.json"), JSON.stringify(stale));
  const busy = createServer();
  await new Promise((done) => busy.listen(PORTS.api, "127.0.0.1", done));
  const prev = process.env[RUN_ID_ENV];
  process.env[RUN_ID_ENV] = "this-run-0002";
  try {
    const code = await main([
      "--source", "--out", out,
      "--dashboard-port", String(PORTS.dashboard), "--api-port", String(PORTS.api), "--worker-port", String(PORTS.worker),
    ]);
    assert.equal(code, 1, "a busy port stops the driver before it starts anything");
    const left = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
    assert.equal(left.runId, "earlier-run-0001", "the earlier report is still there");
    assert.match(judgeCase(switchOff, left, "this-run-0002").join("\n"), /from another run/);
  } finally {
    if (prev === undefined) delete process.env[RUN_ID_ENV];
    else process.env[RUN_ID_ENV] = prev;
    await new Promise((done) => busy.close(done));
    rmSync(out, { recursive: true, force: true });
  }
});

test("W4-S3: the canary gives every run its own id", () => {
  const src = readFileSync(join(REPO_ROOT, "tests", "release-check", "canary.mjs"), "utf8");
  assert.match(src, /const runId = randomUUID\(\);/);
  assert.match(src, /JOBBORED_RELEASE_CHECK_RUN_ID: runId/);
  assert.match(src, /judgeCase\(kase, found, runId\)/);
});

// ---- W4-S4, W4-S5, W4-S6: desktop-mac.yml

function loadYaml(file) {
  const parsers = [
    ["ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0])))", file]],
    ["python3", ["-c", "import json,sys,yaml;print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", file]],
  ];
  for (const [cmd, args] of parsers) {
    try {
      return JSON.parse(execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    } catch {
      // try the next parser
    }
  }
  throw new Error("no YAML parser available");
}

const WORKFLOW = loadYaml(join(REPO_ROOT, ".github", "workflows", "desktop-mac.yml"));
const draftStep = WORKFLOW.jobs["draft-release"].steps.find((s) => /gh release/.test(s.run ?? ""));

test("W4-S6: an edit to the hermetic harness runs the packaged check on its pull request", () => {
  const paths = (WORKFLOW.on ?? WORKFLOW.true).pull_request.paths;
  assert.ok(paths.includes("tests/e2e-fixtures/hermetic-harness.mjs"));
  // The reason it is listed: the journey's sign-in goes through it.
  assert.match(readFileSync(join(REPO_ROOT, "tests", "release-check", "fixtures.mjs"), "utf8"), /e2e-fixtures\/hermetic-harness\.mjs/);
  assert.ok(existsSync(join(REPO_ROOT, "tests", "e2e-fixtures", "hermetic-harness.mjs")));
});

test("W4-S4/S5: the draft step can only create a draft; nothing can replace, edit or publish a release", () => {
  const run = draftStep.run;
  assert.doesNotMatch(run, /--clobber/);
  assert.doesNotMatch(run, /gh release (upload|edit|delete)/);
  assert.doesNotMatch(run, /gh api/);
  assert.doesNotMatch(run, /--draft=false|--latest/);
  assert.match(run, /gh release create "\$tag" \$files -R "\$FEED_REPO" --draft /);
});

/**
 * Runs the draft step's own shell under bash with a fake `gh` that records
 * every call. state: none | draft | published | draft-then-published (the
 * release is published right after the step first looks at it).
 */
function runDraftStep(state) {
  const dir = mkdtempSync(join(tmpdir(), "rc-ship-later-draft-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(dir, "release", "release-check"), { recursive: true });
  for (const f of ["JobBored-1.2.3-universal.dmg", "JobBored-1.2.3-universal-mac.zip", "JobBored-1.2.3-universal-mac.zip.blockmap", "latest-mac.yml"]) {
    writeFileSync(join(dir, "release", f), "x");
  }
  for (let i = 1; i <= 7; i++) writeFileSync(join(dir, "release", "release-check", `release-check-0${i}-x.png`), "x");
  writeFileSync(join(dir, "release", "release-check", "release-check.md"), "x");
  const log = join(dir, "gh.log");
  const stateFile = join(dir, "state");
  writeFileSync(stateFile, state);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/bash
args="$*"
printf '%s\\n' "\${args//$'\\n'/ }" >> "${log}"
state=$(cat "${stateFile}")
if [ "$1 $2" = "release view" ]; then
  [ "$state" = "none" ] && exit 1
  if [[ " $* " == *" --json isDraft "* ]]; then
    if [ "$state" = "published" ]; then echo false; else echo true; fi
  fi
  [ "$state" = "draft-then-published" ] && echo published > "${stateFile}"
  exit 0
fi
exit 0
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const res = spawnSync("bash", ["-e", "-c", draftStep.run], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      GH_TOKEN: "fake-token-for-test",
      VERSION: "1.2.3",
      FEED_REPO: "example/feed",
      GITHUB_SHA: "abc1234def",
      GITHUB_REPOSITORY: "example/app",
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  rmSync(dir, { recursive: true, force: true });
  return { code: res.status, out: `${res.stdout}${res.stderr}`, calls };
}

test("W4-S5: a new draft is created once, with notes naming this build's commit", () => {
  const { code, out, calls } = runDraftStep("none");
  assert.equal(code, 0, out);
  const create = calls.filter((c) => c.startsWith("release create"));
  assert.equal(create.length, 1);
  assert.match(create[0], /^release create desktop-v1\.2\.3 .* --draft --title JobBored 1\.2\.3 --notes /);
  assert.match(create[0], /Build commit: abc1234def/);
  assert.match(create[0], /release-check-07-x\.png/);
  assert.doesNotMatch(out, /fake-token-for-test/, "the token is never printed");
});

for (const state of ["draft", "published", "draft-then-published"]) {
  test(`W4-S4/S5: an existing ${state} release for the tag is refused and never written to`, () => {
    const { code, out, calls } = runDraftStep(state);
    assert.notEqual(code, 0, "the step fails");
    const writes = calls.filter((c) => !c.startsWith("release view"));
    assert.deepEqual(writes, [], `no upload, create, edit or delete (saw: ${writes.join(" | ")})`);
    if (state === "draft") assert.match(out, /a draft desktop-v1\.2\.3 already exists.*delete that draft by hand/);
    else assert.match(out, /already published/, "a publish after the first look is seen, not overwritten");
  });
}
