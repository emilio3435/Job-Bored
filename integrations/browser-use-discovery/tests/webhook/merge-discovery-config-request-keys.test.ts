import assert from "node:assert/strict";
import test from "node:test";

import { mergeDiscoveryConfig } from "../../src/config.ts";
import {
  DISCOVERY_WEBHOOK_EVENT,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
  type DiscoveryWebhookRequestV1,
  type StoredWorkerConfig,
} from "../../src/contracts.ts";

function makeStoredConfig(
  overrides: Partial<StoredWorkerConfig> & Record<string, unknown> = {},
): StoredWorkerConfig {
  return {
    sheetId: "sheet_r6",
    mode: "local",
    timezone: "America/Chicago",
    companies: [
      { name: "Notion", companyKey: "notion" },
      { name: "Ramp", companyKey: "ramp" },
    ],
    atsCompanies: [{ name: "Ashby", companyKey: "ashby" }],
    includeKeywords: ["AI"],
    excludeKeywords: [],
    targetRoles: ["Product Engineer"],
    locations: ["Remote"],
    remotePolicy: "remote",
    seniority: "",
    maxLeadsPerRun: 20,
    enabledSources: ["greenhouse", "grounded_web"],
    schedule: { enabled: false, cron: "0 7 * * 1-5" },
    discoveryProfile: { sourcePreset: "browser_plus_ats" },
    ...overrides,
  };
}

function makeRequest(
  overrides: Partial<DiscoveryWebhookRequestV1> = {},
): DiscoveryWebhookRequestV1 {
  return {
    event: DISCOVERY_WEBHOOK_EVENT,
    schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
    sheetId: "sheet_r6",
    variationKey: "r6-request-keys",
    requestedAt: "2026-08-31T12:00:00.000Z",
    ...overrides,
  };
}

test("R6-DISC-REQ-01 request groundedWebEnabled overrides stored source routing", () => {
  const result = mergeDiscoveryConfig(
    makeStoredConfig({ groundedWebEnabled: true }),
    makeRequest({ discoveryProfile: { groundedWebEnabled: false } }),
  );

  assert.deepEqual(result.effectiveSources, ["greenhouse"]);
});

test("R6-DISC-REQ-02 unknown allowlist fails closed by default", () => {
  const result = mergeDiscoveryConfig(
    makeStoredConfig(),
    makeRequest({ companyAllowlist: ["unknown-company"] }),
  );

  assert.deepEqual(result.companies, []);
  assert.deepEqual(result.atsCompanies, []);
});

test("R6-DISC-REQ-03 explicit unrestricted fallback preserves stored company pools", () => {
  const result = mergeDiscoveryConfig(
    makeStoredConfig(),
    makeRequest({
      companyAllowlist: ["unknown-company"],
      allowUnrestrictedFallback: true,
    }),
  );

  assert.deepEqual(
    result.companies.map((company) => company.companyKey),
    ["notion", "ramp"],
  );
  assert.deepEqual(
    result.atsCompanies?.map((company) => company.companyKey),
    ["ashby"],
  );
});

test("STREAMLINE-B10/B11: intentFromProfile keeps an explicit empty remotePolicy and seniority", () => {
  const stored = makeStoredConfig({ remotePolicy: "onsite", seniority: "manager" });
  const explicit = mergeDiscoveryConfig(
    stored,
    makeRequest({
      discoveryProfile: {
        targetRoles: "Director of Performance Marketing",
        remotePolicy: "",
        seniority: "",
        intentFromProfile: true,
      },
    }),
  );
  assert.equal(explicit.remotePolicy, "");
  assert.equal(explicit.seniority, "");

  const remote = mergeDiscoveryConfig(
    stored,
    makeRequest({
      discoveryProfile: {
        targetRoles: "Director of Performance Marketing",
        remotePolicy: "remote",
        seniority: "director",
        intentFromProfile: true,
      },
    }),
  );
  assert.equal(remote.remotePolicy, "remote");
  assert.equal(remote.seniority, "director");

  const legacy = mergeDiscoveryConfig(
    stored,
    makeRequest({
      discoveryProfile: { targetRoles: "Director of Performance Marketing", remotePolicy: "", seniority: "" },
    }),
  );
  assert.equal(legacy.remotePolicy, "onsite", "without the flag the stored fallback is unchanged");
  assert.equal(legacy.seniority, "manager");
});

test("STREAMLINE v2-B13: with intentFromProfile, snapshot and mergedUserProfile cannot refill explicit empties", () => {
  const stored = makeStoredConfig({ remotePolicy: "onsite", seniority: "manager" });
  const marked = mergeDiscoveryConfig(
    stored,
    makeRequest({
      discoveryProfile: {
        targetRoles: "Director of Performance Marketing",
        remotePolicy: "",
        seniority: "",
        intentFromProfile: true,
        profileSnapshot: { snapshotVersion: 1, profileHash: "h", remotePolicy: "hybrid", seniority: "senior" },
      } as any,
      mergedUserProfile: { version: 1, identity: { targetRoles: ["Director"], targetSeniority: "director", primaryNarrative: "x".repeat(30) } } as any,
    }),
  );
  assert.equal(marked.remotePolicy, "");
  assert.equal(marked.seniority, "");
  const unmarked = mergeDiscoveryConfig(
    stored,
    makeRequest({
      discoveryProfile: {
        targetRoles: "Director of Performance Marketing",
        remotePolicy: "",
        seniority: "",
        profileSnapshot: { snapshotVersion: 1, profileHash: "h", remotePolicy: "hybrid", seniority: "senior" },
      } as any,
    }),
  );
  assert.equal(unmarked.remotePolicy, "hybrid", "unmarked requests keep today's snapshot fallback");
  assert.equal(unmarked.seniority, "senior");
});
