import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import { repoRoot } from "./holes-disco-harness.mjs";

/* Discovery streamline, Stage 2 (docs/DISCOVERY-STREAMLINE-PLAN.md),
   root-level checks. Worker-level checks live next to the worker code. */

const execFileAsync = promisify(execFile);

const PROFILE = {
  version: 1,
  identity: {
    targetRoles: ["Director of Performance Marketing", "Head of Growth"],
    targetSeniority: "director",
    primaryNarrative: "x".repeat(30),
  },
  strengths: [{ name: "Paid acquisition", rank: 1, keywords: ["paid social"] }],
  hardConstraints: { workMode: "remote_only", workAuth: "us_authorized", salaryFloor: null },
};

describe("2a: daily runs carry the profile for the AI scorer", () => {
  it("the scheduled request includes mergedUserProfile when a profile exists, and not otherwise", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-stage2-"));
    const run = async (withProfile) => {
      const env = {
        ...process.env,
        BROWSER_USE_DISCOVERY_WORKER_HOME: dir,
        BROWSER_USE_DISCOVERY_WORKER_CONFIG: join(dir, "worker-config.json"),
        BROWSER_USE_DISCOVERY_CONFIG_PATH: join(dir, "worker-config.json"),
        BROWSER_USE_DISCOVERY_WORKER_ENV: join(dir, ".env"),
        BROWSER_USE_DISCOVERY_ENV_FILE: join(dir, ".env"),
        JOBBORED_PROFILE_PATH: join(dir, withProfile ? "profile.json" : "missing.json"),
        BROWSER_USE_DISCOVERY_SHEET_ID: "",
        JOBBORED_SHEET_ID: "",
        SHEET_ID: "",
        COMMAND_CENTER_DISCOVERY_PROFILE_JSON: "",
      };
      const { stdout } = await execFileAsync(
        process.execPath,
        [join(repoRoot, "scripts", "run-scheduled-discovery.mjs"), "--dry-run"],
        { encoding: "utf8", env },
      );
      return JSON.parse(stdout.slice(stdout.indexOf("{")));
    };
    try {
      writeFileSync(
        join(dir, "worker-config.json"),
        JSON.stringify({ sheetId: "1pVFwPlvu3FqIhlC8YDuRpVA2v6A2fOjRX02TEiMoXRI", targetRoles: ["Marketing Manager"] }),
      );
      writeFileSync(join(dir, ".env"), "");
      writeFileSync(join(dir, "profile.json"), JSON.stringify(PROFILE));
      const withProfile = await run(true);
      assert.deepEqual(withProfile.mergedUserProfile.identity.targetRoles, PROFILE.identity.targetRoles);
      assert.equal(withProfile.discoveryProfile.intentFromProfile, true);
      assert.equal(withProfile.discoveryProfile.companyScope, "named_or_proven", "2b: daily runs scope company boards");
      const without = await run(false);
      assert.equal("mergedUserProfile" in without, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
