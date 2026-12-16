import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import {
  computeWeightDrift,
  DEFAULT_QUARANTINE_PATH,
  parsePlaywrightLogWeights,
  summarizeFlakyJobs,
  validateQuarantine,
} from "../scripts/ci-maintenance.mjs";

describe("Job-Bored CI maintenance and flake quarantine", () => {
  it("accepts the repository's committed flake-quarantine.json", () => {
    const raw = JSON.parse(fs.readFileSync(DEFAULT_QUARANTINE_PATH, "utf8"));
    const parsed = validateQuarantine(raw, "2026-12-16");
    assert.equal(parsed.version, 1);
    assert.deepEqual(parsed.tests, []);
  });

  it("enforces 30-day expiry and forbids quarantining contract or governance suites", () => {
    assert.throws(
      () =>
        validateQuarantine(
          {
            version: 1,
            expires: "2026-12-01",
            tests: [{ id: "tests/e2e-journey/morning-page.spec.mjs", reason: "Flaky timing", issue: 201 }],
          },
          "2026-12-16",
        ),
      /expired/,
    );

    assert.throws(
      () =>
        validateQuarantine(
          {
            version: 1,
            expires: "2027-02-20",
            tests: [{ id: "tests/e2e-journey/morning-page.spec.mjs", reason: "Flaky timing", issue: 201 }],
          },
          "2026-12-16",
        ),
      /max 30d/,
    );

    for (const forbidden of [
      "tests/node-contract.test.mjs",
      "tests/dependency-governance.test.mjs",
      "tests/holes-host-image-assets.test.mjs",
    ]) {
      assert.throws(
        () =>
          validateQuarantine(
            {
              version: 1,
              expires: "2026-12-30",
              tests: [{ id: forbidden, reason: "Trying to skip contract", issue: 202 }],
            },
            "2026-12-16",
          ),
        /Forbidden quarantine target/,
      );
    }

    const ok = validateQuarantine(
      {
        version: 1,
        expires: "2026-12-30",
        tests: [{ id: "tests/e2e-journey/morning-page.spec.mjs", reason: "Investigating CI runner timeout", issue: 203 }],
      },
      "2026-12-16",
    );
    assert.equal(ok.tests.length, 1);
  });

  it("parses Playwright durations, flaky counts, and weight drift", () => {
    const log = [
      "  ✓  1 [chromium] › tests/e2e-journey/morning-page.spec.mjs:12:3 › loads morning page (4.2s)",
      "  ✓  2 [chromium] › tests/e2e-journey/new-flow.spec.mjs:5:1 › new flow (850ms)",
      "  1 flaky",
    ].join("\n");
    const parsed = parsePlaywrightLogWeights(log);
    assert.equal(parsed.flakyTests, 1);
    assert.deepEqual(parsed.weights, {
      "tests/e2e-journey/morning-page.spec.mjs": 4.2,
      "tests/e2e-journey/new-flow.spec.mjs": 0.9,
    });
    const drift = computeWeightDrift({ "tests/e2e-journey/morning-page.spec.mjs": 40.0 }, parsed.weights);
    assert.deepEqual(drift.added, ["tests/e2e-journey/new-flow.spec.mjs"]);
    assert.equal(drift.needsRefresh, true);
  });

  it("identifies flaky commits where the same SHA both failed and succeeded", () => {
    const rows = summarizeFlakyJobs([
      { id: 1, head_sha: "deadbeef", conclusion: "failure", jobs: [{ name: "e2e-journey (2/3)", conclusion: "failure" }] },
      { id: 2, head_sha: "deadbeef", conclusion: "success", jobs: [{ name: "e2e-journey (2/3)", conclusion: "success" }] },
    ]);
    assert.deepEqual(rows, [{ job: "e2e-journey (2/3)", failures: 1, total: 2, flakyCommits: 1 }]);
  });
});
