// GFX DESK-A F4 / R19 / R22, W3-S1: the supervisor spawns the three servers
// straight from runtime-env, attaches only to a JobBored that echoes this
// build's fingerprint, names any other port owner (another JobBored or another
// app) without killing it, restarts crashes on a budget, and stops only what
// it started. No Electron, no real ports: spawn, fetch and lsof are a fake
// port world whose servers echo the fingerprint their env carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as runtimeEnv from "../../scripts/lib/runtime-env.mjs";
import { createSupervisor, decideSupervisorExit, parseLsofFields } from "../supervisor.mjs";
import { LAUNCH_CHALLENGE_HEADER, launchProof } from "../../server/launch-proof.mjs";
import { LAUNCH_PROOF_LABEL, LAUNCH_PROOF_LABEL_WORKER, expectedLaunchProof } from "../launch-proof.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HOME = "/Users/tester";
const EXEC = "/Applications/JobBored.app/Contents/MacOS/JobBored";
const PORTS = { dashboard: 18780, api: 18781, worker: 18782 };
const OURS = "0.1.0+abcdef012345-lq2k3";
const OLDER = "0.1.0+111111111111-kz0a1";

const HEALTHY = {
  dashboard: { ok: true, version: "0.1.0", runtime: "desktop", routes: ["ping", "full-boot"] },
  api: { ok: true, service: "command-center-job-scraper" },
  worker: { status: "ok", service: "browser-use-discovery-worker" },
};
const SERVICE_BY_ENTRY = { "dev-server.mjs": "dashboard", "index.mjs": "api", "--experimental-strip-types": "worker" };

/**
 * `build` is the fingerprint the server echoes (none: an older or source
 * JobBored); `workflow` is the API's dossier service; `secret` is the
 * launch secret it holds and proves on a challenge, as the real servers do
 * (server/launch-proof.mjs): the dashboard's launch key, the API's
 * timer token.
 * `proofLabel`, when set, is the label the listener proves under (the worker's own label, or a relayed
 * answer under another server's label); unset, it answers as server/launch-proof.mjs does.
 * @typedef {{ kind: "jobbored" | "foreign" | "raw", service?: string, pid: number, command: string, cwd?: string, child?: any, build?: string, workflow?: boolean, version?: string, secret?: string, proofLabel?: string }} Listener
 */
function world({ spawnHealthyAfterMs = 1, crashOnSpawn = (/** @type {string} */ _service, /** @type {number} */ _n) => false, apiWorkflow = true, workerProves = false } = {}) {
  /** @type {Map<number, Listener>} */
  const ports = new Map();
  /** @type {{ cmd: string, args: string[], opts: any, child: any }[]} */
  const spawned = [];
  /** @type {{ pid: number, signal: string }[]} */
  const kills = [];
  let nextPid = 5000;

  const portOf = (/** @type {string} */ service) => PORTS[/** @type {keyof typeof PORTS} */ (service)];

  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
    const u = new URL(url);
    const l = ports.get(Number(u.port));
    if (!l) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (l.kind === "raw") throw new TypeError("fetch failed: other side closed");
    if (l.kind === "foreign") return new Response(JSON.stringify({ gateway: true }), { status: 200 });
    const service = /** @type {keyof typeof HEALTHY} */ (l.service);
    if (service === "dashboard") {
      assert.equal(u.pathname, "/__proxy/ping");
      assert.equal(init.headers?.origin, `http://localhost:${u.port}`);
    } else {
      assert.equal(u.pathname, "/health");
    }
    const challenge = init.headers?.[LAUNCH_CHALLENGE_HEADER];
    const proof = l.proofLabel
      ? (l.secret && challenge ? expectedLaunchProof(l.secret, challenge, l.proofLabel) : "")
      : launchProof(l.secret, challenge);
    const body = {
      ...HEALTHY[service],
      ...(l.build ? { desktopBuild: l.build } : {}),
      ...(l.version ? { desktopVersion: l.version } : {}),
      ...(service === "api" && l.workflow !== undefined ? { workflow: l.workflow } : {}),
      ...(proof ? { launchProof: proof } : {}),
    };
    return new Response(JSON.stringify(body), { status: 200 });
  };

  /** Other processes listening on the same port number on another address (Sol B2). @type {Map<number, Array<{ pid: number, command: string, cwd?: string, address: string }>>} */
  const extra = new Map();
  const lsof = async (/** @type {number} */ port) => {
    const l = ports.get(port);
    const main = l ? [{ pid: l.pid, command: l.command, cwd: l.cwd, addresses: [/** @type {any} */ (l).address || `127.0.0.1:${port}`] }] : [];
    const more = (extra.get(port) || []).map((o) => ({ pid: o.pid, command: o.command, cwd: o.cwd, addresses: [o.address] }));
    return [...main, ...more];
  };

  const spawnImpl = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ opts) => {
    const service = SERVICE_BY_ENTRY[/** @type {keyof typeof SERVICE_BY_ENTRY} */ (args[0])];
    const child = Object.assign(new EventEmitter(), {
      pid: nextPid++,
      exitCode: /** @type {number | null} */ (null),
      signalCode: /** @type {string | null} */ (null),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      exit(/** @type {number | null} */ code, /** @type {string | null} */ signal) {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.exitCode = code;
        child.signalCode = signal;
        const port = portOf(service);
        if (ports.get(port)?.child === child) ports.delete(port);
        setImmediate(() => child.emit("exit", code, signal));
      },
      kill(/** @type {string} */ signal = "SIGTERM") {
        kills.push({ pid: child.pid, signal });
        child.exit(null, signal);
        return true;
      },
    });
    spawned.push({ cmd, args, opts, child });
    if (crashOnSpawn(service, spawned.length)) {
      setTimeout(() => child.exit(1, null), 1);
    } else {
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          ports.set(portOf(service), {
            kind: "jobbored",
            service,
            pid: child.pid,
            command: "JobBored",
            child,
            // What the real servers do: echo the build they were given and
            // report the dossier service the env mounted.
            build: opts.env.JOBBORED_DESKTOP_BUILD,
            workflow: opts.env.JOBBORED_WORKFLOW === "1" && apiWorkflow,
            // A worker at the train's head cannot answer the challenge; the r5 worker answers with its token.
            secret: service === "dashboard" ? opts.env.JOBBORED_DESKTOP_LAUNCH_KEY
              : service === "api" || (service === "worker" && workerProves) ? opts.env.JOBBORED_AUTOPILOT_TOKEN : undefined,
            ...(service === "worker" && workerProves ? { proofLabel: LAUNCH_PROOF_LABEL_WORKER } : {}),
          });
        }
      }, spawnHealthyAfterMs);
    }
    return child;
  };

  return { ports, extra, spawned, kills, fetchImpl, lsof, spawnImpl, portOf };
}

function supervisorFor(/** @type {ReturnType<typeof world>} */ w, overrides = {}) {
  return createSupervisor({
    appRoot: REPO,
    home: HOME,
    execPath: EXEC,
    desktopVersion: "0.1.0",
    desktopBuild: OURS,
    ports: PORTS,
    runtimeEnv,
    baseEnv: { PATH: "/usr/bin:/bin" },
    spawn: /** @type {any} */ (w.spawnImpl),
    fetch: /** @type {any} */ (w.fetchImpl),
    lsof: w.lsof,
    killChild: (/** @type {any} */ child, /** @type {string} */ signal) => child.kill(signal),
    timing: { pollMs: 2, healthTimeoutMs: 500, attachRetryMs: 5, replacementGraceMs: 30, backoffBaseMs: 2, backoffMaxMs: 10, stopTimeoutMs: 50, monitorIntervalMs: 0 },
    ...overrides,
  });
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test("F4: free ports spawn the three servers from runtime-env, argv only, no shell", async () => {
  const w = world();
  const sup = supervisorFor(w);
  await sup.start();
  const snap = sup.snapshot();
  assert.deepEqual(Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, v.state])), {
    dashboard: "running",
    api: "running",
    worker: "running",
  });
  assert.equal(w.spawned.length, 3);
  const opts = { appRoot: REPO, home: HOME, execPath: EXEC, desktop: true, desktopVersion: "0.1.0", desktopBuild: OURS, ports: PORTS, baseEnv: { PATH: "/usr/bin:/bin" } };
  const expected = {
    "dev-server.mjs": runtimeEnv.resolveDevServerEnv(opts),
    "index.mjs": runtimeEnv.resolveScraperEnv(opts),
    "--experimental-strip-types": runtimeEnv.resolveWorkerEnv(opts),
  };
  for (const { cmd, args, opts: spawnOpts } of w.spawned) {
    const spec = expected[/** @type {keyof typeof expected} */ (args[0])];
    assert.equal(cmd, EXEC);
    assert.deepEqual(args, spec.args);
    assert.equal(spawnOpts.cwd, spec.cwd);
    assert.deepEqual(spawnOpts.env, spec.env);
    assert.ok(!spawnOpts.shell, "shell must never be set");
    assert.equal(spawnOpts.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(spawnOpts.env.JOBBORED_DESKTOP, "1");
    assert.equal(spawnOpts.env.HOME, HOME);
    assert.equal(spawnOpts.env.JOBBORED_DESKTOP_BUILD, OURS, "every child carries this build's fingerprint");
  }
  for (const name of /** @type {const} */ (["dashboard", "api", "worker"])) assert.equal(snap[name].own, true, name);
  await sup.stop();
  assert.equal(sup.snapshot().api.own, false, "a stopped service is not ours to use");
});

test("W3-S1: a healthy JobBored with our fingerprint is attached to, never double-spawned", async () => {
  const w = world();
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "JobBored", cwd: "/", build: OURS });
  w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "JobBored", build: OURS, workflow: true });
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node", build: OURS });
  const sup = supervisorFor(w);
  await sup.start();
  await sup.start();
  assert.equal(w.spawned.length, 0);
  const snap = sup.snapshot();
  assert.equal(snap.dashboard.state, "attached");
  assert.equal(snap.dashboard.detail, "Running from / (pid 111)");
  assert.equal(snap.worker.detail, "Running from node (pid 113)");
  // PLAN 4.3: an attached same-build server is ours (the nightly timer posts to it).
  assert.equal(snap.api.own, true);
  assert.equal(snap.dashboard.own, true);
  await sup.stop();
  assert.deepEqual(w.kills, [], "stop never signals an attached process");
});

test("W3-S1: a healthy JobBored with a different or missing fingerprint is a conflict of kind other-jobbored and is never signalled", async () => {
  const w = world();
  // A source checkout (no fingerprint) on the dashboard, an older app on the API.
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", cwd: `${HOME}/Job-Bored`, version: "0.1.0" });
  w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "JobBored", build: OLDER, workflow: true });
  const sup = supervisorFor(w);
  await sup.start();
  const snap = sup.snapshot();
  assert.equal(snap.dashboard.state, "conflict");
  assert.equal(snap.dashboard.own, false);
  assert.equal(snap.dashboard.detail, "Another copy of JobBored is running from ~/Job-Bored (version 0.1.0)");
  assert.deepEqual(snap.dashboard.conflict, {
    kind: "other-jobbored",
    owners: [{ pid: 111, command: "node", cwd: `${HOME}/Job-Bored` }],
    version: "0.1.0",
    runtime: "desktop",
    responder: { pid: 111, command: "node", cwd: `${HOME}/Job-Bored`, address: `127.0.0.1:${PORTS.dashboard}` },
    // No build fingerprint: identified only as "a JobBored", so never offered a stop (Sol B2).
    stoppable: false,
  });
  assert.equal(snap.api.conflict?.stoppable, true, "an older app that names its build can be offered a stop");
  assert.equal(snap.api.state, "conflict");
  assert.equal(snap.api.conflict?.kind, "other-jobbored");
  assert.equal(snap.api.own, false);
  assert.equal(snap.worker.state, "running", "a free port still gets our own child");
  assert.deepEqual(w.spawned.map((s) => s.args[0]), ["--experimental-strip-types"]);
  await sup.stop();
  assert.ok(!w.kills.some((k) => k.pid === 111 || k.pid === 112), "never signalled");
  assert.equal(w.ports.get(PORTS.dashboard)?.pid, 111);
  assert.equal(w.ports.get(PORTS.api)?.pid, 112);
});

test("W3-S1: a stale JobBored that appears later is not attached to by the monitor", async () => {
  // Another app held the worker port at start; it quits and an old copy of
  // JobBored (a LaunchAgent from a past install) takes the port.
  const w = world();
  w.ports.set(PORTS.worker, { kind: "foreign", pid: 222, command: "hermes" });
  const sup = supervisorFor(w);
  await sup.start();
  assert.equal(sup.snapshot().worker.conflict?.kind, "other-app");
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 909, command: "node", cwd: `${HOME}/old-checkout`, build: OLDER });
  await sup.checkNow();
  assert.equal(sup.snapshot().worker.state, "conflict");
  assert.equal(sup.snapshot().worker.conflict?.kind, "other-jobbored");
  assert.equal(sup.snapshot().worker.detail, "Another copy of JobBored is running from ~/old-checkout (version unknown)");
  // Our attached same-build orphan leaves and a stale copy takes its place.
  const w2 = world();
  w2.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node", build: OURS });
  const sup2 = supervisorFor(w2);
  await sup2.start();
  assert.equal(sup2.snapshot().worker.state, "attached");
  w2.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 910, command: "node", build: OLDER });
  await sup2.checkNow();
  assert.equal(sup2.snapshot().worker.state, "conflict");
  assert.equal(sup2.snapshot().worker.own, false);
  await sup.stop();
  await sup2.stop();
  assert.ok(![...w.kills, ...w2.kills].some((k) => k.pid === 909 || k.pid === 910 || k.pid === 222));
  assert.equal(w.spawned.filter((s) => s.args[0] === "--experimental-strip-types").length, 0, "never spawned over it");
});

test("W3-S1: an API with our fingerprint and workflow: false is failed, with the dossier reason", async () => {
  const w = world({ apiWorkflow: false });
  const sup = supervisorFor(w);
  await sup.start();
  const snap = sup.snapshot();
  assert.equal(snap.api.state, "failed");
  assert.equal(snap.api.detail, "the dossier service did not start");
  assert.equal(snap.api.own, false);
  assert.equal(snap.dashboard.state, "running");
  await sup.stop();
  // Someone else's broken same-build API (an orphan) is a conflict, not ours.
  const w2 = world();
  w2.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 444, command: "JobBored", build: OURS, workflow: false });
  const sup2 = supervisorFor(w2);
  await sup2.start();
  assert.equal(sup2.snapshot().api.state, "conflict");
  await sup2.stop();
  assert.ok(!w2.kills.some((k) => k.pid === 444));
});

test("W3-S1: a supervisor built without desktopBuild still fingerprints its children from appRoot", async () => {
  const w = world();
  const sup = supervisorFor(w, { desktopBuild: undefined });
  const { readBuildFingerprint } = await import("../identity.mjs");
  const expected = readBuildFingerprint(REPO, "0.1.0");
  assert.equal(sup.desktopBuild, expected);
  await sup.start();
  assert.equal(sup.snapshot().api.state, "running");
  assert.ok(w.spawned.every((s) => s.opts.env.JOBBORED_DESKTOP_BUILD === expected));
  await sup.stop();
  // ...and so never attaches to a stranger by leaving it out.
  const w2 = world();
  w2.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node" });
  const sup2 = supervisorFor(w2, { desktopBuild: undefined });
  await sup2.start();
  assert.equal(sup2.snapshot().worker.state, "conflict");
  await sup2.stop();
});

test("R22: a foreign owner is named in a conflict and never killed; the rest still start", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "foreign", pid: 222, command: "hermes" });
  w.ports.set(PORTS.dashboard, { kind: "raw", pid: 333, command: "python3.12" });
  const sup = supervisorFor(w);
  await sup.start();
  const snap = sup.snapshot();
  assert.equal(snap.worker.state, "conflict");
  assert.equal(snap.worker.detail, `Port ${PORTS.worker} is in use by hermes (pid 222)`);
  assert.equal(snap.dashboard.state, "conflict");
  assert.equal(snap.dashboard.detail, `Port ${PORTS.dashboard} is in use by python3.12 (pid 333)`);
  assert.equal(snap.api.state, "running");
  assert.deepEqual(w.spawned.map((s) => s.args[0]), ["index.mjs"]);
  await sup.stop();
  assert.ok(!w.kills.some((k) => k.pid === 222 || k.pid === 333));
  assert.equal(w.ports.get(PORTS.worker)?.pid, 222);
});

test("F4: a crashing child restarts with backoff, then gives up on budget", async () => {
  const w = world({ crashOnSpawn: (service) => service === "api" });
  const sup = supervisorFor(w, { restartBudget: { max: 3, windowMs: 60_000 } });
  await sup.start();
  for (let i = 0; i < 50 && sup.snapshot().api.state !== "failed"; i += 1) await tick(10);
  const apiSpawns = w.spawned.filter((s) => s.args[0] === "index.mjs").length;
  assert.equal(sup.snapshot().api.state, "failed");
  assert.equal(apiSpawns, 4, "first spawn plus 3 budgeted restarts");
  assert.match(sup.snapshot().api.detail, /stopped after 3 restarts/);
  assert.equal(sup.snapshot().dashboard.state, "running");
  await sup.stop();
});

test("F4: restart() gives a failed service a fresh budget", async () => {
  let crash = true;
  const w = world({ crashOnSpawn: (service) => service === "api" && crash });
  const sup = supervisorFor(w, { restartBudget: { max: 1, windowMs: 60_000 } });
  await sup.start();
  for (let i = 0; i < 50 && sup.snapshot().api.state !== "failed"; i += 1) await tick(10);
  crash = false;
  await sup.restart();
  assert.equal(sup.snapshot().api.state, "running");
  await sup.stop();
});

test("F4: a child signalled by someone else, replaced by a healthy JobBored, is attached (no respawn)", async () => {
  const w = world();
  const sup = supervisorFor(w);
  await sup.start();
  const worker = w.spawned.find((s) => s.args[0] === "--experimental-strip-types");
  // The dashboard's full-boot SIGTERMs the worker and starts its own, which
  // inherits the dashboard's env and so echoes this build's fingerprint.
  worker?.child.exit(null, "SIGTERM");
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 777, command: "JobBored", build: OURS });
  await tick(80);
  assert.equal(sup.snapshot().worker.state, "attached");
  assert.equal(w.spawned.length, 3);
  await sup.stop();
  assert.ok(!w.kills.some((k) => k.pid === 777));
});

test("stop() signals only its own children, and they exit", async () => {
  const w = world();
  w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "node", build: OURS, workflow: true });
  const sup = supervisorFor(w);
  await sup.start();
  const own = w.spawned.map((s) => s.child.pid).sort();
  await sup.stop();
  assert.deepEqual(w.kills.map((k) => k.pid).sort(), own);
  assert.ok(w.kills.every((k) => k.signal === "SIGTERM"));
  assert.ok(w.spawned.every((s) => s.child.signalCode === "SIGTERM"));
  assert.equal(sup.snapshot().dashboard.state, "stopped");
  assert.equal(w.ports.get(PORTS.api)?.pid, 112);
  await tick(60);
  assert.equal(w.spawned.length, 2, "nothing respawns after stop");
});

test("stop() escalates to SIGKILL for a child that ignores SIGTERM", async () => {
  const w = world();
  const sup = supervisorFor(w, {
    killChild: (/** @type {any} */ child, /** @type {string} */ signal) => {
      w.kills.push({ pid: child.pid, signal });
      if (signal === "SIGKILL") child.exit(null, "SIGKILL");
    },
  });
  await sup.start();
  await sup.stop();
  const signals = w.kills.map((k) => k.signal);
  assert.equal(signals.filter((s) => s === "SIGTERM").length, 3);
  assert.equal(signals.filter((s) => s === "SIGKILL").length, 3);
});

test("concurrent start() calls spawn each server once", async () => {
  const w = world({ spawnHealthyAfterMs: 15 });
  const sup = supervisorFor(w);
  await Promise.all([sup.start(), sup.start(), sup.start()]);
  assert.equal(w.spawned.length, 3);
  await sup.stop();
});

test("R19: when an attached JobBored goes away, the monitor takes the free port over", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node", build: OURS });
  const sup = supervisorFor(w);
  await sup.start();
  assert.equal(sup.snapshot().worker.state, "attached");
  w.ports.delete(PORTS.worker);
  await sup.checkNow();
  await tick(20);
  assert.equal(sup.snapshot().worker.state, "running");
  assert.equal(w.spawned.filter((s) => s.args[0] === "--experimental-strip-types").length, 1);
  await sup.stop();
});

test("a spawn that throws marks the service failed without crashing the supervisor", async () => {
  const w = world();
  const sup = supervisorFor(w, {
    spawn: () => {
      throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    },
  });
  await sup.start();
  assert.equal(sup.snapshot().dashboard.state, "failed");
  assert.match(sup.snapshot().dashboard.detail, /ENOENT/);
  await sup.stop();
});

test("onChange reports every state move", async () => {
  const w = world();
  /** @type {string[]} */
  const seen = [];
  const sup = supervisorFor(w, { onChange: (/** @type {any} */ snap) => seen.push(snap.api.state) });
  await sup.start();
  await sup.stop();
  assert.ok(seen.includes("starting"));
  assert.ok(seen.includes("running"));
  assert.equal(seen.at(-1), "stopped");
});

test("invalid options throw before anything spawns", () => {
  const w = world();
  assert.throws(() => supervisorFor(w, { appRoot: "relative" }), TypeError);
  assert.throws(() => supervisorFor(w, { ports: { dashboard: 1, api: 1, worker: 2 } }), TypeError);
  assert.throws(() => supervisorFor(w, { execPath: "JobBored" }), TypeError);
  assert.equal(w.spawned.length, 0);
});

test("decideSupervisorExit: ours → stop; healthy replacement → attach; else respawn until budget", () => {
  assert.equal(decideSupervisorExit({ initiatedByUs: true, replacementHealthy: true, budgetLeft: true }), "stop");
  assert.equal(decideSupervisorExit({ initiatedByUs: false, replacementHealthy: true, budgetLeft: false }), "attach");
  assert.equal(decideSupervisorExit({ initiatedByUs: false, replacementHealthy: false, foreignOwner: true, budgetLeft: true }), "conflict");
  assert.equal(decideSupervisorExit({ initiatedByUs: false, replacementHealthy: false, budgetLeft: true }), "respawn");
  assert.equal(decideSupervisorExit({ initiatedByUs: false, replacementHealthy: false, budgetLeft: false }), "give_up");
});

test("parseLsofFields reads -F pc / -F n / -F pcn output, every listening address per process", () => {
  assert.deepEqual(parseLsofFields("p222\nchermes\np333\ncpython3.12\n"), [
    { pid: 222, command: "hermes", names: [] },
    { pid: 333, command: "python3.12", names: [] },
  ]);
  assert.deepEqual(parseLsofFields("p222\nfcwd\nn/Users/x/Job Bored\n"), [{ pid: 222, name: "/Users/x/Job Bored", names: ["/Users/x/Job Bored"] }]);
  assert.deepEqual(parseLsofFields("p222\ncnode\nf20\nn127.0.0.1:8080\nf21\nn[::1]:8080\n"), [
    { pid: 222, command: "node", name: "127.0.0.1:8080", names: ["127.0.0.1:8080", "[::1]:8080"] },
  ]);
  assert.deepEqual(parseLsofFields(""), []);
  assert.deepEqual(parseLsofFields("pNaN\ncx\n"), []);
});

test("F4: start() resolves only after a boot-time crash is handled (no stale 'starting')", async () => {
  const w = world({ crashOnSpawn: (service) => service === "worker" });
  const sup = supervisorFor(w, { restartBudget: { max: 0, windowMs: 1 } });
  await sup.start();
  assert.equal(sup.snapshot().worker.state, "failed");
  await sup.stop();
});

test("B5: a worker respawn re-resolves its env, so a secret saved by setup takes effect", async () => {
  let secret = "old-secret";
  const wrapped = {
    ...runtimeEnv,
    resolveWorkerEnv: (/** @type {any} */ opts) => {
      const spec = runtimeEnv.resolveWorkerEnv(opts);
      return { ...spec, env: { ...spec.env, BROWSER_USE_DISCOVERY_WEBHOOK_SECRET: secret } };
    },
  };
  const w = world();
  const sup = supervisorFor(w, { runtimeEnv: wrapped });
  await sup.start();
  const workerSpawns = () => w.spawned.filter((s) => s.args[0] === "--experimental-strip-types");
  assert.equal(workerSpawns()[0].opts.env.BROWSER_USE_DISCOVERY_WEBHOOK_SECRET, "old-secret");
  // Setup writes a new secret, then stops the app's worker for a respawn.
  secret = "new-secret";
  workerSpawns()[0].child.exit(null, "SIGTERM");
  for (let i = 0; i < 50 && workerSpawns().length < 2; i += 1) await tick(10);
  assert.equal(workerSpawns().length, 2);
  assert.equal(workerSpawns()[1].opts.env.BROWSER_USE_DISCOVERY_WEBHOOK_SECRET, "new-secret");
  await sup.stop();
});

test("W3-S2/W3-F: a windowed app tells its servers so, and only the API and worker children get the timer's secret", async () => {
  const w = world();
  const token = "tok_0123456789abcdefABCDEF-_xyz";
  const sup = supervisorFor(w, { desktopWindow: true, autopilotToken: token });
  await sup.start();
  const byEntry = Object.fromEntries(w.spawned.map((s) => [s.args[0], s.opts.env]));
  for (const env of Object.values(byEntry)) assert.equal(env.JOBBORED_DESKTOP_WINDOW, "1");
  assert.equal(byEntry["index.mjs"].JOBBORED_AUTOPILOT_TOKEN, token);
  assert.equal(byEntry["dev-server.mjs"].JOBBORED_AUTOPILOT_TOKEN, undefined);
  assert.equal(byEntry["--experimental-strip-types"].JOBBORED_AUTOPILOT_TOKEN, token);
  await sup.stop();
});

test("W3-S2: without the window option no child claims a window", async () => {
  const w = world();
  const sup = supervisorFor(w);
  await sup.start();
  for (const s of w.spawned) {
    assert.equal(s.opts.env.JOBBORED_DESKTOP_WINDOW, undefined);
    assert.equal(s.opts.env.JOBBORED_AUTOPILOT_TOKEN, undefined);
  }
  await sup.stop();
});

// ---- D-5: stopForeign, only after the owner's click -------------------------

/** A signal recorder that frees the port the way a real SIGTERM would. */
function signaller(/** @type {ReturnType<typeof world>} */ w, { frees = true, comesBack = false } = {}) {
  const sent = /** @type {{ pid: number, signal: string }[]} */ ([]);
  return {
    sent,
    signalProcess(/** @type {number} */ pid, /** @type {string} */ signal) {
      sent.push({ pid, signal });
      for (const [port, l] of w.ports) {
        if (l.pid !== pid || !frees) continue;
        const was = l;
        w.ports.delete(port);
        // A LaunchAgent-style copy that restarts itself a moment later.
        if (comesBack) setTimeout(() => w.ports.set(port, { ...was, pid: pid + 1 }), 1);
      }
    },
  };
}

test("D-5 stopForeign: another JobBored, identified again by its fingerprint, gets one SIGTERM, then the app starts its own", async () => {
  const w = world();
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", cwd: `${HOME}/Job-Bored`, build: OLDER, version: "0.1.0" });
  const sig = signaller(w);
  const lines = /** @type {string[]} */ ([]);
  const sup = supervisorFor(w, { signalProcess: sig.signalProcess, log: (/** @type {string} */ l) => lines.push(l) });
  await sup.start();
  assert.equal(sup.snapshot().dashboard.conflict?.kind, "other-jobbored");
  assert.deepEqual(sig.sent, [], "nothing is signalled before the click");
  const result = await sup.stopForeign("dashboard", sup.snapshot().dashboard.conflict?.responder);
  assert.equal(result.ok, true);
  assert.deepEqual(sig.sent, [{ pid: 111, signal: "SIGTERM" }], "one SIGTERM to the pid on the port; never a group, never SIGKILL");
  assert.equal(sup.snapshot().dashboard.state, "running");
  assert.equal(sup.snapshot().dashboard.own, true);
  assert.ok(lines.some((l) => l.includes("pid 111") && l.includes("~/Job-Bored")), "pid, command and cwd are logged");
  await sup.stop();
});

test("Sol B2: only the one process that answered on 127.0.0.1 is signalled; an unrelated listener on another address of the port never is", async () => {
  const w = world();
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", cwd: `${HOME}/Job-Bored`, build: OLDER, version: "0.1.0" });
  // Another app on the IPv6 loopback of the same port: present throughout, never probed.
  w.extra.set(PORTS.dashboard, [{ pid: 4444, command: "unrelated", address: `[::1]:${PORTS.dashboard}` }]);
  const sig = signaller(w);
  const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
  await sup.start();
  const shown = sup.snapshot().dashboard.conflict;
  await sup.stopForeign("dashboard", shown?.responder);
  assert.deepEqual(sig.sent, [{ pid: 111, signal: "SIGTERM" }], "the IPv6 listener (pid 4444) is never signalled");
  assert.equal(shown?.responder?.pid, 111, "the dialog names the process that answered");
  await sup.stop();
});

test("Sol B2: a responder without this product's fingerprint is never signalled, and the dialog offers no stop", async () => {
  const w = world();
  // A source checkout or an older JobBored: healthy, but no desktopBuild fingerprint.
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", cwd: `${HOME}/Job-Bored`, version: "0.1.0" });
  const sig = signaller(w);
  const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
  await sup.start();
  const conflict = sup.snapshot().dashboard.conflict;
  const result = await sup.stopForeign("dashboard", { pid: 111, command: "node", cwd: `${HOME}/Job-Bored` });
  assert.deepEqual(sig.sent, [], "a responder with no build fingerprint is never signalled");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unverified");
  assert.equal(conflict?.kind, "other-jobbored");
  assert.equal(conflict?.stoppable, false, "not identified by fingerprint: the stop action is withheld");
  await sup.stop();
});

test("Sol B2: two processes on the answering address, or a different process at the click, get no signal", async () => {
  {
    const w = world();
    w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "JobBored", build: OLDER, workflow: true });
    w.extra.set(PORTS.api, [{ pid: 5555, command: "sharer", address: `127.0.0.1:${PORTS.api}` }]);
    const sig = signaller(w);
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    const stoppable = sup.snapshot().api.conflict?.stoppable;
    const result = await sup.stopForeign("api", { pid: 112, command: "JobBored" });
    assert.deepEqual(sig.sent, [], "two listeners on the answering address: neither is signalled");
    assert.equal(result.reason, "ambiguous");
    assert.equal(stoppable, false, "ambiguous: who answered cannot be told apart");
    await sup.stop();
  }
  {
    const w = world();
    w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "JobBored", build: OLDER, workflow: true });
    const sig = signaller(w);
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    const shown = sup.snapshot().api.conflict?.responder;
    // Between the dialog and the click, another copy took the port.
    w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 777, command: "JobBored", build: OLDER, workflow: true });
    const result = await sup.stopForeign("api", shown);
    assert.equal(result.reason, "changed");
    assert.deepEqual(sig.sent, [], "the process the owner was shown is not the one there now");
    await sup.stop();
  }
});

test("D-5 stopForeign: another app, a port that changed hands, or our own server is never signalled", async () => {
  {
    const w = world();
    w.ports.set(PORTS.worker, { kind: "foreign", pid: 222, command: "hermes" });
    const sig = signaller(w);
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    assert.deepEqual(await sup.stopForeign("worker"), { ok: false, reason: "not-jobbored", stopped: [] });
    assert.deepEqual(sig.sent, []);
    await sup.stop();
  }
  {
    // Another JobBored at start; by the time of the click a different app holds the port.
    const w = world();
    w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 112, command: "JobBored", build: OLDER, workflow: true });
    const sig = signaller(w);
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    w.ports.set(PORTS.api, { kind: "foreign", pid: 333, command: "python3" });
    assert.equal((await sup.stopForeign("api")).reason, "not-jobbored");
    assert.deepEqual(sig.sent, []);
    await sup.stop();
  }
  {
    // Our own running child is never a target.
    const w = world();
    const sig = signaller(w);
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    assert.equal((await sup.stopForeign("dashboard")).reason, "not-jobbored");
    assert.deepEqual(sig.sent, []);
    await sup.stop();
  }
});

test("D-5 stopForeign: a copy that does not stop, or starts again by itself, is reported", async () => {
  {
    const w = world();
    w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", build: OLDER, version: "0.1.0" });
    const sig = signaller(w, { frees: false });
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess, timing: { pollMs: 2, healthTimeoutMs: 500, attachRetryMs: 5, replacementGraceMs: 30, backoffBaseMs: 2, backoffMaxMs: 10, stopTimeoutMs: 50, monitorIntervalMs: 0, foreignStopWaitMs: 40 } });
    await sup.start();
    const result = await sup.stopForeign("dashboard", sup.snapshot().dashboard.conflict?.responder);
    assert.equal(result.reason, "still-held");
    assert.deepEqual(sig.sent, [{ pid: 111, signal: "SIGTERM" }], "asked once, never escalated");
    await sup.stop();
  }
  {
    // Our child cannot bind the port the copy took back, and exits.
    const w = world({ crashOnSpawn: (service) => service === "dashboard" });
    w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 111, command: "node", build: OLDER, version: "0.1.0" });
    const sig = signaller(w, { comesBack: true });
    const sup = supervisorFor(w, { signalProcess: sig.signalProcess });
    await sup.start();
    const result = await sup.stopForeign("dashboard", sup.snapshot().dashboard.conflict?.responder);
    assert.equal(result.reason, "came-back");
    assert.equal(sig.sent.length, 1, "the copy that came back is not signalled again without a new click");
    await sup.stop();
  }
});

test("Sol B2: responderOf picks the socket a 127.0.0.1 connection reaches, and nothing when two processes share it", async () => {
  const { responderOf } = await import("../supervisor.mjs");
  const own = (pid, ...addresses) => ({ pid, command: `p${pid}`, addresses });
  assert.equal(responderOf([own(1, "[::1]:8080"), own(2, "127.0.0.1:8080")], 8080)?.pid, 2);
  assert.equal(responderOf([own(1, "*:8080"), own(2, "127.0.0.1:8080")], 8080)?.pid, 2, "the specific address wins over a wildcard");
  assert.equal(responderOf([own(1, "*:8080"), own(3, "[::1]:8080")], 8080)?.address, "*:8080");
  assert.equal(responderOf([own(1, "127.0.0.1:8080"), own(2, "127.0.0.1:8080")], 8080), null);
  assert.equal(responderOf([own(1, "[::1]:8080")], 8080), null, "an IPv6-only listener never answered the IPv4 probe");
  assert.equal(responderOf([{ pid: 5, command: "x" }], 8080), null, "no addresses, no identity");
});

// ---- Sol B1, B7: a same-build server must prove it belongs to THIS launch ---

const THIS_LAUNCH_TOKEN = "this-launch-timer-token-0123456789abcdef";
const EARLIER_TOKEN = "earlier-launch-timer-token-0123456789abc";
const THIS_LAUNCH_KEY = "this-launch-dashboard-key-0123456789abcd";
const EARLIER_KEY = "earlier-launch-dashboard-key-0123456789a";

test("Sol B7: after a crash, a same-build API holding the earlier launch's token is not ours; closing it on the click brings up one that takes tonight's claim", async () => {
  const w = world();
  // The crashed launch's API: this very build, healthy, dossier mounted, but its token is the old one.
  w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 4100, command: "JobBored", cwd: "/", build: OURS, workflow: true, secret: EARLIER_TOKEN });
  const sig = signaller(w);
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY, signalProcess: sig.signalProcess });
  await sup.start();
  const api = sup.snapshot().api;
  assert.notEqual(api.state, "attached", "the orphan is never attached as this launch's API");
  assert.equal(api.own, false, "the nightly timer must not treat it as usable");
  assert.equal(api.conflict?.kind, "other-jobbored");
  assert.equal(api.conflict?.stale, true, "named as an earlier launch of this JobBored");
  assert.equal(api.conflict?.stoppable, true, "it names this build, so the owner may close it");
  assert.match(api.detail, /An earlier launch of this JobBored is still running/);
  assert.equal(await sup.proveOwn("api"), false);
  // The owner clicks "Close the other copy": the app replaces it with a child of this launch.
  const result = await sup.stopForeign("api", api.conflict?.responder);
  assert.equal(result.ok, true);
  assert.deepEqual(sig.sent, [{ pid: 4100, signal: "SIGTERM" }]);
  const now = sup.snapshot().api;
  assert.equal(now.state, "running");
  assert.equal(now.own, true);
  assert.equal(await sup.proveOwn("api"), true, "the API on the port now holds this launch's token");
  const child = w.spawned.find((x) => x.args[0] === "index.mjs");
  assert.equal(child?.opts.env.JOBBORED_AUTOPILOT_TOKEN, THIS_LAUNCH_TOKEN, "the replacement takes this launch's nightly claim");
  await sup.stop();
});

test("Sol B1: a same-build dashboard that cannot prove this launch's key is another copy, never the window's dashboard", async () => {
  const w = world();
  w.ports.set(PORTS.dashboard, { kind: "jobbored", service: "dashboard", pid: 4200, command: "JobBored", build: OURS, secret: EARLIER_KEY });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const dash = sup.snapshot().dashboard;
  assert.equal(dash.own, false);
  assert.equal(dash.conflict?.stale, true);
  assert.equal(await sup.proveOwn("dashboard"), false, "main's last check before a load says no");
  await sup.stop();
  // The dashboard this launch started proves it, and only it gets the key.
  const w2 = world();
  const sup2 = supervisorFor(w2, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup2.start();
  assert.equal(sup2.snapshot().dashboard.state, "running");
  assert.equal(await sup2.proveOwn("dashboard"), true);
  for (const { args, opts } of w2.spawned) {
    assert.equal(opts.env.JOBBORED_DESKTOP_LAUNCH_KEY, args[0] === "dev-server.mjs" ? THIS_LAUNCH_KEY : undefined, `${args[0]}: only the dashboard holds the launch key`);
  }
  // A stranger that echoes the build but answers with no proof at all is not ours either.
  w2.ports.get(PORTS.dashboard).secret = undefined;
  assert.equal(await sup2.proveOwn("dashboard"), false);
  await sup2.stop();
});

test("Sol B1, B7: without a launch secret (source-mode drivers, older callers) the fingerprint alone still decides", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node", build: OURS });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  // A worker build that cannot answer the challenge is still attached by fingerprint (not own: see r5 below).
  assert.equal(sup.snapshot().worker.state, "attached");
  await sup.stop();
});

// ---- WAVE7 item 7: whose worker the nightly search may use ----------------------------
// The timer asks the worker to search only when `snapshot().worker.own === true`, and the request carries a
// fresh Google access token. The worker cannot answer a launch challenge (another session's code), so only a
// child this launch spawned may count as ours; a same-build worker left by an earlier launch is attached and
// left alone, but it is not ours to hand a token to.

test("WAVE7 item 7: a worker child this app spawned is own: true, so the nightly search runs", async () => {
  const w = world();
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const spawnedWorker = w.spawned.find((x) => x.args[0] === "--experimental-strip-types");
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "running");
  assert.equal(worker.pid, spawnedWorker?.child.pid);
  assert.equal(worker.own, true, "the timer's gate (own === true) lets the search run");
  assert.equal(spawnedWorker?.opts.env.JOBBORED_AUTOPILOT_TOKEN, THIS_LAUNCH_TOKEN, "it holds this launch's token");
  await sup.stop();
  assert.equal(sup.snapshot().worker.own, false, "a stopped worker is not ours to use");
});

test("WAVE7 item 7: a worker child that crashed and was respawned by this app is still own: true", async () => {
  const w = world();
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const first = w.spawned.find((x) => x.args[0] === "--experimental-strip-types");
  first?.child.exit(1, null);
  for (let i = 0; i < 100; i += 1) {
    const snap = sup.snapshot().worker;
    if (snap.state === "running" && snap.pid !== first?.child.pid) break;
    await tick(5);
  }
  const workers = w.spawned.filter((x) => x.args[0] === "--experimental-strip-types");
  assert.equal(workers.length, 2, "the crash was answered with a new child");
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "running");
  assert.equal(worker.pid, workers[1].child.pid);
  assert.equal(worker.own, true);
  await sup.stop();
});

test("WAVE7 item 7: a same-build worker left by an earlier launch is attached, never own", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4300, command: "node", cwd: "/", build: OURS });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "attached", "it is still not double-spawned");
  assert.equal(worker.pid, 4300);
  assert.equal(worker.own, false, "the nightly search is not sent to it");
  assert.equal(w.spawned.filter((x) => x.args[0] === "--experimental-strip-types").length, 0);
  assert.equal(sup.snapshot().api.own, true, "the API this launch spawned is still ours");
  await sup.stop();
  assert.ok(!w.kills.some((k) => k.pid === 4300), "the leftover is never signalled");
});

test("WAVE7 item 7: without launch secrets (source mode) an attached worker is not own either", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 113, command: "node", build: OURS });
  const sup = supervisorFor(w);
  await sup.start();
  assert.equal(sup.snapshot().worker.state, "attached");
  assert.equal(sup.snapshot().worker.own, false);
  await sup.stop();
});

test("WAVE7 item 7: our worker replaced by another same-build worker after a signal is attached, not own", async () => {
  const w = world();
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  assert.equal(sup.snapshot().worker.own, true);
  const first = w.spawned.find((x) => x.args[0] === "--experimental-strip-types");
  first?.child.exit(null, "SIGTERM");
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 777, command: "JobBored", build: OURS });
  for (let i = 0; i < 100 && sup.snapshot().worker.state !== "attached"; i += 1) await tick(5);
  assert.equal(sup.snapshot().worker.state, "attached");
  assert.equal(sup.snapshot().worker.own, false, "a process this launch did not start gets no Google token");
  await sup.stop();
});

// ---- NIGHTLY-SEARCH-CONTRACT r5: the worker answers the launch challenge with the per-launch timer token ----
// Its proof decides only whether an ATTACHED worker is ours for the nightly search. A worker build that cannot
// answer (the worker at this train's head) is attached exactly as before and stays not own; nothing else moves.

/** Records the launch challenge each worker probe carried. @param {ReturnType<typeof world>} w */
function watchWorkerChallenges(w) {
  /** @type {(string | undefined)[]} */
  const seen = [];
  const inner = w.fetchImpl;
  w.fetchImpl = async (url, init = {}) => {
    if (new URL(url).port === String(PORTS.worker)) seen.push(init.headers?.[LAUNCH_CHALLENGE_HEADER]);
    return inner(url, init);
  };
  return seen;
}

test("r5: an attached same-build worker that proves this launch's token under the worker label is own: true", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4400, command: "node", cwd: "/", build: OURS, secret: THIS_LAUNCH_TOKEN, proofLabel: LAUNCH_PROOF_LABEL_WORKER });
  const challenges = watchWorkerChallenges(w);
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "attached");
  assert.equal(worker.pid, 4400);
  assert.equal(worker.own, true, "it proved this launch's token, so the nightly search may use it");
  assert.ok(challenges.length > 0 && challenges.every((c) => typeof c === "string" && /^[A-Za-z0-9_-]{22,128}$/.test(c)), "every worker probe carries a fresh challenge in the worker's nonce shape");
  assert.equal(new Set(challenges).size, challenges.length, "a challenge is never reused");
  assert.equal(w.spawned.filter((x) => x.args[0] === "--experimental-strip-types").length, 0);
  await sup.stop();
  assert.ok(!w.kills.some((k) => k.pid === 4400), "an attached worker is never signalled");
});

test("r5: an attached same-build worker that answers with another launch's token stays attached and not own", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4401, command: "node", cwd: "/", build: OURS, secret: EARLIER_TOKEN, proofLabel: LAUNCH_PROOF_LABEL_WORKER });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "attached", "no conflict dialog: it is attached as before");
  assert.equal(worker.detail, "Running from / (pid 4401)");
  assert.equal(worker.conflict, undefined);
  assert.equal(worker.own, false, "a wrong proof gets no Google token");
  assert.equal(w.spawned.filter((x) => x.args[0] === "--experimental-strip-types").length, 0);
  await sup.stop();
});

test("r5: a worker that sends no launchProof at all is attached exactly as before and is not own; nothing else changes", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4402, command: "node", cwd: "/", build: OURS });
  /** @type {string[]} */
  const lines = [];
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY, log: (/** @type {string} */ l) => lines.push(l) });
  await sup.start();
  const snap = sup.snapshot();
  assert.equal(snap.worker.state, "attached");
  assert.equal(snap.worker.detail, "Running from / (pid 4402)");
  assert.equal(snap.worker.conflict, undefined);
  assert.equal(snap.worker.own, false);
  assert.deepEqual(lines.filter((l) => l.startsWith("worker:")), ["worker: attached (Running from / (pid 4402))"]);
  assert.equal(snap.dashboard.state, "running");
  assert.equal(snap.api.state, "running");
  assert.equal(snap.api.own, true);
  assert.equal(w.spawned.length, 2, "the dashboard and API are spawned; the worker is not");
  await sup.checkNow();
  assert.equal(sup.snapshot().worker.state, "attached", "the monitor leaves it attached");
  assert.equal(sup.snapshot().worker.own, false);
  await sup.stop();
});

test("r5: a worker child this app spawned is own: true whether or not its build answers the challenge", async () => {
  for (const workerProves of [false, true]) {
    const w = world({ workerProves });
    const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
    await sup.start();
    const worker = sup.snapshot().worker;
    assert.equal(worker.state, "running", `workerProves=${workerProves}`);
    assert.equal(worker.own, true, `workerProves=${workerProves}`);
    await sup.checkNow();
    assert.equal(sup.snapshot().worker.state, "running", "the monitor's health check still passes");
    await sup.stop();
  }
});

test("r5: an attached worker that proved, replaced by one that cannot, is no longer own on the next check", async () => {
  const w = world();
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4403, command: "node", build: OURS, secret: THIS_LAUNCH_TOKEN, proofLabel: LAUNCH_PROOF_LABEL_WORKER });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  assert.equal(sup.snapshot().worker.own, true);
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4404, command: "node", build: OURS, secret: EARLIER_TOKEN, proofLabel: LAUNCH_PROOF_LABEL_WORKER });
  await sup.checkNow();
  assert.equal(sup.snapshot().worker.state, "attached");
  assert.equal(sup.snapshot().worker.own, false);
  await sup.stop();
});

// ---- Domain separation: the worker and the API hold the same token, so neither's proof stands for the other ----

test("worker label: an attached worker relaying the API's proof (same token, same nonce, API label) is not own", async () => {
  const w = world();
  // The oracle relay: a process on the worker port forwards the app's challenge to the real API and returns its answer.
  w.ports.set(PORTS.worker, { kind: "jobbored", service: "worker", pid: 4500, command: "node", cwd: "/", build: OURS, secret: THIS_LAUNCH_TOKEN, proofLabel: LAUNCH_PROOF_LABEL });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const worker = sup.snapshot().worker;
  assert.equal(worker.state, "attached", "attached by fingerprint as before");
  assert.equal(worker.own, false, "the API's answer is no worker proof: no Google token goes to it");
  assert.equal(sup.snapshot().api.own, true);
  await sup.stop();
});

test("worker label: an API answering with the worker-label proof is not accepted as this launch's API", async () => {
  const w = world();
  w.ports.set(PORTS.api, { kind: "jobbored", service: "api", pid: 4501, command: "JobBored", cwd: "/", build: OURS, workflow: true, secret: THIS_LAUNCH_TOKEN, proofLabel: LAUNCH_PROOF_LABEL_WORKER });
  const sup = supervisorFor(w, { autopilotToken: THIS_LAUNCH_TOKEN, launchKey: THIS_LAUNCH_KEY });
  await sup.start();
  const api = sup.snapshot().api;
  assert.notEqual(api.state, "attached");
  assert.equal(api.own, false, "the worker's answer is no API proof");
  assert.equal(api.conflict?.stale, true, "named as an earlier launch of this JobBored, as any unproven same-build API is");
  assert.equal(await sup.proveOwn("api"), false);
  await sup.stop();
});

test("worker label: the two labels differ, and the default label is the one the dashboard and API prove under", () => {
  assert.notEqual(LAUNCH_PROOF_LABEL_WORKER, LAUNCH_PROOF_LABEL);
  const challenge = "c".repeat(32);
  assert.equal(expectedLaunchProof(THIS_LAUNCH_TOKEN, challenge), launchProof(THIS_LAUNCH_TOKEN, challenge));
  assert.notEqual(expectedLaunchProof(THIS_LAUNCH_TOKEN, challenge, LAUNCH_PROOF_LABEL_WORKER), launchProof(THIS_LAUNCH_TOKEN, challenge));
});
