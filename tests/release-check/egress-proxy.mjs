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
 * Proxy variables for the stack's children. Loopback stays direct so the
 * three servers can still reach each other.
 * @param {string} proxyUrl
 */
export function proxyEnv(proxyUrl) {
  const noProxy = "127.0.0.1,localhost,::1";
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
