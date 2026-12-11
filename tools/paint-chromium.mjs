// tools/paint-chromium.mjs — find a headless Chromium for PAINT tooling.
// Shared by tools/paint-capture.mjs and tools/paint-pw.config.mjs so the
// capture collector and the hermetic suites launch the same browser when
// Playwright's pinned build is not downloaded on this machine.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Headless-shell executables in the Playwright cache, newest build first. */
export function cachedChromiumCandidates() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), "Library", "Caches", "ms-playwright");
  return (existsSync(cache) ? readdirSync(cache) : [])
    .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    .flatMap((d) => [
      join(cache, d, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
      join(cache, d, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
      join(cache, d, "chrome-headless-shell-linux64", "chrome-headless-shell"),
    ])
    .filter((p) => existsSync(p));
}

/** PAINT_CHROMIUM if set, else the newest cached headless shell, else "". */
export function paintChromiumPath() {
  return process.env.PAINT_CHROMIUM || cachedChromiumCandidates()[0] || "";
}
