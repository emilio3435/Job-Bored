#!/usr/bin/env node
/**
 * Proves the release check can fail (W4 3.5, finding F7). Runs the source
 * check once per deliberate break and passes only when:
 *   - the stack started (a startup failure proves nothing about the checks),
 *     except for a break whose expected failure IS the startup step,
 *   - every named check ran and failed (a skip or "not run" is a canary
 *     failure, not a pass), with the reason tag the break must cause,
 *   - the report as a whole is not ok.
 *
 *   npm run release-check:canary            (the source breaks)
 *   npm run release-check:canary:packaged   (the window break, on the built app)
 *
 * Breaks, source mode only (the driver refuses them with --app):
 *   switch-off     the fence turns the dossier's page switch off at the end
 *                  of the real /config.js: RC-1 and RC-5 must fail.
 *   api-unmounted  the API's resolved spec turns the workflow variable off through
 *                  a source-mode wrapper around runtime-env (conflict C-9):
 *                  the app's supervisor must refuse that API, so the stack
 *                  step fails with "the API did not start: dossier service
 *                  missing".
 *   server-egress  the API process reaches out once from Node and once from
 *                  a subprocess (finding F6): both attempts must be caught by
 *                  the server fence, and RC-7 must fail on them.
 *   inbox-unregistered  the fence serves the inbox provider's script empty,
 *                  so window.JobBoredInbox is never registered: RC-8 must
 *                  fail even though the prepare run made a real card.
 *   pdf-wall-off   the API's PDF browser is launched without the product's
 *                  network wall (pdf-netlog-hook.mjs removes it at the
 *                  Playwright import; the product is untouched): its own
 *                  network log must show it ran without the wall (C5: from
 *                  the hook's probe, so a browser with no background traffic
 *                  of its own is caught too), and RC-8 must fail with
 *                  [RC-8:pdf-egress]. The driver keeps every soft failure's
 *                  tag in the detail, so another failure beside it cannot
 *                  hide it; the tag must be there.
 *
 * Packaged break (--app only; it changes nothing in the app):
 *   window-bridge-missing  RC-9 points the app's own window at the dashboard
 *                  under another host name, where the app's preload withholds
 *                  window.jobboredDesktop: RC-9 must fail on the missing bridge.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const DRIVER = join(REPO_ROOT, "scripts", "desktop-release-check.mjs");
const OUT_ROOT = join(REPO_ROOT, "desktop", "dist", "release-check-canary");

/**
 * @typedef {{ check: string, tag: string, says?: string }} Expectation  a check id (RC-n, or
 *   a driver step name) and the reason tag its failure detail must carry;
 *   `says`, when given, is the reason itself, which must follow the tag (one
 *   tag can carry several reasons)
 */
export const CASES = Object.freeze([
  {
    name: "switch-off",
    expect: [
      { check: "RC-1", tag: "[RC-1:switch]" },
      { check: "RC-5", tag: "[RC-5:tabs]" },
    ],
  },
  {
    name: "api-unmounted",
    expect: [{ check: "stack", tag: "the API did not start: dossier service missing" }],
  },
  {
    name: "server-egress",
    expect: [{ check: "RC-7", tag: "[RC-7:server-egress]" }],
    egress: ["socket", "proxy"],
  },
  {
    name: "inbox-unregistered",
    expect: [{ check: "RC-8", tag: "[RC-8:provider]" }],
  },
  {
    name: "pdf-wall-off",
    // C5: the reason, not only the tag: "[RC-8:pdf-egress] the PDF browser
    // left no network log" is a blind check, not the break being caught.
    expect: [{ check: "RC-8", tag: "[RC-8:pdf-egress]", says: "ran without the wall" }],
  },
  {
    name: "window-bridge-missing",
    packaged: true,
    expect: [{ check: "RC-9", tag: "[RC-9:bridge]" }],
  },
]);

/**
 * What one break's report proves, as a list of problems (empty = the canary
 * saw the check fail the way it must).
 * @param {{ name: string, expect: Expectation[], egress?: string[], packaged?: boolean }} kase
 * @param {any} report
 * @param {string} runId the id this canary gave the driver for this run
 */
export function judgeCase(kase, report, runId) {
  const problems = [];
  if (!report) return ["no report.json was written"];
  // The driver can exit before it clears --out (a busy port, a bad argument),
  // leaving an earlier run's report.json in place: never judge that one (Sol W4-S3).
  if (report.runId !== runId) return [`report.json is from another run (${report.runId || "no run id"}), not this one (${runId}); this run wrote none`];
  if (report.break !== kase.name) problems.push(`report is for break ${report.break || "none"}, not ${kase.name}`);
  if (kase.packaged && report.mode !== "packaged") problems.push(`report is a ${report.mode || "unknown"} run; ${kase.name} needs the packaged app`);
  const startupIsTheCheck = kase.expect.some((e) => e.check === "stack");
  if (!startupIsTheCheck && !report.steps?.stack?.ok) problems.push(`the stack did not start (${report.steps?.stack?.detail || "no detail"}), so no check was exercised`);
  if (report.ok !== false) problems.push("the report says ok: the break went unnoticed");
  for (const { check, tag, says } of kase.expect) {
    const rc = report.checks?.find((c) => c.id === check);
    const step = report.steps?.[check];
    const seen = rc || step;
    if (!seen) {
      problems.push(`${check} is not in the report`);
      continue;
    }
    if (rc && rc.status !== "failed" && rc.status !== "timedOut") {
      problems.push(`${check} was ${rc.status}, not run-and-failed`);
      continue;
    }
    if (seen.ok) {
      problems.push(`${check} passed`);
      continue;
    }
    const detail = String(seen.detail || "");
    if (!detail.includes(tag)) {
      problems.push(`${check} failed for another reason: ${seen.detail}`);
      continue;
    }
    // Every reason under this tag, each up to the next " / " the driver joins reasons with.
    const reasons = detail.split(tag).slice(1).map((rest) => rest.split(" / ")[0]);
    if (says && !reasons.some((reason) => reason.includes(says))) problems.push(`${check} failed with ${tag}, but not because it ${says}: ${seen.detail}`);
  }
  for (const kind of kase.egress || []) {
    if (!(report.network?.serverEgress || []).some((e) => e.kind === kind)) {
      problems.push(`no ${kind} attempt was recorded by the server fence`);
    }
  }
  return problems;
}

/**
 * Which breaks a run covers. Without --app: the source breaks, and the
 * packaged one is named as not run. With --app: only the packaged break, on
 * that app (the source breaks need no build and run in the plain canary).
 * @param {string} app "" or the --app value
 */
export function casesFor(app) {
  return CASES.filter((kase) => Boolean(kase.packaged) === Boolean(app));
}

function main() {
  const { values } = parseArgs({ options: { app: { type: "string" } } });
  const app = values.app || "";
  const cases = casesFor(app);
  let failed = 0;
  for (const kase of cases) {
    const out = join(OUT_ROOT, kase.name);
    const runId = randomUUID();
    process.stdout.write(`\n== canary: ${kase.name} ==\n`);
    const run = spawnSync(process.execPath, [DRIVER, ...(kase.packaged ? ["--app", app] : ["--source"]), "--out", out], {
      cwd: REPO_ROOT,
      env: { ...process.env, JOBBORED_RELEASE_CHECK_BREAK: kase.name, JOBBORED_RELEASE_CHECK_RUN_ID: runId },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const reportPath = join(out, "report.json");
    const found = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null;
    const problems = judgeCase(kase, found, runId);
    // Nothing below may describe another run's report as this one's.
    const report = found?.runId === runId ? found : null;
    if (run.status === 0) problems.push("the driver exited 0");
    const failedChecks = report
      ? [
          ...Object.entries(report.steps || {}).filter(([, s]) => !s.ok).map(([n]) => n),
          ...(report.checks || []).filter((c) => !c.ok).map((c) => `${c.id} (${c.status})`),
        ]
      : [];
    process.stdout.write(`failed as expected? ${problems.length ? "NO" : "yes"}\n`);
    process.stdout.write(`checks that failed: ${failedChecks.join(", ") || "none"}\n`);
    for (const { check } of kase.expect) {
      const c = report?.checks?.find((x) => x.id === check) || report?.steps?.[check];
      if (c) process.stdout.write(`  ${check}: ${c.detail}\n`);
    }
    if (kase.egress) {
      for (const e of report?.network?.serverEgress || []) process.stdout.write(`  caught: ${e.kind} ${e.host ? `${e.host}:${e.port}` : `${e.method} ${e.target}`} (${e.who})\n`);
    }
    if (problems.length) {
      failed += 1;
      for (const p of problems) process.stdout.write(`  PROBLEM: ${p}\n`);
      if (run.stderr) process.stdout.write(run.stderr.slice(-2000));
    }
  }
  if (!app) {
    for (const kase of CASES.filter((k) => k.packaged)) {
      process.stdout.write(`\nnot run here: ${kase.name} needs the built app (npm run release-check:canary:packaged)\n`);
    }
  }
  process.stdout.write(`\ncanary: ${failed ? `${failed} break(s) were NOT caught` : `all ${cases.length} breaks were caught`}\n`);
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  process.exit(main());
}
