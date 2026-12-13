/**
 * A refusing HTTP proxy on an ephemeral loopback port (finding F6). The check
 * stack's children get HTTP_PROXY / HTTPS_PROXY / ALL_PROXY pointing here, so
 * a subprocess that is not Node (the Python logo resolver, curl) sends its
 * outbound request to this proxy instead of the network. Every request and
 * CONNECT tunnel is recorded and answered 403; nothing is forwarded.
 */
import { createServer } from "node:http";

/**
 * @param {(entry: { kind: "proxy", method: string, target: string }) => void} onAttempt
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export async function startEgressProxy(onAttempt) {
  const server = createServer((req, res) => {
    onAttempt({ kind: "proxy", method: String(req.method), target: String(req.url) });
    res.writeHead(403, { "content-type": "text/plain", connection: "close" });
    res.end("release check: outbound request refused\n");
  });
  server.on("connect", (req, socket) => {
    onAttempt({ kind: "proxy", method: "CONNECT", target: String(req.url) });
    socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve(undefined));
      }),
  };
}

/**
 * Proxy variables for the stack's children. NO_PROXY is empty on purpose
 * (Sol W4-B4): a non-Node subprocess's loopback request, including one to
 * the owner's live servers, goes through the refusing proxy and is recorded.
 * Node children reach each other directly (Node's fetch ignores these
 * variables) and are held to the check ports by server-fence.mjs.
 * @param {string} proxyUrl
 */
export function proxyEnv(proxyUrl) {
  const noProxy = "";
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

/** @param {string} host */
function bareHost(host) {
  return String(host || "").replace(/^\[|\]$/g, "").toLowerCase();
}

/** @param {string} host */
function isLoopbackName(host) {
  const h = bareHost(host);
  return h === "localhost" || h === "::1" || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/**
 * The browser's transport-level fence (Sol W4-B5). Chromium is launched with
 * this as its only proxy, loopback included (<-loopback>), so every request
 * that leaves the browser's own network stack comes here: the ones the route
 * fence let through, and any the route never saw (a followed redirect, a
 * service worker's fetch). Plain HTTP and CONNECT tunnels to a loopback
 * check port are forwarded; everything else is recorded and refused.
 *
 * @param {number[]} allowedPorts the check ports
 * @param {(entry: { kind: "proxy", method: string, target: string }) => void} onRefused
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export async function startAllowlistProxy(allowedPorts, onRefused) {
  const allowed = new Set(allowedPorts.map(Number));
  /** @param {string} host @param {number} port */
  const ok = (host, port) => isLoopbackName(host) && allowed.has(port);
  const { request: httpRequest } = await import("node:http");
  const { connect } = await import("node:net");
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  const server = createServer((req, res) => {
    let target = /** @type {URL | null} */ (null);
    try {
      target = new URL(String(req.url));
    } catch {
      target = null;
    }
    const port = target ? Number(target.port || (target.protocol === "https:" ? 443 : 80)) : 0;
    if (!target || target.protocol !== "http:" || !ok(target.hostname, port)) {
      onRefused({ kind: "proxy", method: String(req.method), target: String(req.url) });
      res.writeHead(403, { "content-type": "text/plain", connection: "close" });
      res.end("release check: request refused\n");
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = httpRequest(
      { host: bareHost(target.hostname), port, method: req.method, path: `${target.pathname}${target.search}`, headers },
      (up) => {
        res.writeHead(up.statusCode || 502, up.statusMessage, up.rawHeaders);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end();
    });
    req.pipe(upstream);
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  server.on("connect", (req, socket, head) => {
    const m = String(req.url).match(/^(.*):(\d+)$/);
    const host = m ? m[1] : "";
    const port = m ? Number(m[2]) : 0;
    if (!ok(host, port)) {
      onRefused({ kind: "proxy", method: "CONNECT", target: String(req.url) });
      socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
      return;
    }
    const upstream = connect(port, bareHost(host), () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.closeAllConnections?.();
        server.close(() => resolve(undefined));
      }),
  };
}
