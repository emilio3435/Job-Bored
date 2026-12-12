/**
 * Reads a Chrome network log (--log-net-log) and says what the browser tried
 * to reach beyond this computer. Used by the PDF browser's offline proof
 * (tests/pdf-browser-offline.test.mjs) and the release check's RC-8, so the
 * answer does not depend on a proxy the browser may ignore: the log is
 * written by the browser's own network stack.
 *
 * Test code only: never staged, never packaged.
 */
import { readFileSync } from "node:fs";

/**
 * A Chrome net log, parsed. Chrome writes the closing brackets only on a
 * clean exit, so a log cut short is closed here before parsing.
 * @param {string} path
 * @returns {{ constants: any, events: any[] }}
 */
export function readNetLog(path) {
  const text = readFileSync(path, "utf8").trim();
  for (const ending of ["", "]}", "\n]}", "{}]}"]) {
    try {
      const parsed = JSON.parse(text.replace(/,\s*$/, "") + ending);
      return { constants: parsed.constants || {}, events: Array.isArray(parsed.events) ? parsed.events : [] };
    } catch {
      // try the next way of closing it
    }
  }
  throw new Error(`net log ${path} is not readable JSON`);
}

/** @param {string} host */
function bare(host) {
  return String(host || "").trim().replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

/**
 * Is this name or address on this computer? Loopback names and addresses
 * only; a private-network address (a router, a cloud metadata server) is
 * outside.
 * @param {string} host
 */
export function isThisComputer(host) {
  const h = bare(host);
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

/**
 * The host of "1.2.3.4:443", "[::1]:80", "https://name:443", "name:443" or a bare name.
 * @param {unknown} value
 */
export function hostOf(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const url = text.match(/^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]+\]|[^/:?#]+)/i);
  if (url) return bare(url[1]);
  const v6 = text.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (v6) return bare(v6[1]);
  const hostPort = text.match(/^([^:/\s]+):\d+$/);
  if (hostPort) return bare(hostPort[1]);
  if (/^[0-9a-f:]+$/i.test(text) && text.includes(":")) return bare(text);
  return bare(text.split(/[/\s]/)[0]);
}

/** @param {any} constants @returns {Map<number, string>} */
function typeNames(constants) {
  const names = new Map();
  for (const [name, id] of Object.entries(constants?.logEventTypes || {})) names.set(Number(id), name);
  return names;
}

const PHASE_END = 2;

/**
 * What the browser tried beyond this computer, from its own log.
 *  - resolves: names it asked to resolve, with whether any resolved.
 *  - connects: addresses it opened (or tried to open) a TCP or UDP socket to.
 *  - requests: URLs it started a request or stream for.
 * Only things outside this computer are listed.
 * @param {{ constants: any, events: any[] }} log
 */
export function outsideAttempts(log) {
  const names = typeNames(log.constants);
  /** @type {Map<number, string>} */
  const resolveHostBySource = new Map();
  /** @type {Map<string, { host: string, resolved: boolean, errors: Set<number> }>} */
  const resolves = new Map();
  /** @type {Map<string, { address: string, kind: string }>} */
  const connects = new Map();
  /** @type {Set<string>} */
  const requests = new Set();
  for (const event of log.events) {
    const type = names.get(Number(event.type)) || String(event.type);
    const params = event.params || {};
    const sourceId = Number(event.source?.id);
    if (type === "HOST_RESOLVER_MANAGER_REQUEST" || type === "HOST_RESOLVER_MANAGER_JOB" || type === "HOST_RESOLVER_DNS_TASK" || type === "HOST_RESOLVER_SYSTEM_TASK") {
      if (params.host !== undefined) {
        const host = hostOf(typeof params.host === "object" ? params.host.host || JSON.stringify(params.host) : params.host);
        if (host) resolveHostBySource.set(sourceId, host);
      }
      const host = resolveHostBySource.get(sourceId);
      if (!host || isThisComputer(host)) continue;
      const entry = resolves.get(host) || { host, resolved: false, errors: new Set() };
      resolves.set(host, entry);
      if (event.phase === PHASE_END) {
        /* A request that ends without an error resolved (its addresses are logged on the job or a cache hit). */
        if (typeof params.net_error === "number" && params.net_error !== 0) entry.errors.add(params.net_error);
        else if (type === "HOST_RESOLVER_MANAGER_REQUEST") entry.resolved = true;
      }
      continue;
    }
    if (type === "TCP_CONNECT_ATTEMPT" || type === "TCP_CONNECT" || type === "UDP_CONNECT" || type === "SOCKET_OPEN" || type === "QUIC_SESSION" || type === "QUIC_CONNECTION_MIGRATION_TRIGGERED") {
      const list = [params.address, params.remote_address, params.server_address, ...(Array.isArray(params.address_list) ? params.address_list : [])].filter(Boolean);
      for (const address of list) {
        const host = hostOf(address);
        if (host && !isThisComputer(host)) connects.set(`${type} ${address}`, { address: String(address), kind: type });
      }
      if (type === "QUIC_SESSION" && params.host && !isThisComputer(hostOf(params.host))) connects.set(`QUIC_SESSION ${params.host}`, { address: String(params.host), kind: type });
      continue;
    }
    if (type === "URL_REQUEST_START_JOB" || type === "HTTP_STREAM_JOB" || type === "HTTP_STREAM_JOB_CONTROLLER" || type === "HTTP_STREAM_REQUEST" || type === "WEBSOCKET_SEND_REQUEST_HEADERS") {
      for (const key of ["url", "original_url"]) {
        const url = params[key];
        if (typeof url === "string" && /^(?:https?|wss?|ftp):/i.test(url) && !isThisComputer(hostOf(url))) requests.add(url.replace(/\?.*$/, "?…"));
      }
    }
  }
  return {
    resolves: [...resolves.values()].map((r) => ({ host: r.host, resolved: r.resolved, errors: [...r.errors] })),
    connects: [...connects.values()],
    requests: [...requests],
  };
}

/** Every outside host the log names, sorted, for a plain list in a report. @param {ReturnType<typeof outsideAttempts>} found */
export function outsideHosts(found) {
  return [...new Set([...found.resolves.map((r) => r.host), ...found.connects.map((c) => hostOf(c.address)), ...found.requests.map(hostOf)])].sort();
}
