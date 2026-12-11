/**
 * Discovery setup "Fix setup" one-click repairs (fix/discovery-setup-one-click):
 *   A. Fix setup runs in desktop mode and attaches to the app's worker.
 *   B. A failed bootstrap surfaces its real, redacted reason.
 *   C. Terminal commands always carry the folder (and desktop state path).
 *   D. --tunnel auto falls back from a broken Cloudflare quick tunnel to ngrok.
 *   E. The relay deploy picks among multiple Cloudflare accounts.
 * No network, tunnels, wrangler or real workers: every effect is injected.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  buildLocalRuntimeInfo,
  createDevServer,
  redactSecretsInText,
  summarizeBootstrapFailure,
} from "../dev-server.mjs";
import {
  ensureVerifiedQuickTunnel,
  waitForDesktopSupervisedWorker,
} from "../scripts/bootstrap-local-discovery.mjs";
import {
  buildAccountIdRerunCommands,
  formatAccountChoices,
  parseAccountChoice,
} from "../scripts/deploy-cloudflare-relay.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

class FailCalled extends Error {}
const failThrows = (message) => {
  throw new FailCalled(message);
};
const healthyWorker = {
  ok: true,
  reachable: true,
  statusCode: 200,
  serviceName: "browser-use-discovery-worker",
  workerStatus: "ok",
  mode: "local",
  platform: "darwin",
};
const downWorker = { ok: false, reachable: false, statusCode: 0, error: "ECONNREFUSED" };

function request(server, { method = "GET", url, origin = "http://127.0.0.1:18080" }) {
  return new Promise((resolve) => {
    const req = {
      method,
      url,
      headers: { host: "127.0.0.1:18080", ...(origin ? { origin } : {}) },
      socket: { remoteAddress: "127.0.0.1", localPort: 18080, encrypted: false },
    };
    const res = {
      status: 0,
      headersSent: false,
      writeHead(status) { this.status = status; this.headersSent = true; },
      setHeader() {},
      end(body) {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { parsed = body; }
        resolve({ status: this.status, body: parsed });
      },
    };
    server.emit("request", req, res);
  });
}

describe("A. desktop mode attaches to the supervised worker", () => {
  it("waits for the app's worker and never reports a start", async () => {
    let probes = 0;
    const result = await waitForDesktopSupervisedWorker("http://127.0.0.1:8644/health", {
      probe: async () => (++probes < 3 ? downWorker : healthyWorker),
      sleepImpl: async () => {},
      failImpl: failThrows,
      secretRestart: true,
    });
    assert.equal(probes, 3);
    assert.equal(result.ok, true);
    assert.equal(result.startedGateway, false);
    assert.equal(result.secretRestart, true);
  });

  it("fails with a plain next step when the app's worker stays down", async () => {
    await assert.rejects(
      waitForDesktopSupervisedWorker("http://127.0.0.1:8644/health", {
        attempts: 3,
        probe: async () => downWorker,
        sleepImpl: async () => {},
        failImpl: failThrows,
      }),
      /Quit and reopen JobBored/,
    );
  });

  it("the bootstrap never starts a detached worker in desktop mode", () => {
    const src = readFileSync(join(root, "scripts", "bootstrap-local-discovery.mjs"), "utf8");
    const start = src.indexOf("async function ensureBrowserUseWorkerHealth(");
    const body = src.slice(start, src.indexOf("\nasync function ", start + 10));
    const desktopReturn = body.indexOf("if (desktopManaged) {\n    // The supervisor may be mid-respawn");
    assert.ok(desktopReturn > 0, "desktop branch must exist");
    assert.ok(desktopReturn < body.indexOf("startDetached("), "desktop branch must return before startDetached");
  });

  it("fix setup refuses only when the build lacks the bootstrap script", () => {
    const src = readFileSync(join(root, "dev-server.mjs"), "utf8");
    const start = src.indexOf("async function handleFixSetup(");
    const body = src.slice(start, src.indexOf("\nasync function ", start + 10));
    assert.doesNotMatch(body, /desktop_managed/);
    assert.match(body, /bootstrap_unavailable/);
  });
});

describe("B. a failed bootstrap shows its real reason", () => {
  it("takes the last prefixed stderr line(s), stripped of the prefix", () => {
    const reason = summarizeBootstrapFailure({
      stdout: "discovery:bootstrap-local: starting ngrok on port 8644...\n",
      stderr: "some warning\ndiscovery:bootstrap-local: ngrok is installed but not authenticated yet. Get your token and rerun:\n  npm run discovery:bootstrap-local -- --ngrok-authtoken \"abc\"\n",
    });
    assert.match(reason, /^ngrok is installed but not authenticated yet/);
    assert.doesNotMatch(reason, /discovery:bootstrap-local:/);
    assert.match(reason, /--ngrok-authtoken \[redacted\]/);
  });

  it("prefers a structured error in the JSON stdout", () => {
    const reason = summarizeBootstrapFailure({
      stdout: '{"ok":false,"error":{"message":"port 8644 is busy"}}',
      stderr: "discovery:bootstrap-local: something else",
    });
    assert.equal(reason, "port 8644 is busy");
  });

  it("falls back to the last stderr lines and returns empty for nothing", () => {
    assert.equal(summarizeBootstrapFailure({ stderr: "a\nb\nc\nd\n" }), "b c d");
    assert.equal(summarizeBootstrapFailure({}), "");
  });

  it("redacts secrets but keeps paths and URLs readable", () => {
    const text = redactSecretsInText(
      "secret=abc123 token: zzz Bearer qqq 2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 at /Users/me/.jobbored/browser-use-discovery/logs/discovery-tunnel.log https://quiet-fox-12.trycloudflare.com",
    );
    assert.doesNotMatch(text, /abc123|zzz|qqq|2aBcDeFgHiJk/);
    assert.match(text, /\/Users\/me\/\.jobbored\/browser-use-discovery\/logs\/discovery-tunnel\.log/);
    assert.match(text, /quiet-fox-12\.trycloudflare\.com/);
  });

  it("the wizard result card uses the reason instead of the generic ngrok hint", async () => {
    const source = readFileSync(join(root, "discovery-wizard-local.js"), "utf8");
    const window = {
      location: { hostname: "localhost" },
      JobBoredDiscoveryWizard: {},
      JobBoredDiscoveryHelpers: {},
      setTimeout,
      clearTimeout,
    };
    const fetch = async (url) => {
      const path = String(url);
      if (path === "discovery-local-bootstrap.json") {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      if (path === "/__proxy/fix-setup") {
        return {
          ok: false,
          status: 500,
          json: async () => ({
            ok: false,
            phase: "bootstrap_failed",
            failureReason: "cloudflared did not expose a quick tunnel for port 8644.",
          }),
        };
      }
      throw new Error(`unexpected fetch: ${path}`);
    };
    vm.runInNewContext(
      source,
      { window, fetch, URL, AbortController, console: { warn() {}, error() {}, log() {} } },
      { filename: "discovery-wizard-local.js" },
    );
    const api = window.JobBoredDiscoveryWizard.local;
    const result = await api.runLocalWizardAction("local_bootstrap_refresh", {
      snapshot: {},
      wizardState: {},
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /Setup stopped: cloudflared did not expose a quick tunnel/);
    assert.match(result.remediation, /cloudflared did not expose a quick tunnel/);
    assert.doesNotMatch(result.remediation, /Check ngrok auth, port conflicts/);
    assert.equal(api.describeLocalSetupFailure({ ok: true }), "");
    assert.equal(api.describeLocalSetupFailure({ ok: false, phase: "bootstrap_failed" }), "");
  });
});

describe("C. Terminal commands always carry the folder", () => {
  it("runtime info names the repo root and where the server reads state", () => {
    const desktop = buildLocalRuntimeInfo(
      { JOBBORED_DESKTOP: "1", JOBBORED_HOME: "/Users/me/.jobbored" },
      "/Users/me/Job-Bored/",
    );
    assert.deepEqual(desktop, {
      repoRoot: "/Users/me/Job-Bored",
      desktopRuntime: true,
      bootstrapStatePath: "/Users/me/.jobbored/discovery-local-bootstrap.json",
    });
    const source = buildLocalRuntimeInfo({}, "/Users/me/Job-Bored/");
    assert.equal(source.desktopRuntime, false);
    assert.equal(source.bootstrapStatePath, "/Users/me/Job-Bored/discovery-local-bootstrap.json");
  });

  it("GET /__proxy/local-runtime answers loopback only", async () => {
    const server = createDevServer({ port: 18080, logger: { log() {}, error() {} } });
    const ok = await request(server, { url: "/__proxy/local-runtime" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.repoRoot, root);
    assert.equal(typeof ok.body.desktopRuntime, "boolean");
    const foreign = await request(server, { url: "/__proxy/local-runtime", origin: "https://evil.example" });
    assert.notEqual(foreign.status, 200);
  });

  function loadUi() {
    const window = { location: { hostname: "jobbored.example.com" } };
    const ctx = {
      window,
      document: {
        createElement: () => ({ appendChild() {}, setAttribute() {}, style: {} }),
        body: { appendChild() {}, removeChild() {} },
      },
      console,
      setTimeout,
      clearTimeout,
      URL,
    };
    vm.createContext(ctx);
    vm.runInContext(readFileSync(join(root, "discovery-wizard-ui.js"), "utf8"), ctx, {
      filename: "discovery-wizard-ui.js",
    });
    return window.JobBoredDiscoveryWizard.ui._internal;
  }

  it("source mode: cd into the repo, then the npm script", () => {
    const ui = loadUi();
    assert.equal(
      ui.buildDiscoveryTerminalCommand("npm run discovery:bootstrap-local", {
        repoRoot: "/Users/me/Job Bored",
        desktopRuntime: false,
      }),
      'cd "/Users/me/Job Bored" && npm run discovery:bootstrap-local',
    );
  });

  it("desktop mode: runs the script with JOBBORED_DESKTOP=1 and the served state path", () => {
    const ui = loadUi();
    const hints = {
      repoRoot: "/Applications/JobBored.app/Contents/Resources/app-bundle",
      desktopRuntime: true,
      bootstrapStatePath: "/Users/me/.jobbored/discovery-local-bootstrap.json",
    };
    assert.equal(
      ui.buildDiscoveryTerminalCommand("npm run discovery:bootstrap-local", hints),
      'cd "/Applications/JobBored.app/Contents/Resources/app-bundle" && JOBBORED_DESKTOP=1 node scripts/bootstrap-local-discovery.mjs --state-file "/Users/me/.jobbored/discovery-local-bootstrap.json"',
    );
    assert.equal(
      ui.adaptDiscoveryCommandForRuntime(
        "npm run cloudflare-relay:deploy -- --target-url 'https://x.ngrok.app/webhook' --worker-name 'w'",
        hints,
      ),
      "JOBBORED_DESKTOP=1 node scripts/deploy-cloudflare-relay.mjs --target-url 'https://x.ngrok.app/webhook' --worker-name 'w'",
    );
    // Commands it does not know stay as they are.
    assert.equal(ui.adaptDiscoveryCommandForRuntime("ngrok http 8644", hints), "ngrok http 8644");
  });

  it("the relay deploy step uses the run-in-terminal block, not 'opened in the Job-Bored repo'", () => {
    const src = readFileSync(join(root, "discovery-wizard-ui.js"), "utf8");
    assert.doesNotMatch(src, /paste it into a terminal opened in the Job-Bored repo, press Enter, then paste the Worker URL/);
    assert.match(src, /command: model\.deployCommand,\s+fileName: "jobbored-relay-deploy\.command"/);
  });
});

describe("D. --tunnel auto falls back to ngrok", () => {
  const quickOk = async () => ({ publicUrl: "https://fresh-fox.trycloudflare.com", startedTunnel: true });
  const quick429 = async (_port, { failImpl }) =>
    failImpl("cloudflared did not expose a quick tunnel for port 8644 (status 429).");

  it("falls back when the quick tunnel will not provision and ngrok is ready", async () => {
    const lines = [];
    let cleaned = 0;
    const result = await ensureVerifiedQuickTunnel(8644, {
      strict: false,
      ensureQuick: quick429,
      ngrokReady: () => true,
      cleanup: async () => { cleaned += 1; },
      log: (line) => lines.push(line),
      failImpl: failThrows,
    });
    assert.equal(result.fallbackToNgrok, true);
    assert.equal(cleaned, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /using ngrok instead/);
  });

  it("explicit --tunnel cloudflare-quick keeps the hard failure", async () => {
    await assert.rejects(
      ensureVerifiedQuickTunnel(8644, {
        strict: true,
        ensureQuick: quick429,
        ngrokReady: () => true,
        log: () => {},
        failImpl: failThrows,
      }),
      /did not expose a quick tunnel/,
    );
  });

  it("waits, bounded, for a fresh URL's public /health before using it", async () => {
    let checks = 0;
    const sleeps = [];
    const result = await ensureVerifiedQuickTunnel(8644, {
      strict: false,
      ensureQuick: quickOk,
      verifyIdentity: async () => (++checks < 3 ? { ...downWorker } : { ...healthyWorker, healthUrl: "x" }),
      ngrokReady: () => true,
      sleepImpl: async (ms) => { sleeps.push(ms); },
      healthIntervalMs: 5,
      log: () => {},
      failImpl: failThrows,
    });
    assert.equal(result.publicUrl, "https://fresh-fox.trycloudflare.com");
    assert.equal(result.publicHealth.ok, true);
    assert.deepEqual(sleeps, [5, 5]);
  });

  it("falls back when /health never comes up, or fails when ngrok is not ready", async () => {
    const base = {
      strict: false,
      ensureQuick: quickOk,
      verifyIdentity: async () => ({ ...downWorker }),
      sleepImpl: async () => {},
      healthAttempts: 3,
      cleanup: async () => {},
      log: () => {},
      failImpl: failThrows,
    };
    const fallback = await ensureVerifiedQuickTunnel(8644, { ...base, ngrokReady: () => true });
    assert.equal(fallback.fallbackToNgrok, true);
    assert.match(fallback.reason, /did not expose the expected browser-use discovery worker/);
    await assert.rejects(
      ensureVerifiedQuickTunnel(8644, { ...base, ngrokReady: () => false }),
      /did not expose the expected browser-use discovery worker/,
    );
  });
});

describe("E. relay deploy with several Cloudflare accounts", () => {
  const accounts = [
    { name: "Personal", id: "aaa111" },
    { name: "Elio Work", id: "bbb222" },
  ];

  it("numbers the accounts", () => {
    assert.deepEqual(formatAccountChoices(accounts), [
      "  1. Personal (aaa111)",
      "  2. Elio Work (bbb222)",
    ]);
  });

  it("picks by number or exact id, never by default", () => {
    assert.equal(parseAccountChoice("2", accounts), "bbb222");
    assert.equal(parseAccountChoice("aaa111", accounts), "aaa111");
    assert.equal(parseAccountChoice("", accounts), "");
    assert.equal(parseAccountChoice("3", accounts), "");
    assert.equal(parseAccountChoice("Personal", accounts), "");
  });

  it("prints one exact rerun command per account without echoing secrets", () => {
    const lines = buildAccountIdRerunCommands(accounts, [
      "--target-url",
      "https://x.ngrok.app/webhook",
      "--worker-name",
      "jobbored relay",
      "--account-id",
      "old",
      "--discovery-secret",
      "s3cr3t-value",
    ]);
    assert.equal(
      lines[0],
      "  Personal: npm run cloudflare-relay:deploy -- --target-url https://x.ngrok.app/webhook --worker-name 'jobbored relay' --discovery-secret '<same secret as before>' --account-id aaa111",
    );
    assert.match(lines[1], /--account-id bbb222$/);
    assert.doesNotMatch(lines.join("\n"), /s3cr3t-value|old/);
  });
});
