// tools/paint-pw.config.mjs — run a repo Playwright suite on the newest
// installed headless Chromium (PAINT lanes; Playwright's pinned build is not
// downloadable on every machine).
//
//   PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs \
//     npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots [filters]
//
// Imports the named config unchanged, keeps its testDir resolving to that
// config's folder, and sets use.launchOptions.executablePath to PAINT_CHROMIUM
// or the newest cached headless shell (tools/paint-chromium.mjs). With no
// cached shell it leaves the pinned browser in place.
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { paintChromiumPath } from "./paint-chromium.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const named = process.env.PAINT_PW_CONFIG;
if (!named) {
  throw new Error("set PAINT_PW_CONFIG to a repo Playwright config, e.g. tests/e2e-smoke/playwright.config.mjs");
}
const configPath = isAbsolute(named) ? named : resolve(repoRoot, named);
const configDir = dirname(configPath);
const base = (await import(pathToFileURL(configPath).href)).default;

const inDir = (p, fallback) => resolve(configDir, p == null ? fallback : p);
const executablePath = paintChromiumPath();

export default {
  ...base,
  testDir: inDir(base.testDir, "."),
  outputDir: inDir(base.outputDir, "test-results"),
  ...(base.snapshotDir ? { snapshotDir: inDir(base.snapshotDir) } : {}),
  use: {
    ...base.use,
    ...(executablePath
      ? { launchOptions: { ...(base.use && base.use.launchOptions), executablePath } }
      : {}),
  },
};
