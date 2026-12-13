/**
 * GET /__desktop/handoff/pending on the app's dashboard (W3-S4, Sol F13).
 *
 * The browser page that copies the owner's setup into the app must not send
 * it wherever its link says: any web page can open that link with its own
 * port and code. So the page asks the server it was loaded from which
 * receiver the app is waiting on. The app writes that fact to a file next to
 * the served config (desktop/handoff.mjs writePendingHandoff); this route
 * reads it. The dashboard is the app's own child, verified by fingerprint,
 * and it already serves every script on this origin, so trusting it adds
 * nothing an attacker could not already do.
 *
 * Only the port, a hash of the code and the expiry are reported.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const HANDOFF_PENDING_PATH = "/__desktop/handoff/pending";
export const HANDOFF_PENDING_FILE = "handoff-pending.json";

/**
 * @param {string} file
 * @param {number} [now]
 * @returns {{ port: number, codeHash: string, expiresAt: number } | null}
 */
export function readPendingHandoff(file, now = Date.now()) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || parsed.v !== 1) return null;
  const { port, codeHash, expiresAt } = parsed;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof codeHash !== "string" || !/^[0-9a-f]{64}$/.test(codeHash)) return null;
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return { port, codeHash, expiresAt };
}

/**
 * Handles the route. Returns false when the request is not for it.
 * Desktop mode only (a source checkout has no app to hand off to), GET only,
 * and never to a cross-site caller: Sec-Fetch-Site must be same-origin or
 * absent (non-browser callers), and an Origin, if sent, must be this server's.
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {{ pathname: string, dashboardConfigPath?: string, env?: NodeJS.ProcessEnv, port: number, now?: number }} ctx
 */
export function handlePendingHandoffRoute(req, res, { pathname, dashboardConfigPath, env = process.env, port, now = Date.now() }) {
  if (pathname !== HANDOFF_PENDING_PATH) return false;
  /** @param {number} status @param {object} body */
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "GET") {
    send(405, { ok: false, reason: "method" });
    return true;
  }
  const site = String(req.headers["sec-fetch-site"] || "");
  const origin = String(req.headers.origin || "");
  const ownOrigins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  if ((site && site !== "same-origin") || (origin && !ownOrigins.includes(origin))) {
    send(403, { ok: false, reason: "forbidden" });
    return true;
  }
  if (String(env.JOBBORED_DESKTOP || "") !== "1" || !dashboardConfigPath) {
    send(200, { ok: true, pending: false });
    return true;
  }
  const pending = readPendingHandoff(join(dirname(dashboardConfigPath), HANDOFF_PENDING_FILE), now);
  send(200, pending ? { ok: true, pending: true, ...pending } : { ok: true, pending: false });
  return true;
}
