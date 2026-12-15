/**
 * Google sign-in inside the app (W3-S3, spec 3.6, PLAN 4.4, WAVE3 D-4).
 *
 * The flow Google documents for desktop apps: the authorization code with
 * PKCE in the owner's own browser, redirected to a listener on
 * 127.0.0.1 at a port the system picks, which answers one request and
 * closes. Google's embedded sign-in never runs in the window.
 *
 * Read against Google's pages on 2026-12-11 (defect W3-7):
 * - "OAuth 2.0 for Mobile & Desktop Apps": Desktop apps are public clients
 *   and cannot keep secrets; client_secret is optional in the token request;
 *   always use PKCE (S256 recommended); loopback redirect
 *   http://127.0.0.1:<port> on a random available port ("localhost" may
 *   trip client firewalls); refresh tokens are always returned for installed
 *   applications; token https://oauth2.googleapis.com/token, revoke
 *   https://oauth2.googleapis.com/revoke.
 * - "Using OAuth 2.0 to Access Google APIs", refresh token expiration: an
 *   External project whose consent screen is in "Testing" gets refresh
 *   tokens that expire in 7 days unless only name, email and profile scopes
 *   are asked. Sheets is not one of those, hence the Testing-mode hint.
 *
 * Everything that touches the outside (fetch, the listener, the browser,
 * the token store, the clock) is injected, so the whole flow runs in unit
 * tests against fakes. Logs carry reason codes only: never a token, code,
 * verifier, secret or full URL.
 */

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, rm, writeFile, mkdir, chmod } from "node:fs/promises";
import { dirname } from "node:path";

export const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
/** The same three scopes the page asks for in a browser (auth-session.js). */
export const SCOPES = Object.freeze([
  SHEETS_SCOPE,
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

export const GOOGLE_ENDPOINTS = Object.freeze({
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
});

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** A cached access token is handed out until this close to its expiry. */
export const REFRESH_MARGIN_MS = 60_000;
/** invalid_grant this soon after sign-in looks like Testing mode's 7-day expiry. */
export const TESTING_HINT_WINDOW_MS = 8 * 24 * 60 * 60_000;
export const TESTING_MODE_HINT = "If Google keeps asking every week, your Google Cloud project is still in Testing mode.";

/* Shown before the code is exchanged and the scopes are checked, either of
   which can still fail (Sol S4): it promises only that the answer arrived. */
export const PAGE_SIGNED_IN = "JobBored received Google's answer. Go back to JobBored to see whether you're signed in.";
export const PAGE_CANCELLED = "Sign-in was cancelled. You can close this tab.";

/* Smoke sign-in (PLAN 4.4): the release check reaches the morning page
   through the same bridge path the owner uses. Fixed, obviously fake. */
export const SMOKE_SAMPLE_TOKEN = "jobbored-smoke-sample-token";
export const SMOKE_CLIENT_ID = "jobbored-smoke.apps.googleusercontent.com";
export const SMOKE_EMAIL = "smoke@example.invalid";

/**
 * @typedef {{ clientId: string, clientSecret: string | null }} GoogleClient
 * @typedef {{ refreshToken: string, signedInAt: number, email?: string | null }} StoredSession
 * @typedef {{ kind: string, load(): Promise<StoredSession | null>, save(s: StoredSession): Promise<void>, clear(): Promise<void> }} SessionStore
 * @typedef {{ ok: true, accessToken: string, expiresIn: number, scope: string } | { ok: false, reason: string, hint?: string }} TokenAnswer
 * @typedef {{ method?: string, url?: string }} ListenerRequest
 * @typedef {{ status: number, body: string }} ListenerReply
 * @typedef {(handler: (req: ListenerRequest) => ListenerReply) => Promise<{ port: number, close(): void }>} Listen
 */

// ---- the client file ---------------------------------------------------------

/**
 * Google's downloaded client JSON. Only a "Desktop app" client (top-level
 * key "installed") can redirect to a loopback port; a "Web application"
 * client is refused with a reason the page can explain.
 * @param {string} text
 * @returns {{ ok: true, client: GoogleClient } | { ok: false, reason: "not_desktop_client" | "unreadable" }}
 */
export function parseClientFile(text) {
  /** @type {any} */
  let json;
  try {
    json = JSON.parse(String(text));
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (!json || typeof json !== "object") return { ok: false, reason: "unreadable" };
  if (!json.installed) return { ok: false, reason: json.web ? "not_desktop_client" : "unreadable" };
  const clientId = typeof json.installed.client_id === "string" ? json.installed.client_id.trim() : "";
  if (!clientId) return { ok: false, reason: "unreadable" };
  const secret = typeof json.installed.client_secret === "string" ? json.installed.client_secret.trim() : "";
  return { ok: true, client: { clientId, clientSecret: secret || null } };
}

/**
 * Reads the installed client file; null when it is missing or not usable.
 * @param {string} file
 * @param {{ readFile?: (p: string, enc: "utf8") => Promise<string> }} [fs]
 */
export async function readClientFile(file, fs = { readFile }) {
  try {
    const parsed = parseClientFile(await /** @type {any} */ (fs.readFile)(file, "utf8"));
    return parsed.ok ? parsed.client : null;
  } catch {
    return null;
  }
}

/**
 * Validates a file the owner picked and copies it to the app's place (0600).
 * The copy is re-serialized from the parsed client, so nothing else in the
 * picked file comes along.
 * @param {{ text: string, dest: string, fs?: { mkdir: Function, writeFile: Function, chmod: Function } }} input
 * @returns {Promise<{ ok: true, clientId: string } | { ok: false, reason: "not_desktop_client" | "unreadable" }>}
 */
export async function installClientFile({ text, dest, fs = { mkdir, writeFile, chmod } }) {
  const parsed = parseClientFile(text);
  if (!parsed.ok) return parsed;
  const { clientId, clientSecret } = parsed.client;
  const body = JSON.stringify({ installed: { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) } }, null, 2);
  await fs.mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  await fs.writeFile(dest, body, { mode: 0o600 });
  await fs.chmod(dest, 0o600);
  return { ok: true, clientId };
}

// ---- token stores (decision D-4) ---------------------------------------------

/** Signed in until the app quits. @returns {SessionStore} */
export function createMemoryStore() {
  /** @type {StoredSession | null} */
  let held = null;
  return {
    kind: "memory",
    async load() {
      return held ? { ...held } : null;
    },
    async save(session) {
      held = { ...session };
    },
    async clear() {
      held = null;
    },
  };
}

/**
 * On disk, encrypted with Electron's safeStorage (its key lives in the login
 * keychain as "JobBored Safe Storage"). A file that will not decrypt, for
 * example after a differently signed rebuild, reads as signed out and is
 * removed.
 * @param {{ safeStorage: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string },
 *           file: string, fs?: { readFile: Function, writeFile: Function, mkdir: Function, chmod: Function, rm: Function },
 *           log?: (line: string) => void }} input
 * @returns {SessionStore}
 */
export function createKeychainStore({ safeStorage, file, fs = { readFile, writeFile, mkdir, chmod, rm }, log = () => {} }) {
  return {
    kind: "keychain",
    async load() {
      /** @type {string} */
      let raw;
      try {
        raw = await fs.readFile(file, "utf8");
      } catch {
        return null;
      }
      try {
        const box = JSON.parse(raw);
        const plain = safeStorage.decryptString(Buffer.from(String(box.data), "base64"));
        const session = JSON.parse(plain);
        if (!session || typeof session.refreshToken !== "string" || !session.refreshToken) throw new Error("empty");
        return { refreshToken: session.refreshToken, signedInAt: Number(session.signedInAt) || 0, email: session.email ?? null };
      } catch {
        log("google: the saved sign-in could not be read; signed out");
        await fs.rm(file, { force: true }).catch(() => {});
        return null;
      }
    },
    async save(session) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("encryption_unavailable");
      const data = safeStorage.encryptString(JSON.stringify(session)).toString("base64");
      await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await fs.writeFile(file, JSON.stringify({ v: 1, data }), { mode: 0o600 });
      await fs.chmod(file, 0o600);
    },
    async clear() {
      await fs.rm(file, { force: true });
    },
  };
}

/** What the sign-in status tells the owner about where the sign-in is kept. */
export const KEPT_NOTES = Object.freeze({
  keychain: "Your sign-in is kept on this Mac, locked with your login keychain.",
  memory: "Your Mac's keychain was not available, so your sign-in lasts until you quit JobBored.",
});

/**
 * Decision D-4 (confirmed): the sign-in is kept on disk, encrypted with a key
 * in the login keychain. When the keychain is not available or refuses to
 * encrypt, the sign-in is held in memory instead, so the owner still gets
 * one, and `kind` says "memory" from then on so the status can tell them.
 * A refusal is not retried within a run: the next launch tries again.
 * @param {{ safeStorage?: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string } | null,
 *           file: string, fs?: any, log?: (line: string) => void }} input
 * @returns {SessionStore}
 */
export function createSessionStore({ safeStorage, file, fs, log = () => {} }) {
  if (!file) throw new Error("the sign-in store needs a file");
  const memory = createMemoryStore();
  const keychain = safeStorage ? createKeychainStore({ safeStorage, file, fs, log }) : null;
  /** @type {"keychain" | "memory" | null} null until the keychain is first asked */
  let mode = null;

  /** @param {string} why */
  function fallBack(why) {
    mode = "memory";
    log(`google: the keychain ${why}; the sign-in lasts until the app quits`);
  }

  function current() {
    if (mode) return mode;
    let available = false;
    try {
      available = Boolean(keychain && safeStorage?.isEncryptionAvailable());
    } catch {
      available = false;
    }
    if (available) mode = "keychain";
    else fallBack("is not available");
    return /** @type {"keychain" | "memory"} */ (mode);
  }

  return {
    get kind() {
      return current();
    },
    async load() {
      if (current() === "memory") return memory.load();
      return /** @type {SessionStore} */ (keychain).load();
    },
    async save(session) {
      if (current() === "keychain") {
        try {
          await /** @type {SessionStore} */ (keychain).save(session);
          return;
        } catch {
          fallBack("refused to keep the sign-in");
        }
      }
      await memory.save(session);
    },
    async clear() {
      await memory.clear();
      // A file left by an earlier run goes too, whichever store is in use now.
      if (keychain) await keychain.clear();
    },
  };
}

// ---- PKCE and the loopback listener --------------------------------------------

/** @param {Buffer} buf */
const b64url = (buf) => buf.toString("base64url");

/** @param {(n: number) => Buffer} [random] */
export function createPkce(random = randomBytes) {
  const verifier = b64url(random(64));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/**
 * The real listener: 127.0.0.1, a port the system picks, closed by the
 * caller after one use. Only GET is answered; the body is a static page
 * with no script.
 * @type {Listen}
 */
export function listenLoopback(handler) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const reply = handler({ method: req.method, url: req.url });
      res.writeHead(reply.status, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'",
        "referrer-policy": "no-referrer",
        // One request per connection, so closing the listener leaves nothing open.
        connection: "close",
      });
      res.end(reply.body);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      resolve({
        port,
        close() {
          // Stops new connections now; the reply already being written still finishes.
          server.close();
          server.closeIdleConnections?.();
        },
      });
    });
  });
}

/** @param {string} text */
function page(text) {
  return `<!doctype html><meta charset="utf-8"><title>JobBored</title><p>${text}</p>`;
}

// ---- the flow ------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {() => Promise<GoogleClient | null> | GoogleClient | null} deps.readClient
 * @param {SessionStore} deps.store
 * @param {typeof fetch} deps.fetch
 * @param {Listen} [deps.listen]
 * @param {(url: string) => void | Promise<void>} deps.openBrowser
 * @param {(line: string) => void} [deps.log]
 * @param {() => number} [deps.now]
 * @param {(n: number) => Buffer} [deps.random]
 * @param {number} [deps.timeoutMs]
 * @param {{ auth: string, token: string, revoke: string }} [deps.endpoints]
 * @param {() => void} [deps.onSignedIn] main shows and focuses the window
 */
export function createGoogleAuth({
  readClient,
  store,
  fetch: fetchImpl,
  listen = listenLoopback,
  openBrowser,
  log = () => {},
  now = Date.now,
  random = randomBytes,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
  endpoints = GOOGLE_ENDPOINTS,
  onSignedIn = () => {},
}) {
  /** @type {{ accessToken: string, expiresAt: number, scope: string } | null} */
  let cached = null;
  /** @type {StoredSession | null | undefined} undefined until read from the store */
  let session;
  /** @type {{ finish: (answer: TokenAnswer) => void, controller: AbortController } | null} */
  let open = null;
  /* Sol B3: every sign-out, and every sign-in that is kept, starts a new
     generation. An answer from Google that arrives after its generation
     ended (a refresh racing a sign-out) is dropped, never cached or saved. */
  let generation = 0;
  /* Saves and clears of the kept sign-in run one after another, so a clear
     queued during a save always wins. */
  /** @type {Promise<unknown>} */
  let storeQueue = Promise.resolve();

  /** @template T @param {() => Promise<T>} op @returns {Promise<T>} */
  function queueStore(op) {
    const next = storeQueue.then(op, op);
    storeQueue = next.catch(() => {});
    return next;
  }

  async function loadSession() {
    if (session !== undefined) return session;
    const gen = generation;
    const loaded = await store.load().catch(() => null);
    // A sign-out or a new sign-in while the store was being read decides instead.
    if (session === undefined && gen === generation) session = loaded;
    return session ?? null;
  }

  async function clearSession() {
    generation += 1;
    session = null;
    cached = null;
    await queueStore(() => store.clear()).catch(() => log("google: could not remove the saved sign-in"));
  }

  /**
   * Best effort: tells Google to forget credentials this app will not keep.
   * @param {{ refresh_token?: unknown, access_token?: unknown }} json
   */
  async function discard(json) {
    const token = typeof json.refresh_token === "string" && json.refresh_token ? json.refresh_token : json.access_token;
    if (typeof token !== "string" || !token) return;
    try {
      await postForm(endpoints.revoke, { token });
    } catch {
      log("google: could not revoke a sign-in that was not kept");
    }
  }

  /** @param {string} url @param {Record<string, string>} form @param {AbortSignal} [signal] */
  async function postForm(url, form, signal) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      ...(signal ? { signal } : {}),
    });
    /** @type {any} */
    let json = {};
    try {
      json = await res.json();
    } catch {
      json = {};
    }
    return { ok: res.ok, status: res.status, json };
  }

  /** @param {{ access_token?: unknown, expires_in?: unknown, scope?: unknown }} json @returns {TokenAnswer} */
  function cache(json) {
    const expiresIn = Number(json.expires_in) || 3600;
    cached = { accessToken: String(json.access_token), expiresAt: now() + expiresIn * 1000, scope: String(json.scope || "") };
    return { ok: true, accessToken: cached.accessToken, expiresIn, scope: cached.scope };
  }

  /** @returns {TokenAnswer | null} */
  function fromCache() {
    if (!cached || cached.expiresAt - now() <= REFRESH_MARGIN_MS) return null;
    return {
      ok: true,
      accessToken: cached.accessToken,
      expiresIn: Math.floor((cached.expiresAt - now()) / 1000),
      scope: cached.scope,
    };
  }

  /** @param {GoogleClient} client @param {StoredSession} held @returns {Promise<TokenAnswer>} */
  async function refresh(client, held) {
    const gen = generation;
    let answer;
    try {
      answer = await postForm(endpoints.token, {
        grant_type: "refresh_token",
        refresh_token: held.refreshToken,
        client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      });
    } catch {
      log("google: refresh failed (network); still signed in");
      return { ok: false, reason: "network" };
    }
    if (gen !== generation) {
      // Signed out (or signed in again) while Google answered: this token belongs to nobody now.
      log("google: a refresh finished after the sign-in changed; dropped");
      return { ok: false, reason: "signed_out" };
    }
    if (answer.ok && answer.json.access_token) {
      log("google: refreshed");
      return cache(answer.json);
    }
    if (answer.json && answer.json.error === "invalid_grant") {
      log("google: refresh refused (invalid_grant); signed out");
      const recent = held.signedInAt > 0 && now() - held.signedInAt < TESTING_HINT_WINDOW_MS;
      await clearSession();
      return { ok: false, reason: "signed_out", ...(recent ? { hint: TESTING_MODE_HINT } : {}) };
    }
    log(`google: refresh failed (${answer.status}); still signed in`);
    return { ok: false, reason: "network" };
  }

  /** @param {GoogleClient} client @param {{ forceConsent: boolean }} opts @returns {Promise<TokenAnswer>} */
  async function signIn(client, { forceConsent }) {
    // One sign-in at a time: a new request replaces the one still open.
    if (open) open.finish({ ok: false, reason: "cancelled" });
    const state = b64url(random(32));
    const { verifier, challenge } = createPkce(random);
    const held = await loadSession();

    /** @type {(answer: TokenAnswer) => void} */
    let settle = () => {};
    /** @type {Promise<TokenAnswer>} */
    const outcome = new Promise((resolve) => {
      settle = resolve;
    });
    /** @type {{ port: number, close(): void } | null} */
    let listener = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let answered = false;
    const attempt = {
      controller: new AbortController(),
      /** @param {TokenAnswer} answer */
      finish(answer) {
        if (open === attempt) open = null;
        clearTimeout(timer);
        answered = true;
        listener?.close();
        // A Cancel, sign-out or newer attempt stops this one's exchange too.
        attempt.controller.abort();
        settle(answer);
      },
    };
    open = attempt;

    /** @type {(code: string) => void} */
    let onCode = () => {};
    listener = await listen((req) => {
      if (answered || req.method !== "GET") return { status: 400, body: page("Not here.") };
      /** @type {URL} */
      let url;
      try {
        url = new URL(String(req.url || ""), "http://127.0.0.1");
      } catch {
        return { status: 400, body: page("Not here.") };
      }
      // A wrong path or state is someone else's request: ignore it and keep waiting.
      if (url.pathname !== "/" || url.searchParams.get("state") !== state) return { status: 400, body: page("Not here.") };
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");
      if (code) {
        answered = true;
        onCode(code);
        return { status: 200, body: page(PAGE_SIGNED_IN) };
      }
      if (error) {
        log(`google: sign-in ended in the browser (${error === "access_denied" ? "denied" : "error"})`);
        attempt.finish({ ok: false, reason: error === "access_denied" ? "denied" : "cancelled" });
        return { status: 200, body: page(PAGE_CANCELLED) };
      }
      return { status: 400, body: page("Not here.") };
    });
    if (open !== attempt) {
      // Replaced while the listener was starting.
      listener.close();
      return outcome;
    }
    const redirectUri = `http://127.0.0.1:${listener.port}`;
    timer = setTimeout(() => {
      log("google: sign-in timed out");
      attempt.finish({ ok: false, reason: "timeout" });
    }, timeoutMs);
    timer.unref?.();

    onCode = (code) => {
      listener?.close();
      void exchange(client, code, redirectUri, verifier, attempt).then(
        (answer) => attempt.finish(answer),
        () => attempt.finish({ ok: false, reason: "network" }),
      );
    };

    const params = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: forceConsent || !held ? "consent" : "select_account",
    });
    if (held && held.email) params.set("login_hint", held.email);
    log("google: sign-in opened in the browser");
    try {
      await openBrowser(`${endpoints.auth}?${params.toString()}`);
    } catch {
      attempt.finish({ ok: false, reason: "network" });
    }
    return outcome;
  }

  /**
   * @param {GoogleClient} client @param {string} code @param {string} redirectUri @param {string} verifier
   * @param {{ controller: AbortController }} attempt
   * @returns {Promise<TokenAnswer>}
   */
  async function exchange(client, code, redirectUri, verifier, attempt) {
    const current = () => open === attempt && !attempt.controller.signal.aborted;
    let answer;
    try {
      answer = await postForm(
        endpoints.token,
        {
          grant_type: "authorization_code",
          code,
          client_id: client.clientId,
          ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        attempt.controller.signal,
      );
    } catch {
      if (!current()) return { ok: false, reason: "cancelled" };
      log("google: code exchange failed (network)");
      return { ok: false, reason: "network" };
    }
    if (!current()) {
      // Cancelled, signed out or replaced while Google answered: keep nothing.
      log("google: a sign-in finished after it was cancelled; nothing kept");
      await discard(answer.json || {});
      return { ok: false, reason: "cancelled" };
    }
    if (!answer.ok || !answer.json.access_token) {
      log(`google: code exchange refused (${answer.status})`);
      return { ok: false, reason: "denied" };
    }
    const granted = String(answer.json.scope || "").split(/\s+/);
    if (!granted.includes(SHEETS_SCOPE)) {
      log("google: signed in without Sheets access; nothing kept");
      return { ok: false, reason: "scope_missing" };
    }
    // This attempt now owns the sign-in: anything older in flight is dropped.
    generation += 1;
    const gen = generation;
    const result = cache(answer.json);
    if (typeof answer.json.refresh_token === "string" && answer.json.refresh_token) {
      const previous = session || null;
      const next = { refreshToken: answer.json.refresh_token, signedInAt: now(), email: previous?.email ?? null };
      session = next;
      try {
        await queueStore(async () => {
          if (gen === generation) await store.save(next);
        });
      } catch {
        log("google: could not save the sign-in; it lasts until the app quits");
      }
    }
    if (gen !== generation || !current()) {
      // Signed out while the sign-in was being saved: the clear queued after the save removed it.
      log("google: signed out while the sign-in was being saved; nothing kept");
      await discard(answer.json);
      return { ok: false, reason: "cancelled" };
    }
    log(`google: signed in (store: ${store.kind})`);
    onSignedIn();
    return result;
  }

  return {
    async status() {
      const client = await readClient();
      const held = await loadSession();
      return {
        configured: Boolean(client),
        signedIn: Boolean(client && (fromCache() || held)),
        ...(held && held.email ? { email: held.email } : {}),
        // Decision D-4: the owner is told where the sign-in is kept.
        keptIn: store.kind,
        keptNote: KEPT_NOTES[/** @type {"keychain" | "memory"} */ (store.kind)] || "",
      };
    },

    /**
     * `fresh` skips the cached access token and refreshes with the kept
     * sign-in, so the caller gets a full hour (the nightly search).
     * @param {{ interactive?: boolean, forceConsent?: boolean, fresh?: boolean }} [request] @returns {Promise<TokenAnswer>}
     */
    async getAccessToken({ interactive = false, forceConsent = false, fresh = false } = {}) {
      const client = await readClient();
      if (!client) return { ok: false, reason: "no_client" };
      if (!forceConsent) {
        const hit = fresh ? null : fromCache();
        if (hit) return hit;
        const held = await loadSession();
        if (held) {
          const refreshed = await refresh(client, held);
          if (refreshed.ok || refreshed.reason === "network" || !interactive) return refreshed;
        }
      }
      if (!interactive) return { ok: false, reason: "signed_out" };
      return signIn(client, { forceConsent });
    },

    async cancelSignIn() {
      if (open) {
        log("google: sign-in cancelled");
        open.finish({ ok: false, reason: "cancelled" });
      }
    },

    async signOut() {
      if (open) open.finish({ ok: false, reason: "cancelled" });
      const held = await loadSession();
      const token = held?.refreshToken || cached?.accessToken;
      // Nothing that answers from here on may bring the sign-in back.
      generation += 1;
      cached = null;
      // Forgotten here before Google is told: the page reloads when its session ends, and a
      // slow revoke must not let its next status() find the old sign-in.
      await clearSession();
      if (token) {
        try {
          await postForm(endpoints.revoke, { token });
        } catch {
          log("google: revoke did not reach Google (signed out here anyway)");
        }
      }
      // Again, for a save that was in progress when sign-out began.
      await clearSession();
      log("google: signed out");
      return { ok: true };
    },
  };
}

/**
 * The main process's one way to get a Google access token without the
 * window (the nightly search, NIGHTLY-SEARCH-CONTRACT "Google access"):
 * refreshes with the kept sign-in and returns a fresh access token, or null
 * when nobody is signed in or the refresh did not work. Never opens the
 * browser. Logs a reason code only, never the token.
 * @param {{ getAccessToken(request?: { interactive?: boolean, fresh?: boolean }): Promise<TokenAnswer> }} google
 *   the backend createGoogleAuth (or chooseGoogleBackend) made for this run
 * @param {{ log?: (line: string) => void }} [opts]
 * @returns {Promise<string | null>}
 */
export async function mintGoogleAccessToken(google, { log = () => {} } = {}) {
  /** @type {TokenAnswer} */
  let answer;
  try {
    answer = await google.getAccessToken({ interactive: false, fresh: true });
  } catch {
    answer = { ok: false, reason: "network" };
  }
  if (answer.ok && typeof answer.accessToken === "string" && answer.accessToken) return answer.accessToken;
  log(`google: no access token for the main process (${answer.ok ? "empty" : answer.reason})`);
  return null;
}

/**
 * Smoke sign-in for the release check (PLAN 4.4): always signed in, with a
 * fixed sample token that no Google API accepts. Sheets stays fenced by W4.
 */
export function createSmokeGoogle() {
  return {
    async status() {
      return { configured: true, signedIn: true, email: SMOKE_EMAIL };
    },
    /** @returns {Promise<TokenAnswer>} */
    async getAccessToken() {
      return { ok: true, accessToken: SMOKE_SAMPLE_TOKEN, expiresIn: 3600, scope: SCOPES.join(" ") };
    },
    async cancelSignIn() {},
    async signOut() {
      return { ok: true };
    },
  };
}

/**
 * The one place that chooses the smoke sign-in. Only a smoke run
 * (JOBBORED_DESKTOP_SMOKE === "1", decided by app-config.isSmokeMode) gets
 * the sample; anything else gets the real flow built by makeReal.
 * @template T
 * @param {{ smoke: boolean, makeReal: () => T }} input
 */
export function chooseGoogleBackend({ smoke, makeReal }) {
  return smoke === true ? createSmokeGoogle() : makeReal();
}
