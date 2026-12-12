/**
 * HOLES HOST S9: hosted PDF rendering.
 *
 * The server image has no repo-root node_modules, so `import("playwright")`
 * failed there and every PDF render and fit measurement skipped. The loader
 * now falls back to the server's own playwright-core, and both launch sites
 * honor JOBBORED_CHROMIUM_PATH so the image can drive its system Chromium
 * (Alpine has no Playwright browser build).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { findInstalledHeadlessShell, headlessShellPlatform, importPlaywright, openPdfSession, renderPdfIfPossible } from "../server/materials-pdf.mjs";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..", "server");

describe("HOLES HOST S9 — playwright-core is a server dependency", () => {
  it("declares playwright-core so `npm ci --omit=dev` installs it in the image", () => {
    const pkg = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(join(serverDir, "package-lock.json"), "utf8"));
    assert.match(String(pkg.dependencies["playwright-core"] || ""), /^\^?1\.\d+\.\d+$/);
    const locked = lock.packages["node_modules/playwright-core"];
    assert.ok(locked, "server/package-lock.json must lock playwright-core");
    assert.notEqual(locked.dev, true, "playwright-core must be a production dependency");
  });
});

/** Every launch keeps Chromium's own background requests off. */
const LAUNCH_ARGS = ["--disable-background-networking"];

/** A Playwright stand-in that records every launch call. */
function fakePlaywright() {
  /** @type {unknown[]} */
  const launches = [];
  const page = {
    setContent: async () => {},
    pdf: async () => {},
    close: async () => {},
  };
  const chromium = {
    launch: async (/** @type {unknown} */ options) => {
      launches.push(options);
      return { newPage: async () => page, close: async () => {} };
    },
  };
  return { launches, importer: async () => ({ chromium }) };
}

describe("HOLES HOST S9 — Playwright loading", () => {
  it("falls back to playwright-core when the playwright package is absent", async () => {
    const asked = [];
    const core = { chromium: { launch: async () => ({}) } };
    const loaded = await importPlaywright(async (name) => {
      asked.push(name);
      if (name === "playwright") throw Object.assign(new Error("Cannot find package 'playwright'"), { code: "ERR_MODULE_NOT_FOUND" });
      return core;
    });
    assert.equal(loaded, core);
    assert.deepEqual(asked, ["playwright", "playwright-core"]);
  });

  it("prefers the full playwright package when it resolves (local dev keeps its browsers)", async () => {
    const full = { chromium: { launch: async () => ({}) } };
    const asked = [];
    const loaded = await importPlaywright(async (name) => {
      asked.push(name);
      return full;
    });
    assert.equal(loaded, full);
    assert.deepEqual(asked, ["playwright"]);
  });
});

describe("HOLES HOST S9 — JOBBORED_CHROMIUM_PATH", () => {
  /** Each launch setting the environment may carry; a test starts with none. */
  const LAUNCH_ENV = ["JOBBORED_CHROMIUM_PATH", "JOBBORED_CHROMIUM_SANDBOX", "JOBBORED_CHROMIUM_SINGLE_PROCESS"];
  /** @type {Record<string, string | undefined>} */
  const previous = {};
  let scratch = "";
  beforeEach(() => {
    for (const name of LAUNCH_ENV) {
      previous[name] = process.env[name];
      delete process.env[name];
    }
    scratch = mkdtempSync(join(tmpdir(), "holes-host-pdf-"));
  });
  afterEach(() => {
    for (const name of LAUNCH_ENV) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    rmSync(scratch, { recursive: true, force: true });
  });

  it("openPdfSession launches the configured system Chromium", async () => {
    process.env.JOBBORED_CHROMIUM_PATH = "/usr/bin/chromium";
    const fake = fakePlaywright();
    const session = await openPdfSession({ playwrightImport: fake.importer });
    assert.ok(session, "a session opens");
    await session.close();
    assert.deepEqual(fake.launches, [{ headless: true, executablePath: "/usr/bin/chromium", args: LAUNCH_ARGS }]);
  });

  it("renderPdfIfPossible launches the configured system Chromium", async () => {
    process.env.JOBBORED_CHROMIUM_PATH = "/usr/bin/chromium";
    const fake = fakePlaywright();
    const result = await renderPdfIfPossible("<p>hi</p>", join(scratch, "out.pdf"), { playwrightImport: fake.importer });
    assert.equal(result.skipped, false);
    assert.deepEqual(fake.launches, [{ headless: true, executablePath: "/usr/bin/chromium", args: LAUNCH_ARGS }]);
  });

  it("launches Playwright's own browser when no path is configured", async () => {
    delete process.env.JOBBORED_CHROMIUM_PATH;
    const fake = fakePlaywright();
    const session = await openPdfSession({ playwrightImport: fake.importer });
    assert.ok(session);
    await session.close();
    assert.deepEqual(fake.launches, [{ headless: true, args: LAUNCH_ARGS }]);
  });
});

describe("PDF browser fallback and launch failures", () => {
  const ENV = ["JOBBORED_CHROMIUM_PATH", "PLAYWRIGHT_BROWSERS_PATH"];
  /** @type {Record<string, string | undefined>} */
  const previous = {};
  let scratch = "";
  beforeEach(() => {
    for (const name of ENV) {
      previous[name] = process.env[name];
      delete process.env[name];
    }
    scratch = mkdtempSync(join(tmpdir(), "pdf-fallback-"));
    process.env.PLAYWRIGHT_BROWSERS_PATH = scratch;
  });
  afterEach(() => {
    for (const name of ENV) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    rmSync(scratch, { recursive: true, force: true });
  });

  /** @param {number} revision @param {{ complete?: boolean, platform?: string }} [options] */
  function installShell(revision, { complete = true, platform = headlessShellPlatform() } = {}) {
    const dir = join(scratch, `chromium_headless_shell-${revision}`, `chrome-headless-shell-${platform}`);
    mkdirSync(dir, { recursive: true });
    const binary = join(dir, process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell");
    writeFileSync(binary, "");
    if (complete) writeFileSync(join(scratch, `chromium_headless_shell-${revision}`, "INSTALLATION_COMPLETE"), "");
    return binary;
  }

  /** A Playwright whose pinned build is missing until an executablePath is given. */
  function missingPinnedBuild() {
    /** @type {any[]} */
    const launches = [];
    const chromium = {
      launch: async (/** @type {any} */ options) => {
        launches.push(options);
        if (!options.executablePath) {
          throw new Error("browserType.launch: Executable doesn't exist at /cache/chromium_headless_shell-1243/chrome-headless-shell\n╔══ Looks like Playwright was just installed ══╗");
        }
        return { newPage: async () => ({ setContent: async () => {}, close: async () => {} }), close: async () => {} };
      },
    };
    return { launches, importer: async () => ({ chromium }) };
  }

  it("finds the newest complete headless shell and skips partial installs", () => {
    installShell(1200);
    const newest = installShell(1255);
    installShell(1300, { complete: false });
    installShell(1400, { platform: headlessShellPlatform() === "linux64" ? "mac-arm64" : "linux64" });
    assert.equal(findInstalledHeadlessShell(scratch), newest, "another OS or CPU's newer build is never picked");
    assert.equal(findInstalledHeadlessShell(join(scratch, "missing")), "");
  });

  it("falls back to an installed headless shell when Playwright's pinned build is missing", async () => {
    const installed = installShell(1255);
    const fake = missingPinnedBuild();
    const session = await openPdfSession({ playwrightImport: fake.importer });
    assert.ok(session, "the installed build opens a session");
    await session.close();
    assert.equal(fake.launches.length, 2);
    assert.equal(fake.launches[1].executablePath, installed);
  });

  it("does not override a configured JOBBORED_CHROMIUM_PATH", async () => {
    installShell(1255);
    process.env.JOBBORED_CHROMIUM_PATH = "/missing/chromium";
    /** @type {any[]} */
    const launches = [];
    const chromium = {
      launch: async (/** @type {any} */ options) => {
        launches.push(options);
        throw new Error("browserType.launch: Executable doesn't exist at /missing/chromium");
      },
    };
    /** @type {string[]} */
    const failures = [];
    const session = await openPdfSession({ playwrightImport: async () => ({ chromium }), onFailure: (detail) => failures.push(detail) });
    assert.equal(session, null);
    assert.deepEqual(failures, ["the PDF browser did not launch: browserType.launch: Executable doesn't exist at /missing/chromium"]);
    assert.equal(launches.length, 1, "a configured browser is never swapped for a cached one");
    assert.equal(launches[0].executablePath, "/missing/chromium");
  });

  it("has no shared cache to fall back to when Playwright keeps browsers in its package", () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "0";
    installShell(1255);
    assert.equal(findInstalledHeadlessShell(), "");
  });

  it("closes a browser that comes up after the launch timeout", async () => {
    let closed = 0;
    const chromium = {
      launch: () => new Promise((done) => setTimeout(() => done({ newPage: async () => ({}), close: async () => { closed += 1; } }), 40)),
    };
    assert.equal(await openPdfSession({ playwrightImport: async () => ({ chromium }), timeoutMs: 5 }), null);
    await new Promise((done) => setTimeout(done, 80));
    assert.equal(closed, 1);
  });

  it("reports why no session opened instead of failing silently", async () => {
    const fake = missingPinnedBuild();
    /** @type {string[]} */
    const failures = [];
    assert.equal(await openPdfSession({ playwrightImport: fake.importer, onFailure: (detail) => failures.push(detail) }), null);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /^the PDF browser did not launch: browserType\.launch: Executable doesn't exist/);
    assert.doesNotMatch(failures[0], /\n/);

    failures.length = 0;
    assert.equal(await openPdfSession({ playwrightImport: async () => { throw new Error("Cannot find package 'playwright-core'"); }, onFailure: (detail) => failures.push(detail) }), null);
    assert.deepEqual(failures, ["Playwright is not installed: Cannot find package 'playwright-core'"]);
  });
});
