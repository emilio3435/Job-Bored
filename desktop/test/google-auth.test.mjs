// W3-S3 (spec 3.6.3, S3 acceptance 1-3, PLAN 4.4, WAVE3 D-4): Google
// sign-in in the app, with Google, the browser, the listener, the clock and
// the keychain replaced by fakes. No real OAuth, no browser, no keychain.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHANNELS, FORBIDDEN, registerIpc } from "../ipc.mjs";
import {
  GOOGLE_ENDPOINTS,
  KEPT_NOTES,
  PAGE_SIGNED_IN,
  SCOPES,
  SHEETS_SCOPE,
  SMOKE_SAMPLE_TOKEN,
  TESTING_MODE_HINT,
  chooseGoogleBackend,
  createGoogleAuth,
  createKeychainStore,
  createMemoryStore,
  createSessionStore,
  installClientFile,
  listenLoopback,
  mintGoogleAccessToken,
  parseClientFile,
  readClientFile,
} from "../google-auth.mjs";
import { isSmokeMode } from "../app-config.mjs";

const CLIENT = { clientId: "123-desktop.apps.googleusercontent.com", clientSecret: "GOCSPX-desktop-secret" };
const GRANTED = SCOPES.join(" ");

/** A fake listener: the test plays the browser by calling `hit`. */
function fakeListen() {
  const made = /** @type {any[]} */ ([]);
  /** @param {(req: { method?: string, url?: string }) => { status: number, body: string }} handler */
  const listen = async (handler) => {
    const l = { port: 51234 + made.length, closed: false, handler, close() { l.closed = true; } };
    made.push(l);
    return l;
  };
  return {
    listen,
    made,
    get last() {
      return made[made.length - 1];
    },
    /** @param {string} path */
    hit(path, method = "GET") {
      const l = made[made.length - 1];
      if (l.closed) return { status: 0, body: "connection refused" };
      return l.handler({ method, url: path });
    },
  };
}

/**
 * A fake Google: answers the token and revoke endpoints from a script.
 * @param {{ token?: (form: URLSearchParams) => { status: number, json: any } | Error }} [script]
 */
function fakeGoogle(script = {}) {
  const calls = /** @type {{ url: string, form: URLSearchParams }[]} */ ([]);
  /** @type {any} */
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init) => {
    const form = new URLSearchParams(String(init.body));
    calls.push({ url, form });
    let answer = { status: 200, json: {} };
    if (url === GOOGLE_ENDPOINTS.token) {
      const scripted = script.token
        ? script.token(form)
        : form.get("grant_type") === "authorization_code"
          ? { status: 200, json: { access_token: "ya29.first", expires_in: 3600, scope: GRANTED, refresh_token: "1//refresh-one" } }
          : { status: 200, json: { access_token: "ya29.refreshed", expires_in: 3600, scope: GRANTED } };
      if (scripted instanceof Error) throw scripted;
      answer = scripted;
    }
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.json };
  };
  return { fetch: fetchImpl, calls };
}

/** The sign-in fields of a status, without where it is kept (tested on its own below). */
function core(/** @type {any} */ status) {
  const { keptIn: _keptIn, keptNote: _keptNote, ...rest } = status;
  return rest;
}

/** Deterministic random bytes so the state and verifier are known. */
function counterRandom() {
  let n = 0;
  return (/** @type {number} */ size) => Buffer.alloc(size, ++n);
}

function setup({ client = /** @type {any} */ (CLIENT), store = createMemoryStore(), google = fakeGoogle(), now = () => 1_000_000, timeoutMs = 1_000 } = {}) {
  const listener = fakeListen();
  const opened = /** @type {string[]} */ ([]);
  const lines = /** @type {string[]} */ ([]);
  let signedIn = 0;
  const auth = createGoogleAuth({
    readClient: () => client,
    store,
    fetch: google.fetch,
    listen: listener.listen,
    openBrowser: (url) => {
      opened.push(url);
    },
    log: (line) => lines.push(line),
    now,
    random: counterRandom(),
    timeoutMs,
    onSignedIn: () => {
      signedIn += 1;
    },
  });
  return { auth, listener, opened, lines, google, store, get signedIn() { return signedIn; } };
}

/** Starts an interactive sign-in and waits until the browser was opened. */
async function begin(/** @type {ReturnType<typeof setup>} */ t, opts = {}) {
  const before = t.opened.length;
  const pending = t.auth.getAccessToken({ interactive: true, ...opts });
  for (let i = 0; i < 50 && t.opened.length === before; i += 1) await new Promise((r) => setImmediate(r));
  const url = new URL(t.opened[t.opened.length - 1]);
  return { pending, url, state: /** @type {string} */ (url.searchParams.get("state")) };
}

test("the auth URL carries every parameter in 3.6.3 and never the secret", async () => {
  const t = setup();
  const { url, state, pending } = await begin(t);
  assert.equal(`${url.origin}${url.pathname}`, GOOGLE_ENDPOINTS.auth);
  const p = url.searchParams;
  assert.equal(p.get("client_id"), CLIENT.clientId);
  assert.equal(p.get("redirect_uri"), `http://127.0.0.1:${t.listener.last.port}`);
  assert.equal(p.get("response_type"), "code");
  assert.equal(p.get("scope"), GRANTED);
  assert.match(state, /^[A-Za-z0-9_-]{43}$/, "32 random bytes, base64url");
  assert.equal(p.get("code_challenge_method"), "S256");
  assert.match(String(p.get("code_challenge")), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(p.get("access_type"), "offline");
  assert.equal(p.get("prompt"), "consent", "no stored session yet");
  assert.equal(url.href.includes(CLIENT.clientSecret), false);
  assert.equal(url.href.includes("client_secret"), false);
  t.listener.hit(`/?state=${state}&code=4/abc`);
  const answer = await pending;
  assert.equal(answer.ok, true);
  // PKCE: the verifier sent at exchange hashes to the challenge in the URL.
  const exchange = t.google.calls.find((c) => c.form.get("grant_type") === "authorization_code");
  assert.ok(exchange);
  const verifier = String(exchange.form.get("code_verifier"));
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), p.get("code_challenge"));
  assert.equal(exchange.form.get("redirect_uri"), p.get("redirect_uri"));
  assert.equal(exchange.form.get("code"), "4/abc");
  assert.equal(exchange.form.get("client_secret"), CLIENT.clientSecret, "Google lets a desktop client send it; it is optional");
});

test("a callback with a wrong state is ignored and the wait continues; a second callback is rejected", async () => {
  const t = setup();
  const { state, pending } = await begin(t);
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  assert.equal(t.listener.hit(`/?state=wrong&code=evil`).status, 400);
  assert.equal(t.listener.hit(`/favicon.ico`).status, 400);
  assert.equal(t.listener.hit(`/?state=${state}&code=x`, "POST").status, 400);
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "still waiting for the real answer");
  assert.equal(t.listener.last.closed, false);
  const first = t.listener.hit(`/?state=${state}&code=good`);
  assert.equal(first.status, 200);
  assert.match(first.body, new RegExp(PAGE_SIGNED_IN.replace(/[.']/g, ".")));
  assert.equal(/<script/i.test(first.body), false, "the reply page runs no script");
  assert.equal(t.listener.last.closed, true, "closed after one use");
  assert.notEqual(t.listener.hit(`/?state=${state}&code=again`).status, 200);
  const answer = await pending;
  assert.equal(answer.ok, true);
  assert.equal(t.google.calls.filter((c) => c.form.get("grant_type") === "authorization_code").length, 1);
  assert.equal(t.signedIn, 1, "main is told, so it shows the window");
});

test("a sign-in that is never finished times out and closes the listener", async () => {
  const t = setup({ timeoutMs: 20 });
  const { pending } = await begin(t);
  assert.deepEqual(await pending, { ok: false, reason: "timeout" });
  assert.equal(t.listener.last.closed, true);
});

test("cancel, a denied consent, and a second sign-in replacing the first", async () => {
  const t = setup();
  const first = await begin(t);
  await t.auth.cancelSignIn();
  assert.deepEqual(await first.pending, { ok: false, reason: "cancelled" });
  assert.equal(t.listener.last.closed, true);

  const second = await begin(t);
  const reply = t.listener.hit(`/?state=${second.state}&error=access_denied`);
  assert.match(reply.body, /cancelled/);
  assert.deepEqual(await second.pending, { ok: false, reason: "denied" });

  const third = await begin(t);
  const thirdListener = t.listener.last;
  const fourth = t.auth.getAccessToken({ interactive: true });
  assert.deepEqual(await third.pending, { ok: false, reason: "cancelled" }, "one sign-in at a time");
  assert.equal(thirdListener.closed, true);
  await t.auth.cancelSignIn();
  assert.equal((await fourth).ok, false);
});

// ---- Sol autopilot-w3-train-B3: a late answer never outlives cancel, sign-out or replacement ----

/**
 * A Google whose token endpoint answers only when the test says so, so the
 * owner can cancel, sign out or start again while the exchange is in flight.
 * The fetch also honours the abort signal the auth module passes.
 */
function gatedGoogle() {
  const calls = /** @type {{ url: string, form: URLSearchParams }[]} */ ([]);
  /** @type {Array<{ form: URLSearchParams, release: (json: any) => void, aborted: () => boolean }>} */
  const held = [];
  /** @type {any} */
  const fetchImpl = (/** @type {string} */ url, /** @type {any} */ init) => {
    const form = new URLSearchParams(String(init.body));
    calls.push({ url, form });
    if (url !== GOOGLE_ENDPOINTS.token) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    return new Promise((resolve) => {
      held.push({
        form,
        aborted: () => Boolean(init.signal && init.signal.aborted),
        release: (json) => resolve({ ok: true, status: 200, json: async () => json }),
      });
    });
  };
  return { fetch: fetchImpl, calls, held };
}

const flush = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r));
};

/** A store that records what it holds and can hold a save open. */
function slowStore() {
  /** @type {any} */
  let held = null;
  /** @type {(() => void) | null} */
  let releaseSave = null;
  let gate = false;
  return {
    kind: "keychain",
    get held() {
      return held;
    },
    holdNextSave() {
      gate = true;
    },
    finishSave() {
      releaseSave?.();
    },
    async load() {
      return held ? { ...held } : null;
    },
    async save(/** @type {any} */ session) {
      if (gate) {
        gate = false;
        await new Promise((r) => {
          releaseSave = () => r(undefined);
        });
      }
      held = { ...session };
    },
    async clear() {
      held = null;
    },
  };
}

const CODE_ANSWER = (/** @type {string} */ refresh) => ({ access_token: `ya29.${refresh}`, expires_in: 3600, scope: GRANTED, refresh_token: `1//${refresh}` });

test("Sol B3: Cancel while the code exchange is in flight keeps nothing, revokes what Google sent and never focuses the window", async () => {
  const google = gatedGoogle();
  const store = createMemoryStore();
  const t = setup({ store, google });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await flush();
  assert.equal(google.held.length, 1, "the exchange is in flight");
  await t.auth.cancelSignIn();
  assert.deepEqual(await pending, { ok: false, reason: "cancelled" });
  assert.equal(google.held[0].aborted(), true, "the exchange is aborted");
  google.held[0].release(CODE_ANSWER("late"));
  await flush();
  assert.equal(await store.load(), null, "no refresh token saved after Cancel");
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
  assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
  assert.equal(t.signedIn, 0, "the window is not brought forward");
  assert.equal(google.calls.find((c) => c.url === GOOGLE_ENDPOINTS.revoke)?.form.get("token"), "1//late");
});

test("Sol B3: sign-out while the code exchange is in flight leaves no sign-in behind", async () => {
  const google = gatedGoogle();
  const store = createMemoryStore();
  const t = setup({ store, google });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await flush();
  assert.deepEqual(await t.auth.signOut(), { ok: true });
  google.held[0].release(CODE_ANSWER("late"));
  assert.equal((await pending).ok, false);
  await flush();
  assert.equal(await store.load(), null);
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
  assert.equal(t.signedIn, 0);
});

test("Sol B3: a replaced sign-in's late answer never overwrites the new one", async () => {
  const google = gatedGoogle();
  const store = createMemoryStore();
  const t = setup({ store, google });
  const first = await begin(t);
  t.listener.made[0].handler({ method: "GET", url: `/?state=${first.state}&code=c1` });
  await flush();
  const second = await begin(t);
  assert.deepEqual(await first.pending, { ok: false, reason: "cancelled" });
  t.listener.hit(`/?state=${second.state}&code=c2`);
  await flush();
  assert.equal(google.held.length, 2);
  google.held[1].release(CODE_ANSWER("second"));
  assert.equal(/** @type {any} */ (await second.pending).accessToken, "ya29.second");
  google.held[0].release(CODE_ANSWER("first"));
  await flush();
  assert.equal((await store.load())?.refreshToken, "1//second", "the replaced attempt did not overwrite the saved sign-in");
  assert.equal(/** @type {any} */ (await t.auth.getAccessToken({ interactive: false })).accessToken, "ya29.second");
  assert.equal(t.signedIn, 1);
});

test("Sol B3: sign-out while a refresh is in flight does not bring the access token back", async () => {
  let clock = 1_000_000;
  const google = gatedGoogle();
  const store = createMemoryStore();
  const t = setup({ store, google, now: () => clock });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await flush();
  google.held[0].release(CODE_ANSWER("one"));
  assert.equal((await pending).ok, true);
  clock += 2 * 3600 * 1000;
  const refreshing = t.auth.getAccessToken({ interactive: false });
  await flush();
  assert.equal(google.held.length, 2, "the refresh is in flight");
  await t.auth.signOut();
  google.held[1].release({ access_token: "ya29.after-sign-out", expires_in: 3600, scope: GRANTED });
  const answer = /** @type {any} */ (await refreshing);
  assert.notEqual(answer.accessToken, "ya29.after-sign-out", "a refresh that finished after sign-out hands out no token");
  assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
});

test("session-reload: the kept sign-in is gone before Google answers the revoke", async () => {
  // The page reloads when its session ends and its next boot asks status(): a slow revoke must not report the old sign-in.
  const google = gatedGoogle();
  /** @type {((value: any) => void) | null} */
  let answerRevoke = null;
  /** @type {any} */
  const fetchImpl = (/** @type {string} */ url, /** @type {any} */ init) => {
    if (url !== GOOGLE_ENDPOINTS.revoke) return google.fetch(url, init);
    google.calls.push({ url, form: new URLSearchParams(String(init.body)) });
    return new Promise((resolve) => {
      answerRevoke = resolve;
    });
  };
  const store = createMemoryStore();
  const t = setup({ store, google: /** @type {any} */ ({ ...google, fetch: fetchImpl }) });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await flush();
  google.held[0].release(CODE_ANSWER("kept"));
  assert.equal((await pending).ok, true);
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: true });
  const out = t.auth.signOut();
  await flush();
  assert.ok(answerRevoke, "the revoke is still waiting on Google");
  assert.equal(await store.load(), null, "nothing is kept while Google is told");
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
  assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
  /** @type {any} */ (answerRevoke)({ ok: true, status: 200, json: async () => ({}) });
  assert.deepEqual(await out, { ok: true });
  assert.equal(google.calls.filter((c) => c.url === GOOGLE_ENDPOINTS.revoke).at(-1)?.form.get("token"), "1//kept");
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
});

test("Sol B3: sign-out while the sign-in is being saved ends signed out on disk too", async () => {
  const google = gatedGoogle();
  const store = slowStore();
  const t = setup({ store: /** @type {any} */ (store), google });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await flush();
  store.holdNextSave();
  google.held[0].release(CODE_ANSWER("saving"));
  await flush();
  const out = t.auth.signOut();
  await flush();
  store.finishSave();
  await out;
  await pending;
  await flush();
  assert.equal(store.held, null, "the save that was in progress did not outlive sign-out");
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
  assert.equal(t.signedIn, 0);
});

test("a Web application client file is refused; a Desktop one is installed 0600 with nothing extra", async () => {
  assert.deepEqual(parseClientFile(JSON.stringify({ web: { client_id: "w" } })), { ok: false, reason: "not_desktop_client" });
  assert.deepEqual(parseClientFile("not json"), { ok: false, reason: "unreadable" });
  assert.deepEqual(parseClientFile(JSON.stringify({ installed: {} })), { ok: false, reason: "unreadable" });
  const dir = mkdtempSync(join(tmpdir(), "jb-w3s3-client-"));
  try {
    const dest = join(dir, ".jobbored", "desktop", "google-oauth-client.json");
    assert.deepEqual(await installClientFile({ text: JSON.stringify({ web: { client_id: "w" } }), dest }), { ok: false, reason: "not_desktop_client" });
    assert.equal(existsSync(dest), false);
    const text = JSON.stringify({ installed: { client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret, project_id: "p", extra: "x" } });
    assert.deepEqual(await installClientFile({ text, dest }), { ok: true, clientId: CLIENT.clientId });
    assert.equal(statSync(dest).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(dest, "utf8")), { installed: { client_id: CLIENT.clientId, client_secret: CLIENT.clientSecret } });
    assert.deepEqual(await readClientFile(dest), CLIENT);
    assert.equal(await readClientFile(join(dir, "missing.json")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const t = setup({ client: null });
  assert.deepEqual(await t.auth.getAccessToken({ interactive: true }), { ok: false, reason: "no_client" });
  assert.deepEqual(core(await t.auth.status()), { configured: false, signedIn: false });
  assert.equal(t.opened.length, 0);
});

test("a missing Sheets scope stores nothing", async () => {
  const store = createMemoryStore();
  const google = fakeGoogle({
    token: () => ({ status: 200, json: { access_token: "ya29.x", expires_in: 3600, scope: SCOPES.filter((s) => s !== SHEETS_SCOPE).join(" "), refresh_token: "1//r" } }),
  });
  const t = setup({ store, google });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  assert.deepEqual(await pending, { ok: false, reason: "scope_missing" });
  assert.equal(await store.load(), null);
  assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
  assert.equal(t.signedIn, 0);
});

test("refresh: the cached token until 60 s before expiry, then the refresh grant", async () => {
  let clock = 1_000_000;
  const t = setup({ now: () => clock });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  assert.equal(/** @type {any} */ (await pending).accessToken, "ya29.first");
  clock += (3600 - 61) * 1000;
  const cached = /** @type {any} */ (await t.auth.getAccessToken({ interactive: false }));
  assert.equal(cached.accessToken, "ya29.first");
  assert.equal(t.google.calls.filter((c) => c.form.get("grant_type") === "refresh_token").length, 0);
  clock += 2000;
  const fresh = /** @type {any} */ (await t.auth.getAccessToken({ interactive: false }));
  assert.equal(fresh.accessToken, "ya29.refreshed");
  const grant = t.google.calls.find((c) => c.form.get("grant_type") === "refresh_token");
  assert.equal(grant?.form.get("refresh_token"), "1//refresh-one");
  assert.equal(t.opened.length, 1, "no browser for a refresh");
  // Next interactive sign-in after a stored session asks to pick the account, not consent again.
  clock += 7200 * 1000;
  const again = await begin(t, { forceConsent: true });
  assert.equal(again.url.searchParams.get("prompt"), "consent", "forceConsent always asks again");
  await t.auth.cancelSignIn();
});

test("invalid_grant clears the store (with the Testing-mode hint inside 8 days); a network error keeps it", async () => {
  let clock = 1_000_000;
  /** @type {"ok" | "network" | "invalid"} */
  let mode = "ok";
  const google = fakeGoogle({
    token: (form) => {
      if (form.get("grant_type") === "authorization_code") {
        return { status: 200, json: { access_token: "ya29.a", expires_in: 3600, scope: GRANTED, refresh_token: "1//r" } };
      }
      if (mode === "network") return new Error("ECONNRESET");
      if (mode === "invalid") return { status: 400, json: { error: "invalid_grant" } };
      return { status: 200, json: { access_token: "ya29.b", expires_in: 3600, scope: GRANTED } };
    },
  });
  const store = createMemoryStore();
  const t = setup({ store, google, now: () => clock });
  const { state, pending } = await begin(t);
  t.listener.hit(`/?state=${state}&code=c`);
  await pending;
  clock += 2 * 3600 * 1000;
  mode = "network";
  assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "network" });
  assert.ok(await store.load(), "a network error keeps the session");
  assert.equal((await t.auth.status()).signedIn, true);
  mode = "invalid";
  assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out", hint: TESTING_MODE_HINT });
  assert.equal(await store.load(), null);
  assert.equal((await t.auth.status()).signedIn, false);
});

test("sign-out revokes the refresh token and deletes the saved session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3s3-signout-"));
  try {
    const file = join(dir, "google-session.json");
    const store = createKeychainStore({ safeStorage: fakeSafeStorage(), file });
    const t = setup({ store });
    const { state, pending } = await begin(t);
    t.listener.hit(`/?state=${state}&code=c`);
    await pending;
    assert.equal(existsSync(file), true);
    assert.deepEqual(await t.auth.signOut(), { ok: true });
    const revoke = t.google.calls.find((c) => c.url === GOOGLE_ENDPOINTS.revoke);
    assert.equal(revoke?.form.get("token"), "1//refresh-one");
    assert.equal(existsSync(file), false);
    assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
    assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the two stores (decision D-4) ------------------------------------------------

/** A fake safeStorage: reversible, tagged, and able to fail like a re-signed app. */
function fakeSafeStorage({ available = true, key = "k1" } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (/** @type {string} */ s) => Buffer.from(`${key}:${Buffer.from(s).toString("hex")}`),
    decryptString: (/** @type {Buffer} */ b) => {
      const [k, hex] = b.toString().split(":");
      if (k !== key) throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
      return Buffer.from(hex, "hex").toString();
    },
  };
}

test("D-4 confirmed: the sign-in is kept in the keychain store, and the status says so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3f-store-"));
  try {
    const file = join(dir, "desktop", "google-session.json");
    const store = createSessionStore({ safeStorage: fakeSafeStorage(), file });
    assert.equal(store.kind, "keychain");
    await store.save({ refreshToken: "1//k", signedInAt: 2 });
    assert.equal(readFileSync(file, "utf8").includes("1//k"), false, "encrypted on disk");
    assert.deepEqual(await createSessionStore({ safeStorage: fakeSafeStorage(), file }).load(), { refreshToken: "1//k", signedInAt: 2, email: null });
    const t = setup({ store });
    const status = await t.auth.status();
    assert.equal(status.signedIn, true);
    assert.equal(status.keptIn, "keychain");
    assert.equal(status.keptNote, KEPT_NOTES.keychain);
    assert.match(status.keptNote, /login keychain/);
    await store.clear();
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => createSessionStore(/** @type {any} */ ({ safeStorage: fakeSafeStorage() })), /needs a file/);
});

test("D-4 fallback: no keychain (unavailable, throwing, or absent) keeps the sign-in in memory and tells the owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3f-fallback-"));
  try {
    const file = join(dir, "google-session.json");
    const throwing = { ...fakeSafeStorage(), isEncryptionAvailable: () => { throw new Error("not ready"); } };
    for (const safeStorage of [fakeSafeStorage({ available: false }), throwing, null]) {
      const lines = /** @type {string[]} */ ([]);
      const store = createSessionStore({ safeStorage, file, log: (l) => lines.push(l) });
      const t = setup({ store });
      const { state, pending } = await begin(t);
      t.listener.hit(`/?state=${state}&code=c`);
      assert.equal((await pending).ok, true);
      assert.equal(existsSync(file), false, "nothing on disk without the keychain");
      const status = await t.auth.status();
      assert.equal(status.signedIn, true, "still signed in for this run");
      assert.equal(status.keptIn, "memory");
      assert.equal(status.keptNote, KEPT_NOTES.memory);
      assert.match(status.keptNote, /until you quit JobBored/);
      assert.match(lines.join("\n"), /keychain is not available/);
      assert.equal(lines.join("\n").includes("1//"), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-4 fallback: a keychain that refuses to encrypt at save time falls back to memory, no crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3f-refuse-"));
  try {
    const file = join(dir, "google-session.json");
    const refusing = { ...fakeSafeStorage(), encryptString: () => { throw new Error("User canceled the operation."); } };
    const lines = /** @type {string[]} */ ([]);
    const store = createSessionStore({ safeStorage: refusing, file, log: (l) => lines.push(l) });
    assert.equal(store.kind, "keychain", "available until it refuses");
    const t = setup({ store });
    const { state, pending } = await begin(t);
    t.listener.hit(`/?state=${state}&code=c`);
    assert.equal((await pending).ok, true);
    assert.equal(existsSync(file), false);
    assert.deepEqual(await store.load(), { refreshToken: "1//refresh-one", signedInAt: 1_000_000, email: null });
    const status = await t.auth.status();
    assert.equal(status.keptIn, "memory");
    assert.equal(status.keptNote, KEPT_NOTES.memory);
    assert.match(lines.join("\n"), /keychain refused to keep the sign-in/);
    assert.match(t.lines.join("\n"), /signed in \(store: memory\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-4: a corrupted stored blob reads as signed out, is removed, and never throws", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3f-corrupt-"));
  try {
    const file = join(dir, "google-session.json");
    const blobs = [
      "{not json",
      JSON.stringify({ v: 1, data: "!!!not-base64!!!" }),
      JSON.stringify({ v: 1 }),
      JSON.stringify({ v: 1, data: Buffer.from("k1:zz").toString("base64") }),
      JSON.stringify({ v: 1, data: fakeSafeStorage().encryptString(JSON.stringify({ refreshToken: "" })).toString("base64") }),
      JSON.stringify({ v: 1, data: fakeSafeStorage().encryptString("null").toString("base64") }),
      "",
    ];
    for (const blob of blobs) {
      writeFileSync(file, blob);
      const lines = /** @type {string[]} */ ([]);
      const t = setup({ store: createSessionStore({ safeStorage: fakeSafeStorage(), file, log: (l) => lines.push(l) }) });
      const status = await t.auth.status();
      assert.equal(status.signedIn, false, blob);
      assert.equal(status.keptIn, "keychain", "the keychain still works; only the blob was bad");
      assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
      assert.equal(await mintGoogleAccessToken(t.auth), null);
      assert.equal(existsSync(file), false, `removed: ${blob}`);
      assert.equal(t.google.calls.length, 0, "no refresh with a bad blob");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keychain store: encrypted at rest, 0600, survives a restart, and a file that will not decrypt reads as signed out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3s3-keychain-"));
  try {
    const file = join(dir, "desktop", "google-session.json");
    const a = createKeychainStore({ safeStorage: fakeSafeStorage(), file });
    await a.save({ refreshToken: "1//secret-refresh", signedInAt: 5 });
    const raw = readFileSync(file, "utf8");
    assert.equal(raw.includes("1//secret-refresh"), false, "never plaintext on disk");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    // A new launch with the same key reads it back.
    const b = createKeychainStore({ safeStorage: fakeSafeStorage(), file });
    assert.equal((await b.load())?.refreshToken, "1//secret-refresh");
    // A differently signed rebuild: the key no longer matches.
    const lines = /** @type {string[]} */ ([]);
    const c = createKeychainStore({ safeStorage: fakeSafeStorage({ key: "other" }), file, log: (l) => lines.push(l) });
    assert.equal(await c.load(), null);
    assert.equal(existsSync(file), false, "the unreadable file is removed");
    assert.equal(lines.join("\n").includes("1//"), false);
    // Garbage on disk reads as signed out too.
    writeFileSync(file, "{not json");
    assert.equal(await b.load(), null);
    // Without encryption nothing is written.
    const d = createKeychainStore({ safeStorage: fakeSafeStorage({ available: false }), file });
    await assert.rejects(d.save({ refreshToken: "1//x", signedInAt: 1 }), /encryption_unavailable/);
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a store that fails to decrypt makes the app read as signed out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3s3-decrypt-"));
  try {
    const file = join(dir, "google-session.json");
    await createKeychainStore({ safeStorage: fakeSafeStorage(), file }).save({ refreshToken: "1//r", signedInAt: 1 });
    const t = setup({ store: createKeychainStore({ safeStorage: fakeSafeStorage({ key: "rebuilt" }), file }) });
    assert.deepEqual(core(await t.auth.status()), { configured: true, signedIn: false });
    assert.deepEqual(await t.auth.getAccessToken({ interactive: false }), { ok: false, reason: "signed_out" });
    assert.equal(t.google.calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the saved sign-in is kept across a restart with the keychain store, and not with the memory store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3s3-restart-"));
  try {
    const file = join(dir, "google-session.json");
    for (const kind of /** @type {const} */ (["memory", "keychain"])) {
      // The memory store is what the app falls back to without a keychain.
      const safeStorage = fakeSafeStorage({ available: kind === "keychain" });
      const t = setup({ store: createSessionStore({ safeStorage, file }) });
      const { state, pending } = await begin(t);
      t.listener.hit(`/?state=${state}&code=c`);
      await pending;
      const relaunched = setup({ store: createSessionStore({ safeStorage, file }) });
      assert.equal((await relaunched.auth.status()).signedIn, kind === "keychain", kind);
      rmSync(file, { force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- mintGoogleAccessToken: the main process's token for the nightly search ----------

test("mintGoogleAccessToken: null when nobody is signed in or no client is installed, and no call to Google", async () => {
  const t = setup();
  assert.equal(await mintGoogleAccessToken(t.auth), null);
  const noClient = setup({ client: null, store: createMemoryStore() });
  await noClient.store.save({ refreshToken: "1//kept", signedInAt: 1 });
  assert.equal(await mintGoogleAccessToken(noClient.auth), null);
  assert.equal(t.google.calls.length + noClient.google.calls.length, 0);
  assert.equal(t.opened.length + noClient.opened.length, 0, "never opens the browser");
});

test("mintGoogleAccessToken: refreshes with the kept refresh token after a relaunch, even with a cached token, and logs no token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-w3f-mint-"));
  try {
    const file = join(dir, "google-session.json");
    await createSessionStore({ safeStorage: fakeSafeStorage(), file }).save({ refreshToken: "1//kept", signedInAt: 1 });
    let n = 0;
    const google = fakeGoogle({ token: () => ({ status: 200, json: { access_token: `ya29.minted-${++n}`, expires_in: 3599, scope: GRANTED } }) });
    const lines = /** @type {string[]} */ ([]);
    const t = setup({ store: createSessionStore({ safeStorage: fakeSafeStorage(), file }), google });
    assert.equal(await mintGoogleAccessToken(t.auth, { log: (l) => lines.push(l) }), "ya29.minted-1");
    const form = google.calls[0].form;
    assert.equal(google.calls[0].url, GOOGLE_ENDPOINTS.token);
    assert.equal(form.get("grant_type"), "refresh_token");
    assert.equal(form.get("refresh_token"), "1//kept");
    assert.equal(form.get("client_id"), CLIENT.clientId);
    // A cached token may have minutes left; the night needs a full hour.
    assert.equal(await mintGoogleAccessToken(t.auth), "ya29.minted-2");
    assert.equal(google.calls.length, 2);
    assert.equal(t.opened.length, 0, "never opens the browser");
    const log = [...lines, ...t.lines].join("\n");
    for (const secret of ["ya29", "1//", CLIENT.clientSecret]) assert.equal(log.includes(secret), false, secret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mintGoogleAccessToken: a refused refresh signs out and returns null; a network failure returns null and stays signed in", async () => {
  const refused = setup({ google: fakeGoogle({ token: () => ({ status: 400, json: { error: "invalid_grant" } }) }) });
  await refused.store.save({ refreshToken: "1//revoked", signedInAt: 1 });
  const lines = /** @type {string[]} */ ([]);
  assert.equal(await mintGoogleAccessToken(refused.auth, { log: (l) => lines.push(l) }), null);
  assert.match(lines.join("\n"), /\(signed_out\)/);
  assert.equal((await refused.auth.status()).signedIn, false);

  const offline = setup({ google: fakeGoogle({ token: () => new Error("ECONNREFUSED") }) });
  await offline.store.save({ refreshToken: "1//kept", signedInAt: 1 });
  const offLines = /** @type {string[]} */ ([]);
  assert.equal(await mintGoogleAccessToken(offline.auth, { log: (l) => offLines.push(l) }), null);
  assert.match(offLines.join("\n"), /\(network\)/);
  assert.equal((await offline.auth.status()).signedIn, true);

  const throwing = { getAccessToken: async () => { throw new Error("boom"); } };
  assert.equal(await mintGoogleAccessToken(throwing), null);
  const empty = { getAccessToken: async () => /** @type {any} */ ({ ok: true, accessToken: "" }) };
  assert.equal(await mintGoogleAccessToken(empty), null);
});

test("mintGoogleAccessToken end to end: real fetch against a fake token endpoint on a private port", async () => {
  /** @type {URLSearchParams[]} */
  const forms = [];
  const fakeTokenServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      forms.push(new URLSearchParams(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "ya29.night", expires_in: 3599, scope: GRANTED, token_type: "Bearer" }));
    });
  });
  await new Promise((resolve) => fakeTokenServer.listen(19312, "127.0.0.1", () => resolve(undefined)));
  const base = "http://127.0.0.1:19312";
  try {
    const store = createMemoryStore();
    await store.save({ refreshToken: "1//night", signedInAt: 1 });
    const auth = createGoogleAuth({
      readClient: () => CLIENT,
      store,
      fetch,
      openBrowser: () => assert.fail("the main process never opens the browser"),
      endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke` },
    });
    assert.equal(await mintGoogleAccessToken(auth), "ya29.night");
    assert.equal(forms.length, 1);
    assert.equal(forms[0].get("refresh_token"), "1//night");
    assert.equal(forms[0].get("grant_type"), "refresh_token");
  } finally {
    await new Promise((resolve) => fakeTokenServer.close(() => resolve(undefined)));
  }
});

test("mintGoogleAccessToken in a smoke run returns only the fixed sample", async () => {
  const smokeBackend = chooseGoogleBackend({ smoke: true, makeReal: () => assert.fail("real flow built in smoke") });
  assert.equal(await mintGoogleAccessToken(smokeBackend), SMOKE_SAMPLE_TOKEN);
});

// ---- logs ------------------------------------------------------------------------

test("after a full sign-in, refresh and sign-out the log holds no token, code, verifier or secret", async () => {
  let clock = 1_000_000;
  const t = setup({ now: () => clock });
  const { state, pending, url } = await begin(t);
  t.listener.hit(`/?state=${state}&code=4/the-code`);
  await pending;
  clock += 3600 * 1000;
  await t.auth.getAccessToken({ interactive: false });
  await t.auth.signOut();
  const exchange = t.google.calls.find((c) => c.form.get("grant_type") === "authorization_code");
  const secrets = [
    "ya29", "1//", "4/the-code", state, String(exchange?.form.get("code_verifier")), String(url.searchParams.get("code_challenge")),
    CLIENT.clientSecret, "accounts.google.com", "127.0.0.1",
  ];
  const log = t.lines.join("\n");
  assert.ok(t.lines.length >= 4, "it does log what happened");
  for (const s of secrets) assert.equal(log.includes(s), false, `log must not contain ${s}`);
});

// ---- smoke sign-in (PLAN 4.4) -------------------------------------------------------

test("smoke sign-in: signed in with the fixed sample only in smoke mode", async () => {
  const smokeBackend = chooseGoogleBackend({ smoke: isSmokeMode({ JOBBORED_DESKTOP_SMOKE: "1" }), makeReal: () => assert.fail("real flow built in smoke") });
  assert.deepEqual(await smokeBackend.status(), { configured: true, signedIn: true, email: "smoke@example.invalid" });
  const token = /** @type {any} */ (await smokeBackend.getAccessToken({ interactive: false }));
  assert.equal(token.ok, true);
  assert.equal(token.accessToken, SMOKE_SAMPLE_TOKEN);
});

test("smoke sign-in is unreachable when smoke mode is off", async () => {
  for (const env of [{}, { JOBBORED_DESKTOP_SMOKE: "0" }, { JOBBORED_DESKTOP_SMOKE: "true" }, { JOBBORED_DESKTOP_SMOKE: "" }, { JOBBORED_SMOKE_HOLD: "1" }]) {
    const t = setup({ client: null });
    const backend = chooseGoogleBackend({ smoke: isSmokeMode(env), makeReal: () => t.auth });
    assert.equal(backend, t.auth, JSON.stringify(env));
    assert.deepEqual(core(await backend.status()), { configured: false, signedIn: false });
    const answer = await backend.getAccessToken({ interactive: false });
    assert.equal(JSON.stringify(answer).includes(SMOKE_SAMPLE_TOKEN), false);
  }
  // A truthy non-boolean is not smoke either.
  const t = setup({ client: null });
  assert.equal(chooseGoogleBackend({ smoke: /** @type {any} */ ("1"), makeReal: () => t.auth }), t.auth);
});

// ---- the bridge's IPC (S3 acceptance 3) -------------------------------------------

const APP = "http://127.0.0.1:8080";
/** A window whose current document the app has proven (document-trust.mjs). */
const PROVEN = { allows: async () => true, allowsNow: () => true };

function ipcHarness() {
  const handlers = /** @type {Record<string, Function>} */ ({});
  const ipcMain = {
    handle: (/** @type {string} */ ch, /** @type {Function} */ fn) => {
      handlers[ch] = fn;
    },
    on: () => {},
  };
  const webContents = {};
  const calls = /** @type {any[]} */ ([]);
  const google = {
    status: async () => (calls.push("status"), { configured: true, signedIn: false }),
    getAccessToken: async (/** @type {any} */ r) => (calls.push(["token", r]), { ok: false, reason: "signed_out" }),
    cancelSignIn: async () => void calls.push("cancel"),
    signOut: async () => (calls.push("signOut"), { ok: true }),
    chooseClientFile: async () => (calls.push("choose"), { ok: false, reason: "cancelled" }),
  };
  registerIpc({ ipcMain, appOrigin: APP, getWindow: () => ({ webContents }), getTrust: () => PROVEN, info: () => ({}), openInBrowser: () => {}, google, log: () => {} });
  const good = { sender: webContents, senderFrame: { origin: APP, url: `${APP}/`, parent: null } };
  return { handlers, calls, good, webContents };
}

test("ipc: every sign-in channel refuses another origin, a subframe and another window", async () => {
  const { handlers, calls, good, webContents } = ipcHarness();
  const channels = [CHANNELS.googleStatus, CHANNELS.googleToken, CHANNELS.googleCancel, CHANNELS.googleSignOut, CHANNELS.googleChooseClient];
  const bad = [
    { sender: webContents, senderFrame: { origin: "https://evil.test", url: "https://evil.test/", parent: null } },
    { sender: webContents, senderFrame: { origin: APP, url: `${APP}/`, parent: {} } },
    { sender: {}, senderFrame: { origin: APP, url: `${APP}/`, parent: null } },
    { sender: webContents, senderFrame: null },
    { sender: webContents, senderFrame: { origin: APP, url: "http://localhost:8080/", parent: null } },
  ];
  for (const ch of channels) {
    assert.equal(typeof handlers[ch], "function", ch);
    for (const event of bad) assert.deepEqual(await handlers[ch](event, { interactive: true }), FORBIDDEN, ch);
  }
  assert.deepEqual(calls, [], "nothing ran for a refused caller");
  await handlers[CHANNELS.googleToken](good, { interactive: "yes", forceConsent: 1, clientId: "evil", redirect: "x" });
  assert.deepEqual(calls, [["token", { interactive: false, forceConsent: false }]], "only two strict booleans pass");
  await handlers[CHANNELS.googleToken](good, { interactive: true });
  assert.deepEqual(calls[1], ["token", { interactive: true, forceConsent: false }]);
  assert.deepEqual(await handlers[CHANNELS.googleCancel](good), { ok: true });
  assert.deepEqual(await handlers[CHANNELS.googleSignOut](good), { ok: true });
  assert.deepEqual(await handlers[CHANNELS.googleChooseClient](good), { ok: false, reason: "cancelled" });
});

// ---- the real loopback listener against a fake authorization server ----------------

test("end to end on loopback: real listener on 127.0.0.1, fake Google on a private port", async () => {
  /** @type {URLSearchParams[]} */
  const tokenForms = [];
  const fakeGoogleServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const form = new URLSearchParams(body);
      tokenForms.push(form);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "ya29.loop", expires_in: 3599, scope: GRANTED, refresh_token: "1//loop", token_type: "Bearer" }));
    });
  });
  await new Promise((resolve) => fakeGoogleServer.listen(19311, "127.0.0.1", () => resolve(undefined)));
  const base = "http://127.0.0.1:19311";
  /** @type {string[]} */
  const opened = [];
  /** @type {Promise<any>} */
  let browser = Promise.resolve();
  try {
    const auth = createGoogleAuth({
      readClient: () => CLIENT,
      store: createMemoryStore(),
      fetch,
      listen: listenLoopback,
      // The "browser": follows Google's redirect straight back to the app.
      openBrowser: (url) => {
        opened.push(url);
        const u = new URL(url);
        const back = new URL(String(u.searchParams.get("redirect_uri")));
        back.searchParams.set("state", String(u.searchParams.get("state")));
        back.searchParams.set("code", "4/loop");
        browser = (async () => {
          const wrong = await fetch(`${back.origin}/?state=nope&code=x`);
          const right = await fetch(back);
          return { wrong: wrong.status, right: right.status, page: await right.text(), redirect: back.origin };
        })();
      },
      endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke` },
      timeoutMs: 5_000,
    });
    const answer = /** @type {any} */ (await auth.getAccessToken({ interactive: true }));
    const seen = await browser;
    assert.equal(answer.ok, true);
    assert.equal(answer.accessToken, "ya29.loop");
    assert.equal(seen.wrong, 400);
    assert.equal(seen.right, 200);
    assert.match(seen.page, /signed in/);
    assert.match(seen.redirect, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(new URL(seen.redirect).port, "19311");
    await assert.rejects(fetch(`${seen.redirect}/?state=again&code=y`), "the listener is closed after one use");
    assert.equal(tokenForms[0].get("code"), "4/loop");
    assert.equal(tokenForms[0].get("redirect_uri"), seen.redirect);
  } finally {
    await new Promise((resolve) => fakeGoogleServer.close(() => resolve(undefined)));
  }
});
