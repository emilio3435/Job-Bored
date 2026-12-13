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
  const text = readFileSync(path, "utf8").trim().replace(/,\s*$/, "");
  for (const ending of ["", "]}", "\n]}"]) {
    try {
      const parsed = JSON.parse(text + ending);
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

/** What a host-resolver rule maps a refused name to; it is the wall's answer, not a place. */
const WALL_SINK = "~notfound";

/**
 * Is this name or address on this computer? Loopback names and addresses
 * only; a private-network address (a router, a cloud metadata server, this
 * computer's own LAN address) counts as outside, as it does for the wall.
 * @param {string} host
 */
export function isThisComputer(host) {
  const h = bare(host);
  if (!h || h === WALL_SINK) return true;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

/** A literal address "resolves" to itself without asking anyone. @param {string} host */
export function isIpLiteral(host) {
  const h = bare(host);
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || (h.includes(":") && /^[0-9a-f:.]+$/.test(h));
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

const PHASE_BEGIN = 1;
const PHASE_END = 2;
const RESOLVER_EVENTS = new Set(["HOST_RESOLVER_MANAGER_REQUEST", "HOST_RESOLVER_MANAGER_JOB"]);
/** A lookup that leaves the browser: the system resolver, Chrome's own DNS client, DNS over HTTPS. */
const LOOKUP_EVENTS = new Set(["HOST_RESOLVER_SYSTEM_TASK", "HOST_RESOLVER_DNS_TASK", "DNS_TRANSACTION", "HOST_RESOLVER_MANAGER_DNS_TASK"]);
const TCP_EVENTS = new Set(["TCP_CONNECT_ATTEMPT", "TCP_CONNECT"]);
const UDP_SENT_EVENTS = new Set(["UDP_BYTES_SENT", "UDP_SEND_ERROR"]);
const REQUEST_EVENTS = new Set(["URL_REQUEST_START_JOB", "HTTP_STREAM_JOB", "HTTP_STREAM_REQUEST", "WEBSOCKET_SEND_REQUEST_HEADERS"]);

/**
 * What the browser tried beyond this computer, from its own log. Only
 * things outside this computer are listed.
 *  - resolves: names it asked its resolver for, and whether any resolved.
 *  - lookups: names it actually looked up (a DNS or system resolver task ran).
 *  - connects: outside addresses it opened, or tried to open, a TCP socket
 *    or a QUIC session to, and UDP sockets that sent a datagram outside.
 *  - routeChecks: UDP sockets connected to an outside address that never
 *    sent a byte. Chrome's resolver does this to learn whether IPv6 is
 *    routable (it connects a UDP socket to 2001:4860:4860::8888); a UDP
 *    connect only asks the system for a route, and no packet leaves.
 *  - requests: outside URLs a request or stream was started for (each one
 *    an attempt; whether it got out is in connects).
 * @param {{ constants: any, events: any[] }} log
 */
export function outsideAttempts(log) {
  const names = typeNames(log.constants);
  /** @type {Map<number, string>} */
  const hostBySource = new Map();
  /** @type {Map<string, { host: string, resolved: boolean, errors: Set<number> }>} */
  const resolves = new Map();
  /** @type {Set<string>} */
  const lookups = new Set();
  /** @type {Map<string, { address: string, kind: string }>} */
  const connects = new Map();
  /** @type {Map<number, string>} */
  const udpBySource = new Map();
  /** @type {Set<number>} */
  const udpSent = new Set();
  /** @type {Set<string>} */
  const requests = new Set();
  /** @type {Set<string>} */
  const proxies = new Set();
  for (const event of log.events) {
    const type = names.get(Number(event.type)) || String(event.type);
    const params = event.params || {};
    const sourceId = Number(event.source?.id);
    if (RESOLVER_EVENTS.has(type) || LOOKUP_EVENTS.has(type)) {
      if (event.phase === PHASE_BEGIN && params.host !== undefined) {
        const host = hostOf(typeof params.host === "object" ? params.host.host || "" : params.host);
        if (host) hostBySource.set(sourceId, host);
      }
      const host = hostBySource.get(sourceId);
      if (!host || isThisComputer(host)) continue;
      if (LOOKUP_EVENTS.has(type) && event.phase === PHASE_BEGIN) lookups.add(host);
      if (type !== "HOST_RESOLVER_MANAGER_REQUEST") continue;
      const entry = resolves.get(host) || { host, resolved: false, errors: new Set() };
      resolves.set(host, entry);
      /* A request that ends without an error resolved (its addresses are logged on the job or a cache hit). */
      if (event.phase === PHASE_END) {
        if (typeof params.net_error === "number" && params.net_error !== 0) entry.errors.add(params.net_error);
        else entry.resolved = true;
      }
      continue;
    }
    if (TCP_EVENTS.has(type)) {
      const list = [params.address, ...(Array.isArray(params.address_list) ? params.address_list : [])].filter(Boolean);
      for (const address of list) {
        if (!isThisComputer(hostOf(address))) connects.set(`${type} ${address}`, { address: String(address), kind: type });
      }
      continue;
    }
    if (type === "QUIC_SESSION" && event.phase === PHASE_BEGIN) {
      const host = hostOf(params.host || params.server_id || "");
      if (host && !isThisComputer(host)) connects.set(`QUIC_SESSION ${host}`, { address: host, kind: type });
      continue;
    }
    if (type === "UDP_CONNECT" && params.address && !isThisComputer(hostOf(params.address))) {
      udpBySource.set(sourceId, String(params.address));
      continue;
    }
    if (UDP_SENT_EVENTS.has(type)) {
      udpSent.add(sourceId);
      continue;
    }
    if (type === "PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST" || type === "HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED") {
      for (const proxy of proxyServers(params.proxy_info ?? params.proxy_chain ?? params.proxy_server)) proxies.add(proxy);
      continue;
    }
    if (REQUEST_EVENTS.has(type)) {
      for (const key of ["url", "original_url"]) {
        const url = params[key];
        if (typeof url === "string" && /^(?:https?|wss?|ftp):/i.test(url) && !isThisComputer(hostOf(url))) requests.add(url.replace(/\?.*$/, "?…"));
      }
    }
  }
  /** @type {string[]} */
  const routeChecks = [];
  for (const [sourceId, address] of udpBySource) {
    if (udpSent.has(sourceId)) connects.set(`UDP_SEND ${address}`, { address, kind: "UDP_SEND" });
    else routeChecks.push(address);
  }
  return {
    resolves: [...resolves.values()].map((r) => ({ host: r.host, resolved: r.resolved, errors: [...r.errors] })),
    lookups: [...lookups].sort(),
    connects: [...connects.values()],
    routeChecks: [...new Set(routeChecks)].sort(),
    requests: [...requests].sort(),
    proxies: [...proxies].sort(),
  };
}

/**
 * The proxy servers a net log entry names ("PROXY 127.0.0.1:0; DIRECT",
 * "[127.0.0.1:0]", "[direct://]"), as host:port; DIRECT is not a proxy.
 * @param {unknown} value
 * @returns {string[]}
 */
export function proxyServers(value) {
  return String(value ?? "")
    .replace(/^\[|\]$/g, "")
    .split(/[;,]/)
    .map((part) => part.trim().replace(/^(?:PROXY|HTTPS|HTTP|SOCKS5?|QUIC)\s+/i, "").replace(/^[a-z0-9]+:\/\//i, ""))
    .filter((part) => part && !/^direct(?::\/\/)?$/i.test(part) && part.toLowerCase() !== "direct");
}

/** The wall's own proxy (server/materials-pdf.mjs PDF_BROWSER_WALL): nothing can listen there. */
export const WALL_PROXY = "127.0.0.1:0";

/** Every outside host the log names, sorted, for a plain list in a report. @param {ReturnType<typeof outsideAttempts>} found */
export function outsideHosts(found) {
  return [...new Set([...found.resolves.map((r) => r.host), ...found.connects.map((c) => hostOf(c.address)), ...found.requests.map(hostOf)])].sort();
}

/**
 * The verdict the proofs share: what got out, or would have, in plain lines
 * (empty = nothing). A name that resolved, a lookup sent to a resolver, a
 * socket opened (or tried) to an outside address, and a request handed to a
 * proxy other than the wall's each count (a literal address that "resolved"
 * to itself counts only if a socket followed). A proxy on this computer
 * still counts: it may forward. An attempt the wall stopped before any of
 * those (a request that failed at the wall's proxy) does not.
 * @param {ReturnType<typeof outsideAttempts>} found
 */
export function outsideProblems(found) {
  return [
    ...found.resolves.filter((r) => r.resolved && !isIpLiteral(r.host)).map((r) => `resolved ${r.host}`),
    ...found.lookups.map((host) => `looked up ${host}`),
    ...found.connects.map((c) => `${c.kind} ${c.address}`),
    ...found.proxies.filter((proxy) => proxy !== WALL_PROXY).map((proxy) => `handed requests to the proxy ${proxy}`),
  ];
}

/** The path the release check's wall probe asks for (release-check/pdf-netlog-hook.mjs probeWall). */
export const WALL_PROBE_PATH = "/jobbored-pdf-wall-probe";
/** The wall's bypass rule: no direct route, not even for loopback (server/materials-pdf.mjs). */
export const WALL_BYPASS = "<-loopback>";
const NAME_NOT_RESOLVED = -105;

/**
 * Is this proxy configuration, as the net log records it (PROXY_CONFIG_CHANGED
 * new_config), exactly the wall's: one proxy, 127.0.0.1:0, and the bypass
 * rule that removes Chrome's built-in direct list? Anything more (a PAC
 * file, auto-detect, the system's or the environment's settings, a
 * per-scheme proxy, another bypass) is not the wall.
 * @param {any} config
 */
export function isWallProxyConfig(config) {
  if (!config || typeof config !== "object") return false;
  const keys = Object.keys(config).sort();
  if (keys.join(",") !== "bypass_list,single_proxy") return false;
  const proxies = proxyServers([].concat(config.single_proxy).join(";"));
  const bypass = [].concat(config.bypass_list).map((rule) => String(rule).trim()).filter(Boolean);
  return proxies.length === 1 && proxies[0] === WALL_PROXY && bypass.length === 1 && bypass[0] === WALL_BYPASS;
}

/**
 * Is this route, as the log records where a request was sent
 * (PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST proxy_info "PROXY 127.0.0.1:0",
 * HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED proxy_chain "[127.0.0.1:0]"),
 * the wall's dead proxy and nothing else (no DIRECT fallback)?
 * @param {unknown} route
 */
export function isWallRoute(route) {
  const text = String(route ?? "");
  if (/\bdirect\b/i.test(text)) return false;
  const proxies = proxyServers(text);
  return proxies.length > 0 && proxies.every((proxy) => proxy === WALL_PROXY);
}

/**
 * What a PDF browser's own log shows of its wall (server/materials-pdf.mjs
 * PDF_BROWSER_WALL), positively. The release check asks every launch for
 * one loopback URL (WALL_PROBE_PATH) through its network stack, so even a
 * browser with no background traffic of its own writes down:
 *  - configs: the proxy settings its network stack took (PROXY_CONFIG_CHANGED);
 *  - routes: where each request was sent (the resolved proxy list);
 *  - ruleAnswered: the resolver rule rewrote a name to "~NOTFOUND" and
 *    answered "not resolved" without asking anyone (under the wall that is
 *    the dead proxy's own address, 127.0.0.1, so even a literal loopback
 *    address does not resolve);
 *  - probe: the probe request, and whether a socket reached its listener.
 * @param {{ constants: any, events: any[] }} log
 */
export function wallEvidence(log) {
  const names = typeNames(log.constants);
  /** @type {any[]} */
  const configs = [];
  /** @type {string[]} */
  const routes = [];
  /** @type {Set<number>} */
  const notFoundSources = new Set();
  let ruleAnswered = false;
  /** @type {{ url: string, port: string } | null} */
  let probe = null;
  /** @type {string[]} */
  const loopbackConnects = [];
  for (const event of log.events) {
    const type = names.get(Number(event.type)) || String(event.type);
    const params = event.params || {};
    const sourceId = Number(event.source?.id);
    if (type === "PROXY_CONFIG_CHANGED") {
      configs.push(params.new_config);
    } else if (type === "PROXY_RESOLUTION_SERVICE_RESOLVED_PROXY_LIST") {
      routes.push(typeof params.net_error === "number" ? `error ${params.net_error}` : String(params.proxy_info ?? ""));
    } else if (type === "HTTP_STREAM_JOB_CONTROLLER_PROXY_SERVER_RESOLVED") {
      routes.push(String(params.proxy_chain ?? params.proxy_server ?? ""));
    } else if (type === "HOST_RESOLVER_MANAGER_REQUEST") {
      if (event.phase === PHASE_BEGIN && hostOf(typeof params.host === "object" ? params.host?.host || "" : params.host) === WALL_SINK) notFoundSources.add(sourceId);
      if (event.phase === PHASE_END && notFoundSources.has(sourceId) && params.net_error === NAME_NOT_RESOLVED) ruleAnswered = true;
    } else if (type === "URL_REQUEST_START_JOB" && typeof params.url === "string" && !probe) {
      try {
        const url = new URL(params.url);
        if (url.pathname === WALL_PROBE_PATH) probe = { url: params.url, port: url.port };
      } catch {
        // not a URL: not the probe
      }
    } else if (TCP_EVENTS.has(type)) {
      for (const address of [params.address, ...(Array.isArray(params.address_list) ? params.address_list : [])].filter(Boolean)) {
        if (isThisComputer(hostOf(address))) loopbackConnects.push(String(address));
      }
    }
  }
  const probeArrived = !!probe && loopbackConnects.some((address) => address.replace(/^.*:/, "") === probe?.port);
  return { configs, routes, ruleAnswered, probe, probeArrived };
}

/**
 * The positive half of the verdict: every way a log fails to show its wall
 * in force (empty = the wall was there and held). A launch without the wall
 * fails here whatever the browser and whatever its background traffic.
 * @param {ReturnType<typeof wallEvidence>} evidence
 */
export function wallProblems(evidence) {
  /** @type {string[]} */
  const problems = [];
  if (!evidence.probe) problems.push("the wall probe is not in its log, so the wall was not shown");
  if (!evidence.configs.length) problems.push("its log records no proxy settings");
  for (const config of evidence.configs) {
    if (!isWallProxyConfig(config)) problems.push(`its proxy settings were ${JSON.stringify(config)}, not the wall's dead proxy ${WALL_PROXY} with ${WALL_BYPASS}`);
  }
  if (!evidence.routes.length) problems.push("no request in its log was sent to the wall's dead proxy");
  for (const route of new Set(evidence.routes)) {
    if (!isWallRoute(route)) problems.push(`a request was sent ${route || "nowhere recorded"}, not to the wall's dead proxy ${WALL_PROXY}`);
  }
  if (!evidence.ruleAnswered) problems.push("its resolver did not answer every name with not-found (the wall's resolver rule was not in effect)");
  if (evidence.probeArrived) problems.push("the wall probe reached its listener on this computer, around the wall");
  return problems;
}
