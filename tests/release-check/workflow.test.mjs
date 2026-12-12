/**
 * The release gate in the workflows (W4-S3, W4-S4). Both workflows run only
 * on GitHub, so these checks pin locally what the gate depends on:
 *   - desktop-mac.yml drives the packaged app through the release check
 *     before anything is uploaded; a failed check skips "Upload build
 *     artifacts", so draft-release has nothing to draft;
 *   - the evidence is uploaded whether the check passed or not;
 *   - the draft carries exactly seven pictures (six + the app window, RC-9) and the summary;
 *   - a change to the check's own files runs the packaged check (defect W4-2);
 *   - ci.yml runs the source check and its canary on every PR, advisory only
 *     (defect W4-5), and never names the desktop workflow.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");

// No YAML parser is a repo dependency; Ruby (Psych) and PyYAML ship on macOS
// and the GitHub Ubuntu runners (same approach as gfx-desk-d-workflow.test).
function loadYaml(file) {
  const parsers = [
    ["ruby", ["-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(File.read(ARGV[0])))", file]],
    ["python3", ["-c", "import json,sys,yaml;print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", file]],
  ];
  const errors = [];
  for (const [cmd, args] of parsers) {
    try {
      return JSON.parse(execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    } catch (err) {
      errors.push(`${cmd}: ${err.message.split("\n")[0]}`);
    }
  }
  throw new Error(`no YAML parser available (${errors.join("; ")})`);
}

const DESKTOP = loadYaml(join(ROOT, ".github", "workflows", "desktop-mac.yml"));
const CI_RAW = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
const CI = loadYaml(join(ROOT, ".github", "workflows", "ci.yml"));
const build = DESKTOP.jobs["build-mac"];
const steps = build.steps;
const indexOf = (pred, what) => {
  const i = steps.findIndex(pred);
  assert.ok(i >= 0, `build-mac has a step: ${what}`);
  return i;
};

test("pull requests that touch the release check's own files run the packaged check (defect W4-2)", () => {
  const paths = (DESKTOP.on ?? DESKTOP.true).pull_request.paths;
  assert.ok(paths.includes("tests/release-check/**"));
  assert.ok(paths.includes("scripts/desktop-release-check.mjs"));
});

test("build-mac runs the desktop unit tests after installing", () => {
  const install = indexOf((s) => s.run === "npm ci --prefix desktop", "desktop install");
  const unit = indexOf((s) => s.run === "npm test --prefix desktop", "desktop unit tests");
  assert.ok(unit > install);
});

test("the release check drives the built app in packaged mode, after it is built and verified, and can fail the job", () => {
  const verify = indexOf((s) => /verify-update-artifacts/.test(s.run ?? ""), "update payload verification");
  const chromium = indexOf((s) => /npx playwright install chromium/.test(s.run ?? ""), "Playwright Chromium install");
  const check = indexOf((s) => s.id === "release_check", "release check");
  const s = steps[check];
  assert.match(s.run, /node scripts\/desktop-release-check\.mjs --app "\$app" --out desktop\/dist\/release-check/);
  assert.doesNotMatch(s.run, /--source/);
  assert.equal(s["continue-on-error"], undefined, "a failed check must fail the job");
  assert.equal(s.if, undefined, "the check always runs on a successful build");
  assert.equal(s["timeout-minutes"], 15);
  // The driver builds the app's whole environment (packagedAppEnv); the step adds none.
  assert.equal(s.env, undefined);
  assert.doesNotMatch(s.run, /JOBBORED_RELEASE_CHECK_BREAK/);
  assert.ok(check > verify && check > chromium);
  assert.equal(
    steps.filter((x) => /JobBored\.app\/Contents\/MacOS|\$app\/Contents\/MacOS\/JobBored/.test(x.run ?? "")).length,
    0,
    "the old bare smoke launch is folded into the release check (one launch, not two)",
  );
});

test("Playwright Chromium is cached on the installed @playwright/test version", () => {
  const cache = steps.find((s) => String(s.uses ?? "").startsWith("actions/cache@"));
  assert.ok(cache, "a cache step");
  assert.equal(cache.with.path, "~/Library/Caches/ms-playwright");
  assert.match(cache.with.key, /steps\.pw\.outputs\.version/);
  const install = steps.find((s) => /npx playwright install chromium/.test(s.run ?? ""));
  assert.match(String(install.if), /steps\.pw-cache\.outputs\.cache-hit != 'true'/);
});

test("the summary and the evidence are published whether the check passed or not", () => {
  const check = indexOf((s) => s.id === "release_check", "release check");
  const summary = indexOf((s) => /GITHUB_STEP_SUMMARY/.test(s.run ?? "") && /release-check\.md/.test(s.run ?? ""), "summary");
  const evidence = indexOf((s) => /^jobbored-release-check-/.test(String(s.with?.name ?? "")), "evidence upload");
  for (const i of [summary, evidence]) {
    assert.ok(i > check);
    assert.match(String(steps[i].if), /!cancelled\(\)/);
  }
  const ev = steps[evidence];
  assert.match(ev.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  assert.equal(ev.with.name, "jobbored-release-check-${{ steps.gate.outputs.version }}");
  assert.equal(ev.with["retention-days"], 14);
  assert.equal(ev.with["if-no-files-found"], "warn");
  assert.match(ev.with.path, /desktop\/dist\/release-check\/\*\*/);
  assert.match(ev.with.path, /tests\/release-check\/test-results\/\*\*/);
});

test("Upload build artifacts cannot run after a failed check, so draft-release has nothing to draft", () => {
  const check = indexOf((s) => s.id === "release_check", "release check");
  const upload = indexOf((s) => s.name === "Upload build artifacts", "build artifact upload");
  assert.ok(upload > check, "uploaded only after the check ran");
  const cond = String(steps[upload].if ?? "");
  // Neither always() nor !cancelled() nor failure(): those would run after a red check.
  assert.doesNotMatch(cond, /always\(\)|cancelled\(\)|failure\(\)/);
  assert.match(cond, /success\(\)/);
  assert.match(cond, /steps\.release_check\.outcome == 'success'/);
  assert.equal(steps[upload]["continue-on-error"], undefined);
  const files = steps[upload].with.path;
  assert.match(files, /desktop\/dist\/release-check\/\*\.png/);
  assert.match(files, /desktop\/dist\/release-check\/release-check\.md/);

  const draft = DESKTOP.jobs["draft-release"];
  assert.deepEqual([draft.needs].flat(), ["build-mac"]);
  assert.doesNotMatch(String(draft.if), /always\(\)|failure\(\)|cancelled\(\)/, "draft-release only after a green build-mac");
  const download = draft.steps.find((s) => String(s.uses ?? "").startsWith("actions/download-artifact@"));
  assert.equal(download.with.name, "jobbored-mac-${{ needs.build-mac.outputs.version }}", "the draft comes from the gated artifact only");
});

test("draft-release attaches exactly seven pictures and the summary, and says the check passed", () => {
  const run = DESKTOP.jobs["draft-release"].steps.map((s) => s.run ?? "").join("\n");
  assert.match(run, /shots=\$\(ls release\/release-check\/release-check-\*\.png/);
  assert.match(run, /if \[ "\$shots" != "7" \]; then/);
  assert.match(run, /release\/release-check\/release-check-\*\.png release\/release-check\/release-check\.md\)/);
  assert.match(run, /Release check passed\. Seven screenshots attached; they show sample data only\./);
  const count = run.indexOf('"$shots" != "7"');
  assert.ok(count >= 0 && count < run.indexOf("gh release create") && count < run.indexOf("gh release upload"), "count before any upload");
});

test("ci.yml: the source check and its canary run on every PR, advisory, with evidence", () => {
  const job = CI.jobs["release-check-source"];
  assert.ok(job, "release-check-source job exists");
  assert.equal(job["continue-on-error"], true, "advisory (defect W4-5)");
  const runs = job.steps.map((s) => s.run ?? "");
  const check = runs.indexOf("npm run release-check");
  const canary = runs.indexOf("npm run release-check:canary");
  assert.ok(check >= 0 && canary > check);
  assert.match(String(job.steps[canary].if), /!cancelled\(\)/);
  assert.ok(job.steps.some((s) => s.with?.path === "~/.cache/ms-playwright"), "same Playwright cache as e2e-smoke");
  const upload = job.steps.find((s) => String(s.uses ?? "").startsWith("actions/upload-artifact@"));
  assert.match(String(upload.if), /!cancelled\(\)/);
  assert.match(upload.with.path, /desktop\/dist\/release-check\/\*\*/);
  const triggers = CI.on ?? CI.true;
  assert.ok(triggers.pull_request, "runs on pull requests");
  assert.equal(triggers.pull_request.paths, undefined, "on every PR, not path-filtered");
});

test("ci.yml: the source check is not required and the desktop workflow is never named", () => {
  assert.ok(!["release-check-source"].some((n) => [CI.jobs.test.needs].flat().includes(n)), "not under the required test aggregate");
  assert.match(CI_RAW, /Advisory only \(never blocks a merge\):[^\n]*\n#[^\n]*release-check-source/);
  assert.doesNotMatch(CI_RAW, /desktop-mac|build-mac/);
});

test("credentials: only a dispatch from main attaches the protected environment or puts a secret in an env (Sol W4-B1)", () => {
  const mainOnly = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'";
  assert.equal(build.environment, `\${{ (${mainOnly}) && 'desktop-release' || '' }}`);
  const draft = DESKTOP.jobs["draft-release"];
  assert.equal(draft.environment, "desktop-release");
  assert.match(String(draft.if), /github\.ref == 'refs\/heads\/main'/);
  const gate = steps.find((s) => s.id === "gate");
  // The event and branch are tested before the secret is read, inside the expression.
  assert.equal(gate.env.MAC_CSC_LINK, `\${{ (${mainOnly}) && secrets.MAC_CSC_LINK || '' }}`);
  assert.match(gate.run, /\[ "\$REF" = "refs\/heads\/main" \]/);
  // Every other step that names a secret runs only when signing was decided.
  for (const s of steps) {
    if (s.id === "gate") continue;
    if (/secrets\./.test(JSON.stringify(s.env ?? {}))) assert.match(String(s.if), /steps\.gate\.outputs\.sign == 'true'/, s.name);
  }
});

test("signing material is deleted before the release check launches the app (Sol W4-B1)", () => {
  const notarize = indexOf((s) => /notarytool submit/.test(s.run ?? ""), "notarize");
  const remove = indexOf((s) => s.name === "Remove signing material before the release check", "early key removal");
  const check = indexOf((s) => s.id === "release_check", "release check");
  assert.ok(notarize < remove && remove < check);
  assert.equal(steps[remove].if, "always()");
  assert.match(steps[remove].run, /jobbored-AuthKey\.p8/);
  assert.match(steps[remove].run, /security delete-keychain "\$RUNNER_TEMP\/jobbored-signing\.keychain-db"/);
});
