// W3-S1: the app runs only its own servers and its own features.
//  - Every server echoes the build fingerprint it was started with
//    (dashboard ping, API /health, worker /health), and only then; a source
//    server's bodies are unchanged.
//  - The API reports whether the dossier (workflow) service mounted.
//  - The served desktop config.js forces the tabbed dossier on and binds
//    dossier traffic to the app's own API, whatever a config line says
//    (review F9): a decoy JobBored named in config.js gets no dossier read.
//  - On a non-default API port the other API keys follow; on the default
//    port they are left exactly as the user wrote them.
// Servers run on this lane's private ports (19310-19319) with a temp HOME.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveDevServerEnv } from "../scripts/lib/runtime-env.mjs";
import { buildDiscoveryWorkerEnv, buildPingBody, desktopRuntimeMarker } from "../dev-server.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = "0.2.0+abcdef012345-lq2k3";
const P = { dashboard: 19310, ownedApi: 19311, decoyApi: 19312, worker: 19313, api: 19314, workerReal: 19315 };

function httpGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers, timeout: 5000 }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("timeout", () => req.destroy(new Error(`timeout ${path}`)));
    req.on("error", reject);
    req.end();
  });
}

async function waitForHealth(port, path, child, logRef) {
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await httpGet(port, path, path === "/__proxy/ping" ? { origin: `http://localhost:${port}` } : {});
      if (res.status === 200) return JSON.parse(res.text);
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no answer on ${port}${path}: ${logRef.text.slice(-2000)}`);
}

function startChild(cmd, args, { cwd, env }) {
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const logRef = { text: "" };
  child.stdout.on("data", (c) => (logRef.text += c));
  child.stderr.on("data", (c) => (logRef.text += c));
  return { child, logRef };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

describe("W3-S1 health bodies carry the build fingerprint only when the app gives one", () => {
  it("dashboard ping: desktopBuild and desktopWindow appear with their env and not without", () => {
    const desktop = buildPingBody(
      { JOBBORED_DESKTOP: "1", JOBBORED_DESKTOP_VERSION: "0.2.0", JOBBORED_DESKTOP_BUILD: BUILD, JOBBORED_DESKTOP_WINDOW: "1" },
      "9.9.9",
    );
    assert.equal(desktop.desktopBuild, BUILD);
    assert.equal(desktop.desktopWindow, true);
    const bare = buildPingBody({ JOBBORED_DESKTOP: "1", JOBBORED_DESKTOP_VERSION: "0.2.0" }, "9.9.9");
    assert.equal("desktopBuild" in bare, false);
    assert.equal("desktopWindow" in bare, false);
    assert.equal("desktopWindow" in buildPingBody({ JOBBORED_DESKTOP_WINDOW: "true" }, "9.9.9"), false, "only \"1\" means a window");
    assert.deepEqual(Object.keys(buildPingBody({}, "9.9.9")).sort(), ["ok", "routes", "runtime", "version"], "source keys unchanged");
  });

  it("the dashboard's own worker respawn inherits the fingerprint, so the app still attaches to it", () => {
    const env = buildDiscoveryWorkerEnv(P.worker, { JOBBORED_DESKTOP: "1", JOBBORED_DESKTOP_BUILD: BUILD });
    assert.equal(env.JOBBORED_DESKTOP_BUILD, BUILD);
  });

  it("API /health: desktopBuild and workflow under the app; neither in source mode", async () => {
    const root = mkdtempSync(join(tmpdir(), "w3-s1-api-"));
    const run = async (extra) => {
      const { child, logRef } = startChild(process.execPath, ["index.mjs"], {
        cwd: join(REPO, "server"),
        env: { PATH: process.env.PATH, HOME: root, JOBBORED_HOME: join(root, ".jobbored"), PORT: String(P.api), ...extra },
      });
      try {
        return await waitForHealth(P.api, "/health", child, logRef);
      } finally {
        await stopChild(child);
      }
    };
    try {
      const app = await run({
        JOBBORED_DESKTOP: "1",
        JOBBORED_DESKTOP_BUILD: BUILD,
        JOBBORED_WORKFLOW: "1",
        JOBBORED_WORKFLOW_DIR: join(root, ".jobbored", "workflow"),
      });
      assert.equal(app.service, "command-center-job-scraper");
      assert.equal(app.desktopBuild, BUILD);
      assert.equal(app.workflow, true);
      const noDossier = await run({ JOBBORED_DESKTOP: "1", JOBBORED_DESKTOP_BUILD: BUILD });
      assert.equal(noDossier.workflow, false, "the app API says when the dossier service is missing");
      const source = await run({});
      assert.equal("desktopBuild" in source, false);
      assert.equal("workflow" in source, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("worker /health: desktopBuild with its env, absent without", async () => {
    const root = mkdtempSync(join(tmpdir(), "w3-s1-worker-"));
    const run = async (extra) => {
      const { child, logRef } = startChild(
        process.execPath,
        ["--experimental-strip-types", join(REPO, "integrations/browser-use-discovery/src/server.ts")],
        {
          cwd: REPO,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            BROWSER_USE_DISCOVERY_PORT: String(P.workerReal),
            BROWSER_USE_DISCOVERY_HOST: "127.0.0.1",
            BROWSER_USE_DISCOVERY_RUN_MODE: "local",
            BROWSER_USE_DISCOVERY_WEBHOOK_SECRET: "probe-secret",
            BROWSER_USE_DISCOVERY_STATE_DIR: join(root, "state"),
            ...extra,
          },
        },
      );
      try {
        return await waitForHealth(P.workerReal, "/health", child, logRef);
      } finally {
        await stopChild(child);
      }
    };
    try {
      const app = await run({ JOBBORED_DESKTOP_BUILD: BUILD });
      assert.equal(app.service, "browser-use-discovery-worker");
      assert.equal(app.desktopBuild, BUILD);
      const source = await run({});
      assert.equal("desktopBuild" in source, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("W3-S1 served desktop config.js", () => {
  const evalConfig = (text) => {
    const win = {};
    vm.runInNewContext(text, { window: win, URL, console: { info() {} } });
    return win.COMMAND_CENTER_CONFIG;
  };
  const USER = 'window.COMMAND_CENTER_CONFIG = { title: "mine", jobBoredApiUrl: "", jobPostingScrapeUrl: "", atsScoringServerUrl: "" };\n';

  it("default API port: only the dossier lines change; the other API keys are exactly as written", () => {
    const marker = desktopRuntimeMarker({ JOBBORED_API_PORT: "3847" });
    assert.equal(marker, desktopRuntimeMarker({}), "an unset port is the default port");
    for (const key of ["jobBoredApiUrl", "jobPostingScrapeUrl", "atsScoringServerUrl"]) {
      assert.equal(marker.includes(key), false, `${key} untouched on the default port`);
    }
    const cfg = evalConfig(USER + marker);
    assert.equal(cfg.roleWorkflowEnabled, true);
    assert.equal(cfg.roleWorkflowApiBaseUrl, "http://127.0.0.1:3847");
    assert.equal(cfg.jobBoredApiUrl, "");
    assert.equal(cfg.jobBoredRuntime, "desktop");
  });

  it("JOBBORED_API_PORT=18581: the four API keys point at http://127.0.0.1:18581", () => {
    const cfg = evalConfig(USER + desktopRuntimeMarker({ JOBBORED_API_PORT: "18581" }));
    for (const key of ["jobBoredApiUrl", "jobPostingScrapeUrl", "atsScoringServerUrl", "roleWorkflowApiBaseUrl"]) {
      assert.equal(cfg[key], "http://127.0.0.1:18581", key);
    }
  });

  it("on a moved port, a loopback URL elsewhere follows; a hosted URL is the owner's and stays", () => {
    const user = 'window.COMMAND_CENTER_CONFIG = { jobBoredApiUrl: "http://localhost:3847", jobPostingScrapeUrl: "https://api.example.com", atsScoringServerUrl: "http://127.0.0.1:18581/api/ats-scorecard", roleWorkflowApiBaseUrl: "https://api.example.com" };\n';
    const cfg = evalConfig(user + desktopRuntimeMarker({ JOBBORED_API_PORT: "18581" }));
    assert.equal(cfg.jobBoredApiUrl, "http://127.0.0.1:18581");
    assert.equal(cfg.jobPostingScrapeUrl, "https://api.example.com");
    assert.equal(cfg.atsScoringServerUrl, "http://127.0.0.1:18581/api/ats-scorecard");
    assert.equal(cfg.roleWorkflowApiBaseUrl, "http://127.0.0.1:18581", "dossier traffic is always bound to the app's API");
  });
});

describe("W3-S1 (review F9): dossier reads reach the app's own API, not a URL a config line names", () => {
  let root;
  let dashboard;
  let owned;
  let decoy;
  const hits = { owned: [], decoy: [] };

  const fakeApi = (name, port) =>
    new Promise((resolve) => {
      const server = createServer((req, res) => {
        hits[name].push(req.url);
        res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
        res.end(JSON.stringify({ roles: [] }));
      });
      server.listen(port, "127.0.0.1", () => resolve(server));
    });

  before(async () => {
    root = mkdtempSync(join(tmpdir(), "w3-s1-f9-"));
    const home = join(root, "home");
    mkdirSync(home);
    owned = await fakeApi("owned", P.ownedApi);
    decoy = await fakeApi("decoy", P.decoyApi);
    const spec = resolveDevServerEnv({
      appRoot: REPO,
      home,
      execPath: process.execPath,
      desktop: true,
      desktopVersion: "0.2.0",
      desktopBuild: BUILD,
      ports: { dashboard: P.dashboard, api: P.ownedApi, worker: P.worker },
      baseEnv: { PATH: "/usr/bin:/bin" },
    });
    const { child, logRef } = startChild(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env });
    dashboard = child;
    const ping = await waitForHealth(P.dashboard, "/__proxy/ping", child, logRef);
    assert.equal(ping.desktopBuild, BUILD, "the served dashboard echoes the build it was started with");
    // A config line naming another JobBored's API, and the dossier switched off.
    writeFileSync(
      join(home, ".jobbored", "desktop", "config.js"),
      `window.COMMAND_CENTER_CONFIG = { roleWorkflowEnabled: false, roleWorkflowApiBaseUrl: "http://127.0.0.1:${P.decoyApi}", jobBoredApiUrl: "http://127.0.0.1:${P.decoyApi}" };\n`,
    );
  });

  after(async () => {
    await stopChild(dashboard);
    await new Promise((r) => owned?.close(r));
    await new Promise((r) => decoy?.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  it("the page's workflow client sends its roles read to the app's API", async () => {
    const res = await httpGet(P.dashboard, "/config.js");
    assert.equal(res.status, 200);
    const storage = new Map();
    const listeners = {};
    const win = {
      location: { hostname: "localhost", origin: `http://localhost:${P.dashboard}` },
      fetch: (url, init) => fetch(url, init),
      crypto: globalThis.crypto,
      localStorage: {
        get length() {
          return storage.size;
        },
        key: (i) => [...storage.keys()][i] ?? null,
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: (k) => storage.delete(k),
      },
      document: { hidden: true, addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, dispatchEvent() {} },
      addEventListener() {},
      CustomEvent: class {},
      setInterval() {},
      JobBoredApp: { sheetsWrite: { getWorkflowSheetId: () => "sheet-1" } },
    };
    win.window = win;
    const context = vm.createContext({ window: win, URL, console: { info() {}, warn() {}, error() {} } });
    vm.runInContext(res.text, context);
    assert.equal(win.COMMAND_CENTER_CONFIG.roleWorkflowEnabled, true, "the dossier is on despite the config line");
    vm.runInContext(readFileSync(join(REPO, "role-workflow.js"), "utf8"), context);
    assert.equal(win.JBRoleWorkflow.enabled(), true);
    // WAVE8 item 3: the roles are read for a Sheet this session has read, as the page's loader announces.
    win.JBRoleWorkflow.start();
    for (const fn of listeners["jb:data:loaded"] || []) fn({ detail: { sheetId: "sheet-1" } });
    await win.JBRoleWorkflow.refresh(null);
    assert.deepEqual(hits.owned, ["/api/workflow/roles?sheetId=sheet-1"]);
    assert.deepEqual(hits.decoy, [], "the other copy's API never saw a dossier read");
  });
});
