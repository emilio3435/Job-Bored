/**
 * Runs and watches JobBored's three servers for the desktop app (GFX F4,
 * R19, R22). Electron-free: spawn, fetch and lsof are injected, so the tests
 * drive it against a fake port world.
 *
 * For each server:
 *   1. Probe its port. A healthy JobBored that echoes THIS build's
 *      fingerprint is ATTACHED to, never doubled (identity.mjs). The
 *      dashboard and the API must also prove this launch's secret (Sol B1,
 *      B7): a same-build orphan of a crashed launch cannot, and is another
 *      copy for the owner to close, never attached as ours.
 *   2. Anything else holding the port is a CONFLICT: another JobBored (a
 *      source checkout, an older app, an old LaunchAgent) or another app,
 *      named through lsof, never signalled on its own. The owner decides
 *      what to do; stopForeign is the one way to stop another JobBored,
 *      and only on the owner's click (decision D-5).
 *   3. A free port gets our own child, spawned straight from runtime-env's
 *      spec: spawn(spec.cmd, spec.args, { cwd, env }), never a shell.
 * A child that dies is replaced by a same-build JobBored on its port,
 * or respawned with backoff until a restart budget runs out. stop() signals
 * only the children this supervisor spawned.
 */

import { spawn as nodeSpawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { classifyHolder, isHealthyBody, readBuildFingerprint, reportedVersion } from "./identity.mjs";
import { LAUNCH_CHALLENGE_HEADER, LAUNCH_PROOF_LABEL, LAUNCH_PROOF_LABEL_WORKER, launchProofMatches, newLaunchChallenge } from "./launch-proof.mjs";
import { runFile } from "./run-file.mjs";

export { isHealthyBody };

export const SERVICE_NAMES = Object.freeze(/** @type {const} */ (["dashboard", "api", "worker"]));
export const DEFAULT_PORTS = Object.freeze({ dashboard: 8080, api: 3847, worker: 8644 });

/** @typedef {"dashboard" | "api" | "worker"} ServiceName */
/** @typedef {"idle" | "starting" | "running" | "attached" | "conflict" | "restarting" | "failed" | "stopped"} ServiceState */
/**
 * `addresses` are the listening addresses lsof reports for that process on
 * the port ("127.0.0.1:8080", "*:8080", "[::1]:8080"); `started` is its
 * start time, so a reused pid is not mistaken for the process shown.
 * @typedef {{ pid: number, command: string, cwd?: string, addresses?: string[], started?: string }} PortOwner
 */
/**
 * `responder` is the one process whose socket answered the probe on
 * 127.0.0.1 (null when that cannot be told apart); `stoppable` is true only
 * when that process is known and answered with a JobBored build fingerprint
 * (Sol B2): only then may the dialog offer to close it.
 * @typedef {{ pid: number, command: string, cwd?: string, address: string, started?: string }} Responder
 * `stale` is true for a server of this very build that could not prove this
 * launch's secret: an orphan of an earlier launch.
 * @typedef {{ kind: "other-jobbored" | "other-app", owners: PortOwner[], version?: string, runtime?: string, responder?: Responder | null, stoppable?: boolean, stale?: boolean }} ServiceConflict
 */
/**
 * `own` is true only for this build's server: our running child, or an
 * attached server that echoed this build's fingerprint (and proved this
 * launch's secret when one is asked). An attached worker is own only when it
 * answered the launch challenge with this launch's token: the nightly search
 * hands it a Google access token (WAVE7 item 7, NIGHTLY-SEARCH-CONTRACT r5);
 * one that cannot answer stays not own. Callers that act on a service (the
 * nightly timer) check it rather than `state`.
 * @typedef {{ state: ServiceState, detail: string, port: number, pid: number | null, restarts: number, own: boolean, conflict?: ServiceConflict }} ServiceSnapshot
 */

const RESOLVER = /** @type {const} */ ({
  dashboard: "resolveDevServerEnv",
  api: "resolveScraperEnv",
  worker: "resolveWorkerEnv",
});

const LABEL = { dashboard: "Dashboard", api: "API", worker: "Discovery worker" };

const DEFAULT_TIMING = {
  pollMs: 250,
  probeTimeoutMs: 2_000,
  healthTimeoutMs: 60_000,
  attachRetryMs: 1_500,
  replacementGraceMs: 5_000,
  backoffBaseMs: 1_000,
  backoffMaxMs: 30_000,
  stopTimeoutMs: 5_000,
  monitorIntervalMs: 15_000,
  /** How long stopForeign waits for another JobBored to let go of its port. */
  foreignStopWaitMs: 5_000,
};

/**
 * What to do after one of our children exits.
 * Mirrors scripts/lib/discovery-worker-policy.mjs decideAfterChildExit for
 * the signal cases (ours → stop, healthy replacement → hold/attach), but a
 * supervisor restarts a crash instead of exiting: that policy's "exit on
 * crash" exists for the npm-dev starter under `concurrently -k`.
 * @param {{ initiatedByUs: boolean, replacementHealthy: boolean, foreignOwner?: boolean, budgetLeft: boolean }} input
 * @returns {"stop" | "attach" | "conflict" | "respawn" | "give_up"}
 */
export function decideSupervisorExit({ initiatedByUs, replacementHealthy, foreignOwner = false, budgetLeft }) {
  if (initiatedByUs) return "stop";
  if (replacementHealthy) return "attach";
  if (foreignOwner) return "conflict";
  return budgetLeft ? "respawn" : "give_up";
}

/**
 * Parses `lsof -F` output into one record per process. `name` is the first
 * name field; `names` every one (a process can listen on several addresses).
 * @param {string} text
 * @returns {Array<{ pid: number, command?: string, name?: string, names: string[] }>}
 */
export function parseLsofFields(text) {
  /** @type {Array<{ pid: number, command?: string, name?: string, names: string[] }>} */
  const out = [];
  /** @type {{ pid: number, command?: string, name?: string, names: string[] } | null} */
  let current = null;
  for (const line of String(text).split("\n")) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      const pid = Number(value);
      current = Number.isInteger(pid) && pid > 0 ? { pid, names: [] } : null;
      if (current) out.push(current);
    } else if (current && tag === "c") {
      current.command = value;
    } else if (current && tag === "n") {
      if (current.name === undefined) current.name = value;
      current.names.push(value);
    }
  }
  return out;
}

/**
 * The one process whose listening socket a connection to 127.0.0.1:port
 * reaches: a socket bound to 127.0.0.1 itself wins over a wildcard one, as
 * the kernel picks. Null when no process, or more than one, fits: then
 * nobody can say which process answered the probe (Sol B2).
 * @param {PortOwner[]} owners
 * @param {number} port
 * @returns {Responder | null}
 */
export function responderOf(owners, port) {
  const on = (/** @type {string} */ address) => owners.filter((o) => Array.isArray(o.addresses) && o.addresses.includes(address));
  const exact = on(`127.0.0.1:${port}`);
  const pick = exact.length ? exact : on(`*:${port}`);
  if (new Set(pick.map((o) => o.pid)).size !== 1) return null;
  const [o] = pick;
  return {
    pid: o.pid,
    command: o.command,
    ...(o.cwd ? { cwd: o.cwd } : {}),
    address: exact.length ? `127.0.0.1:${port}` : `*:${port}`,
    ...(o.started ? { started: o.started } : {}),
  };
}

/** A JobBored that names its build (identity.mjs) can be told apart from any other program. @param {any} body */
function hasBuildFingerprint(body) {
  return Boolean(body && typeof body === "object" && typeof body.desktopBuild === "string" && body.desktopBuild.trim());
}

/**
 * Who listens on a TCP port, via /usr/sbin/lsof (argv only).
 * @param {number} port
 * @returns {Promise<PortOwner[]>}
 */
export async function systemLsof(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const listing = await runFile("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"]);
  /** @type {PortOwner[]} */
  const owners = [];
  for (const { pid, command, names } of parseLsofFields(listing.stdout)) {
    const cwdListing = await runFile("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
    const cwd = parseLsofFields(cwdListing.stdout)[0]?.name;
    const started = (await runFile("/bin/ps", ["-o", "lstart=", "-p", String(pid)])).stdout.trim();
    owners.push({ pid, command: command || "unknown", ...(cwd ? { cwd } : {}), addresses: names, ...(started ? { started } : {}) });
  }
  return owners;
}

/**
 * Signals a child and the process group it leads (children are spawned
 * detached, so the group holds only what that child started).
 * @param {import("node:child_process").ChildProcess} child
 * @param {NodeJS.Signals} signal
 */
function defaultKillChild(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

/**
 * @param {object} options
 * @param {string} options.appRoot
 * @param {string} options.home
 * @param {string} options.execPath
 * @param {string} [options.desktopVersion]
 * @param {string} [options.desktopBuild] This build's fingerprint
 *   (identity.mjs). Omitted: read from appRoot, so every constructor (the
 *   app, the smoke run, a source-mode driver) gets one and none can attach
 *   to a stranger by leaving it out.
 * @param {boolean} [options.desktopWindow] The app shows the dashboard in
 *   its own window; the ping answers `desktopWindow: true`, so the hosted
 *   doorway stops handing the browser tab to localhost.
 * @param {string} [options.autopilotToken] Secret the API child requires
 *   on the app timer's nightly claim (X-JobBored-Autopilot-Token). Given,
 *   the API must also prove it holds it before it counts as ours (Sol B7).
 * @param {string} [options.launchKey] This launch's secret for the dashboard
 *   child. Given, the dashboard must prove it holds it before it counts as
 *   ours, so the window and its bridge only ever meet that child (Sol B1).
 * @param {{ dashboard: number, api: number, worker: number }} [options.ports]
 * @param {Record<string, (opts: object) => { cmd: string, args: string[], env: Record<string, string>, cwd: string }>} options.runtimeEnv
 *   scripts/lib/runtime-env.mjs (the frozen contract), loaded from the bundle.
 * @param {Record<string, string | undefined>} [options.baseEnv]
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {typeof fetch} [options.fetch]
 * @param {(port: number) => Promise<PortOwner[]>} [options.lsof]
 * @param {(child: any, signal: NodeJS.Signals) => void} [options.killChild]
 * @param {(pid: number, signal: "SIGTERM") => void} [options.signalProcess] stopForeign's
 *   one signal; injected so tests never touch a real process.
 * @param {{ max: number, windowMs: number }} [options.restartBudget]
 * @param {Partial<typeof DEFAULT_TIMING>} [options.timing]
 * @param {(snapshot: Record<ServiceName, ServiceSnapshot>) => void} [options.onChange]
 * @param {(service: ServiceName, chunk: string) => void} [options.onOutput]
 * @param {(line: string) => void} [options.log]
 */
export function createSupervisor({
  appRoot,
  home,
  execPath,
  desktopVersion,
  desktopBuild,
  desktopWindow,
  autopilotToken,
  launchKey,
  ports = DEFAULT_PORTS,
  runtimeEnv,
  baseEnv,
  spawn = nodeSpawn,
  fetch: fetchImpl = globalThis.fetch,
  lsof = systemLsof,
  killChild = defaultKillChild,
  signalProcess = (pid, signal) => process.kill(pid, signal),
  restartBudget = { max: 5, windowMs: 10 * 60_000 },
  timing: timingOverrides = {},
  onChange = () => {},
  onOutput = () => {},
  log = () => {},
}) {
  if (typeof execPath !== "string" || !isAbsolute(execPath)) {
    throw new TypeError("supervisor: execPath must be an absolute path");
  }
  const timing = { ...DEFAULT_TIMING, ...timingOverrides };
  const ourBuild = typeof desktopBuild === "string" && desktopBuild ? desktopBuild : readBuildFingerprint(appRoot, desktopVersion);
  const resolverOptions = {
    appRoot,
    home,
    execPath,
    desktop: true,
    desktopVersion,
    desktopBuild: ourBuild,
    ...(desktopWindow === true ? { desktopWindow: true } : {}),
    ...(autopilotToken ? { autopilotToken } : {}),
    ...(launchKey ? { launchKey } : {}),
    ports,
    baseEnv,
  };
  /** The secret each server must prove it holds, or "" when this launch asks none. */
  const proofKey = /** @type {Record<ServiceName, string>} */ ({
    dashboard: launchKey || "",
    api: autopilotToken || "",
    /* The worker holds the same per-launch token as the API (NIGHTLY-SEARCH-CONTRACT r5) and proves it under
       its own label (proofLabel below). Its proof decides
       only `own` for an attached worker: a worker build that cannot answer is still attached by fingerprint,
       exactly as before, and a child this launch spawned is ours whatever it answers. */
    worker: autopilotToken || "",
  });
  /* Domain separation: the worker and the API hold the same token, so each proves under its own label and
     neither's answer is accepted for the other (no relaying a challenge to the other port). */
  const proofLabel = /** @type {Record<ServiceName, string>} */ ({
    dashboard: LAUNCH_PROOF_LABEL,
    api: LAUNCH_PROOF_LABEL,
    worker: LAUNCH_PROOF_LABEL_WORKER,
  });
  // Resolve every spec now: runtime-env throws TypeError on bad input, so a
  // misconfigured app fails before anything is spawned.
  /** @type {Record<ServiceName, { cmd: string, args: string[], env: Record<string, string>, cwd: string }>} */
  const specs = /** @type {any} */ ({});
  for (const name of SERVICE_NAMES) {
    const resolve = runtimeEnv[RESOLVER[name]];
    if (typeof resolve !== "function") throw new TypeError(`supervisor: runtimeEnv.${RESOLVER[name]} is missing`);
    specs[name] = resolve(resolverOptions);
  }

  /**
   * Re-resolve a spec at every spawn: setup may have rewritten the worker's
   * env file (new webhook secret, allowed origins) since the app started, and
   * a respawn must pick that up. Falls back to the boot-time spec if the
   * resolver now throws.
   * @param {ServiceName} name
   */
  function freshSpec(name) {
    try {
      specs[name] = runtimeEnv[RESOLVER[name]](resolverOptions);
    } catch (err) {
      log(`${name}: kept the previous launch settings (${/** @type {Error} */ (err).message})`);
    }
    return specs[name];
  }

  const services = Object.fromEntries(
    SERVICE_NAMES.map((name) => [
      name,
      {
        name,
        port: ports[name],
        state: /** @type {ServiceState} */ ("idle"),
        detail: "",
        own: false,
        /** @type {ServiceConflict | null} */ conflict: null,
        /** @type {any} */ child: null,
        /** @type {number | null} */ attachedPid: null,
        /** @type {number[]} */ restartTimes: [],
        restarts: 0,
        /** @type {Promise<void> | null} */ busy: null,
        failedChecks: 0,
        /** @type {ReturnType<typeof setTimeout> | null} */ retryTimer: null,
      },
    ]),
  );
  /** @typedef {typeof services[string]} Service */

  let stopping = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let monitor = null;
  /** @type {Promise<void> | null} */
  let starting = null;

  const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

  function snapshot() {
    return /** @type {Record<ServiceName, ServiceSnapshot>} */ (
      Object.fromEntries(
        SERVICE_NAMES.map((name) => {
          const s = services[name];
          /** @type {ServiceSnapshot} */
          const snap = {
            state: s.state,
            detail: s.detail,
            port: s.port,
            pid: s.child?.pid ?? s.attachedPid,
            restarts: s.restarts,
            own: s.own && (s.state === "running" || s.state === "attached"),
          };
          if (s.state === "conflict" && s.conflict) {
            snap.conflict = {
              ...s.conflict,
              owners: s.conflict.owners.map((o) => ({ ...o })),
              ...(s.conflict.responder ? { responder: { ...s.conflict.responder } } : {}),
            };
          }
          return [name, snap];
        }),
      )
    );
  }

  /** @param {Service} s @param {ServiceState} state @param {string} detail @param {boolean} [own] */
  function setState(s, state, detail, own = false) {
    if (state !== "conflict") s.conflict = null;
    if (s.state === state && s.detail === detail && s.own === own) return;
    s.state = state;
    s.detail = detail;
    s.own = own;
    log(`${s.name}: ${state}${detail ? ` (${detail})` : ""}`);
    try {
      onChange(snapshot());
    } catch {
      // A tray repaint error must never take the supervisor down.
    }
  }

  /** @param {string | undefined} path */
  function tildify(path) {
    if (!path) return "";
    return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
  }

  /** @param {Service} s */
  async function probe(s) {
    const url =
      s.name === "dashboard" ? `http://127.0.0.1:${s.port}/__proxy/ping` : `http://127.0.0.1:${s.port}/health`;
    /** @type {Record<string, string>} */
    const headers = s.name === "dashboard" ? { origin: `http://localhost:${s.port}` } : {};
    const secret = proofKey[/** @type {ServiceName} */ (s.name)];
    const challenge = secret ? newLaunchChallenge() : "";
    if (challenge) headers[LAUNCH_CHALLENGE_HEADER] = challenge;
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timing.probeTimeoutMs), redirect: "manual" });
      const text = await res.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      const proof = { required: Boolean(secret), ok: Boolean(secret) && launchProofMatches(secret, challenge, body && body.launchProof, proofLabel[/** @type {ServiceName} */ (s.name)]) };
      // The worker's proof is not a condition of attaching (older worker builds cannot answer); see attach().
      const asked = s.name === "worker" ? { required: false, ok: false } : proof;
      return { kind: classifyHolder(/** @type {ServiceName} */ (s.name), res.status, body, ourBuild, asked), body, proven: proof.ok };
    } catch {
      return { kind: /** @type {const} */ ("none"), body: null, proven: false };
    }
  }

  /** @param {Service} s */
  async function owners(s) {
    try {
      return await lsof(s.port);
    } catch {
      return [];
    }
  }

  /**
   * Only ever called for a holder that classified as "own". A same-build
   * worker may be an earlier launch's leftover: it is attached (never
   * double-spawned, never signalled) and is own only when it proved this
   * launch's token on the challenge (`proven`). A worker that answers wrongly,
   * or a build that cannot answer at all, stays not own, and the nightly
   * search is not sent to it (WAVE7 item 7, NIGHTLY-SEARCH-CONTRACT r5).
   * @param {Service} s @param {boolean} [proven]
   */
  async function attach(s, proven = false) {
    const [owner] = await owners(s);
    s.attachedPid = owner?.pid ?? null;
    const where = owner ? `${tildify(owner.cwd) || owner.command} (pid ${owner.pid})` : "this JobBored";
    setState(s, "attached", `Running from ${where}`, s.name !== "worker" || proven);
  }

  /**
   * @param {Service} s
   * @param {PortOwner[]} found
   * @param {"other-jobbored" | "other-app"} kind
   * @param {any} [body] the holder's health answer, for its version
   */
  function conflict(s, found, kind, body) {
    s.attachedPid = null;
    /** @type {ServiceConflict} */
    const info = { kind, owners: found.map((o) => ({ pid: o.pid, command: o.command, ...(o.cwd ? { cwd: o.cwd } : {}) })) };
    let detail;
    if (kind === "other-jobbored") {
      const version = reportedVersion(body);
      if (version) info.version = version;
      if (body && typeof body.runtime === "string") info.runtime = body.runtime;
      const responder = responderOf(found, s.port);
      info.responder = responder;
      info.stoppable = Boolean(responder && hasBuildFingerprint(body));
      const first = responder || found[0];
      const where = first ? tildify(first.cwd) || first.command : "";
      // This build, but not this launch: left running by an earlier one (Sol B7).
      if (body && body.desktopBuild === ourBuild) info.stale = true;
      detail = info.stale
        ? `An earlier launch of this JobBored is still running${where ? ` from ${where}` : ""}`
        : `Another copy of JobBored is running${where ? ` from ${where}` : ""} (version ${version || "unknown"})`;
    } else {
      const who = found.length
        ? found.map((o) => `${o.command} (pid ${o.pid})`).join(", ")
        : "another app";
      detail = `Port ${s.port} is in use by ${who}`;
    }
    s.conflict = info;
    setState(s, "conflict", detail);
  }

  /** @param {Service} s */
  async function ensure(s) {
    if (stopping) return;
    if (s.child) return;
    let seen = await probe(s);
    if (seen.kind === "own") return attach(s, seen.proven);
    if (seen.kind !== "none") return conflict(s, await owners(s), "other-jobbored", seen.body);
    let found = await owners(s);
    if (found.length) {
      // A JobBored may still be booting on it: look once more.
      await sleep(timing.attachRetryMs);
      seen = await probe(s);
      if (seen.kind === "own") return attach(s, seen.proven);
      found = await owners(s);
      if (seen.kind !== "none") return conflict(s, found, "other-jobbored", seen.body);
      if (found.length) return conflict(s, found, "other-app");
    }
    await spawnChild(s);
  }

  /** @param {Service} s */
  async function spawnChild(s) {
    if (stopping || s.child) return;
    s.attachedPid = null;
    const spec = freshSpec(/** @type {ServiceName} */ (s.name));
    setState(s, s.restarts ? "restarting" : "starting", "");
    let child;
    try {
      child = spawn(spec.cmd, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
    } catch (err) {
      setState(s, "failed", `could not start: ${/** @type {Error} */ (err).message}`);
      return;
    }
    s.child = child;
    s.failedChecks = 0;
    const forward = (/** @type {Buffer | string} */ chunk) => onOutput(/** @type {ServiceName} */ (s.name), String(chunk));
    child.stdout?.on("data", forward);
    child.stderr?.on("data", forward);
    let exited = false;
    /** @type {Promise<void> | null} */
    let exitHandled = null;
    /** @type {(code: number | null, signal: string | null) => void} */
    const onExit = (code, signal) => {
      if (exited) return;
      exited = true;
      if (s.child === child) s.child = null;
      exitHandled = handleExit(s, code, signal, /** @type {any} */ (child).__jbStopRequested === true);
    };
    child.once("exit", onExit);
    child.once("error", (/** @type {Error} */ err) => {
      forward(`[desktop] ${s.name} spawn error: ${err.message}\n`);
      onExit(null, null);
    });

    const deadline = Date.now() + timing.healthTimeoutMs;
    while (Date.now() < deadline) {
      if (stopping) return;
      if (s.child !== child) {
        // It died while booting: report where that left the service.
        await exitHandled;
        return;
      }
      const seen = await probe(s);
      if (seen.kind === "own") {
        if (s.child === child) setState(s, "running", `pid ${child.pid}`, true);
        return;
      }
      if (seen.kind === "own-broken") {
        // Our own API without the dossier service: the page would show the
        // old screens or nothing. Say so; never call it running.
        if (s.child === child) setState(s, "failed", "the dossier service did not start");
        return;
      }
      // "other-jobbored" while ours boots means a stranger holds the port;
      // our child cannot bind and will exit, and handleExit names the holder.
      await sleep(timing.pollMs);
    }
    if (s.child === child) {
      setState(s, "failed", `did not answer health checks within ${Math.round(timing.healthTimeoutMs / 1000)} s`);
    }
  }

  /** @param {Service} s */
  function budgetLeft(s) {
    const now = Date.now();
    s.restartTimes = s.restartTimes.filter((t) => now - t < restartBudget.windowMs);
    return s.restartTimes.length < restartBudget.max;
  }

  /**
   * @param {Service} s
   * @param {number | null} code
   * @param {string | null} signal
   * @param {boolean} initiatedByUs
   */
  async function handleExit(s, code, signal, initiatedByUs) {
    if (stopping || initiatedByUs) {
      setState(s, "stopped", "");
      return;
    }
    const why = signal ? `signal ${signal}` : `exit code ${code}`;
    // A signal we did not send usually means the dashboard's full-boot is
    // replacing the worker: give a replacement a moment to come up.
    /** @type {Awaited<ReturnType<typeof probe>>} */
    let seen = { kind: "none", body: null, proven: false };
    const graceUntil = Date.now() + (signal ? timing.replacementGraceMs : 0);
    do {
      seen = await probe(s);
      if (seen.kind === "own" || stopping) break;
      await sleep(timing.pollMs);
    } while (Date.now() < graceUntil);
    if (stopping) return setState(s, "stopped", "");
    const replacementHealthy = seen.kind === "own";
    const otherJobBored = seen.kind === "other-jobbored" || seen.kind === "own-broken";
    const found = replacementHealthy ? [] : await owners(s);
    const action = decideSupervisorExit({
      initiatedByUs: false,
      replacementHealthy,
      foreignOwner: found.length > 0 || otherJobBored,
      budgetLeft: budgetLeft(s),
    });
    if (action === "attach") return attach(s, seen.proven);
    if (action === "conflict") return conflict(s, found, otherJobBored ? "other-jobbored" : "other-app", seen.body);
    if (action === "give_up") {
      setState(s, "failed", `stopped after ${s.restarts} restarts (last: ${why}); use Restart services`);
      return;
    }
    s.restartTimes.push(Date.now());
    s.restarts += 1;
    const delay = Math.min(timing.backoffBaseMs * 2 ** (s.restartTimes.length - 1), timing.backoffMaxMs);
    setState(s, "restarting", `${why}; retrying in ${Math.max(1, Math.round(delay / 1000))} s`);
    s.retryTimer = setTimeout(() => {
      s.retryTimer = null;
      void run(s, () => spawnChild(s));
    }, delay);
  }

  /** Serialises work per service so one port never gets two spawns. */
  function run(/** @type {Service} */ s, /** @type {() => Promise<void>} */ work) {
    const next = (s.busy ?? Promise.resolve()).then(work, work).finally(() => {
      if (s.busy === next) s.busy = null;
    });
    s.busy = next;
    return next;
  }

  /** One pass over every service: attach/take over/unstick as needed. */
  async function checkNow() {
    await Promise.all(
      SERVICE_NAMES.map((name) =>
        run(services[name], async () => {
          const s = services[name];
          if (stopping || s.retryTimer || s.state === "failed") return;
          if (s.child) {
            if (s.state !== "running") return;
            if ((await probe(s)).kind === "own") {
              s.failedChecks = 0;
              return;
            }
            s.failedChecks += 1;
            if (s.failedChecks >= 3) {
              log(`${name}: unresponsive for 3 checks; restarting our own child`);
              killChild(s.child, "SIGTERM");
            }
            return;
          }
          await ensure(s);
        }),
      ),
    );
  }

  function start() {
    if (starting) return starting;
    stopping = false;
    starting = Promise.all(SERVICE_NAMES.map((name) => run(services[name], () => ensure(services[name])))).then(() => {
      if (timing.monitorIntervalMs > 0 && !monitor) {
        monitor = setInterval(() => void checkNow(), timing.monitorIntervalMs);
        monitor.unref?.();
      }
    });
    return starting.finally(() => {
      starting = null;
    });
  }

  /** @param {Service} s */
  async function stopOne(s) {
    if (s.retryTimer) {
      clearTimeout(s.retryTimer);
      s.retryTimer = null;
    }
    const child = s.child;
    if (!child) {
      if (s.state !== "attached" && s.state !== "conflict") setState(s, "stopped", "");
      return;
    }
    child.__jbStopRequested = true;
    const exited = new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve(undefined);
      else child.once("exit", () => resolve(undefined));
    });
    killChild(child, "SIGTERM");
    const timer = setTimeout(() => killChild(child, "SIGKILL"), timing.stopTimeoutMs);
    await exited;
    clearTimeout(timer);
    if (s.child === child) s.child = null;
    setState(s, "stopped", "");
  }

  async function stop() {
    stopping = true;
    if (monitor) {
      clearInterval(monitor);
      monitor = null;
    }
    await Promise.all(SERVICE_NAMES.map((name) => stopOne(services[name])));
    // Attached and conflicting owners are left exactly as they were.
    for (const name of SERVICE_NAMES) {
      const s = services[name];
      if (s.state === "attached" || s.state === "conflict") setState(s, "stopped", "");
    }
  }

  async function restart() {
    await stop();
    for (const name of SERVICE_NAMES) {
      const s = services[name];
      s.restartTimes = [];
      s.restarts = 0;
    }
    await Promise.all(SERVICE_NAMES.map((name) => services[name].busy));
    await start();
  }

  /**
   * Stops another copy of JobBored holding one of our ports, after the
   * owner clicked "Close the other copy" (spec 3.4.3 step 4, decision D-5).
   *
   * It signals one process, and only the one it can prove answered (Sol
   * B2): the port is probed again on 127.0.0.1 and must still answer as a
   * JobBored that names another build's fingerprint; exactly one process
   * must listen on the address that probe reached (responderOf); and that
   * process must be the one the dialog showed (`expected`: same pid,
   * command, folder and start time). Anything else, a legacy copy without
   * a fingerprint, two listeners, a different process at the click, is
   * refused without a signal. One SIGTERM: never a process group, never
   * SIGKILL, never another app, never our own children.
   *
   * @param {ServiceName} name
   * @param {Partial<Responder> | null} [expected] the responder the dialog named
   * @returns {Promise<{ ok: true, stopped: PortOwner[] } | { ok: false, reason: "not-jobbored" | "unverified" | "ambiguous" | "changed" | "still-held" | "came-back", stopped: PortOwner[] }>}
   */
  async function stopForeign(name, expected = null) {
    const s = services[name];
    if (!s) throw new TypeError(`supervisor: unknown service ${name}`);
    /** @param {"not-jobbored" | "unverified" | "ambiguous" | "changed"} reason @param {string} why */
    const refuse = async (reason, why) => {
      log(`${name}: not stopping anything, ${why}`);
      // Show the owner what is there now, not what the dialog saw.
      await run(s, () => ensure(s));
      /** @type {{ ok: false, reason: typeof reason, stopped: PortOwner[] }} */
      const refused = { ok: false, reason, stopped: [] };
      return refused;
    };
    const fresh = await probe(s);
    if (fresh.kind !== "other-jobbored") return refuse("not-jobbored", `the port no longer holds another JobBored (${fresh.kind})`);
    if (!hasBuildFingerprint(fresh.body)) return refuse("unverified", "the copy on the port does not name its build");
    const responder = responderOf(await owners(s), s.port);
    if (!responder) return refuse("ambiguous", "which process answered on the port cannot be told apart");
    if (responder.pid <= 1 || responder.pid === process.pid || ownedPids().includes(responder.pid)) {
      return refuse("not-jobbored", "the process on the port is this app's own");
    }
    const same =
      expected &&
      expected.pid === responder.pid &&
      expected.command === responder.command &&
      (expected.cwd || "") === (responder.cwd || "") &&
      (!expected.started || !responder.started || expected.started === responder.started);
    if (!same) return refuse("changed", `the process on the port is not the one shown (now pid ${responder.pid})`);
    /** @type {PortOwner[]} */
    const stopped = [];
    try {
      signalProcess(responder.pid, "SIGTERM");
      stopped.push({ pid: responder.pid, command: responder.command, ...(responder.cwd ? { cwd: responder.cwd } : {}) });
      log(`${name}: asked the other JobBored to stop: pid ${responder.pid}, ${responder.command}${responder.cwd ? `, in ${tildify(responder.cwd)}` : ""}`);
    } catch (err) {
      log(`${name}: could not signal pid ${responder.pid} (${/** @type {NodeJS.ErrnoException} */ (err).code || "error"})`);
    }
    const deadline = Date.now() + timing.foreignStopWaitMs;
    let free = false;
    while (Date.now() <= deadline) {
      const still = (await owners(s)).some((o) => o.pid === responder.pid);
      if (!still && (await probe(s)).kind === "none") {
        free = true;
        break;
      }
      await sleep(timing.pollMs);
    }
    if (!free) return { ok: false, reason: "still-held", stopped };
    await restart();
    const after = services[name];
    if (after.state === "conflict" && after.conflict?.kind === "other-jobbored") {
      return { ok: false, reason: "came-back", stopped };
    }
    return { ok: true, stopped };
  }

  /**
   * Asks the server on a port, right now, to prove it is this launch's own
   * (fingerprint and launch proof). main checks the dashboard this way
   * before every load and on every navigation of the window (Sol B1).
   * @param {ServiceName} name
   */
  async function proveOwn(name) {
    const s = services[name];
    if (!s) throw new TypeError(`supervisor: unknown service ${name}`);
    return (await probe(s)).kind === "own";
  }

  /** PIDs of the children this supervisor started and still owns. */
  function ownedPids() {
    return SERVICE_NAMES.map((name) => services[name].child?.pid).filter((pid) => Number.isInteger(pid));
  }

  return {
    start,
    stop,
    restart,
    snapshot,
    checkNow,
    ownedPids,
    stopForeign,
    proveOwn,
    desktopBuild: ourBuild,
    label: (/** @type {ServiceName} */ n) => LABEL[n],
  };
}
