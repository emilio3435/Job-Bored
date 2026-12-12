import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// The release check's journey. Run it through the driver, which starts the
// stack and sets JOBBORED_RELEASE_CHECK_*:
//   npm run release-check            (the checkout under Node)
//   npm run release-check:canary     (proves the check can fail)
// Same shape as tests/e2e-smoke: headless, one worker, one retry on CI only.
const out = process.env.JOBBORED_RELEASE_CHECK_OUT || join(import.meta.dirname, "..", "..", "desktop", "dist", "release-check");
// The transport-level half of the browser fence (Sol W4-B5): Chromium's only
// way out is the driver's allowlisting proxy, which forwards to the check
// ports and refuses (and records) the rest, redirect destinations included.
// <-loopback> sends loopback through that proxy too.
const browserProxy = process.env.JOBBORED_RELEASE_CHECK_BROWSER_PROXY || "";

export default defineConfig({
  testDir: ".",
  testMatch: /release-check\.spec\.mjs$/,
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  outputDir: join(out, "test-results"),
  reporter: [["list"], ["json", { outputFile: join(out, "playwright-report.json") }]],
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    // A service worker's requests skip the route fence (Sol W4-B5).
    serviceWorkers: "block",
    launchOptions: {
      args: browserProxy ? [`--proxy-server=${browserProxy}`, "--proxy-bypass-list=<-loopback>"] : [],
    },
  },
});
