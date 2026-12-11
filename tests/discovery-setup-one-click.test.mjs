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
  classifyBootstrapFailure,
  classifyRelayDeployFailure,
  confirmedRelayTarget,
  createDevServer,
  resolveNodeRuntime,
} from "../dev-server.mjs";
import {
  ensureVerifiedQuickTunnel,
  probeHealth,
  waitForDesktopSupervisedWorker,
} from "../scripts/bootstrap-local-discovery.mjs";
import {
  buildAccountIdRerunCommands,
  formatAccountChoices,
  isPlaceholderSecret,
  parseAccountChoice,
  relayCredentialPath as deployRelayCredentialPath,
} from "../scripts/deploy-cloudflare-relay.mjs";
import { relayCredentialPath } from "../scripts/lib/paths.mjs";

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
      authProbe: async () => ({ ok: true, status: 200 }),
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
    const desktopReturn = body.indexOf("return waitForDesktopSupervisedWorker(healthUrl, { authProbe, secretRestart });");
    assert.ok(desktopReturn > 0, "desktop branch must exist");
    assert.ok(desktopReturn < body.indexOf("startDetached("), "desktop branch must return before startDetached");
  });

  it("B5: a healthy desktop worker that rejects the secret never counts as ready", async () => {
    let auths = 0;
    let clock = 0;
    await assert.rejects(
      waitForDesktopSupervisedWorker("http://127.0.0.1:8644/health", {
        probe: async () => healthyWorker,
        authProbe: async () => {
          auths += 1;
          return { ok: false, reason: "wrong_secret" };
        },
        sleepImpl: async (ms) => {
          clock += ms;
        },
        now: () => clock,
        deadlineMs: 5000,
        intervalMs: 1000,
        failImpl: failThrows,
      }),
      /does not accept this setup's webhook secret/,
    );
    assert.ok(auths >= 5 && auths <= 6, `bounded by the deadline (${auths} probes)`);
  });

  it("B5: a respawned worker that accepts the secret is ready", async () => {
    let auths = 0;
    const result = await waitForDesktopSupervisedWorker("http://127.0.0.1:8644/health", {
      probe: async () => healthyWorker,
      authProbe: async () => (++auths < 2 ? { ok: false, reason: "wrong_secret" } : { ok: true }),
      sleepImpl: async () => {},
      failImpl: failThrows,
    });
    assert.equal(result.ok, true);
    assert.equal(auths, 2);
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
  // B1: credential-bearing subprocess output never reaches the response.
  const SECRET_BITS = [
    "2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
    "tok=s3cr3t",
    "/Users/me/private",
    "ngrok http 8644 --authtoken",
  ];
  const leaks = (value) => SECRET_BITS.some((bit) => JSON.stringify(value).includes(bit));

  it("maps known failures to a stable code and a fixed message", () => {
    const cases = [
      ['discovery:bootstrap-local: ngrok is installed but not authenticated yet. Get your token and rerun:\n  npm run discovery:bootstrap-local -- --ngrok-authtoken "2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"', "ngrok_not_authed"],
      ["discovery:bootstrap-local: cloudflared did not expose a quick tunnel for port 8644. Cloudflare is rate-limiting new quick tunnels (status 429). Check /Users/me/private/discovery-tunnel.log", "quick_tunnel_429"],
      ["discovery:bootstrap-local: The Cloudflare quick tunnel https://x.trycloudflare.com/?tok=s3cr3t did not expose the expected browser-use discovery worker at /health", "quick_tunnel_unreachable"],
      ["discovery:bootstrap-local: Port 8644 is already in use by a non-JobBored process: pid 42 (ngrok http 8644 --authtoken 2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789). Stop it", "port_in_use"],
      ["discovery:bootstrap-local: The JobBored app's discovery worker is not answering. Quit and reopen JobBored", "desktop_worker_down"],
      ["discovery:bootstrap-local: The JobBored app's discovery worker is running but does not accept this setup's webhook secret", "desktop_worker_auth"],
      ["discovery:bootstrap-local: Local discovery health is down at http://127.0.0.1:8644/health.", "worker_unhealthy"],
      ["Error: something nobody planned for tok=s3cr3t at /Users/me/private", "unknown"],
    ];
    for (const [stderr, code] of cases) {
      const result = classifyBootstrapFailure({ stderr, stdout: "" });
      assert.equal(result.code, code, stderr);
      assert.ok(result.message.length > 10);
      assert.equal(leaks(result), false, `leaked subprocess text for ${code}`);
    }
  });

  it("the HTTP failure body carries only the code and the fixed message", async () => {
    const server = createDevServer({
      port: 18080,
      logger: { log() {}, error() {} },
      fixSetupDeps: {
        bootstrapRunner: async () => ({
          ok: false,
          code: 1,
          stdout: "starting ngrok http 8644 --authtoken 2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
          stderr: "discovery:bootstrap-local: Port 8644 is already in use by a non-JobBored process: pid 42 (ngrok http 8644 --authtoken 2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789) cwd /Users/me/private?tok=s3cr3t",
        }),
      },
    });
    const res = await request(server, { method: "POST", url: "/__proxy/fix-setup" });
    assert.equal(res.status, 500);
    assert.equal(res.body.errorCode, "port_in_use");
    assert.equal(leaks({ ...res.body, repoRoot: "", bootstrapStatePath: "" }), false);
  });

  it("relay deploy failures map to codes too", () => {
    assert.equal(
      classifyRelayDeployFailure({ stderr: "cloudflare-relay: multiple Cloudflare accounts detected. Accounts:\n  1. A (abc)" }).code,
      "relay_account_selection",
    );
    const unknown = classifyRelayDeployFailure({ stderr: "wrangler exploded with token=2aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789" });
    assert.equal(unknown.code, "relay_deploy_failed");
    assert.equal(leaks(unknown), false);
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
            errorCode: "quick_tunnel_unavailable",
            message: "A Cloudflare quick tunnel could not start. Click Fix setup again, or set up ngrok.",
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
    assert.match(result.detail, /A Cloudflare quick tunnel could not start/);
    assert.match(result.remediation, /A Cloudflare quick tunnel could not start/);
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
    assert.equal(desktop.repoRoot, "/Users/me/Job-Bored");
    assert.equal(desktop.desktopRuntime, true);
    assert.equal(desktop.bootstrapStatePath, "/Users/me/.jobbored/discovery-local-bootstrap.json");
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

  it("B2: the rerun hint lists ids only, never the target URL, secret or npm run", () => {
    const lines = buildAccountIdRerunCommands(accounts);
    const text = lines.join("\n");
    assert.match(text, /same command again with --account-id/);
    assert.match(text, /Personal: --account-id aaa111/);
    assert.match(text, /Elio Work: --account-id bbb222/);
    assert.doesNotMatch(text, /npm run|--target-url|--discovery-secret|https?:/);
  });

  it("B2: an obvious placeholder secret is rejected", () => {
    assert.equal(isPlaceholderSecret("<same secret as before>"), true);
    assert.equal(isPlaceholderSecret("YOUR_DISCOVERY_SECRET"), true);
    assert.equal(isPlaceholderSecret("<secret>"), true);
    assert.equal(isPlaceholderSecret("0f4c9a1b2c3d4e5f60718293a4b5c6d7"), false);
    assert.equal(isPlaceholderSecret(""), false);
    const src = readFileSync(join(root, "scripts", "deploy-cloudflare-relay.mjs"), "utf8");
    const main = src.slice(src.indexOf("async function main()"));
    assert.ok(main.indexOf("isPlaceholderSecret(args.discoverySecret)") > 0);
  });
});

// ---------------------------------------------------------------------------
// Sol round 1 blockers (B3, B4, B6, B8, B9, B10, B11). B5 is above (A) and in
// desktop/test/supervisor.test.mjs; B7 is in
// tests/discovery-bootstrap-cloudflared-reuse.test.mjs.
// ---------------------------------------------------------------------------

function loadUiModule({ hostname = "jobbored.example.com", hostStub = null } = {}) {
  const window = { location: { hostname, origin: `http://${hostname}` } };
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
  const ui = window.JobBoredDiscoveryWizard.ui;
  if (hostStub) ui.host = hostStub;
  return { window, ui, internal: ui._internal };
}

describe("B3. the .command file uses the clipboard command's quoting", () => {
  it("escapes $ ` \\ and \" in the folder path exactly like the copied line", () => {
    const { internal } = loadUiModule();
    const nasty = '/Users/me/My "Job" $HOME `whoami` back\\slash';
    const body = internal.buildDiscoveryRunCommandFileBody(nasty, "npm run discovery:bootstrap-local");
    const cdLine = body.split("\n").find((line) => line.startsWith("cd "));
    assert.equal(cdLine, 'cd "/Users/me/My \\"Job\\" \\$HOME \\`whoami\\` back\\\\slash"');
    const copied = internal.buildRunInRepoCommand(nasty, "npm run discovery:bootstrap-local");
    assert.ok(copied.startsWith(`${cdLine} && `), "download and clipboard share one renderer");
  });
});

describe("B4. tailnet callers never learn local paths", () => {
  const DNS = "mac.tailnet.ts.net";
  const OWNER = "owner@example.com";
  const tailnetServer = () =>
    createDevServer({
      port: 8080,
      logger: { log() {}, error() {} },
      tailnetStatusResolver: () => ({ ok: true, dnsName: DNS, ownerLogin: OWNER }),
    });
  const tailnetRequest = (server, url) =>
    new Promise((resolve) => {
      const req = {
        method: "GET",
        url,
        headers: { host: DNS, origin: `https://${DNS}`, "tailscale-user-login": OWNER },
        socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 8080, encrypted: false },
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

  it("GET /__proxy/local-runtime from the tailnet owner omits repoRoot and state path", async () => {
    const res = await tailnetRequest(tailnetServer(), "/__proxy/local-runtime");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.ok, true);
    assert.equal(res.body.repoRoot, undefined);
    assert.equal(res.body.bootstrapStatePath, undefined);
    assert.equal(res.body.nodeRuntime.execPath, "");
    assert.equal(typeof res.body.desktopRuntime, "boolean");
  });

  it("direct loopback still gets the paths", async () => {
    const server = createDevServer({ port: 18080, logger: { log() {}, error() {} } });
    const res = await request(server, { url: "/__proxy/local-runtime" });
    assert.equal(res.body.repoRoot, root);
    assert.ok(res.body.bootstrapStatePath);
  });
});

describe("B6. probes cannot stall", () => {
  it("a /health that sends headers then never sends the body times out", async () => {
    const started = Date.now();
    const result = await probeHealth("https://stalled.example/health", {
      timeoutMs: 30,
      fetchImpl: async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
    });
    assert.equal(result.reachable, false);
    assert.match(result.error, /timed out/);
    assert.ok(Date.now() - started < 1000);
  });

  it("a fetch that never answers times out too", async () => {
    const result = await probeHealth("https://hung.example/health", {
      timeoutMs: 30,
      fetchImpl: () => new Promise(() => {}),
    });
    assert.equal(result.reachable, false);
  });

  it("the quick-tunnel health wait stops at its overall deadline", async () => {
    let clock = 0;
    let checks = 0;
    await assert.rejects(
      ensureVerifiedQuickTunnel(8644, {
        strict: true,
        ensureQuick: async () => ({ publicUrl: "https://slow.trycloudflare.com", startedTunnel: true }),
        verifyIdentity: async () => {
          checks += 1;
          return { ok: false, reachable: false, error: "timed out" };
        },
        healthAttempts: 100,
        healthIntervalMs: 5000,
        healthDeadlineMs: 20_000,
        now: () => clock,
        sleepImpl: async (ms) => {
          clock += ms;
        },
        log: () => {},
        failImpl: failThrows,
      }),
      /did not expose the expected/,
    );
    assert.ok(checks <= 5, `deadline bounds the probes (${checks})`);
  });
});

describe("B8. a failed relay update is retried, not forgotten", () => {
  const TUNNEL = "https://new-fox.ngrok.app/";
  const TARGET = "https://new-fox.ngrok.app/webhook";
  const bootstrapOk = async () => ({
    ok: true,
    code: 0,
    stdout: JSON.stringify({
      tunnelPublicUrl: TUNNEL,
      publicTargetUrl: TARGET,
      workerName: "jobbored-discovery-relay-x",
      corsOrigin: "http://localhost:8080",
    }),
    stderr: "",
  });

  it("confirmedRelayTarget prefers the credential written by a live deploy", () => {
    assert.equal(confirmedRelayTarget({ targetUrl: "https://a/webhook" }, { relay: { targetUrl: "https://b/webhook" } }), "https://a/webhook");
    assert.equal(confirmedRelayTarget(null, { relay: { targetUrl: "https://b/webhook" } }), "https://b/webhook");
    assert.equal(confirmedRelayTarget(null, null), "");
  });

  it("failed deploy, then a retry with the same tunnel: still redeploys", async () => {
    let deploys = 0;
    let deployOk = false;
    let credential = { targetUrl: "https://old-cat.ngrok.app/webhook", relayToken: "x".repeat(40) };
    const server = createDevServer({
      port: 18080,
      logger: { log() {}, error() {} },
      fixSetupDeps: {
        bootstrapRunner: bootstrapOk,
        // The bootstrap file already holds the new tunnel after the first run.
        readPreviousBootstrap: () => ({ tunnelPublicUrl: TUNNEL }),
        readRelayCredential: () => credential,
        relayDeployRunner: async () => {
          deploys += 1;
          if (!deployOk) {
            return { ok: false, code: 1, stdout: "", stderr: "cloudflare-relay: multiple Cloudflare accounts detected. Accounts:\n  1. A (abc)" };
          }
          credential = { ...credential, targetUrl: TARGET };
          return { ok: true, code: 0, stdout: JSON.stringify({ ok: true, workerUrl: "https://r.workers.dev/" }), stderr: "" };
        },
      },
    });
    const first = await request(server, { method: "POST", url: "/__proxy/fix-setup" });
    assert.equal(first.status, 500);
    assert.equal(first.body.relayUpdateNeeded, true);
    assert.equal(first.body.errorCode, "relay_account_selection");
    assert.doesNotMatch(JSON.stringify(first.body), /\(abc\)/);

    const retry = await request(server, { method: "POST", url: "/__proxy/fix-setup" });
    assert.equal(deploys, 2, "the retry deploys again instead of reporting no update needed");
    assert.equal(retry.body.relayUpdateNeeded, true);

    deployOk = true;
    const fixed = await request(server, { method: "POST", url: "/__proxy/fix-setup" });
    assert.equal(fixed.body.ok, true);
    assert.equal(fixed.body.relayRedeployed, true);

    const after = await request(server, { method: "POST", url: "/__proxy/fix-setup" });
    assert.equal(deploys, 3, "a confirmed target needs no further deploy");
    assert.equal(after.body.ok, true);
  });

  it("the wizard keeps the config and says the relay still needs an update", async () => {
    const source = readFileSync(join(root, "discovery-wizard-local.js"), "utf8");
    const window = { location: { hostname: "localhost" }, JobBoredDiscoveryWizard: {}, JobBoredDiscoveryHelpers: {}, setTimeout, clearTimeout };
    let reads = 0;
    const fetch = async (url) => {
      const path = String(url);
      if (path === "discovery-local-bootstrap.json") {
        reads += 1;
        return reads === 1
          ? { ok: false, status: 404, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => ({ localWebhookUrl: "http://127.0.0.1:8644/webhook", localHealthUrl: "http://127.0.0.1:8644/health", tunnelPublicUrl: TUNNEL, publicTargetUrl: TARGET }) };
      }
      if (path === "/__proxy/fix-setup") {
        return {
          ok: false,
          status: 500,
          json: async () => ({
            ok: false,
            relayUpdateNeeded: true,
            errorCode: "relay_account_selection",
            message: "Your Cloudflare login can see more than one account, so the relay was not updated.",
            bootstrap: { tunnelPublicUrl: TUNNEL },
          }),
        };
      }
      throw new Error(`unexpected fetch: ${path}`);
    };
    vm.runInNewContext(source, { window, fetch, URL, AbortController, console: { warn() {}, error() {}, log() {} } }, { filename: "discovery-wizard-local.js" });
    const result = await window.JobBoredDiscoveryWizard.local.runLocalWizardAction("local_bootstrap_refresh", { snapshot: {}, wizardState: {} });
    assert.equal(result.ok, true);
    assert.match(result.message, /relay still needs an update/);
    assert.match(result.detail, /more than one account/);
    assert.equal(result.diagnostics.relayUpdateNeeded, true);
  });
});

describe("B9. the primary Fix setup action shows the safe message", () => {
  async function runFixSetup(serverBody) {
    const runtime = { snapshot: {}, state: {}, drafts: {} };
    const hostStub = {
      getDiscoveryWizardRuntime: () => runtime,
      updateDiscoveryWizardRuntime: (patch) => Object.assign(runtime, patch),
      getDiscoveryWizardShellApi: () => null,
      refreshDiscoveryReadinessSnapshot: async () => ({}),
      openCommandCenterSettingsModal: async () => null,
      getDiscoveryWizardProbesApi: () => ({ requestFixSetup: async () => serverBody }),
    };
    const { ui } = loadUiModule({ hostname: "localhost", hostStub });
    await ui.handleAction("wizard_fix_setup");
    return runtime.lastWizardMessage;
  }

  it("renders the server's templated message, not the phase label", async () => {
    const message = await runFixSetup({
      ok: false,
      phase: "bootstrap_failed",
      errorCode: "quick_tunnel_429",
      message: "Cloudflare is limiting new quick tunnels right now (status 429). Set up ngrok, or wait a few minutes and click Fix setup again.",
      phases: [{ phase: "bootstrap_failed", message: "Bootstrap script failed." }],
    });
    assert.match(message, /limiting new quick tunnels/);
    assert.doesNotMatch(message, /Bootstrap script failed/);
  });

  it("an older server body without a message still never shows the raw phase label", async () => {
    const message = await runFixSetup({
      ok: false,
      phases: [{ phase: "bootstrap_failed", message: "Bootstrap script failed." }],
    });
    assert.doesNotMatch(message, /Bootstrap script failed/);
    assert.match(message, /Fix setup could not finish/);
  });
});

describe("B10. the relay credential lives in a writable home", () => {
  const desktopEnv = { JOBBORED_DESKTOP: "1", JOBBORED_HOME: "/Users/me/.jobbored" };

  it("desktop mode keeps it under ~/.jobbored; source mode keeps the repo path", () => {
    assert.equal(
      relayCredentialPath({ env: desktopEnv, repoRoot: "/Applications/JobBored.app/Contents/Resources/app-bundle" }),
      "/Users/me/.jobbored/.jobbored-relay/credential.json",
    );
    assert.equal(
      relayCredentialPath({ env: {}, repoRoot: "/Users/me/Job-Bored" }),
      "/Users/me/Job-Bored/.jobbored-relay/credential.json",
    );
    // The deploy script (writer) and the dashboard token route (reader,
    // readRelayCredential(ROOT)) resolve through the same helper.
    assert.equal(
      deployRelayCredentialPath("/Applications/JobBored.app/Contents/Resources/app-bundle", desktopEnv),
      "/Users/me/.jobbored/.jobbored-relay/credential.json",
    );
    assert.equal(deployRelayCredentialPath("/Users/me/Job-Bored", {}), "/Users/me/Job-Bored/.jobbored-relay/credential.json");
  });

  it("writability is checked before any Cloudflare call", () => {
    const src = readFileSync(join(root, "scripts", "deploy-cloudflare-relay.mjs"), "utf8");
    const main = src.slice(src.indexOf("async function main()"));
    const check = main.indexOf("ensureRelayCredentialWritable();");
    assert.ok(check > 0);
    assert.ok(check < main.indexOf("resolveAccountId("), "before wrangler whoami");
    assert.ok(check < main.indexOf("runWrangler("), "before any wrangler deploy");
  });
});

describe("B11. desktop commands run on the app's own Node", () => {
  it("the server reports the Electron binary in desktop mode and missing Node in source mode", () => {
    const exec = "/Applications/JobBored.app/Contents/MacOS/JobBored";
    assert.deepEqual(
      resolveNodeRuntime({ JOBBORED_DESKTOP: "1", ELECTRON_RUN_AS_NODE: "1", PATH: "" }, exec),
      { kind: "electron", execPath: exec },
    );
    assert.equal(resolveNodeRuntime({ PATH: "" }, "/usr/local/bin/node").kind, "missing");
    const info = buildLocalRuntimeInfo({ PATH: "" }, "/Users/me/Job-Bored");
    assert.equal(info.wranglerAvailable, false);
  });

  const hints = {
    repoRoot: "/Applications/JobBored.app/Contents/Resources/app-bundle",
    desktopRuntime: true,
    bootstrapStatePath: "/Users/me/.jobbored/discovery-local-bootstrap.json",
    nodeRuntime: { kind: "electron", execPath: "/Applications/JobBored.app/Contents/MacOS/JobBored" },
    wranglerAvailable: false,
  };

  it("relay step, diagnosis and bootstrap share one renderer that uses the app binary", () => {
    const { internal } = loadUiModule();
    assert.equal(
      internal.buildDiscoveryTerminalCommand("npm run cloudflare-relay:deploy -- --target-url 'https://x.ngrok.app/webhook'", hints),
      'cd "/Applications/JobBored.app/Contents/Resources/app-bundle" && JOBBORED_DESKTOP=1 ELECTRON_RUN_AS_NODE=1 "/Applications/JobBored.app/Contents/MacOS/JobBored" scripts/deploy-cloudflare-relay.mjs --target-url \'https://x.ngrok.app/webhook\'',
    );
    const src = readFileSync(join(root, "discovery-wizard-ui.js"), "utf8");
    assert.match(src, /command: diagnosis\.redeployCommand,\s+fileName: "jobbored-relay-redeploy\.command"/);
  });

  it("says plainly when wrangler or Node.js is missing", () => {
    const { internal } = loadUiModule();
    assert.match(
      internal.discoveryCommandPrerequisiteNote("npm run cloudflare-relay:deploy -- --target-url x", hints),
      /wrangler tool, which needs Node\.js/,
    );
    assert.match(
      internal.discoveryCommandPrerequisiteNote("npm run discovery:bootstrap-local", {
        desktopRuntime: false,
        nodeRuntime: { kind: "missing", execPath: "" },
      }),
      /needs Node\.js/,
    );
    assert.equal(
      internal.discoveryCommandPrerequisiteNote("npm run discovery:bootstrap-local", hints),
      "",
    );
  });
});
