import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadStoredWorkerConfig as realLoad, upsertStoredWorkerConfig as realUpsert } from "../../src/config.ts";
import { readFile as readFileAsync } from "node:fs/promises";

import type {
  StoredWorkerConfig,
  WorkerRuntimeConfig,
} from "../../src/contracts.ts";
import {
  DISCOVERY_PROFILE_EVENT,
  DISCOVERY_PROFILE_SCHEMA_VERSION,
} from "../../src/contracts.ts";
import { handleDiscoveryProfileWebhook } from "../../src/webhook/handle-discovery-profile.ts";

function makeRuntimeConfig(
  overrides: Partial<WorkerRuntimeConfig> = {},
): WorkerRuntimeConfig {
  return {
    stateDatabasePath: "",
    workerConfigPath: "",
    browserUseCommand: "browser-use",
    geminiApiKey: "test-api-key",
    geminiModel: "gemini-2.5-flash",
    groundedSearchMaxResultsPerCompany: 5,
    groundedSearchMaxPagesPerCompany: 2,
    googleServiceAccountJson: "",
    googleServiceAccountFile: "",
    googleAccessToken: "",
    googleOAuthTokenJson: "",
    googleOAuthTokenFile: "",
    webhookSecret: "secret-xyz",
    allowedOrigins: [],
    port: 0,
    host: "127.0.0.1",
    runMode: "hosted",
    asyncAckByDefault: true,
    useStructuredExtraction: false,
    serpApiKey: "",
    ...overrides,
  };
}

function makeStoredConfig(
  overrides: Partial<StoredWorkerConfig> = {},
): StoredWorkerConfig {
  return {
    sheetId: "sheet_abc123",
    mode: "hosted",
    timezone: "UTC",
    companies: [],
    atsCompanies: [],
    includeKeywords: [],
    excludeKeywords: [],
    targetRoles: [],
    locations: [],
    remotePolicy: "",
    seniority: "",
    maxLeadsPerRun: 25,
    enabledSources: ["grounded_web"],
    schedule: { enabled: false },
    ...overrides,
  };
}

function requestBody(payload: Record<string, unknown>): string {
  return JSON.stringify({
    event: DISCOVERY_PROFILE_EVENT,
    schemaVersion: DISCOVERY_PROFILE_SCHEMA_VERSION,
    ...payload,
  });
}

test("POST /discovery-profile mode:schedule-save writes schedule config", async () => {
  let captured:
    | {
        sheetId: string;
        mutations: Partial<StoredWorkerConfig>;
      }
    | null = null;

  const response = await handleDiscoveryProfileWebhook(
    {
      method: "POST",
      headers: { "x-discovery-secret": "secret-xyz" },
      bodyText: requestBody({
        mode: "schedule-save",
        sheetId: "sheet_abc123",
        schedule: {
          enabled: true,
          hour: 8,
          minute: 0,
          mode: "local",
        },
      }),
    },
    {
      runtimeConfig: makeRuntimeConfig(),
      loadStoredWorkerConfig: async () => makeStoredConfig(),
      upsertStoredWorkerConfig: async (_runtimeConfig, input) => {
        captured = input;
        return makeStoredConfig({
          sheetId: input.sheetId,
          schedule: input.mutations.schedule || { enabled: false },
        });
      },
    },
  );

  assert.equal(response.status, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.deepEqual(body.schedule, {
    enabled: true,
    hour: 8,
    minute: 0,
    mode: "local",
    installedAt: null,
  });
  assert.ok(captured, "upsertStoredWorkerConfig should be invoked");
  assert.equal(captured!.sheetId, "sheet_abc123");
  assert.deepEqual(captured!.mutations.schedule, {
    enabled: true,
    hour: 8,
    minute: 0,
    mode: "local",
  });
});

test("POST /discovery-profile mode:schedule-save: turning GitHub off keeps an enabled local schedule", async () => {
  let upserts = 0;
  const local = { enabled: true, hour: 8, minute: 15, mode: "local" as const };
  const save = (schedule: Record<string, unknown>) =>
    handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({ mode: "schedule-save", sheetId: "sheet_abc123", schedule }),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        loadStoredWorkerConfig: async () => makeStoredConfig({ schedule: local }),
        upsertStoredWorkerConfig: async (_runtimeConfig, input) => {
          upserts += 1;
          return makeStoredConfig({ sheetId: input.sheetId, schedule: input.mutations.schedule || { enabled: false } });
        },
      },
    );

  const off = await save({ enabled: false, mode: "github" });
  assert.equal(off.status, 200);
  assert.equal(upserts, 0, "nothing written");
  assert.equal(JSON.parse(off.body).schedule.mode, "local");
  assert.equal(JSON.parse(off.body).schedule.enabled, true);

  const localOff = await save({ enabled: false, mode: "local" });
  assert.equal(localOff.status, 200);
  assert.equal(upserts, 1, "turning the local schedule itself off still saves");
  assert.equal(JSON.parse(localOff.body).schedule.enabled, false);
});

test("POST /discovery-profile mode:schedule-save rejects invalid input", async () => {
  const cases: Array<{
    name: string;
    payload: Record<string, unknown>;
    message: RegExp;
  }> = [
    {
      name: "missing sheetId",
      payload: {
        mode: "schedule-save",
        schedule: { enabled: true, hour: 8, minute: 0, mode: "local" },
      },
      message: /sheetId is required/,
    },
    {
      name: "bad hour",
      payload: {
        mode: "schedule-save",
        sheetId: "sheet_abc123",
        schedule: { enabled: true, hour: 24, minute: 0, mode: "local" },
      },
      message: /schedule\.hour/,
    },
    {
      name: "bad minute",
      payload: {
        mode: "schedule-save",
        sheetId: "sheet_abc123",
        schedule: { enabled: true, hour: 8, minute: 60, mode: "local" },
      },
      message: /schedule\.minute/,
    },
    {
      name: "bad mode",
      payload: {
        mode: "schedule-save",
        sheetId: "sheet_abc123",
        schedule: { enabled: true, hour: 8, minute: 0, mode: "weekly" },
      },
      message: /schedule\.mode/,
    },
  ];

  for (const item of cases) {
    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody(item.payload),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        loadStoredWorkerConfig: async () => makeStoredConfig(),
        upsertStoredWorkerConfig: async () => makeStoredConfig(),
      },
    );

    assert.equal(response.status, 400, item.name);
    assert.match(response.body, item.message, item.name);
  }
});

test("POST /discovery-profile mode:schedule-status returns installed:false when breadcrumb is absent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  try {
    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({
          mode: "schedule-status",
          sheetId: "sheet_abc123",
        }),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        scheduleInstalledPath: join(dir, "schedule-installed.json"),
        loadStoredWorkerConfig: async () =>
          makeStoredConfig({
            schedule: {
              enabled: true,
              hour: 8,
              minute: 15,
              mode: "local",
            },
          }),
      },
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.ok, true);
    assert.deepEqual(body.schedule, {
      enabled: true,
      hour: 8,
      minute: 15,
      mode: "local",
    });
    assert.equal(body.installed, false);
    assert.equal(body.installedArtifact, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /discovery-profile mode:schedule-status counts a live desktop timer serving this sheet as installed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  const heartbeatPath = join(dir, "desktop-timer.json");
  const now = Date.parse("2026-12-10T15:00:00.000Z");
  try {
    const statusFor = async (schedule: Record<string, unknown>, sheetId = "sheet_abc123") => {
      const response = await handleDiscoveryProfileWebhook(
        {
          method: "POST",
          headers: { "x-discovery-secret": "secret-xyz" },
          bodyText: requestBody({ mode: "schedule-status", sheetId }),
        },
        {
          runtimeConfig: makeRuntimeConfig(),
          scheduleInstalledPath: join(dir, "schedule-installed.json"),
          desktopTimerHeartbeatPath: heartbeatPath,
          nowMs: () => now,
          loadStoredWorkerConfig: async () => makeStoredConfig({ schedule } as never),
        },
      );
      assert.equal(response.status, 200);
      return JSON.parse(response.body);
    };
    const beat = (ageMs: number, sheetId: string) =>
      writeFile(heartbeatPath, JSON.stringify({ pid: 1, updatedAt: new Date(now - ageMs).toISOString(), sheetId }));
    const local = { enabled: true, hour: 8, minute: 15, mode: "local" };

    assert.equal((await statusFor(local)).installed, false, "no heartbeat");
    await beat(30_000, "sheet_abc123");
    assert.equal((await statusFor(local)).installed, true, "fresh heartbeat for this sheet");
    assert.equal((await statusFor({ ...local, enabled: false })).installed, false);
    assert.equal((await statusFor({ ...local, mode: "github" })).installed, false);
    assert.equal((await statusFor(local, "sheet_other456")).installed, false, "timer serves another sheet");
    await beat(30_000, "");
    assert.equal((await statusFor(local)).installed, false, "a heartbeat naming no sheet certifies none");
    await beat(30_000, "sheet_abc123");
    await beat(10 * 60_000, "sheet_abc123");
    assert.equal((await statusFor(local)).installed, false, "stale heartbeat: the app is not running");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /discovery-profile mode:refresh resolves sheetId from worker-config when scheduler omits it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-refresh-sheet-"));
  const configPath = join(dir, "worker-config.json");
  let loadedSheetId = "";
  let persistedSheetId = "";
  try {
    await writeFile(
      configPath,
      JSON.stringify({ sheetId: "sheet_from_config" }),
      "utf8",
    );

    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({
          mode: "refresh",
        }),
      },
      {
        runtimeConfig: makeRuntimeConfig({ workerConfigPath: configPath }),
        loadStoredWorkerConfig: async (sheetId) => {
          loadedSheetId = sheetId;
          return makeStoredConfig({
            sheetId,
            candidateProfile: {
              resumeText: "Growth operator with AI automation experience.",
              form: { targetRoles: "Growth Operations" },
              updatedAt: "2026-05-20T12:00:00.000Z",
            },
          });
        },
        upsertStoredWorkerConfig: async (_runtimeConfig, input) => {
          persistedSheetId = input.sheetId;
          return makeStoredConfig({
            sheetId: input.sheetId,
            companies: input.mutations.companies || [],
            lastRefreshAt: input.mutations.lastRefreshAt,
          });
        },
        extractCandidateProfile: async () => ({
          targetRoles: ["Growth Operations"],
          skills: ["AI automation"],
          seniority: "",
          locations: [],
          industries: ["SaaS"],
        }),
        discoverCompaniesForProfile: async () => [
          {
            name: "Acme AI",
            companyKey: "acme-ai",
            normalizedName: "acme-ai",
          },
        ],
      },
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.ok, true);
    assert.equal(loadedSheetId, "sheet_from_config");
    assert.equal(persistedSheetId, "sheet_from_config");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /discovery-profile mode:schedule-status returns installed:true when a Linux/Windows installer breadcrumb is present", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  const breadcrumbPath = join(dir, "schedule-installed.json");
  try {
    await writeFile(
      breadcrumbPath,
      `${JSON.stringify({
        platform: "linux",
        installedAt: "2026-04-21T14:32:10.000Z",
        artifactPath: "/home/emilio/.config/systemd/user/jobbored-refresh.timer",
        hour: 8,
        minute: 0,
        port: 8644,
      })}\n`,
      "utf8",
    );

    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({
          mode: "schedule-status",
          sheetId: "sheet_abc123",
        }),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        scheduleInstalledPath: breadcrumbPath,
        loadStoredWorkerConfig: async () =>
          makeStoredConfig({
            schedule: {
              enabled: true,
              hour: 8,
              minute: 0,
              mode: "local",
            },
          }),
      },
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.ok, true);
    assert.deepEqual(body.schedule, {
      enabled: true,
      hour: 8,
      minute: 0,
      mode: "local",
      installedAt: "2026-04-21T14:32:10.000Z",
    });
    assert.equal(body.installed, true);
    assert.deepEqual(body.installedArtifact, {
      platform: "linux",
      path: "/home/emilio/.config/systemd/user/jobbored-refresh.timer",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /discovery-profile mode:schedule-status ignores a retired macOS launchd breadcrumb", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  const breadcrumbPath = join(dir, "schedule-installed.json");
  try {
    await writeFile(
      breadcrumbPath,
      `${JSON.stringify({
        platform: "darwin",
        installedAt: "2026-04-21T14:32:10.000Z",
        artifactPath: "/Users/emilio/Library/LaunchAgents/com.jobbored.refresh.plist",
        hour: 8,
        minute: 0,
        port: 8644,
      })}\n`,
      "utf8",
    );

    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({
          mode: "schedule-status",
          sheetId: "sheet_abc123",
        }),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        scheduleInstalledPath: breadcrumbPath,
        loadStoredWorkerConfig: async () =>
          makeStoredConfig({
            schedule: {
              enabled: true,
              hour: 8,
              minute: 0,
              mode: "local",
            },
          }),
      },
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.ok, true);
    assert.equal(body.installed, false, "the launchd refresh is retired");
    assert.deepEqual(body.installedArtifact, {
      platform: "darwin",
      path: "/Users/emilio/Library/LaunchAgents/com.jobbored.refresh.plist",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /discovery-profile mode:schedule-status returns installed:false for stale local breadcrumb", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  const breadcrumbPath = join(dir, "schedule-installed.json");
  try {
    await writeFile(
      breadcrumbPath,
      `${JSON.stringify({
        platform: "darwin",
        installedAt: "2026-04-21T14:32:10.000Z",
        artifactPath: "/Users/emilio/Library/LaunchAgents/com.jobbored.refresh.plist",
        hour: 8,
        minute: 0,
        port: 8644,
      })}\n`,
      "utf8",
    );

    const response = await handleDiscoveryProfileWebhook(
      {
        method: "POST",
        headers: { "x-discovery-secret": "secret-xyz" },
        bodyText: requestBody({
          mode: "schedule-status",
          sheetId: "sheet_abc123",
        }),
      },
      {
        runtimeConfig: makeRuntimeConfig(),
        scheduleInstalledPath: breadcrumbPath,
        loadStoredWorkerConfig: async () =>
          makeStoredConfig({
            schedule: {
              enabled: false,
              hour: 8,
              minute: 0,
              mode: "browser",
            },
          }),
      },
    );

    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.ok, true);
    assert.deepEqual(body.schedule, {
      enabled: false,
      hour: 8,
      minute: 0,
      mode: "browser",
    });
    assert.equal(body.installed, false);
    assert.deepEqual(body.installedArtifact, {
      platform: "darwin",
      path: "/Users/emilio/Library/LaunchAgents/com.jobbored.refresh.plist",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("STREAMLINE v2-B6: overlapping saves (local on, GitHub off) keep the local schedule", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  try {
    const configPath = join(dir, "worker-config.json");
    await writeFile(configPath, JSON.stringify({ sheetId: "sheet_abc123", schedule: { enabled: true, mode: "github", hour: 6, minute: 0 } }));
    const runtimeConfig = makeRuntimeConfig({ workerConfigPath: configPath });
    const deps = {
      runtimeConfig,
      loadStoredWorkerConfig: (sheetId: string) => realLoad(runtimeConfig, sheetId),
      upsertStoredWorkerConfig: realUpsert,
    };
    const save = (schedule: Record<string, unknown>) =>
      handleDiscoveryProfileWebhook(
        { method: "POST", headers: { "x-discovery-secret": "secret-xyz" }, bodyText: requestBody({ mode: "schedule-save", sheetId: "sheet_abc123", schedule }) },
        deps as any,
      );
    const [localOn, githubOff] = await Promise.all([
      save({ enabled: true, mode: "local", hour: 8, minute: 15 }),
      save({ enabled: false, mode: "github" }),
    ]);
    assert.equal(localOn.status, 200);
    assert.equal(githubOff.status, 200);
    const stored = JSON.parse(await readFileAsync(configPath, "utf8"));
    assert.equal(stored.schedule.mode, "local");
    assert.equal(stored.schedule.enabled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("STREAMLINE v2-B9: enabling the local schedule for one sheet turns it off on the others", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jobbored-schedule-"));
  try {
    const configPath = join(dir, "worker-config.json");
    await writeFile(
      configPath,
      JSON.stringify({ sheets: { sheetAAAAAAAAAAAAAAAA: { sheetId: "sheetAAAAAAAAAAAAAAAA", schedule: { enabled: true, mode: "local", hour: 8, minute: 0 } }, sheetBBBBBBBBBBBBBBBB: { sheetId: "sheetBBBBBBBBBBBBBBBB", schedule: { enabled: false } } } }),
    );
    const runtimeConfig = makeRuntimeConfig({ workerConfigPath: configPath });
    const response = await handleDiscoveryProfileWebhook(
      { method: "POST", headers: { "x-discovery-secret": "secret-xyz" }, bodyText: requestBody({ mode: "schedule-save", sheetId: "sheetBBBBBBBBBBBBBBBB", schedule: { enabled: true, mode: "local", hour: 9, minute: 0 } }) },
      { runtimeConfig, loadStoredWorkerConfig: (id: string) => realLoad(runtimeConfig, id), upsertStoredWorkerConfig: realUpsert } as any,
    );
    assert.equal(response.status, 200);
    const stored = JSON.parse(await readFileAsync(configPath, "utf8"));
    assert.equal(stored.sheets.sheetBBBBBBBBBBBBBBBB.schedule.enabled, true);
    assert.equal(stored.sheets.sheetAAAAAAAAAAAAAAAA.schedule.enabled, false, "one scheduled sheet per machine");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
