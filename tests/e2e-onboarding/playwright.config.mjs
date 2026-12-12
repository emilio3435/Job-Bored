import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.mjs/,
  outputDir: resolve(
    import.meta.dirname,
    "../../.lane-evidence/onboarding-e2e/test-results",
  ),
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: Number(process.env.PW_WORKERS) || (process.env.GITHUB_ACTIONS ? 2 : 4),
  reporter: [["list"]],
  use: {
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
});
