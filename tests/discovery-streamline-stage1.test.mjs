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
import {
  EXIT_WORKER_UNAVAILABLE,
  buildDiscoveryProfile,
  claimScheduledDay,
  redactRunTokens,
  resolveSheetId,
} from "../scripts/run-scheduled-discovery.mjs";
import {
  EXIT_WORKER_UNAVAILABLE as TIMER_EXIT_WORKER_UNAVAILABLE,
  RETRY_AFTER_MS,
  createDailyDiscovery,
  isRunDue,
  localDay,
} from "../desktop/daily-discovery.mjs";
import { findScriptClosure } from "../desktop/scripts/stage.mjs";
import { mergeDiscoveryConfig } from "../integrations/browser-use-discovery/src/config.ts";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const payloadBuilder = require("../discovery-payload.js");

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

/** A temp worker home with config, env and profile for the runner. */
function runnerHome({ secret = "test-secret" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jb-streamline-"));
  writeFileSync(join(dir, "worker-config.json"), JSON.stringify(STALE_WORKER_CONFIG));
  writeFileSync(join(dir, ".env"), secret ? `BROWSER_USE_DISCOVERY_WEBHOOK_SECRET=${secret}\n` : "");
  writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
  return dir;
}

async function runRunner(dir, args, extraEnv = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [join(repoRoot, "scripts", "run-scheduled-discovery.mjs"), ...args],
      {
        encoding: "utf8",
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
          BROWSER_USE_DISCOVERY_PORT: "",
          ...extraEnv,
        },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: String(error.stdout || ""), stderr: String(error.stderr || "") };
  }
}

/** A local worker stand-in. mode "accept": health OK, POST 202. mode "vanish": health OK, then it stops listening. */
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
      res.writeHead(202, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ ok: true, kind: "accepted_async", runId: "run_1", statusPath: "/runs/run_1?statusToken=tok-secret" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, posts, close: () => server.close() };
}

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

  it("B4 + B3: one scheduled dispatch per day, whoever fires it; tokens masked in output", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("accept");
    try {
      const first = await runRunner(dir, ["--no-start-worker", "--port", String(worker.port)]);
      assert.equal(first.code, 0, first.stderr);
      assert.doesNotMatch(first.stdout, /tok-secret/);
      const second = await runRunner(dir, ["--no-start-worker", "--port", String(worker.port)]);
      assert.equal(second.code, 0, second.stderr);
      assert.match(second.stdout, /already sent/);
      assert.equal(worker.posts.length, 1, "the second scheduler sent nothing");
      const manual = await runRunner(dir, ["--trigger", "cli", "--no-start-worker", "--port", String(worker.port)]);
      assert.equal(manual.code, 0, manual.stderr);
      assert.equal(worker.posts.length, 2, "non-scheduled triggers are not limited");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B6: no worker means nothing sent, exit 75, and the day stays available", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, ["--no-start-worker", "--port", "1"]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
      assert.equal(TIMER_EXIT_WORKER_UNAVAILABLE, EXIT_WORKER_UNAVAILABLE);
      assert.deepEqual(readdirSync(join(dir, "scheduled-dispatch")), [], "claim released");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B16: a worker that vanishes after its health check means nothing sent, exit 75, day released", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("vanish");
    try {
      const result = await runRunner(dir, ["--no-start-worker", "--port", String(worker.port)]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
      assert.match(result.stderr, /refused the connection; nothing sent/);
      assert.deepEqual(readdirSync(join(dir, "scheduled-dispatch")), [], "claim released");
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("claims are per local day and old claims are pruned", () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-claim-"));
    try {
      const a = claimScheduledDay(dir, new Date(2026, 11, 10, 8, 15));
      assert.ok(a);
      assert.equal(claimScheduledDay(dir, new Date(2026, 11, 10, 20, 0)), null);
      const b = claimScheduledDay(dir, new Date(2026, 11, 11, 8, 15));
      assert.ok(b);
      assert.deepEqual(readdirSync(dir), ["2026-12-11.claim"]);
      b.release();
      assert.ok(claimScheduledDay(dir, new Date(2026, 11, 11, 9, 0)), "a released day can be claimed again");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("1c: the desktop daily timer", () => {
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

  function harness({
    schedule,
    ready = true,
    start = new Date(2026, 11, 10, 9, 0),
    wrap = (c) => c,
    writeFile,
    configEnv,
    home,
  }) {
    const dir = mkdtempSync(join(tmpdir(), "jb-daily-"));
    const configPath = join(dir, "worker-config.json");
    writeFileSync(configPath, JSON.stringify(wrap({ sheetId: SHEET_A, schedule })));
    const clock = { now: start };
    const spawned = [];
    const timeouts = [];
    const state = { ready };
    const options = {
      appRoot: "/app",
      home: home || dir,
      statePath: join(dir, "daily.json"),
      workerSpec: {
        cmd: "/electron/node",
        cwd: dir,
        env: { BROWSER_USE_DISCOVERY_WORKER_CONFIG: configEnv || configPath, ELECTRON_RUN_AS_NODE: "1" },
      },
      configShape,
      isWorkerReady: () => state.ready,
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
    };
    const make = () => createDailyDiscovery(options);
    const timer = make();
    const saved = () => JSON.parse(readFileSync(join(dir, "daily.json"), "utf8"));
    return { dir, clock, spawned, timeouts, state, timer, make, saved, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  const ON = { enabled: true, mode: "local", hour: 8, minute: 15 };

  it("runs the scheduled runner on the app's Node with the worker's env, once a day", () => {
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
        "--no-start-worker",
        "--sheet-id",
        SHEET_A,
      ]);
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

  it("B5: follows a schedule saved in any wrapper, and names that wrapper's sheet", () => {
    for (const wrap of [
      (c) => ({ config: c }),
      (c) => ({ bySheetId: { [SHEET_A]: { schedule: { enabled: false, mode: "local" } }, [SHEET_B]: { schedule: c.schedule } } }),
    ]) {
      const h = harness({ schedule: ON, wrap });
      try {
        h.timer.start();
        assert.equal(h.spawned.length, 1);
      } finally {
        h.cleanup();
      }
    }
    const grouped = harness({ schedule: ON, wrap: (c) => ({ configs: { [SHEET_A]: { schedule: { enabled: false, mode: "local" } }, [SHEET_B]: { schedule: c.schedule } } }) });
    try {
      grouped.timer.start();
      assert.deepEqual(grouped.spawned[0].args.slice(-2), ["--sheet-id", SHEET_B]);
    } finally {
      grouped.cleanup();
    }
  });

  it("B18: a schedule the worker would not call an enabled local one never runs", () => {
    for (const schedule of [{ enabled: true }, { enabled: true, mode: "github" }, { enabled: false, mode: "local" }]) {
      const h = harness({ schedule });
      try {
        h.timer.start();
        assert.equal(h.spawned.length, 0, JSON.stringify(schedule));
      } finally {
        h.cleanup();
      }
    }
    const loose = harness({ schedule: { enabled: "true", mode: "local", hour: "7" } });
    try {
      loose.timer.start();
      assert.equal(loose.spawned.length, 1, "string values count, as in the worker");
    } finally {
      loose.cleanup();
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

  it("B7: a failed write never loses the day, never blocks a retry, and later writes repair it", () => {
    let failNext = 0;
    const writeFile = (pathname, text) => {
      if (failNext > 0) {
        failNext -= 1;
        throw new Error("disk full");
      }
      writeFileSync(pathname, text);
    };
    const h = harness({ schedule: ON, writeFile });
    try {
      failNext = 1; // the start-state write fails
      h.timer.start();
      assert.equal(h.spawned.length, 1);
      assert.doesNotThrow(() => h.spawned[0].child.emit("exit", 0));
      assert.equal(h.saved().lastRunDay, localDay(h.clock.now), "the finish write persisted the day too");
      const relaunched = h.make();
      relaunched.tick();
      assert.equal(h.spawned.length, 1, "a relaunch the same day does not run again");

      h.clock.now = new Date(2026, 11, 11, 9, 0);
      relaunched.tick();
      assert.equal(h.spawned.length, 2);
      failNext = 1; // the rollback write after exit 75 fails
      h.spawned[1].child.emit("exit", EXIT_WORKER_UNAVAILABLE);
      h.clock.now = new Date(h.clock.now.getTime() + RETRY_AFTER_MS);
      relaunched.tick();
      assert.equal(h.spawned.length, 3, "the retry still happens in this process");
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

  it("waits for the worker, and writes no schedule marker of its own (B14/B18)", () => {
    const h = harness({ schedule: ON, ready: false });
    try {
      h.timer.start();
      assert.equal(h.spawned.length, 0);
      h.state.ready = true;
      h.timer.tick();
      assert.equal(h.spawned.length, 1);
      assert.equal(existsSync(join(h.dir, "schedule-installed.json")), false);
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
