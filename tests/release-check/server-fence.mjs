/**
 * The server half of the release check's network fence (finding F6). The
 * driver loads this into every Node server of the check stack with
 * NODE_OPTIONS=--import, so the dashboard, the API and the worker cannot
 * open a socket to anything but loopback, and on loopback only to the check
 * ports and the refusing proxy (JOBBORED_RELEASE_CHECK_ALLOWED_PORTS, Sol
 * W4-B4): the owner's live servers on 8080, 3847 and 8644 are loopback too. Each attempt is refused before any
 * byte leaves, and one JSON line is appended to the egress log, which fails
 * the run. Subprocesses that are not Node (the Python logo resolver, curl)
 * get proxy variables pointing at egress-proxy.mjs, which records and refuses
 * in the same way.
 *
 * C4: it also gives every browser the API starts for PDF work its own
 * network log (pdf-netlog-hook.mjs), which RC-8 reads; that browser may
 * ignore the proxy variables (Chrome on macOS does).
 *
 * Test code only: never staged, never packaged (W4 2.3).
 */
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import { basename } from "node:path";
import { installPdfNetLogHook } from "./pdf-netlog-hook.mjs";

export const EGRESS_LOG_ENV = "JOBBORED_RELEASE_CHECK_EGRESS_LOG";
export const ALLOWED_PORTS_ENV = "JOBBORED_RELEASE_CHECK_ALLOWED_PORTS";
const LOG = process.env[EGRESS_LOG_ENV] || "";

/**
 * The loopback ports a fenced process may reach, or null when no list was
 * given (then every loopback port is allowed, as before the list existed).
 * @param {string | undefined} raw
 * @returns {Set<number> | null}
 */
export function parseAllowedPorts(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  return new Set(text.split(",").map((p) => Number(p.trim())).filter((p) => Number.isInteger(p) && p > 0 && p < 65536));
}
const ALLOWED = parseAllowedPorts(process.env[ALLOWED_PORTS_ENV]);

/**
 * May a fenced process open this connection?
 * @param {{ ipc: boolean, host?: string, port?: number }} target
 * @param {Set<number> | null} allowed
 */
export function connectionAllowed(target, allowed) {
  if (target.ipc) return true;
  if (!isLoopbackHost(target.host)) return false;
  return allowed === null || allowed.has(Number(target.port));
}
const WHO = basename(process.argv[1] || "node");

/** @param {unknown} host */
export function isLoopbackHost(host) {
  if (host === undefined || host === null || host === "") return true; // net's default is localhost
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h) || /^::ffff:127(?:\.\d{1,3}){3}$/.test(h);
}

/**
 * Where a Socket#connect call is going, from any of its argument shapes
 * (net.connect passes one normalized array; callers may pass options, a
 * port and host, or an IPC path).
 * @param {unknown[]} args
 * @returns {{ ipc: true } | { ipc: false, host: string, port: number }}
 */
export function connectTarget(args) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === "object") {
    const o = /** @type {Record<string, unknown>} */ (first);
    if (typeof o.path === "string" && o.path) return { ipc: true };
    return { ipc: false, host: String(o.host ?? "localhost"), port: Number(o.port) };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return { ipc: true };
  return { ipc: false, host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first) };
}

function record(entry) {
  if (!LOG) return;
  try {
    appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, who: WHO, ...entry })}\n`);
  } catch {
    // The run still refuses the connection; a lost log line cannot unblock it.
  }
}

if (LOG) {
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function fencedConnect(...args) {
    const target = connectTarget(args);
    if (connectionAllowed(target, ALLOWED)) return original.apply(this, /** @type {any} */ (args));
    record({ kind: target.ipc || isLoopbackHost(/** @type {any} */ (target).host) ? "loopback" : "socket", host: /** @type {any} */ (target).host, port: /** @type {any} */ (target).port });
    const err = Object.assign(new Error(`release check: outbound connection to ${target.host}:${target.port} refused`), {
      code: "ECONNREFUSED",
    });
    process.nextTick(() => this.destroy(err));
    return this;
  };

  if (process.env.JOBBORED_RELEASE_CHECK_BREAK === "server-egress" && WHO === "index.mjs") {
    // Canary only (canary.mjs): the API process tries to reach the outside
    // once from Node and once from a subprocess, the two ways a logo lookup
    // or a model call could leave. Both must be caught. .invalid names never
    // resolve, so nothing could leave even if the fence failed.
    setTimeout(() => {
      fetch("https://release-check-canary.invalid/node").catch(() => {});
      const child = spawn("/usr/bin/curl", ["-sS", "--max-time", "5", "https://release-check-canary.invalid/subprocess"], {
        stdio: "ignore",
        env: process.env,
      });
      child.on("error", () => record({ kind: "canary", note: "curl could not start" }));
    }, 500).unref();
  }
}

installPdfNetLogHook();
