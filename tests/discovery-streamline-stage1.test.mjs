import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { repoRoot } from "./holes-disco-harness.mjs";
import {
  profileToDiscoveryIntent,
  protectRoleDelimiters,
  resolveProfilePath,
} from "../scripts/lib/profile-intent.mjs";
import { configuredSheetIdCandidate, pickWorkerConfigPayload } from "../scripts/lib/worker-config-shape.mjs";
import {
  EXIT_WORKER_UNAVAILABLE,
  buildDiscoveryProfile,
  redactRunTokens,
  resolveSheetId,
} from "../scripts/run-scheduled-discovery.mjs";
import {
  EXIT_WORKER_UNAVAILABLE as TIMER_EXIT_WORKER_UNAVAILABLE,
  RETRY_AFTER_MS,
  createDailyDiscovery,
  isRunDue,
  localDay,
  readScheduleSetting,
} from "../desktop/daily-discovery.mjs";
import { findScriptClosure } from "../desktop/scripts/stage.mjs";

/* Discovery streamline, Stage 1 (docs/DISCOVERY-STREAMLINE-PLAN.md):
   1a daily runs search with the resume/wizard profile,
   1b one sheet wins over a stale scheduler --sheet-id,
   1c the desktop app owns the one daily timer.
   Ids like B4 refer to the Stage 1 review ledger in that plan. */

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

  it("B10: explicit Any, entry, ic_mid and c_level do not restore stale config values", () => {
    for (const level of ["any", "entry", "ic_mid", "c_level"]) {
      const out = buildDiscoveryProfile(
        STALE_WORKER_CONFIG,
        {},
        withProfile({ identity: { targetSeniority: level }, hardConstraints: { workMode: "any" } }),
      );
      assert.equal(out.seniority, "", level);
      assert.equal(out.remotePolicy, "", level);
    }
  });

  it("B11: hybrid_ok and onsite_ok accept remote jobs, so they do not restrict", () => {
    for (const workMode of ["hybrid_ok", "onsite_ok"]) {
      assert.equal(profileToDiscoveryIntent(withProfile({ hardConstraints: { workMode } })).remotePolicy, "", workMode);
    }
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
    assert.equal(out.keywordsInclude, "paid media");
    assert.equal(out.locations, "Little Rock");
    assert.equal(out.maxLeadsPerRun, "15");
  });

  it("falls back to the worker config when there is no profile", () => {
    const out = buildDiscoveryProfile(STALE_WORKER_CONFIG, {}, null);
    assert.equal(out.targetRoles, "Senior Marketing Manager");
    assert.equal(out.seniority, "manager");
    assert.equal(out.remotePolicy, "onsite");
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

  it("B2: other triggers keep the sheet they pass", () => {
    for (const trigger of ["scheduled-github", "scheduled-appsscript", "cli"]) {
      assert.equal(resolveSheetId({ trigger, sheetId: SHEET_B }, {}, STALE_WORKER_CONFIG), SHEET_B, trigger);
    }
  });

  it("no warning when they agree; --sheet-id applies when the config has none", () => {
    const warnings = [];
    assert.equal(resolveSheetId({ sheetId: SHEET_A }, {}, STALE_WORKER_CONFIG, (m) => warnings.push(m)), SHEET_A);
    assert.equal(warnings.length, 0);
    assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, {}), SHEET_B);
  });

  it("B5: wrapped configs are read the way the worker saves them", () => {
    const direct = { config: { sheetId: SHEET_A, schedule: { enabled: true, mode: "local" } } };
    const grouped = { sheets: { [SHEET_A]: { schedule: { enabled: true, mode: "local", hour: 7 } } } };
    assert.equal(configuredSheetIdCandidate(direct), SHEET_A);
    assert.equal(configuredSheetIdCandidate(grouped), SHEET_A);
    assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, direct), SHEET_A);
    assert.equal(resolveSheetId({ sheetId: SHEET_B }, {}, grouped), SHEET_A);
    assert.equal(readScheduleSetting(pickWorkerConfigPayload(direct)).enabled, true);
    assert.equal(readScheduleSetting(pickWorkerConfigPayload(grouped)).hour, 7);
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

  function runDry(dir, extraArgs, extraEnv = {}) {
    return execFileSync(
      process.execPath,
      [join(repoRoot, "scripts", "run-scheduled-discovery.mjs"), ...extraArgs],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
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
          ...extraEnv,
        },
      },
    );
  }

  it("end to end: a dry run uses the profile and the dashboard's sheet", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
    try {
      writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
      writeFileSync(join(dir, ".env"), "");
      writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
      const result = runDry(dir, ["--sheet-id", SHEET_B, "--dry-run"]);
      const payload = JSON.parse(result.slice(result.indexOf("{")));
      assert.equal(payload.sheetId, SHEET_A);
      assert.match(payload.discoveryProfile.targetRoles, /Director of Performance Marketing/);
      assert.equal(payload.discoveryProfile.remotePolicy, "remote");
      assert.equal(payload.discoveryProfile.seniority, "director");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B13 end to end: a relative JOBBORED_PROFILE_PATH stops the run", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
    try {
      writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
      writeFileSync(join(dir, ".env"), "");
      assert.throws(
        () => runDry(dir, ["--dry-run"], { JOBBORED_PROFILE_PATH: "relative.json" }),
        (error) => /must be absolute/.test(String(error.stderr)),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B6: with --no-start-worker and no worker, nothing is sent and the exit status says so", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
    try {
      writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
      writeFileSync(join(dir, ".env"), "BROWSER_USE_DISCOVERY_WEBHOOK_SECRET=test-secret\n");
      writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
      assert.throws(
        () => runDry(dir, ["--no-start-worker", "--port", "1"]),
        (error) => error.status === EXIT_WORKER_UNAVAILABLE,
      );
      assert.equal(TIMER_EXIT_WORKER_UNAVAILABLE, EXIT_WORKER_UNAVAILABLE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("1c: the desktop daily timer", () => {
  it("reads the dashboard's schedule setting; only local (or unset) mode belongs to this Mac", () => {
    assert.deepEqual(readScheduleSetting({ schedule: { enabled: true, mode: "local", hour: 7, minute: 5 } }), {
      enabled: true,
      hour: 7,
      minute: 5,
    });
    assert.deepEqual(readScheduleSetting({ schedule: { enabled: true } }), { enabled: true, hour: 8, minute: 15 });
    assert.equal(readScheduleSetting({ schedule: { enabled: true, mode: "github" } }).enabled, false);
    assert.equal(readScheduleSetting({ schedule: { enabled: false, mode: "local" } }).enabled, false);
    assert.equal(readScheduleSetting(null).enabled, false);
  });

  it("is due once per local day after the chosen time; B9: a clock moved back never repeats a day", () => {
    const on = { enabled: true, hour: 8, minute: 15 };
    assert.equal(isRunDue(on, {}, new Date(2026, 11, 10, 8, 14)), false);
    assert.equal(isRunDue(on, {}, new Date(2026, 11, 10, 8, 15)), true);
    assert.equal(isRunDue(on, { lastRunDay: "2026-12-10" }, new Date(2026, 11, 10, 23, 0)), false);
    assert.equal(isRunDue(on, { lastRunDay: "2026-12-09" }, new Date(2026, 11, 10, 13, 0)), true, "catches up after sleep");
    assert.equal(isRunDue(on, { lastRunDay: "2026-12-11" }, new Date(2026, 11, 10, 13, 0)), false, "clock moved back");
    assert.equal(
      isRunDue(on, { lastRunDay: "2026-12-09", retryAfter: new Date(2026, 11, 10, 13, 5).toISOString() }, new Date(2026, 11, 10, 13, 0)),
      false,
      "retry back-off",
    );
    assert.equal(isRunDue({ ...on, enabled: false }, {}, new Date(2026, 11, 10, 9, 0)), false);
  });

  function harness({ schedule, ready = true, start = new Date(2026, 11, 10, 9, 0), wrap = (c) => c, legacy = false, writeFile }) {
    const dir = mkdtempSync(join(tmpdir(), "jb-daily-"));
    const configPath = join(dir, "worker-config.json");
    writeFileSync(configPath, JSON.stringify(wrap({ sheetId: SHEET_A, schedule })));
    const clock = { now: start };
    const spawned = [];
    const timeouts = [];
    const state = { ready, legacy };
    const timer = createDailyDiscovery({
      appRoot: "/app",
      statePath: join(dir, "daily.json"),
      workerSpec: { cmd: "/electron/node", env: { BROWSER_USE_DISCOVERY_WORKER_CONFIG: configPath, ELECTRON_RUN_AS_NODE: "1" } },
      pickConfig: pickWorkerConfigPayload,
      isWorkerReady: () => state.ready,
      legacyRefreshActive: () => state.legacy,
      now: () => clock.now,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: (fn) => {
        timeouts.push(fn);
        return timeouts.length;
      },
      clearTimeout: () => {},
      ...(writeFile ? { writeFile } : {}),
      spawn: (cmd, args, opts) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = [];
        child.kill = (signal) => child.killed.push(signal);
        spawned.push({ cmd, args, opts, child });
        return child;
      },
    });
    const saved = () => JSON.parse(readFileSync(join(dir, "daily.json"), "utf8"));
    return { dir, clock, spawned, timeouts, state, timer, saved, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  const ON = { enabled: true, mode: "local", hour: 8, minute: 15 };

  it("runs the scheduled runner on the app's Node with the worker's env, once a day", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 1);
      const [{ cmd, args, opts }] = h.spawned;
      assert.equal(cmd, "/electron/node");
      assert.deepEqual(args, ["/app/scripts/run-scheduled-discovery.mjs", "--trigger", "scheduled-local", "--no-start-worker"]);
      assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "no second run while the first is in flight");
      h.spawned[0].child.emit("exit", 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "no second run the same day");
      assert.equal(h.saved().lastRunDay, localDay(h.clock.now));
      assert.equal(h.saved().lastExitCode, 0);
      h.clock.now = new Date(2026, 11, 11, 10, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "next day runs again");
    } finally {
      h.cleanup();
    }
  });

  it("B5: follows a schedule saved inside a config wrapper", () => {
    const h = harness({ schedule: ON, wrap: (c) => ({ config: c }) });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 1);
    } finally {
      h.cleanup();
    }
  });

  it("B6: a run that sent nothing gives the day back and retries after the back-off", () => {
    const h = harness({ schedule: ON });
    try {
      h.timer.start();
      h.spawned[0].child.emit("exit", EXIT_WORKER_UNAVAILABLE);
      assert.equal(h.saved().lastRunDay, "");
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "waits for the back-off");
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "retries the same day");
      h.spawned[1].child.emit("error", new Error("spawn ENOENT"));
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      h.timer.tick();
      assert.equal(h.spawned.length, 3, "a spawn error also gives the day back");
    } finally {
      h.cleanup();
    }
  });

  it("B7: state-write failures neither wedge the timer nor throw out of child events", () => {
    let failWrites = true;
    const h = harness({
      schedule: ON,
      writeFile: (pathname, text) => {
        if (failWrites) throw new Error("disk full");
        writeFileSync(pathname, text);
      },
    });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 1);
      assert.doesNotThrow(() => h.spawned[0].child.emit("exit", 0));
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "in-memory state still blocks a same-day repeat");
      failWrites = false;
      h.clock.now = new Date(2026, 11, 11, 9, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "next day runs once writes work again");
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

  it("B4: stands by while the old launchd refresh job is active", () => {
    const h = harness({ schedule: ON, legacy: true });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 0);
      h.state.legacy = false;
      h.timer.tick();
      assert.equal(h.spawned.length, 1);
    } finally {
      h.cleanup();
    }
  });

  it("waits for the worker, and does nothing when the schedule is off", () => {
    const waiting = harness({ schedule: ON, ready: false });
    const off = harness({ schedule: { enabled: false, mode: "local" } });
    try {
      waiting.timer.start();
      assert.equal(waiting.spawned.length, 0);
      waiting.state.ready = true;
      waiting.timer.tick();
      assert.equal(waiting.spawned.length, 1);
      off.timer.start();
      assert.equal(off.spawned.length, 0);
      assert.equal(existsSync(join(off.dir, "schedule-installed.json")), false);
    } finally {
      waiting.cleanup();
      off.cleanup();
    }
  });

  it("B14: marks the schedule installed and restores the mark if it is deleted", () => {
    const h = harness({ schedule: { ...ON, hour: 6, minute: 30 } });
    try {
      h.timer.start();
      const crumbPath = join(h.dir, "schedule-installed.json");
      const crumb = JSON.parse(readFileSync(crumbPath, "utf8"));
      assert.equal(crumb.platform, "desktop");
      assert.equal(crumb.hour, 6);
      assert.equal(crumb.minute, 30);
      unlinkSync(crumbPath);
      h.timer.tick();
      assert.equal(existsSync(crumbPath), true);
    } finally {
      h.cleanup();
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
    ]) {
      assert.ok(closure.has(rel), rel);
    }
  });
});
