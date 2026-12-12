/**
 * Copying the owner's setup from the browser into the app (W3-S4, spec 3.8).
 *
 * Until 0.2.0 JobBored ran in the browser, so the sheet connection, resume,
 * writing samples and settings live in that browser's storage for
 * http://localhost:8080. The app window has its own, empty storage. This is
 * the one-time receiver the browser page sends that setup to.
 *
 * Two rules carry the security (defect W3-3, Sol F13):
 * - The browser page sends nothing until the owner clicks "Send to the
 *   JobBored app" (desktop-handoff.js).
 * - The page sends only to a receiver the app announced through a channel
 *   the link cannot touch: main writes a pending-handoff file next to the
 *   served config, and the app's own dashboard (which serves the page, and
 *   which the app has already verified by fingerprint) reports it at
 *   /__desktop/handoff/pending. A link that names another port, or a
 *   receiver that merely knows the code, gets nothing.
 *
 * Electron-free: the server, clock and file writes are plain Node, so the
 * tests run without the app.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";

export const HANDOFF_TTL_MS = 10 * 60 * 1000;
export const HANDOFF_MAX_BYTES = 64 * 1024 * 1024;
export const PENDING_FILE_NAME = "handoff-pending.json";

/** A one-time code: 16 random bytes, base64url. */
export function newHandoffCode() {
  return randomBytes(16).toString("base64url");
}

/** sha256 hex of the code: what the dashboard may tell the page. */
export function codeHash(/** @type {string} */ code) {
  return createHash("sha256").update(String(code), "utf8").digest("hex");
}

/** @param {string} a @param {string} b */
function sameCode(a, b) {
  const x = Buffer.from(String(a), "utf8");
  const y = Buffer.from(String(b), "utf8");
  // Compare digests so unequal lengths still take constant time.
  return timingSafeEqual(createHash("sha256").update(x).digest(), createHash("sha256").update(y).digest()) && x.length === y.length;
}

/** What the hello proof covers, so it can never be replayed as another message. */
export const HELLO_PROOF_LABEL = "jobbored-handoff-hello:";
const NONCE_PATTERN = /^[0-9a-f]{32,128}$/;

/**
 * The receiver's answer to a hello (Sol B4): HMAC-SHA256 of the page's
 * fresh nonce, keyed by the code. Only the app's receiver holds the code
 * before the page sends it, so a listener that took the port after the
 * receiver closed cannot produce this; the page sends the code only after
 * checking it.
 * @param {string} code @param {string} nonce
 */
export function helloProof(code, nonce) {
  return createHmac("sha256", String(code)).update(HELLO_PROOF_LABEL + String(nonce)).digest("hex");
}

/** The page origins the receiver answers: the dashboard on its fixed port. */
export function allowedHandoffOrigins(/** @type {number} */ dashboardPort) {
  return [`http://localhost:${dashboardPort}`, `http://127.0.0.1:${dashboardPort}`];
}

/**
 * The independent channel (Sol F13): main records which receiver is pending.
 * Only the port, a hash of the code and the expiry are written; the code
 * itself travels only in the link main opens.
 * @param {string} file
 * @param {{ port: number, code: string, expiresAt: number }} pending
 */
export function writePendingHandoff(file, { port, code, expiresAt }) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ v: 1, port, codeHash: codeHash(code), expiresAt }), { mode: 0o600 });
}

/** @param {string} file */
export function clearPendingHandoff(file) {
  rmSync(file, { force: true });
}

/**
 * @typedef {{ localStorage: Record<string, string>, indexedDB: Record<string, unknown[]>, skipped: number }} HandoffPayload
 * @typedef {"waiting" | "ready" | "taken" | "expired" | "closed"} HandoffState
 */

/**
 * One receiver on 127.0.0.1, port chosen by the system. It accepts one
 * POST /handoff with the right code from the dashboard's origin, holds the
 * payload in memory, and closes. GET /hello answers a fresh nonce with
 * helloProof, so the page can check it found the app (not whatever holds
 * the port now) before it sends the code or anything else.
 *
 * @param {object} options
 * @param {string} options.code
 * @param {string[]} options.origins allowed page origins
 * @param {number} [options.ttlMs]
 * @param {number} [options.maxBytes]
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log] reason codes only, never content
 * @param {() => void} [options.onReceived]
 */
export async function startHandoffReceiver({
  code,
  origins,
  ttlMs = HANDOFF_TTL_MS,
  maxBytes = HANDOFF_MAX_BYTES,
  now = Date.now,
  log = () => {},
  onReceived = () => {},
}) {
  const expiresAt = now() + ttlMs;
  /** @type {HandoffState} */
  let state = "waiting";
  /** @type {HandoffPayload | null} */
  let payload = null;
  let receiving = false;

  const server = createServer((req, res) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const allowed = origins.includes(origin);
    /** @param {number} status @param {object} body */
    const reply = (status, body) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...(allowed ? { "access-control-allow-origin": origin, vary: "origin" } : {}),
      });
      res.end(JSON.stringify(body));
    };
    const refuse = (/** @type {number} */ status, /** @type {string} */ reason) => {
      log(`handoff: refused ${req.method} ${pathOf(req.url)} (${reason})`);
      req.resume();
      reply(status, { ok: false, reason });
    };
    if (!allowed) return refuse(403, "origin");
    if (now() > expiresAt) {
      state = state === "waiting" ? "expired" : state;
      return refuse(410, "expired");
    }
    const path = pathOf(req.url);
    if (req.method === "OPTIONS" && (path === "/hello" || path === "/handoff")) {
      res.writeHead(204, {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": path === "/hello" ? "GET" : "POST",
        "access-control-allow-headers": "content-type, x-jobbored-handoff-code, x-jobbored-handoff-nonce",
        "access-control-max-age": "60",
        vary: "origin",
      });
      res.end();
      return;
    }
    const given = String(req.headers["x-jobbored-handoff-code"] || "");
    if (req.method === "GET" && path === "/hello") {
      const nonce = String(req.headers["x-jobbored-handoff-nonce"] || "");
      if (!NONCE_PATTERN.test(nonce)) return refuse(400, "nonce");
      return reply(200, {
        ok: true,
        app: "jobbored",
        state: state === "waiting" && !receiving ? "waiting" : "used",
        proof: helloProof(code, nonce),
      });
    }
    if (req.method !== "POST" || path !== "/handoff") return refuse(404, "route");
    if (state !== "waiting" || receiving) return refuse(409, "used");
    if (!sameCode(given, code)) return refuse(403, "code");
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > maxBytes) return refuse(413, "too-large");
    receiving = true;
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let over = false;
    let ended = false;
    // Sol S3: an upload cut off before its end frees the receiver for a retry.
    req.on("close", () => {
      if (ended) return;
      receiving = false;
      chunks.length = 0;
      log("handoff: an upload stopped before it finished; waiting for another");
    });
    req.on("data", (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > maxBytes) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      ended = true;
      receiving = false;
      if (over) return refuse(413, "too-large");
      /** @type {any} */
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return refuse(400, "not-json");
      }
      const shaped = shapePayload(body, code);
      if (!shaped) return refuse(400, "shape");
      payload = shaped;
      state = "ready";
      log(`handoff: received ${Object.keys(shaped.localStorage).length} settings, ${countRecords(shaped.indexedDB)} records`);
      reply(200, { ok: true });
      // One POST only: stop listening once it has answered.
      setImmediate(() => close());
      onReceived();
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const timer = setTimeout(() => {
    if (state === "waiting") state = "expired";
    close();
  }, Math.max(0, expiresAt - now()));
  timer.unref?.();

  let closed = false;
  function close() {
    clearTimeout(timer);
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections?.();
  }

  return {
    port,
    expiresAt,
    /** @returns {HandoffState} */
    get state() {
      if (state === "waiting" && now() > expiresAt) state = "expired";
      return state;
    },
    /** The payload, once. After this it is gone from the receiver. */
    take() {
      if (state !== "ready" || !payload) return null;
      const out = payload;
      payload = null;
      state = "taken";
      return out;
    },
    close() {
      payload = null;
      if (state === "waiting" || state === "ready") state = "closed";
      close();
    },
  };
}

/** @param {string | undefined} url */
function pathOf(url) {
  return String(url || "").split("?")[0];
}

/** @param {Record<string, unknown[]>} db */
export function countRecords(db) {
  return Object.values(db || {}).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
}

/**
 * Keeps only the expected shape: string settings, arrays of records per
 * store, a skipped count. Anything else in the body is dropped.
 * @param {any} body
 * @param {string} code
 * @returns {HandoffPayload | null}
 */
export function shapePayload(body, code) {
  if (!body || typeof body !== "object") return null;
  if (body.code !== undefined && !sameCode(String(body.code), code)) return null;
  const ls = body.localStorage;
  const db = body.indexedDB;
  if (!ls || typeof ls !== "object" || Array.isArray(ls)) return null;
  if (!db || typeof db !== "object" || Array.isArray(db)) return null;
  /** @type {Record<string, string>} */
  const localStorage = {};
  for (const [k, v] of Object.entries(ls)) if (typeof v === "string") localStorage[k] = v;
  /** @type {Record<string, unknown[]>} */
  const indexedDB = {};
  for (const [store, list] of Object.entries(db)) if (Array.isArray(list)) indexedDB[store] = list;
  const skipped = Number.isInteger(body.skipped) && body.skipped >= 0 ? body.skipped : 0;
  return { localStorage, indexedDB, skipped };
}

/**
 * The closing sentence main shows, from the counts the window reports.
 * @param {{ settings?: number, resumes?: number, samples?: number, drafts?: number, skipped?: number }} counts
 */
export function handoffSummary(counts) {
  const n = (/** @type {unknown} */ v) => (Number.isInteger(v) && /** @type {number} */ (v) > 0 ? /** @type {number} */ (v) : 0);
  const plural = (/** @type {number} */ k, /** @type {string} */ one, /** @type {string} */ many) => `${k} ${k === 1 ? one : many}`;
  const parts = [];
  if (n(counts.settings)) parts.push("your settings");
  if (n(counts.resumes)) parts.push(plural(n(counts.resumes), "resume", "resumes"));
  if (n(counts.samples)) parts.push(plural(n(counts.samples), "writing sample", "writing samples"));
  if (n(counts.drafts)) parts.push(plural(n(counts.drafts), "draft", "drafts"));
  const list = parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const copied = list ? `Copied ${list}.` : "Nothing was copied.";
  const skipped = n(counts.skipped) ? ` ${plural(n(counts.skipped), "item", "items")} could not be copied and ${n(counts.skipped) === 1 ? "was" : "were"} left in your browser.` : "";
  return copied + skipped;
}

/**
 * When the offer dialog appears (spec 3.8.1): an upgraded install (the
 * state file existed before this version ran), a window, no answer yet.
 * "later" keeps the File menu item and does not ask again at launch.
 * @param {{ smoke: boolean, stateExistedBefore: boolean, handoff: unknown }} input
 */
export function shouldOfferHandoff({ smoke, stateExistedBefore, handoff }) {
  return !smoke && stateExistedBefore && handoff === undefined;
}
