/**
 * The server half of the release check's network fence (finding F6). The
 * driver loads this into every Node server of the check stack with
 * NODE_OPTIONS=--import, so the dashboard, the API and the worker cannot
 * open a socket to anything but loopback. Each attempt is refused before any
 * byte leaves, and one JSON line is appended to the egress log, which fails
 * the run. Subprocesses that are not Node (the Python logo resolver, curl)
 * get proxy variables pointing at egress-proxy.mjs, which records and refuses
 * in the same way.
 *
 * Test code only: never staged, never packaged (W4 2.3).
 */
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import { basename } from "node:path";

export const EGRESS_LOG_ENV = "JOBBORED_RELEASE_CHECK_EGRESS_LOG";
const LOG = process.env[EGRESS_LOG_ENV] || "";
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
    if (target.ipc || isLoopbackHost(target.host)) return original.apply(this, /** @type {any} */ (args));
    record({ kind: "socket", host: target.host, port: target.port });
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
