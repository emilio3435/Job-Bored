import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { repoRoot } from "./holes-disco-harness.mjs";
import { profileToDiscoveryIntent, resolveProfilePath } from "../scripts/lib/profile-intent.mjs";
import { buildDiscoveryProfile, resolveSheetId } from "../scripts/run-scheduled-discovery.mjs";
import {
  createDailyDiscovery,
  isRunDue,
  localDay,
  readScheduleSetting,
} from "../desktop/daily-discovery.mjs";

/* Discovery streamline, Stage 1 (docs/DISCOVERY-STREAMLINE-PLAN.md):
   1a daily runs search with the resume/wizard profile,
   1b one sheet wins over a stale scheduler --sheet-id,
   1c the desktop app owns the one daily timer. */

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

const STALE_WORKER_CONFIG = {
  sheetId: "1pVFwPlvu3FqIhlC8YDuRpVA2v6A2fOjRX02TEiMoXRI",
  targetRoles: ["Senior Marketing Manager"],
  seniority: "manager",
  remotePolicy: "onsite",
  includeKeywords: ["paid media"],
  locations: ["Little Rock"],
  maxLeadsPerRun: 15,
};

describe("1a: profile drives the search", () => {
  it("maps roles, seniority and work mode, de-duplicating roles", () => {
    assert.deepEqual(profileToDiscoveryIntent(PROFILE), {
      targetRoles: ["Director of Performance Marketing", "Head of Growth"],
      seniority: "director",
      remotePolicy: "remote",
      updatedAt: "2026-10-03T09:47:44.000Z",
    });
  });

  it("returns empty intent for a missing or odd profile", () => {
    assert.deepEqual(profileToDiscoveryIntent(null), {
      targetRoles: [],
      seniority: "",
      remotePolicy: "",
      updatedAt: "",
    });
    const odd = profileToDiscoveryIntent({ identity: { targetSeniority: "any" }, hardConstraints: { workMode: "any" } });
    assert.equal(odd.seniority, "");
    assert.equal(odd.remotePolicy, "");
  });

  it("resolves the profile path like server/user-profile.mjs", () => {
    assert.equal(resolveProfilePath({}, "/h"), "/h/.jobbored/profile.json");
    assert.equal(resolveProfilePath({ JOBBORED_PROFILE_PATH: "/x/p.json" }, "/h"), "/x/p.json");
    assert.equal(resolveProfilePath({ JOBBORED_PROFILE_PATH: "rel.json" }, "/h"), "/h/.jobbored/profile.json");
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
  it("the dashboard's sheet in worker config beats a stale --sheet-id, with a warning", () => {
    const warnings = [];
    const id = resolveSheetId(
      { sheetId: "1mGJ04E3f2Tp0-7ErNlb8veXjnlKz3x5a6gwyzEFvnKQ" },
      {},
      STALE_WORKER_CONFIG,
      (m) => warnings.push(m),
    );
    assert.equal(id, STALE_WORKER_CONFIG.sheetId);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /using the dashboard's sheet/);
  });

  it("no warning when they agree; --sheet-id applies when the config has none", () => {
    const warnings = [];
    assert.equal(
      resolveSheetId({ sheetId: STALE_WORKER_CONFIG.sheetId }, {}, STALE_WORKER_CONFIG, (m) => warnings.push(m)),
      STALE_WORKER_CONFIG.sheetId,
    );
    assert.equal(warnings.length, 0);
    assert.equal(
      resolveSheetId({ sheetId: "1mGJ04E3f2Tp0-7ErNlb8veXjnlKz3x5a6gwyzEFvnKQ" }, {}, {}),
      "1mGJ04E3f2Tp0-7ErNlb8veXjnlKz3x5a6gwyzEFvnKQ",
    );
  });

  it("end to end: a dry run uses the profile and the dashboard's sheet", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
    try {
      writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
      writeFileSync(join(dir, ".env"), "");
      writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
      const result = execFileSync(
        process.execPath,
        [join(repoRoot, "scripts", "run-scheduled-discovery.mjs"), "--sheet-id", "1mGJ04E3f2Tp0-7ErNlb8veXjnlKz3x5a6gwyzEFvnKQ", "--dry-run"],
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
          },
        },
      );
      const payload = JSON.parse(result.slice(result.indexOf("{")));
      assert.equal(payload.sheetId, STALE_WORKER_CONFIG.sheetId);
      assert.match(payload.discoveryProfile.targetRoles, /Director of Performance Marketing/);
      assert.equal(payload.discoveryProfile.remotePolicy, "remote");
      assert.equal(payload.discoveryProfile.seniority, "director");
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

  it("is due once per local day after the chosen time", () => {
    const on = { enabled: true, hour: 8, minute: 15 };
    assert.equal(isRunDue(on, "", new Date(2026, 11, 10, 8, 14)), false);
    assert.equal(isRunDue(on, "", new Date(2026, 11, 10, 8, 15)), true);
    assert.equal(isRunDue(on, "2026-12-10", new Date(2026, 11, 10, 23, 0)), false);
    assert.equal(isRunDue(on, "2026-12-09", new Date(2026, 11, 10, 13, 0)), true, "catches up after sleep");
    assert.equal(isRunDue({ ...on, enabled: false }, "", new Date(2026, 11, 10, 9, 0)), false);
  });

  function harness({ schedule, ready = true, start = new Date(2026, 11, 10, 9, 0) }) {
    const dir = mkdtempSync(join(tmpdir(), "jb-daily-"));
    const configPath = join(dir, "worker-config.json");
    writeFileSync(configPath, JSON.stringify({ sheetId: STALE_WORKER_CONFIG.sheetId, schedule }));
    const clock = { now: start };
    const spawned = [];
    const state = { ready };
    const timer = createDailyDiscovery({
      appRoot: "/app",
      statePath: join(dir, "daily.json"),
      workerSpec: { cmd: "/electron/node", env: { BROWSER_USE_DISCOVERY_WORKER_CONFIG: configPath, ELECTRON_RUN_AS_NODE: "1" } },
      isWorkerReady: () => state.ready,
      now: () => clock.now,
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      spawn: (cmd, args, opts) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        spawned.push({ cmd, args, opts, child });
        return child;
      },
    });
    return { dir, clock, spawned, state, timer, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it("runs the scheduled runner on the app's Node with the worker's env, once a day", () => {
    const h = harness({ schedule: { enabled: true, mode: "local", hour: 8, minute: 15 } });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 1);
      const [{ cmd, args, opts }] = h.spawned;
      assert.equal(cmd, "/electron/node");
      assert.deepEqual(args, ["/app/scripts/run-scheduled-discovery.mjs", "--trigger", "scheduled-local"]);
      assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "no second run while the first is in flight");
      h.spawned[0].child.emit("exit", 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 1, "no second run the same day");
      const saved = JSON.parse(readFileSync(join(h.dir, "daily.json"), "utf8"));
      assert.equal(saved.lastRunDay, localDay(h.clock.now));
      assert.equal(saved.lastExitCode, 0);
      h.clock.now = new Date(2026, 11, 11, 10, 0);
      h.timer.tick();
      assert.equal(h.spawned.length, 2, "next day runs again");
    } finally {
      h.cleanup();
    }
  });

  it("waits for the worker, and does nothing when the schedule is off", () => {
    const waiting = harness({ schedule: { enabled: true, mode: "local" }, ready: false });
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

  it("marks the schedule installed for the dashboard's schedule card", () => {
    const h = harness({ schedule: { enabled: true, mode: "local", hour: 6, minute: 30 } });
    try {
      h.timer.start();
      const crumb = JSON.parse(readFileSync(join(h.dir, "schedule-installed.json"), "utf8"));
      assert.equal(crumb.platform, "desktop");
      assert.equal(crumb.hour, 6);
      assert.equal(crumb.minute, 30);
    } finally {
      h.cleanup();
    }
  });
});
