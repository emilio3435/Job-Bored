// GFX DESK-B R14 / R18 / R24 / F2: scripts/lib/runtime-env.mjs is the
// contract DESK-A's supervisor spawns from. Each resolver returns
// { cmd, args, env, cwd } with argv arrays only; desktop mode runs the
// child on Electron's own Node (ELECTRON_RUN_AS_NODE=1) and points every
// write under the user's ~/.jobbored.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveDevServerEnv,
  resolveScraperEnv,
  resolveWorkerEnv,
} from "../scripts/lib/runtime-env.mjs";

const APP = "/Applications/JobBored.app/Contents/Resources/app";
const HOME = "/Users/example user";
// Source-mode cases get an empty temp HOME so the real ~/.jobbored never leaks in.
const SRC_HOME = mkdtempSync(join(tmpdir(), "gfx-desk-b-srchome-"));
process.on("exit", () => rmSync(SRC_HOME, { recursive: true, force: true }));
const ELECTRON = "/Applications/JobBored.app/Contents/MacOS/JobBored";

function desktopOpts(extra = {}) {
  return {
    appRoot: APP,
    home: HOME,
    execPath: ELECTRON,
    desktop: true,
    desktopVersion: "1.2.3",
    baseEnv: { PATH: "/usr/bin:/bin" },
    ...extra,
  };
}

function assertSpawnShape(spec, label) {
  assert.equal(typeof spec.cmd, "string", `${label}: cmd is a string`);
  assert.ok(Array.isArray(spec.args), `${label}: args is an array`);
  for (const arg of spec.args) assert.equal(typeof arg, "string", `${label}: argv entries are strings`);
  assert.equal(typeof spec.cwd, "string", `${label}: cwd is a string`);
  for (const [key, value] of Object.entries(spec.env)) {
    assert.equal(typeof value, "string", `${label}: env.${key} is a string`);
  }
}

describe("GFX-DESK-B R14 runtime-env desktop mode", () => {
  const resolvers = {
    devServer: resolveDevServerEnv,
    scraper: resolveScraperEnv,
    worker: resolveWorkerEnv,
  };

  for (const [name, resolve] of Object.entries(resolvers)) {
    it(`R24 ${name}: spawns Electron-as-Node with the desktop markers`, () => {
      const spec = resolve(desktopOpts());
      assertSpawnShape(spec, name);
      assert.equal(spec.cmd, ELECTRON);
      assert.equal(spec.env.ELECTRON_RUN_AS_NODE, "1");
      assert.equal(spec.env.JOBBORED_DESKTOP, "1");
      assert.equal(spec.env.JOBBORED_DESKTOP_VERSION, "1.2.3");
      assert.equal(spec.env.JOBBORED_REPO, APP);
      assert.equal(spec.env.HOME, HOME);
      assert.equal(spec.env.JOBBORED_HOME, join(HOME, ".jobbored"));
      assert.equal(
        spec.env.JOBBORED_BOOTSTRAP_STATE_PATH,
        join(HOME, ".jobbored", "discovery-local-bootstrap.json"),
      );
    });

    it(`F2 ${name}: PATH carries /usr/sbin so lsof resolves`, () => {
      const spec = resolve(desktopOpts());
      const parts = spec.env.PATH.split(":");
      assert.ok(parts.includes("/usr/sbin"), spec.env.PATH);
      assert.ok(parts.includes("/usr/bin"), spec.env.PATH);
      assert.deepEqual(parts.slice(0, 2), ["/usr/bin", "/bin"], "inherited entries keep their order");
    });

    it(`R18 ${name}: returns argv only, never a shell option`, () => {
      const spec = resolve(desktopOpts());
      assert.deepEqual(Object.keys(spec).sort(), ["args", "cmd", "cwd", "env"]);
    });
  }

  it("dev-server runs dev-server.mjs from the app root on the dashboard port", () => {
    const spec = resolveDevServerEnv(desktopOpts({ ports: { dashboard: 18580, api: 18581, worker: 18582 } }));
    assert.deepEqual(spec.args, ["dev-server.mjs"]);
    assert.equal(spec.cwd, APP);
    assert.equal(spec.env.PORT, "18580");
    assert.equal(spec.env.JOBBORED_API_PORT, "18581");
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_PORT, "18582");
    assert.equal(
      spec.env.JOBBORED_DASHBOARD_CONFIG_PATH,
      join(HOME, ".jobbored", "desktop", "config.js"),
    );
  });

  it("scraper runs server/index.mjs from server/ on the api port", () => {
    const spec = resolveScraperEnv(desktopOpts({ ports: { api: 18581 } }));
    assert.deepEqual(spec.args, ["index.mjs"]);
    assert.equal(spec.cwd, join(APP, "server"));
    assert.equal(spec.env.PORT, "18581");
  });

  it("worker gets --experimental-strip-types and home-rooted state paths", () => {
    const spec = resolveWorkerEnv(desktopOpts({ ports: { worker: 18582 } }));
    assert.deepEqual(spec.args, [
      "--experimental-strip-types",
      "integrations/browser-use-discovery/src/server.ts",
    ]);
    assert.equal(spec.cwd, APP);
    const workerHome = join(HOME, ".jobbored", "browser-use-discovery");
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_PORT, "18582");
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_ENV_FILE, join(workerHome, ".env"));
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_STATE_DB_PATH, join(workerHome, "worker-state.sqlite"));
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_CONFIG_PATH, join(workerHome, "worker-config.json"));
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_RUN_MODE, "local");
  });

  it("R18 worker: the bundled browser command runs on Electron, each path shell-quoted", () => {
    const spec = resolveWorkerEnv(desktopOpts());
    const bin = join(APP, "integrations", "browser-use-discovery", "bin", "browser-use-agent-browser.mjs");
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_BROWSER_COMMAND, `'${ELECTRON}' '${bin}'`);
  });

  it("reads only the home worker .env in desktop mode, never the bundle's", () => {
    const root = mkdtempSync(join(tmpdir(), "gfx-desk-b-env-"));
    try {
      const app = join(root, "app");
      const home = join(root, "home");
      mkdirSync(join(app, "server"), { recursive: true });
      writeFileSync(join(app, "server", ".env"), "BUNDLE_LEAK=1\n");
      mkdirSync(join(home, ".jobbored", "browser-use-discovery"), { recursive: true });
      writeFileSync(
        join(home, ".jobbored", "browser-use-discovery", ".env"),
        "BROWSER_USE_DISCOVERY_GEMINI_API_KEY=fake-gemini-key\n",
      );
      const opts = { appRoot: app, home, execPath: ELECTRON, desktop: true, baseEnv: {} };
      for (const spec of [resolveScraperEnv(opts), resolveWorkerEnv(opts)]) {
        assert.equal(spec.env.BUNDLE_LEAK, undefined);
      }
      assert.equal(resolveWorkerEnv(opts).env.BROWSER_USE_DISCOVERY_GEMINI_API_KEY, "fake-gemini-key");
      assert.equal(resolveScraperEnv(opts).env.ATS_GEMINI_API_KEY, "fake-gemini-key");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("omits JOBBORED_DESKTOP_VERSION when the app gives none", () => {
    const spec = resolveDevServerEnv(desktopOpts({ desktopVersion: undefined, baseEnv: { JOBBORED_DESKTOP_VERSION: "stale" } }));
    assert.equal(spec.env.JOBBORED_DESKTOP_VERSION, undefined);
  });
});

describe("GFX-DESK-B R14 runtime-env fails closed on bad input", () => {
  const bad = [
    ["relative appRoot", { appRoot: "app" }],
    ["missing home", { home: "" }],
    ["relative home", { home: "home" }],
    ["relative execPath", { execPath: "electron" }],
    ["NUL in home", { home: "/Users/a\0b" }],
    ["port out of range", { ports: { dashboard: 70000 } }],
    ["non-integer port", { ports: { api: "3847; rm -rf /" } }],
    ["duplicate ports", { ports: { dashboard: 18580, api: 18580 } }],
    ["shell metacharacters in desktopVersion", { desktopVersion: "1.0.0$(id)" }],
  ];
  for (const [label, extra] of bad) {
    it(`throws on ${label}`, () => {
      for (const resolve of [resolveDevServerEnv, resolveScraperEnv, resolveWorkerEnv]) {
        assert.throws(() => resolve(desktopOpts(extra)), TypeError, label);
      }
    });
  }
});

describe("GFX-DESK-B R14 runtime-env source mode reproduces the launchers", () => {
  it("worker: bare node, repo-relative server.ts, repo bootstrap path untouched", () => {
    const spec = resolveWorkerEnv({ appRoot: "/repo", home: SRC_HOME, desktop: false, baseEnv: { PATH: "/x" } });
    assert.equal(spec.cmd, "node");
    assert.deepEqual(spec.args, [
      "--experimental-strip-types",
      "integrations/browser-use-discovery/src/server.ts",
    ]);
    assert.equal(spec.cwd, "/repo");
    assert.equal(spec.env.PATH, "/x");
    assert.equal(spec.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(spec.env.JOBBORED_DESKTOP, undefined);
    assert.equal(spec.env.BROWSER_USE_DISCOVERY_PORT, "8644");
    assert.equal(
      spec.env.BROWSER_USE_DISCOVERY_BROWSER_COMMAND,
      join("/repo", "integrations", "browser-use-discovery", "bin", "browser-use-agent-browser.mjs"),
    );
  });

  it("scraper: npm run start --prefix server from the repo root", () => {
    const spec = resolveScraperEnv({ appRoot: "/repo", home: SRC_HOME, desktop: false, baseEnv: {} });
    assert.equal(spec.cmd, "npm");
    assert.deepEqual(spec.args, ["run", "start", "--prefix", "server"]);
    assert.equal(spec.cwd, "/repo");
  });

  it("dev-server: node dev-server.mjs, env passed through", () => {
    const spec = resolveDevServerEnv({ appRoot: "/repo", home: SRC_HOME, desktop: false, baseEnv: { PORT: "9999" } });
    assert.equal(spec.cmd, "node");
    assert.deepEqual(spec.args, ["dev-server.mjs"]);
    assert.equal(spec.env.PORT, "9999");
    assert.equal(spec.env.JOBBORED_DASHBOARD_CONFIG_PATH, undefined);
  });

  it("process env wins over env files, as in the launchers", () => {
    const root = mkdtempSync(join(tmpdir(), "gfx-desk-b-src-"));
    try {
      mkdirSync(join(root, "server"), { recursive: true });
      writeFileSync(join(root, "server", ".env"), "PORT=4000\nFROM_FILE=yes\n");
      const spec = resolveScraperEnv({ appRoot: root, home: SRC_HOME, desktop: false, baseEnv: { PORT: "4100" } });
      assert.equal(spec.env.PORT, "4100");
      assert.equal(spec.env.FROM_FILE, "yes");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("desktop is read from JOBBORED_DESKTOP=1 when opts.desktop is omitted", () => {
    const spec = resolveWorkerEnv({
      appRoot: APP,
      home: HOME,
      execPath: ELECTRON,
      baseEnv: { JOBBORED_DESKTOP: "1" },
    });
    assert.equal(spec.cmd, ELECTRON);
    assert.equal(spec.env.ELECTRON_RUN_AS_NODE, "1");
  });
});

describe("desktop runs the role workflow (tabbed dossier)", () => {
  it("should mount the workflow API with an absolute state folder under JOBBORED_HOME", () => {
    const spec = resolveDevServerEnv(desktopOpts());
    assert.equal(spec.env.JOBBORED_WORKFLOW, "1");
    assert.equal(spec.env.JOBBORED_WORKFLOW_DIR, join(HOME, ".jobbored", "workflow"));
  });

  // W3-S1 / safe default S-2: the build decides, so an inherited switch
  // can no longer turn the dossier off in the app (this reverses 95c32c95).
  it("should ignore an inherited JOBBORED_WORKFLOW and JOBBORED_WORKFLOW_DIR in desktop mode", () => {
    for (const resolve of [resolveDevServerEnv, resolveScraperEnv, resolveWorkerEnv]) {
      const spec = resolve(desktopOpts({ baseEnv: { PATH: "/usr/bin", JOBBORED_WORKFLOW: "0", JOBBORED_WORKFLOW_DIR: "/tmp/wf" } }));
      assert.equal(spec.env.JOBBORED_WORKFLOW, "1");
      assert.equal(spec.env.JOBBORED_WORKFLOW_DIR, join(HOME, ".jobbored", "workflow"));
    }
  });

  it("should leave source mode's workflow switch to the environment", () => {
    const spec = resolveDevServerEnv({ appRoot: "/repo", home: SRC_HOME, desktop: false, baseEnv: { JOBBORED_WORKFLOW: "0" } });
    assert.equal(spec.env.JOBBORED_WORKFLOW, "0");
  });
});

describe("W3-S1 build fingerprint, window flag and port-following", () => {
  const BUILD = "0.2.0+abcdef012345-lq2k3";

  it("sets JOBBORED_DESKTOP_BUILD and JOBBORED_DESKTOP_WINDOW on every desktop child when given", () => {
    for (const resolve of [resolveDevServerEnv, resolveScraperEnv, resolveWorkerEnv]) {
      const spec = resolve(desktopOpts({ desktopBuild: BUILD, desktopWindow: true }));
      assert.equal(spec.env.JOBBORED_DESKTOP_BUILD, BUILD);
      assert.equal(spec.env.JOBBORED_DESKTOP_WINDOW, "1");
    }
    const src = resolveDevServerEnv(desktopOpts({ desktopBuild: "0.2.0+src:/Users/a b/Job-Bored/desktop/.." }));
    assert.equal(src.env.JOBBORED_DESKTOP_BUILD, "0.2.0+src:/Users/a b/Job-Bored/desktop/..", "an unstaged build names its folder, spaces and all");
  });

  it("drops an inherited fingerprint or window flag when the app gives none", () => {
    const spec = resolveScraperEnv(desktopOpts({ baseEnv: { PATH: "/usr/bin", JOBBORED_DESKTOP_BUILD: "stale", JOBBORED_DESKTOP_WINDOW: "1" } }));
    assert.equal(spec.env.JOBBORED_DESKTOP_BUILD, undefined);
    assert.equal(spec.env.JOBBORED_DESKTOP_WINDOW, undefined);
  });

  it("refuses a fingerprint with control characters and a non-boolean window flag", () => {
    assert.throws(() => resolveDevServerEnv(desktopOpts({ desktopBuild: "0.2.0+a\nb" })), TypeError);
    assert.throws(() => resolveDevServerEnv(desktopOpts({ desktopBuild: "+leading" })), TypeError);
    assert.throws(() => resolveDevServerEnv(desktopOpts({ desktopWindow: "yes" })), TypeError);
  });

  it("lets the API trust a dashboard on a non-default port, and only then", () => {
    const moved = resolveScraperEnv(desktopOpts({ ports: { dashboard: 18580, api: 18581, worker: 18582 } }));
    assert.equal(moved.env.COMMAND_CENTER_ALLOWED_ORIGINS, "http://localhost:18580,http://127.0.0.1:18580");
    const home = resolveScraperEnv(desktopOpts({ ports: { dashboard: 8080, api: 3847, worker: 8644 } }));
    assert.equal(home.env.COMMAND_CENTER_ALLOWED_ORIGINS, undefined, "on 8080 the API verifies the dashboard as before");
    const set = resolveScraperEnv(desktopOpts({ ports: { dashboard: 18580 }, baseEnv: { COMMAND_CENTER_ALLOWED_ORIGINS: "http://localhost:9" } }));
    assert.equal(set.env.COMMAND_CENTER_ALLOWED_ORIGINS, "http://localhost:9", "an explicit value is kept");
    const dev = resolveDevServerEnv(desktopOpts({ ports: { dashboard: 18580, api: 18581 } }));
    assert.equal(dev.env.JOBBORED_API_PORT, "18581", "the dashboard learns the API port it serves in config.js");
  });
});

describe("W3-S2/W3-F the nightly timer's secret reaches the API and worker children only (WAVE2 change 7, WAVE4 W3-F)", () => {
  const TOKEN = "Zm9vYmFyYmF6cXV4LXRpbWVyX3NlY3JldA";

  it("sets JOBBORED_AUTOPILOT_TOKEN on the API child when the app gives one", () => {
    assert.equal(resolveScraperEnv(desktopOpts({ autopilotToken: TOKEN })).env.JOBBORED_AUTOPILOT_TOKEN, TOKEN);
  });

  it("sets it on the worker child too: the worker refuses a nightly search without it", () => {
    assert.equal(resolveWorkerEnv(desktopOpts({ autopilotToken: TOKEN })).env.JOBBORED_AUTOPILOT_TOKEN, TOKEN);
  });

  it("never gives it to the dashboard, nor to the worker when the app has none", () => {
    assert.equal(resolveDevServerEnv(desktopOpts({ autopilotToken: TOKEN })).env.JOBBORED_AUTOPILOT_TOKEN, undefined);
    assert.equal(resolveWorkerEnv(desktopOpts()).env.JOBBORED_AUTOPILOT_TOKEN, undefined);
  });

  it("drops an inherited token in desktop mode: only the app's own value counts", () => {
    const baseEnv = { PATH: "/usr/bin:/bin", JOBBORED_AUTOPILOT_TOKEN: "inherited-token-0123456789" };
    for (const resolve of [resolveDevServerEnv, resolveScraperEnv, resolveWorkerEnv]) {
      assert.equal(resolve(desktopOpts({ baseEnv })).env.JOBBORED_AUTOPILOT_TOKEN, undefined, resolve.name);
    }
    assert.equal(resolveScraperEnv(desktopOpts({ baseEnv, autopilotToken: TOKEN })).env.JOBBORED_AUTOPILOT_TOKEN, TOKEN);
    assert.equal(resolveWorkerEnv(desktopOpts({ baseEnv, autopilotToken: TOKEN })).env.JOBBORED_AUTOPILOT_TOKEN, TOKEN);
  });

  it("refuses a token that is short, long, or not base64url", () => {
    for (const bad of ["short", "x".repeat(401), "has space in it here", "semi;colon-0123456789", 42]) {
      assert.throws(() => resolveScraperEnv(desktopOpts({ autopilotToken: bad })), TypeError, String(bad));
    }
  });
});
