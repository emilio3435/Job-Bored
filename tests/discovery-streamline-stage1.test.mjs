import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import { repoRoot } from "./holes-disco-harness.mjs";
import {
  profileToDiscoveryIntent,
  protectRoleDelimiters,
  resolveProfilePath,
} from "../scripts/lib/profile-intent.mjs";
import * as configShape from "../scripts/lib/worker-config-shape.mjs";
import * as claims from "../scripts/lib/scheduled-claim.mjs";
import {
  EXIT_WORKER_UNAVAILABLE,
  buildDiscoveryProfile,
  isRunActiveRefusal,
  redactRunTokens,
  refusesLocalSchedule,
  resolveSheetId,
} from "../scripts/run-scheduled-discovery.mjs";
import {
  EXIT_WORKER_UNAVAILABLE as TIMER_EXIT_WORKER_UNAVAILABLE,
  RETRY_AFTER_MS,
  createDailyDiscovery,
  isRunDue,
} from "../desktop/daily-discovery.mjs";
import { findScriptClosure } from "../desktop/scripts/stage.mjs";
import { mergeDiscoveryConfig } from "../integrations/browser-use-discovery/src/config.ts";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const payloadBuilder = require("../discovery-payload.js");

/* Discovery streamline, Stage 1 (docs/DISCOVERY-STREAMLINE-PLAN.md):
   1a daily runs search with the resume/wizard profile,
   1b one sheet wins over a stale scheduler --sheet-id,
   1c on macOS the desktop app's timer is the only local scheduler.
   Ids like B4 refer to the Stage 1 review checklist in that plan. */

const PROFILE = {
  version: 1,
  identity: {
    targetRoles: ["Director of Performance Marketing", "Head of Growth", "head of growth"],
    targetSeniority: "director",
    primaryNarrative: "x".repeat(30),
  },
  hardConstraints: { workMode: "remote_only", workAuth: "us_authorized", salaryFloor: null },
  updatedAt: "2026-10-03T09:47:44.000Z",
};

const SHEET_A = "1pVFwPlvu3FqIhlC8YDuRpVA2v6A2fOjRX02TEiMoXRI";
const SHEET_B = "1mGJ04E3f2Tp0-7ErNlb8veXjnlKz3x5a6gwyzEFvnKQ";

const STALE_WORKER_CONFIG = {
  sheetId: SHEET_A,
  targetRoles: ["Senior Marketing Manager"],
  seniority: "manager",
  remotePolicy: "onsite",
  includeKeywords: ["paid media"],
  locations: ["Little Rock"],
  maxLeadsPerRun: 15,
};

function withProfile(patch) {
  return {
    ...PROFILE,
    identity: { ...PROFILE.identity, ...(patch.identity || {}) },
    hardConstraints: { ...PROFILE.hardConstraints, ...(patch.hardConstraints || {}) },
  };
}

/** Runner request → payload builder → the worker's real merge. */
function workerSettingsFor(workerConfig, userProfile) {
  const payload = payloadBuilder.buildDiscoveryWebhookPayload({
    sheetId: SHEET_A,
    discoveryProfile: buildDiscoveryProfile(workerConfig, {}, userProfile),
    requestedAt: "2026-12-10T14:15:00.000Z",
    trigger: "scheduled-local",
  });
  const stored = {
    sheetId: SHEET_A,
    mode: "local",
    timezone: "America/Chicago",
    companies: [],
    atsCompanies: [],
    includeKeywords: [],
    excludeKeywords: [],
    targetRoles: workerConfig.targetRoles || [],
    locations: [],
    remotePolicy: workerConfig.remotePolicy || "",
    seniority: workerConfig.seniority || "",
    maxLeadsPerRun: 15,
    enabledSources: ["greenhouse"],
    schedule: { enabled: false },
  };
  return mergeDiscoveryConfig(/** @type {any} */ (stored), payload);
}

describe("1a: profile drives the search", () => {
  it("maps roles, seniority and work mode, de-duplicating roles", () => {
    assert.deepEqual(profileToDiscoveryIntent(PROFILE), {
      targetRoles: ["Director of Performance Marketing", "Head of Growth"],
      seniority: "director",
      remotePolicy: "remote",
      updatedAt: "2026-10-03T09:47:44.000Z",
    });
  });

  it("a silent profile is null (fall back); an explicit choice is never null", () => {
    const silent = profileToDiscoveryIntent(null);
    assert.deepEqual(silent.targetRoles, []);
    assert.equal(silent.seniority, null);
    assert.equal(silent.remotePolicy, null);
    const any = profileToDiscoveryIntent(withProfile({ identity: { targetSeniority: "any" }, hardConstraints: { workMode: "any" } }));
    assert.equal(any.seniority, "");
    assert.equal(any.remotePolicy, "");
  });

  it("B10: explicit Any, entry, ic_mid and c_level reach the worker as no restriction", () => {
    for (const level of ["any", "entry", "ic_mid", "c_level"]) {
      const settings = workerSettingsFor(
        STALE_WORKER_CONFIG,
        withProfile({ identity: { targetSeniority: level }, hardConstraints: { workMode: "any" } }),
      );
      assert.equal(settings.seniority, "", level);
      assert.equal(settings.remotePolicy, "", level);
    }
  });

  it("B11: hybrid_ok and onsite_ok reach the worker without a remote/onsite restriction", () => {
    for (const workMode of ["hybrid_ok", "onsite_ok"]) {
      assert.equal(profileToDiscoveryIntent(withProfile({ hardConstraints: { workMode } })).remotePolicy, "", workMode);
      assert.equal(workerSettingsFor(STALE_WORKER_CONFIG, withProfile({ hardConstraints: { workMode } })).remotePolicy, "", workMode);
    }
  });

  it("remote_only and director reach the worker; no profile keeps the stored fallback", () => {
    const settings = workerSettingsFor(STALE_WORKER_CONFIG, PROFILE);
    assert.equal(settings.remotePolicy, "remote");
    assert.equal(settings.seniority, "director");
    const noProfile = workerSettingsFor(STALE_WORKER_CONFIG, null);
    assert.equal(noProfile.remotePolicy, "onsite");
    assert.equal(noProfile.seniority, "manager");
  });

  it("B12: a role containing a comma stays one role through the payload builder", () => {
    assert.equal(protectRoleDelimiters("Director, Growth Marketing"), "Director - Growth Marketing");
    assert.equal(protectRoleDelimiters("Paid Search / Social Lead"), "Paid Search/Social Lead");
    const out = buildDiscoveryProfile({}, {}, withProfile({ identity: { targetRoles: ["Director, Growth Marketing", "VP; Growth"] } }));
    assert.equal(out.targetRoles, "Director - Growth Marketing, VP - Growth");
  });

  it("B13: profile path follows the server rule, including its error", () => {
    assert.equal(resolveProfilePath({}, "/h"), "/h/.jobbored/profile.json");
    assert.equal(resolveProfilePath({ JOBBORED_PROFILE_PATH: "/x/p.json" }, "/h"), "/x/p.json");
    assert.throws(() => resolveProfilePath({ JOBBORED_PROFILE_PATH: "rel.json" }, "/h"), /must be absolute/);
  });

  it("profile wins for roles, seniority and work mode; worker config fills the rest", () => {
    const out = buildDiscoveryProfile(STALE_WORKER_CONFIG, {}, PROFILE);
    assert.equal(out.targetRoles, "Director of Performance Marketing, Head of Growth");
    assert.equal(out.seniority, "director");
    assert.equal(out.remotePolicy, "remote");
    assert.equal(out.intentFromProfile, true);
    assert.equal(out.keywordsInclude, "paid media");
    assert.equal(out.locations, "Little Rock");
    assert.equal(out.maxLeadsPerRun, "15");
  });

  it("falls back to the worker config, without the profile marker, when there is no profile", () => {
    const out = buildDiscoveryProfile(STALE_WORKER_CONFIG, {}, null);
    assert.equal(out.targetRoles, "Senior Marketing Manager");
    assert.equal(out.seniority, "manager");
    assert.equal(out.remotePolicy, "onsite");
    assert.equal("intentFromProfile" in out, false);
  });

  it("an explicit env override still wins over everything", () => {
    const out = buildDiscoveryProfile(
      STALE_WORKER_CONFIG,
      { COMMAND_CENTER_DISCOVERY_PROFILE_JSON: '{"targetRoles":"Override"}' },
      PROFILE,
    );
    assert.deepEqual(out, { targetRoles: "Override" });
  });
});

describe("1b: one sheet", () => {
  it("on a local scheduled run, the dashboard's sheet beats a stale --sheet-id, with a warning", () => {
    const warnings = [];
    const id = resolveSheetId({ trigger: "scheduled-local", sheetId: SHEET_B }, {}, STALE_WORKER_CONFIG, (m) => warnings.push(m));
    assert.equal(id, SHEET_A);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /using the dashboard's sheet/);
  });

  it("B2 + B15: other triggers keep the original order (--sheet-id, then sheet env vars, then config)", () => {
    for (const trigger of ["scheduled-github", "scheduled-appsscript", "cli"]) {
      assert.equal(resolveSheetId({ trigger, sheetId: SHEET_B }, {}, STALE_WORKER_CONFIG), SHEET_B, trigger);
      for (const key of ["BROWSER_USE_DISCOVERY_SHEET_ID", "JOBBORED_SHEET_ID", "SHEET_ID"]) {
        assert.equal(resolveSheetId({ trigger, sheetId: "" }, { [key]: SHEET_B }, STALE_WORKER_CONFIG), SHEET_B, `${trigger} ${key}`);
      }
      assert.equal(resolveSheetId({ trigger, sheetId: "" }, {}, STALE_WORKER_CONFIG), SHEET_A, `${trigger} config`);
    }
  });

  it("no warning when they agree; --sheet-id applies when the config has none", () => {
    const warnings = [];
    assert.equal(resolveSheetId({ sheetId: SHEET_A }, {}, STALE_WORKER_CONFIG, (m) => warnings.push(m)), SHEET_A);
    assert.equal(warnings.length, 0);
    assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, {}), SHEET_B);
  });

  it("B5: every wrapper the worker saves through is read the same way", () => {
    const direct = { config: { sheetId: SHEET_A, schedule: { enabled: true, mode: "local" } } };
    assert.equal(configShape.configuredSheetIdCandidate(direct), SHEET_A);
    assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, direct), SHEET_A);
    for (const group of configShape.GROUP_KEYS) {
      const one = { [group]: { [SHEET_A]: { schedule: { enabled: true, mode: "local", hour: 7 } } } };
      assert.equal(configShape.configuredSheetIdCandidate(one), SHEET_A, group);
      assert.deepEqual(configShape.scheduledTarget(one), { sheetId: SHEET_A, enabled: true, hour: 7, minute: 15 }, group);
      const two = {
        [group]: {
          [SHEET_A]: { schedule: { enabled: false, mode: "local" } },
          [SHEET_B]: { schedule: { enabled: true, mode: "local", hour: 6 } },
        },
      };
      assert.equal(configShape.configuredSheetIdCandidate(two), "", `${group}: several sheets name none`);
      assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, two), SHEET_B, `${group}: the timer's --sheet-id decides`);
      assert.deepEqual(configShape.scheduledTarget(two), { sheetId: SHEET_B, enabled: true, hour: 6, minute: 15 }, group);
    }
  });

  it("B18: the schedule is read with the worker's own rules", () => {
    const read = (schedule) => configShape.normalizeScheduleSetting({ schedule });
    assert.deepEqual(read({ enabled: "true", mode: "local", hour: "7", minute: "5" }), { enabled: true, hour: 7, minute: 5 });
    assert.equal(read({ enabled: true }).enabled, false, "no mode: the worker does not call it installed");
    assert.equal(read({ enabled: true, mode: "github" }).enabled, false);
    assert.equal(read({ enabled: "off", mode: "local" }).enabled, false);
    assert.deepEqual(read({ enabled: true, mode: "local", hour: 99 }), { enabled: true, hour: 8, minute: 15 });
  });

  it("B17: config paths expand like the worker's resolvePath", () => {
    assert.equal(configShape.resolveConfigPath("~/w/worker-config.json", { home: "/h", cwd: "/c" }), "/h/w/worker-config.json");
    assert.equal(configShape.resolveConfigPath("w/worker-config.json", { home: "/h", cwd: "/c" }), "/c/w/worker-config.json");
    assert.equal(configShape.resolveConfigPath("/abs.json", { home: "/h", cwd: "/c" }), "/abs.json");
  });

  it("B3: run status tokens are masked before anything is printed", () => {
    const body = JSON.stringify({
      ok: true,
      statusPath: "/runs/run_1?statusToken=secret-abc&x=1",
      statusToken: "secret-abc",
    });
    const out = redactRunTokens(body);
    assert.doesNotMatch(out, /secret-abc/);
    assert.match(out, /statusToken=\[redacted\]&x=1/);
  });
});

/** A temp JobBored home (worker home inside) with config, env and profile. */
function runnerHome({ secret = "test-secret" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
  writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
  writeFileSync(join(dir, ".env"), secret ? `BROWSER_USE_DISCOVERY_WEBHOOK_SECRET=${secret}\n` : "");
  writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
  return dir;
}

function runnerEnv(dir, extraEnv = {}) {
  return {
    ...process.env,
    BROWSER_USE_DISCOVERY_WORKER_HOME: dir,
    BROWSER_USE_DISCOVERY_WORKER_CONFIG: join(dir, "worker-config.json"),
    BROWSER_USE_DISCOVERY_CONFIG_PATH: join(dir, "worker-config.json"),
    BROWSER_USE_DISCOVERY_WORKER_ENV: join(dir, ".env"),
    BROWSER_USE_DISCOVERY_ENV_FILE: join(dir, ".env"),
    JOBBORED_PROFILE_PATH: join(dir, "profile.json"),
    BROWSER_USE_DISCOVERY_SHEET_ID: "",
    JOBBORED_SHEET_ID: "",
    SHEET_ID: "",
    COMMAND_CENTER_DISCOVERY_PROFILE_JSON: "",
    BROWSER_USE_DISCOVERY_PORT: "",
    ...extraEnv,
  };
}

async function runRunner(dir, args, extraEnv = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [join(repoRoot, "scripts", "run-scheduled-discovery.mjs"), ...args],
      { encoding: "utf8", env: runnerEnv(dir, extraEnv) },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: String(error.stdout || ""), stderr: String(error.stderr || "") };
  }
}

/**
 * A local worker stand-in.
 *   accept: health OK, POST 202
 *   vanish: health OK, then it stops listening before the POST
 *   busy:   health OK, POST 409 run_active
 */
async function fakeWorker(mode) {
  const posts = [];
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json", connection: "close" });
      res.end('{"ok":true}');
      if (mode === "vanish") server.close();
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      posts.push(JSON.parse(body));
      if (mode === "busy") {
        res.writeHead(409, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ ok: false, reason: "run_active", code: "run_active", message: "busy" }));
        return;
      }
      if (mode === "reject") {
        res.writeHead(409, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ ok: false, reason: "sheets_credential_missing", code: "sheets_credential_missing", message: "no credential" }));
        return;
      }
      res.writeHead(202, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ ok: true, kind: "accepted_async", runId: "run_1", statusPath: "/runs/run_1?statusToken=tok-secret" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, posts, close: () => server.close() };
}

const TIMER_ARGS = ["--trigger", "scheduled-local", "--desktop-timer", "--no-start-worker"];

describe("1b/1c: the runner end to end", () => {
  it("a dry run uses the profile and the dashboard's sheet", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, ["--sheet-id", SHEET_B, "--dry-run"]);
      assert.equal(result.code, 0, result.stderr);
      const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
      assert.equal(payload.sheetId, SHEET_A);
      assert.match(payload.discoveryProfile.targetRoles, /Director of Performance Marketing/);
      assert.equal(payload.discoveryProfile.remotePolicy, "remote");
      assert.equal(payload.discoveryProfile.seniority, "director");
      assert.equal(payload.discoveryProfile.intentFromProfile, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B13: a relative JOBBORED_PROFILE_PATH stops the run", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, ["--dry-run"], { JOBBORED_PROFILE_PATH: "relative.json" });
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /must be absolute/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B4/B5/B22: on macOS a scheduled-local run the desktop timer did not start is refused", async () => {
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local", desktopTimer: false }, "darwin"), true);
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local", desktopTimer: true }, "darwin"), false);
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local", desktopTimer: false }, "linux"), false, "cron keeps working");
    assert.equal(refusesLocalSchedule({ trigger: "cli", desktopTimer: false }, "darwin"), false);
    if (process.platform !== "darwin") return;
    const dir = runnerHome();
    const worker = await fakeWorker("accept");
    try {
      const result = await runRunner(dir, ["--trigger", "scheduled-local", "--sheet-id", SHEET_B, "--port", String(worker.port)]);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stderr, /desktop app runs the daily schedule/);
      assert.equal(worker.posts.length, 0, "an old launchd-style call sends nothing");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B4 + B3: one scheduled dispatch per day; tokens masked in output", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("accept");
    try {
      const first = await runRunner(dir, [...TIMER_ARGS, "--port", String(worker.port)]);
      assert.equal(first.code, 0, first.stderr);
      assert.doesNotMatch(first.stdout, /tok-secret/);
      const second = await runRunner(dir, [...TIMER_ARGS, "--port", String(worker.port)]);
      assert.equal(second.code, 0, second.stderr);
      assert.match(second.stdout, /already sent/);
      assert.equal(worker.posts.length, 1, "the second attempt sent nothing");
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "sent");
      const manual = await runRunner(dir, ["--trigger", "cli", "--no-start-worker", "--port", String(worker.port)]);
      assert.equal(manual.code, 0, manual.stderr);
      assert.equal(worker.posts.length, 2, "non-scheduled triggers are not limited");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B6: no worker means nothing sent, exit 75, and the day stays open", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, [...TIMER_ARGS, "--port", "1"]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
      assert.equal(TIMER_EXIT_WORKER_UNAVAILABLE, EXIT_WORKER_UNAVAILABLE);
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "open");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B16: a worker that vanishes after its health check means nothing sent, exit 75, day open", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("vanish");
    try {
      const result = await runRunner(dir, [...TIMER_ARGS, "--port", String(worker.port)]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
      assert.match(result.stderr, /refused the connection; nothing sent/);
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "open");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B21: a worker busy with a manual run (409 run_active) leaves the day open, exit 75", async () => {
    assert.equal(isRunActiveRefusal(409, '{"reason":"run_active"}'), true);
    assert.equal(isRunActiveRefusal(409, '{"code":"other"}'), false);
    assert.equal(isRunActiveRefusal(400, '{"reason":"run_active"}'), false);
    const dir = runnerHome();
    const worker = await fakeWorker("busy");
    try {
      const result = await runRunner(dir, [...TIMER_ARGS, "--port", String(worker.port)]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
      assert.match(result.stderr, /busy with another run; nothing sent/);
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "open");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rebuild round 1 repairs (v2-B5, v2-B7)", () => {
  it("v2-B5: a worker that refuses before accepting (missing Sheets credential) leaves the day open", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("reject");
    try {
      const result = await runRunner(dir, [...TIMER_ARGS, "--port", String(worker.port)]);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /nothing was accepted/);
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "open");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B7: a company-only run keeps the profile's explicit Any instead of dropping it", async () => {
    const dir = runnerHome();
    try {
      writeFileSync(
        join(dir, "worker-config.json"),
        JSON.stringify({ sheetId: SHEET_A, companies: [{ name: "Acme", companyKey: "acme" }], remotePolicy: "onsite", seniority: "senior" }),
      );
      writeFileSync(
        join(dir, "profile.json"),
        JSON.stringify(withProfile({ identity: { targetRoles: [], targetSeniority: "any" }, hardConstraints: { workMode: "any" } })),
      );
      const result = await runRunner(dir, ["--dry-run"]);
      assert.equal(result.code, 0, result.stderr);
      const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
      assert.equal(payload.discoveryProfile.intentFromProfile, true);
      assert.equal(payload.discoveryProfile.remotePolicy, "");
      assert.equal(payload.discoveryProfile.seniority, "");
      const settings = mergeDiscoveryConfig(
        /** @type {any} */ ({
          sheetId: SHEET_A, mode: "local", timezone: "America/Chicago",
          companies: [{ name: "Acme", companyKey: "acme" }], atsCompanies: [],
          includeKeywords: [], excludeKeywords: [], targetRoles: [], locations: [],
          remotePolicy: "onsite", seniority: "senior", maxLeadsPerRun: 15,
          enabledSources: ["greenhouse"], schedule: { enabled: false },
        }),
        payload,
      );
      assert.equal(settings.remotePolicy, "", "stored onsite is not refilled");
      assert.equal(settings.seniority, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("today's run record (scripts/lib/scheduled-claim.mjs)", () => {
  const dead = () => false;
  const alive = () => true;
  const day = "2026-12-10";
  const now = new Date(2026, 11, 10, 8, 15);

  it("claims once per local day; markSent makes the day done; release reopens it", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const a = claims.claimScheduledDay(dir, now, { isAlive: alive });
      assert.equal(a.status, "claimed");
      assert.equal(claims.claimScheduledDay(dir, now, { isAlive: alive }).status, "busy", "B19: pending + alive is busy, not sent");
      a.handle.markSent();
      assert.equal(claims.claimScheduledDay(dir, now).status, "sent");
      assert.equal(claims.scheduledDayState(dir, now), "sent");
      const dir2 = mkdtempSync(join(tmpdir(), "jb-claim-"));
      const b = claims.claimScheduledDay(dir2, now);
      b.handle.release();
      assert.equal(claims.scheduledDayState(dir2, now), "open");
      rmSync(dir2, { recursive: true, force: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B4: a stale attempt is superseded by a new generation; two takeovers cannot both win", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      claims.claimScheduledDay(dir, now, { pid: 999999, isAlive: dead });
      assert.deepEqual(readdirSync(dir), [`${day}.1.claim`]);
      // Two runners both saw generation 1 as stale and both try generation 2:
      // the exclusive create lets exactly one through.
      let created = 0;
      let refused = 0;
      for (const pid of [111, 222]) {
        try {
          writeFileSync(join(dir, `${day}.2.claim`), JSON.stringify({ day, generation: 2, pid, state: "pending" }), { flag: "wx" });
          created += 1;
        } catch (error) {
          if (error.code === "EEXIST") refused += 1;
          else throw error;
        }
      }
      assert.deepEqual([created, refused], [1, 1]);
      // A third runner now finds generation 2 owned by a live process: busy.
      assert.equal(claims.claimScheduledDay(dir, now, { isAlive: (pid) => pid === 111 }).status, "busy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B4: a runner that loses the race to a generation looks again instead of double-claiming", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      claims.claimScheduledDay(dir, now, { pid: 999999, isAlive: dead });
      let raced = false;
      const racingWrite = (pathname, text, flag) => {
        if (!raced && pathname.endsWith(`${day}.2.claim`)) {
          raced = true;
          // Another runner creates generation 2 first.
          writeFileSync(pathname, JSON.stringify({ day, generation: 2, pid: 4242, state: "pending" }), { flag: "wx" });
        }
        writeFileSync(pathname, text, { flag });
      };
      const result = claims.claimScheduledDay(dir, now, { write: racingWrite, isAlive: (pid) => pid === 4242 });
      assert.equal(result.status, "busy", "the winner is live, so the loser sends nothing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("release and markSent only ever touch the caller's own record", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const first = claims.claimScheduledDay(dir, now, { pid: 111, isAlive: dead });
      const second = claims.claimScheduledDay(dir, now, { pid: 222, isAlive: dead });
      assert.equal(second.status, "claimed");
      first.handle.release();
      assert.ok(existsSync(join(dir, `${day}.2.claim`)), "the successor's record survives");
      assert.throws(() => first.handle.markSent(), /released/);
      second.handle.markSent();
      assert.equal(claims.scheduledDayState(dir, now), "sent");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B20: a failed claim write leaves no claim behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const failing = (pathname, text, flag) => {
        writeFileSync(pathname, text.slice(0, 5), { flag });
        const error = new Error("no space left on device");
        error.code = "ENOSPC";
        throw error;
      };
      assert.throws(() => claims.claimScheduledDay(dir, now, { write: failing }), /no space/);
      assert.deepEqual(readdirSync(dir), []);
      assert.equal(claims.claimScheduledDay(dir, now).status, "claimed", "storage recovered: the day is still available");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B11: an explicit day is claimed even after the clock passes midnight", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const afterMidnight = new Date(2026, 11, 11, 0, 0, 0, 50);
      const result = claims.claimScheduledDay(dir, afterMidnight, { day });
      assert.equal(result.handle.day, day);
      assert.deepEqual(readdirSync(dir), [`${day}.1.claim`]);
      assert.equal(claims.scheduledDayState(dir, new Date(2026, 11, 11, 9, 0)), "open", "tomorrow's slot is untouched");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B12: recordSentDay marks a day done without a run", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      assert.equal(claims.recordSentDay(dir, day, "launchd daily refresh retired today", now), true);
      assert.equal(claims.scheduledDayState(dir, now), "sent");
      assert.equal(claims.claimScheduledDay(dir, now).status, "sent");
      assert.equal(claims.recordSentDay(dir, day, "again", now), false, "already done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B9: a sent later day (clock moved back) keeps today done; only old days are pruned", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const dec11 = claims.claimScheduledDay(dir, new Date(2026, 11, 11, 8, 15));
      dec11.handle.markSent();
      assert.equal(claims.scheduledDayState(dir, new Date(2026, 11, 10, 9, 0)), "sent");
      assert.equal(claims.claimScheduledDay(dir, new Date(2026, 11, 10, 9, 0)).status, "sent");
      const later = claims.claimScheduledDay(dir, new Date(2026, 11, 30, 8, 15));
      assert.equal(later.status, "claimed");
      assert.deepEqual(readdirSync(dir).sort(), ["2026-12-30.1.claim"], "days older than the keep window are pruned");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("1c: the desktop daily timer", () => {
  it("is due after the chosen time while today is open and no back-off is pending", () => {
    const on = { enabled: true, hour: 8, minute: 15 };
    assert.equal(isRunDue(on, "open", 0, new Date(2026, 11, 10, 8, 14)), false);
    assert.equal(isRunDue(on, "open", 0, new Date(2026, 11, 10, 8, 15)), true);
    assert.equal(isRunDue(on, "open", 0, new Date(2026, 11, 10, 23, 0)), true, "catches up after sleep");
    assert.equal(isRunDue(on, "sent", 0, new Date(2026, 11, 10, 23, 0)), false);
    assert.equal(isRunDue(on, "busy", 0, new Date(2026, 11, 10, 23, 0)), false);
    assert.equal(isRunDue(on, "open", new Date(2026, 11, 10, 13, 5).getTime(), new Date(2026, 11, 10, 13, 0)), false, "back-off");
    assert.equal(isRunDue({ ...on, enabled: false }, "open", 0, new Date(2026, 11, 10, 9, 0)), false);
  });

  /** The timer with a fake spawn whose "runner" records today's run like the real one. */
  function harness({ schedule, ready = true, start = new Date(2026, 11, 10, 9, 0), wrap = (c) => c, configEnv }) {
    const dir = mkdtempSync(join(tmpdir(), "jb-daily-"));
    const configPath = join(dir, "worker-config.json");
    writeFileSync(configPath, JSON.stringify(wrap({ sheetId: SHEET_A, schedule })));
    const clock = { now: start };
    const spawned = [];
    const timeouts = [];
    const state = { ready };
    const env = {
      BROWSER_USE_DISCOVERY_WORKER_HOME: dir,
      BROWSER_USE_DISCOVERY_WORKER_CONFIG: configEnv || configPath,
      ELECTRON_RUN_AS_NODE: "1",
    };
    const options = {
      appRoot: "/app",
      home: dir,
      workerSpec: { cmd: "/electron/node", cwd: dir, env },
      configShape,
      claims,
      isWorkerReady: () => state.ready,
      now: () => clock.now,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: (fn) => {
        timeouts.push(fn);
        return timeouts.length;
      },
      clearTimeout: () => {},
      spawn: (cmd, args, opts) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = [];
        child.kill = (signal) => child.killed.push(signal);
        spawned.push({ cmd, args, opts, child });
        return child;
      },
    };
    const dispatchDir = join(dir, "scheduled-dispatch");
    /** What the real runner does on success: record the day as sent. */
    const runnerSends = () => {
      const claimed = claims.claimScheduledDay(dispatchDir, clock.now);
      if (claimed.status === "claimed") claimed.handle.markSent();
    };
    const make = () => createDailyDiscovery(options);
    const timer = make();
    return { dir, clock, spawned, timeouts, state, timer, make, runnerSends, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  const ON = { enabled: true, mode: "local", hour: 8, minute: 15 };

  it("runs the runner as the desktop timer on the app's Node, once a day", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 1);
      const [{ cmd, args, opts }] = h.spawned;
      assert.equal(cmd, "/electron/node");
      assert.deepEqual(args, [
        "/app/scripts/run-scheduled-discovery.mjs",
        "--trigger",
        "scheduled-local",
        "--desktop-timer",
        "--no-start-worker",
        "--day",
        "2026-12-10",
        "--sheet-id",
        SHEET_A,
      ]);
      assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "no second run while the first is in flight");
      h.runnerSends();
      h.spawned[0].child.emit("exit", 0);
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "a sent day is never retried");
      h.clock.now = new Date(2026, 11, 11, 10, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "next day runs again");
    } finally {
      h.cleanup();
    }
  });

  it("B7: a relaunch reads today's record, so it neither repeats a sent day nor skips an open one", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      h.runnerSends();
      h.spawned[0].child.emit("exit", 0);
      h.make().tick();
      assert.equal(h.spawned.length, 1, "relaunch after a sent run: no repeat");

      h.clock.now = new Date(2026, 11, 11, 9, 0);
      const relaunched = h.make();
      relaunched.tick();
      assert.equal(h.spawned.length, 2);
      h.spawned[1].child.emit("exit", EXIT_WORKER_UNAVAILABLE);
      h.make().tick();
      assert.equal(h.spawned.length, 3, "relaunch after a run that sent nothing: tries again");
    } finally {
      h.cleanup();
    }
  });

  it("B6/B21: a run that sent nothing retries after the back-off; a spawn error too", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      h.spawned[0].child.emit("exit", EXIT_WORKER_UNAVAILABLE);
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "waits for the back-off");
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "retries the same day");
      h.spawned[1].child.emit("error", new Error("spawn ENOENT"));
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      h.timer.tick();
      assert.equal(h.spawned.length, 3);
    } finally {
      h.cleanup();
    }
  });

  it("B5: follows a schedule saved in any wrapper and names that wrapper's sheet", () => {
    const direct = harness({ schedule: ON, wrap: (c) => ({ config: c }) });
    try {
      direct.timer.start();
      assert.equal(direct.spawned.length, 1);
    } finally {
      direct.cleanup();
    }
    for (const group of configShape.GROUP_KEYS) {
      const h = harness({
        schedule: ON,
        wrap: (c) => ({ [group]: { [SHEET_A]: { schedule: { enabled: false, mode: "local" } }, [SHEET_B]: { schedule: c.schedule } } }),
      });
      try {
        h.timer.start();
        assert.deepEqual(h.spawned[0].args.slice(-2), ["--sheet-id", SHEET_B], group);
      } finally {
        h.cleanup();
      }
    }
  });

  it("B14/B18: a schedule the worker would not call enabled+local never runs; loose values count", () => {
    for (const schedule of [{ enabled: true }, { enabled: true, mode: "github" }, { enabled: false, mode: "local" }]) {
      const h = harness({ schedule });
      try {
        h.timer.start();
        assert.equal(h.spawned.length, 0, JSON.stringify(schedule));
        assert.equal(existsSync(h.timer.heartbeatPath()), false, "no heartbeat when not serving");
      } finally {
        h.cleanup();
      }
    }
    const loose = harness({ schedule: { enabled: "true", mode: "local", hour: "7" } });
    try {
      loose.timer.start();
      assert.equal(loose.spawned.length, 1);
    } finally {
      loose.cleanup();
    }
  });

  it("B14/B18: the heartbeat names the served sheet, and stop() removes it", () => {
    const h = harness({
      schedule: ON,
      wrap: (c) => ({ bySheetId: { [SHEET_A]: { schedule: c.schedule }, [SHEET_B]: { schedule: c.schedule } } }),
    });
    try {
      h.timer.start();
      const beat = JSON.parse(readFileSync(h.timer.heartbeatPath(), "utf8"));
      assert.equal(beat.sheetId, SHEET_A, "two enabled sheets: the timer serves the first, and says so");
      assert.equal(h.timer.heartbeatPath(), join(h.dir, "desktop-timer.json"), "beside the worker config");
      h.timer.stop();
      assert.equal(existsSync(h.timer.heartbeatPath()), false);
    } finally {
      h.cleanup();
    }
  });

  it("B17: reads the same `~` config path the worker reads", () => {
    const h = harness({ schedule: ON, configEnv: "~/worker-config.json" });
    try {
      assert.equal(h.timer.workerConfigPath(), join(h.dir, "worker-config.json"));
      h.timer.start();
      assert.equal(h.spawned.length, 1);
    } finally {
      h.cleanup();
    }
  });

  it("B8: stop() stops a run in flight, and the timeout stops a hung run", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      h.timeouts[0]();
      assert.deepEqual(h.spawned[0].child.killed, ["SIGTERM"]);
      assert.equal(h.timer.isRunning(), false);
      h.clock.now = new Date(2026, 11, 11, 9, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2);
      h.timer.stop();
      assert.deepEqual(h.spawned[1].child.killed, ["SIGTERM"]);
      h.clock.now = new Date(2026, 11, 12, 9, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "a stopped timer never runs again");
    } finally {
      h.cleanup();
    }
  });

  it("waits for the worker before starting; v2-B3: no heartbeat until it can run", () => {
    const h = harness({ schedule: ON, ready: false });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 0);
      assert.equal(existsSync(h.timer.heartbeatPath()), false, "an attached or missing worker is not 'scheduled'");
      h.state.ready = true;
      h.timer.tick();
      assert.equal(h.spawned.length, 1);
      assert.equal(existsSync(h.timer.heartbeatPath()), true);
      h.state.ready = false;
      h.timer.tick();
      assert.equal(existsSync(h.timer.heartbeatPath()), false, "the heartbeat is withdrawn when the worker goes away");
    } finally {
      h.cleanup();
    }
  });
});

describe("rebuild round 2 repairs (v2-B10)", () => {
  it("v2-B10: a 5xx may come after the run started, so the day stays spent", async () => {
    const dir = runnerHome();
    const server = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json", connection: "close" });
        res.end('{"ok":true}');
        return;
      }
      req.resume();
      req.on("end", () => {
        res.writeHead(500, { "content-type": "application/json", connection: "close" });
        res.end('{"ok":false,"message":"run failed"}');
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const result = await runRunner(dir, [...TIMER_ARGS, "--port", String(server.address().port)]);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /may have started/);
      assert.equal(claims.scheduledDayState(join(dir, "scheduled-dispatch"), new Date()), "sent");
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("B1: the packaged app ships the runner", () => {
  it("the staging closure includes the scheduled runner and its libs", () => {
    const closure = findScriptClosure(repoRoot);
    for (const rel of [
      "scripts/run-scheduled-discovery.mjs",
      "scripts/lib/profile-intent.mjs",
      "scripts/lib/worker-config-shape.mjs",
      "scripts/lib/scheduled-claim.mjs",
    ]) {
      assert.ok(closure.has(rel), rel);
    }
  });
});
