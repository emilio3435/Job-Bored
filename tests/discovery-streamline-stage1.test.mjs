import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { pickWorkerConfigPayload } from "../scripts/lib/worker-config-shape.mjs";
import {
  EXIT_WORKER_UNAVAILABLE,
  buildDiscoveryProfile,
  isRunActiveRefusal,
  redactRunTokens,
  refusesLocalSchedule,
  resolveSheetId,
} from "../scripts/run-scheduled-discovery.mjs";
import { mergeDiscoveryConfig } from "../integrations/browser-use-discovery/src/config.ts";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const payloadBuilder = require("../discovery-payload.js");

/* Discovery streamline, Stage 1 (docs/DISCOVERY-STREAMLINE-PLAN.md), as
   released after Emilio deferred the desktop timer (2026-12-10):
   1a scheduled runs search with the resume/wizard profile;
   the macOS launchd refresh is retired and scheduled-local is refused there.
   The timer, its day record and status UI live on feat/desktop-daily-timer. */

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

describe("sheet and response handling", () => {
  it("v2-B15: every trigger keeps the original order (--sheet-id, then sheet env vars, then config)", () => {
    for (const trigger of ["scheduled-local", "scheduled-github", "scheduled-appsscript", "cli"]) {
      assert.equal(resolveSheetId({ trigger, sheetId: SHEET_B }, {}, STALE_WORKER_CONFIG), SHEET_B, `${trigger} pin`);
      for (const key of ["BROWSER_USE_DISCOVERY_SHEET_ID", "JOBBORED_SHEET_ID", "SHEET_ID"]) {
        assert.equal(resolveSheetId({ trigger, sheetId: "" }, { [key]: SHEET_B }, STALE_WORKER_CONFIG), SHEET_B, `${trigger} ${key}`);
      }
      assert.equal(resolveSheetId({ trigger, sheetId: "" }, {}, STALE_WORKER_CONFIG), SHEET_A, `${trigger} config`);
    }
  });

  it("reads wrapped worker configs the way the worker does", () => {
    assert.equal(pickWorkerConfigPayload({ config: { sheetId: SHEET_A } }).sheetId, SHEET_A);
    assert.equal(pickWorkerConfigPayload({ bySheetId: { [SHEET_A]: { remotePolicy: "remote" } } }, SHEET_A).remotePolicy, "remote");
    assert.deepEqual(pickWorkerConfigPayload({ sheets: {} }, SHEET_B), {});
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

  it("recognizes the worker's busy refusal", () => {
    assert.equal(isRunActiveRefusal(409, '{"reason":"run_active"}'), true);
    assert.equal(isRunActiveRefusal(409, '{"code":"other"}'), false);
    assert.equal(isRunActiveRefusal(400, '{"reason":"run_active"}'), false);
  });

  it("macOS refuses scheduled-local; other platforms and triggers do not", () => {
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local" }, "darwin"), true);
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local" }, "linux"), false, "cron keeps working");
    assert.equal(refusesLocalSchedule({ trigger: "scheduled-local" }, "win32"), false);
    assert.equal(refusesLocalSchedule({ trigger: "cli" }, "darwin"), false);
  });
});

/** A temp JobBored worker home with config, env and profile for the runner. */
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

/**
 * A local worker stand-in. accept: 202; vanish: health OK then gone;
 * busy: 409 run_active; reject: 409 missing credential; error: 500.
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
      const reply = {
        accept: [202, { ok: true, kind: "accepted_async", runId: "run_1", statusPath: "/runs/run_1?statusToken=tok-secret" }],
        busy: [409, { ok: false, reason: "run_active", code: "run_active" }],
        reject: [409, { ok: false, reason: "sheets_credential_missing", code: "sheets_credential_missing" }],
        error: [500, { ok: false, message: "run failed" }],
      }[mode];
      res.writeHead(reply[0], { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify(reply[1]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, posts, close: () => server.close() };
}

const CLI = ["--trigger", "cli", "--no-start-worker"];

describe("the runner end to end", () => {
  it("a dry run uses the profile; v2-B15: a pinned --sheet-id is kept", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, ["--sheet-id", SHEET_B, "--dry-run"]);
      assert.equal(result.code, 0, result.stderr);
      const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
      assert.equal(payload.sheetId, SHEET_B);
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

  it("macOS: an old launchd-style scheduled-local call sends nothing", async () => {
    if (process.platform !== "darwin") return;
    const dir = runnerHome();
    const worker = await fakeWorker("accept");
    try {
      const result = await runRunner(dir, ["--trigger", "scheduled-local", "--sheet-id", SHEET_B, "--port", String(worker.port)]);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stderr, /launchd daily refresh is retired/);
      assert.equal(worker.posts.length, 0);
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("B3: an accepted run prints no status token", async () => {
    const dir = runnerHome();
    const worker = await fakeWorker("accept");
    try {
      const result = await runRunner(dir, [...CLI, "--port", String(worker.port)]);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /accepted HTTP 202/);
      assert.doesNotMatch(result.stdout, /tok-secret/);
      assert.equal(worker.posts.length, 1);
    } finally {
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const [mode, code, message] of [
    ["vanish", EXIT_WORKER_UNAVAILABLE, /refused the connection; nothing sent/],
    ["busy", EXIT_WORKER_UNAVAILABLE, /busy with another run; nothing sent/],
    ["reject", 1, /refused with HTTP 409; nothing was accepted/],
    ["error", 1, /HTTP 500; the run may have started/],
  ]) {
    it(`says what happened when the worker answers "${mode}"`, async () => {
      const dir = runnerHome();
      const worker = await fakeWorker(mode);
      try {
        const result = await runRunner(dir, [...CLI, "--port", String(worker.port)]);
        assert.equal(result.code, code, result.stderr);
        assert.match(result.stderr, message);
      } finally {
        worker.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("no worker under --no-start-worker: nothing sent, exit 75", async () => {
    const dir = runnerHome();
    try {
      const result = await runRunner(dir, [...CLI, "--port", "1"]);
      assert.equal(result.code, EXIT_WORKER_UNAVAILABLE, result.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("v2-B7: a company-only run keeps the profile's explicit Any", async () => {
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
      assert.equal(settings.remotePolicy, "");
      assert.equal(settings.seniority, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
