/**
 * One page lifetime holds at most one Google session (session-B1..B3, B6..B9).
 *
 * Once a session this page held ends (Sign out, a sign-out in another tab,
 * expiry, a 401 from any caller of clearSessionAuthState, a different Google
 * account answering for the token), the page runs its existing cleanup,
 * becomes terminal (no token is accepted again, a static cover hides
 * everything else) and reloads to the sign-in screen. The next page shows the
 * notice from a fixed enum written to sessionStorage, once.
 *
 * A page that never held a session keeps today's in-page behaviour, and so
 * does a fixture without window.location.reload (the same-page boundary
 * tests in put-back-session-boundary*.test.mjs).
 *
 * Real modules: auth-session.js, owner-records.js, sheets-writeback.js,
 * jb-a11y.js. Google, the app bridge and the clock are fakes. Every account,
 * token and Sheet id here is fictional.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

const SHEET = "sheet-fictional-reload-1";
const TOKEN_A = "token-reload-a-not-real";
const TOKEN_B = "token-reload-b-not-real";
const NOTICE_KEY = "jobbored.sessionEnd.notice";
const RELOADED_KEY = "jobbored.sessionEnd.reloadedAt";
const RUNTIME_KEY = "command_center_oauth_runtime";
const SCOPES = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.email";

function storage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    dump: () => Object.fromEntries(map),
  };
}

async function settle() {
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 12; i++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

/**
 * A page with the real auth session. `reload: false` leaves
 * window.location.reload out (the seam for same-page fixtures).
 * `desktop` installs the app bridge (W3-S3) with a sign-out the test settles.
 */
function mountPage({ reload = true, session = {}, desktop = null, account = "sub-account-a" } = {}) {
  const env = createBoardEnv({
    html: '<div id="toastContainer"></div><button id="signInBtn"></button><div id="authUser"></div>' +
      '<button id="signOutBtn"></button><div id="dashboard"></div>',
  });
  const w = env.window;
  const proto = Object.getPrototypeOf(env.document.createElement("span"));
  if (!proto.after) {
    proto.after = function after(...nodes) {
      const next = this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null;
      for (const n of nodes) this.parentNode.insertBefore(n, next);
    };
  }
  w.URLSearchParams = URLSearchParams;
  w.localStorage = storage();
  w.sessionStorage = storage(session);
  w.COMMAND_CENTER_CONFIG = {};
  w.console = { ...console, log() {}, info() {}, warn() {}, error() {} };
  const channels = [];
  w.BroadcastChannel = class FakeChannel {
    constructor(name) { this.name = name; this.onmessage = null; channels.push(this); }
    postMessage() {}
  };
  const reloads = [];
  if (reload) w.location.reload = () => reloads.push(env.window.Date.now());
  /* Google's userinfo: `byToken` names a token's account (default `sub`);
     `hold` holds the next lookups until the test releases them; `fail` makes
     them answer 500, throw, or name nobody. Sheets answers 401 to a token
     in `rejected`. */
  const who = { sub: account, byToken: {}, hold: false, held: [], fail: "", rejected: new Set() };
  const fetches = [];
  w.fetch = (url, opts = {}) => {
    const bearer = (opts.headers || {}).Authorization || "";
    fetches.push({ url: String(url), auth: bearer });
    const token = bearer.replace(/^Bearer /, "");
    if (String(url).includes("/userinfo")) {
      const answer = () => {
        if (who.fail === "500") return json(500, { error: "backend" });
        if (who.fail === "throw") throw new TypeError("Failed to fetch");
        if (who.fail === "nobody") return json(200, {});
        const sub = who.byToken[token] || who.sub;
        return json(200, { sub, email: `${sub}@example.invalid` });
      };
      if (who.hold) return new Promise((resolve, reject) => who.held.push(() => { try { resolve(answer()); } catch (e) { reject(e); } }));
      return new Promise((resolve) => resolve(answer()));
    }
    if (String(url).includes("sheets.googleapis.com") && who.rejected.has(token)) {
      return Promise.resolve(json(401, { error: { message: "Request had invalid authentication credentials." } }));
    }
    return Promise.resolve(json(200, { values: [] }));
  };
  const counts = { gate: 0, load: 0 };
  const host = {
    getPipelineData: () => [],
    setPipelineData() {},
    setPipelineRawRows() {},
    setDashboardDataHydrated() {},
    getSheetId: () => SHEET,
    getActiveSheetId: () => SHEET,
    getSHEET_ID: () => SHEET,
    getAccessToken: () => w.JobBoredApp.auth.getAccessToken(),
    refreshAccessTokenSilently: () => w.JobBoredApp.auth.refreshAccessTokenSilently(),
    clearSessionAuthState: (...args) => w.JobBoredApp.auth.clearSessionAuthState(...args),
    showToast: (...args) => w.JobBoredApp.auth.showToast(...args),
    renderPipeline() {},
    showSheetAccessGate: () => { counts.gate += 1; },
    maybeSyncSettingsModalModeAfterAuth() {},
    setInitialSheetAccessResolved() {},
    getOAuthClientId: () => "client-fictional",
    setPendingSetupStarterSheetCreate() {},
    getPendingSetupStarterSheetCreate: () => false,
    loadAllData: () => { counts.load += 1; return Promise.resolve(false); },
    revealDashboardShell() {},
    revealSetupScreenAfterAuth() {},
    renderAppsScriptDeployUi() {},
    escapeHtml: (s) => String(s),
  };
  w.JobBoredApp = { core: { host } };
  const bridge = { signOuts: 0, settle: null, statusCalls: 0, tokenCalls: 0 };
  if (desktop) {
    w.jobboredDesktop = {
      info: { capabilities: { googleSignIn: true } },
      google: {
        status: () => { bridge.statusCalls += 1; return Promise.resolve({ configured: true, signedIn: true }); },
        getAccessToken: () => {
          bridge.tokenCalls += 1;
          return new Promise((resolve) => { bridge.answer = resolve; });
        },
        cancelSignIn: () => Promise.resolve(),
        signOut: () => {
          bridge.signOuts += 1;
          return desktop === "never" ? new Promise(() => {}) : new Promise((resolve) => { bridge.settle = () => resolve({ ok: true }); });
        },
        chooseClientFile: () => Promise.resolve({ ok: false }),
      },
    };
  }
  for (const f of ["jb-a11y.js", "owner-records.js", "sheets-writeback.js", "auth-session.js"]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  const auth = w.JobBoredApp.auth;
  const gis = { requests: [] };
  if (!desktop) auth.setTokenClient({ requestAccessToken: (req) => gis.requests.push(req || {}) });
  const toastTexts = () => [...env.document.querySelectorAll("#toastContainer .toast-message")].map((n) => n.textContent.trim());
  const notice = () => w.sessionStorage.getItem(NOTICE_KEY);
  const ended = () => env.document.documentElement.dataset.sessionEnded;
  const cover = () => env.document.querySelector(".session-cover");
  return {
    env, w, auth, gis, bridge, reloads,
    /** Another tab signed out (auth-session.js's jb-session channel). */
    signOutElsewhere() {
      for (const c of channels) if (c.name === "jb-session" && c.onmessage) c.onmessage({ data: { type: "signed-out" } });
    }, toastTexts, notice, ended, cover, counts, fetches, who,
    /** A held session: the user signs in and Google answers with `token`. */
    async signIn(token = TOKEN_A) {
      const outcome = auth.signIn();
      auth.handleTokenResponse({ access_token: token, expires_in: 3600, scope: SCOPES });
      await settle();
      return outcome;
    },
  };
}

function parsedNotice(t) {
  const raw = t.notice();
  return raw == null ? null : JSON.parse(raw);
}

describe("a held session ends: cleanup, terminal, notice enum, one reload", () => {
  it("Sign out: the page is cleaned up, goes terminal, writes {kind:'signed_out'} and reloads once", async () => {
    const t = mountPage();
    await t.signIn();
    assert.equal(t.auth.getAccessToken(), TOKEN_A);
    t.auth.signOut();
    await settle();
    assert.equal(t.auth.getAccessToken(), null, "the token is gone (existing cleanup ran)");
    assert.equal(t.w.sessionStorage.getItem(RUNTIME_KEY), null, "the runtime session is gone");
    assert.equal(t.ended(), "signed_out", "the document is marked terminal");
    assert.deepEqual(parsedNotice(t), { kind: "signed_out", dropped: 0 });
    assert.equal(t.reloads.length, 1, "reloaded exactly once");
  });

  it("Sign out elsewhere: {kind:'signed_out_elsewhere'} and one reload", async () => {
    const t = mountPage();
    await t.signIn();
    t.signOutElsewhere();
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.equal(t.ended(), "signed_out_elsewhere");
    assert.deepEqual(parsedNotice(t), { kind: "signed_out_elsewhere", dropped: 0 });
    assert.equal(t.reloads.length, 1);
  });

  it("Expiry after the silent refreshes fail: {kind:'expired'} and one reload", async () => {
    const t = mountPage();
    await t.signIn();
    // The proactive refresh, its retry and the expiry check: Google never answers.
    for (let step = 0; step < 8; step++) {
      t.env.advance(15 * 60 * 1000);
      await settle();
    }
    assert.equal(t.auth.getAccessToken(), null);
    assert.equal(t.ended(), "expired");
    assert.deepEqual(parsedNotice(t), { kind: "expired", dropped: 0 });
    assert.equal(t.reloads.length, 1);
  });

  it("A 401 caller (clearSessionAuthState with no argument): {kind:'expired'} and one reload", async () => {
    const t = mountPage();
    await t.signIn();
    t.auth.clearSessionAuthState();
    t.auth.showToast("Your Google session ended — sign in again", "error", true);
    await settle();
    assert.equal(t.ended(), "expired");
    assert.deepEqual(parsedNotice(t), { kind: "expired", dropped: 0 });
    assert.equal(t.reloads.length, 1);
    assert.deepEqual(t.toastTexts(), [], "the caller's own toast draws nothing under the cover");
  });

  it("the notice carries the dropped count as a number and no free text", async () => {
    const t = mountPage();
    await t.signIn();
    t.w.JBRoleWorkflow = { endSession: () => 2 };
    t.auth.signOut();
    await settle();
    const n = parsedNotice(t);
    assert.deepEqual(Object.keys(n).sort(), ["dropped", "kind"]);
    assert.equal(n.dropped, 2);
    assert.ok(!/@|token|sheet|fictional/i.test(t.notice()), "nothing but the enum and a count");
  });

  it("Clear settings (kind 'cleared'): terminal, but no notice and no reload of its own", async () => {
    const t = mountPage();
    await t.signIn();
    t.auth.clearSessionAuthState({ kind: "cleared" });
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.equal(t.notice(), null);
    assert.equal(t.reloads.length, 0, "settings-modal.js reloads once its wipe is done");
    assert.equal(await t.auth.signIn().then((r) => r.ok), false, "no token is accepted meanwhile");
  });
});

describe("a page that never held a session keeps today's behaviour", () => {
  it("clearSessionAuthState and signOut: no reload, no notice, not terminal", async () => {
    const t = mountPage();
    t.auth.clearSessionAuthState();
    t.auth.signOut();
    await settle();
    assert.equal(t.reloads.length, 0);
    assert.equal(t.notice(), null);
    assert.equal(t.ended(), undefined);
    assert.ok(t.toastTexts().includes("Signed out"), "the in-page notice still shows");
  });

  it("a fixture without location.reload keeps the in-page sign-out (the seam)", async () => {
    const t = mountPage({ reload: false });
    await t.signIn();
    t.auth.signOut();
    await settle();
    assert.equal(t.ended(), undefined);
    assert.equal(t.notice(), null);
    assert.ok(t.toastTexts().includes("Signed out"));
    await t.signIn(TOKEN_B);
    assert.equal(t.auth.getAccessToken(), TOKEN_B, "B may still sign in on the same page");
  });
});

describe("loop breaker: a second session-end reload within 30 s", () => {
  /** The page after a session-end reload `agoMs` ago, holding a session restored without the user (the app handing a token back). */
  function restoredPage(agoMs) {
    const t = mountPage();
    const now = t.w.Date.now();
    t.w.sessionStorage.setItem(RELOADED_KEY, String(now - agoMs));
    t.w.sessionStorage.setItem(RUNTIME_KEY, JSON.stringify({
      accessToken: TOKEN_A, expiresAt: now + 3_600_000, hasOauthSession: true, oauthClientId: "client-fictional",
    }));
    t.auth.restoreOAuthSession();
    assert.equal(t.auth.getAccessToken(), TOKEN_A, "a kept session was restored");
    return t;
  }

  it("does not reload again, but the page still goes terminal with the cover", async () => {
    const t = restoredPage(10_000);
    t.auth.clearSessionAuthState();
    await settle();
    assert.equal(t.reloads.length, 0, "no automatic reload");
    assert.equal(t.ended(), "expired");
    assert.ok(t.cover(), "the cover is up");
    const button = t.cover().querySelector("button");
    assert.equal(button.textContent.trim(), "Reload");
    button.click();
    assert.equal(t.reloads.length, 1, "the user's click reloads");
  });

  it("reloads again once 30 s have passed", async () => {
    const t = restoredPage(31_000);
    t.auth.clearSessionAuthState();
    await settle();
    assert.equal(t.reloads.length, 1);
  });

  it("a kept session restored without the user does not clear the record", () => {
    const t = restoredPage(10_000);
    assert.notEqual(t.w.sessionStorage.getItem(RELOADED_KEY), null);
  });

  it("a sign-in the user started clears the record, so their next sign-out reloads", async () => {
    const t = mountPage();
    t.w.sessionStorage.setItem(RELOADED_KEY, String(t.w.Date.now() - 10_000));
    await t.signIn();
    assert.equal(t.w.sessionStorage.getItem(RELOADED_KEY), null, "the user signed in: no loop to break");
    t.auth.signOut();
    await settle();
    assert.equal(t.reloads.length, 1, "Sign out reloads by itself");
    assert.equal(t.cover() != null, true);
  });
});

describe("after the session is over, no token is accepted", () => {
  async function over(opts) {
    const t = mountPage(opts);
    await t.signIn();
    t.auth.clearSessionAuthState();
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    return t;
  }

  it("interactive sign-in refuses, and a late answer is dropped", async () => {
    const t = await over();
    const before = t.gis.requests.length;
    const outcome = await t.auth.signIn();
    assert.equal(outcome.ok, false);
    assert.equal(t.gis.requests.length, before, "no Google request is made");
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
  });

  it("silent refresh refuses", async () => {
    const t = await over();
    const before = t.gis.requests.length;
    assert.equal(await t.auth.refreshAccessTokenSilently(), false);
    assert.equal(t.gis.requests.length, before);
  });

  it("a persisted runtime session is not restored", async () => {
    const t = await over();
    t.w.sessionStorage.setItem(RUNTIME_KEY, JSON.stringify({
      accessToken: TOKEN_B, expiresAt: t.w.Date.now() + 3_600_000, hasOauthSession: true, oauthClientId: "client-fictional",
    }));
    t.auth.restoreOAuthSession();
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.equal(t.counts.load, 1, "no load after the session was over (only the sign-in's)");
  });

  it("the app bridge's token answer is refused", async () => {
    const t = mountPage({ desktop: "settles" });
    t.auth.initAuth();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_A, expiresIn: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), TOKEN_A, "the app restored a held session");
    t.auth.clearSessionAuthState();
    await settle();
    t.auth.restoreOAuthSession();
    await settle();
    if (t.bridge.answer) t.bridge.answer({ ok: true, accessToken: TOKEN_B, expiresIn: 3600, scope: SCOPES });
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
  });
});

describe("the app (W3-S3): sign-out waits for the app's own sign-out before the reload", () => {
  it("reloads only after desktop.signOut() settles", async () => {
    const t = mountPage({ desktop: "settles" });
    t.auth.initAuth();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_A, expiresIn: 3600, scope: SCOPES });
    await settle();
    t.auth.signOut();
    await settle();
    assert.equal(t.bridge.signOuts, 1);
    assert.equal(t.ended(), "signed_out", "terminal and covered while it waits");
    assert.equal(t.reloads.length, 0, "not before the app has signed out");
    t.bridge.settle();
    await settle();
    assert.equal(t.reloads.length, 1);
  });

  it("reloads after 3 s if the app's sign-out never settles", async () => {
    const t = mountPage({ desktop: "never" });
    t.auth.initAuth();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_A, expiresIn: 3600, scope: SCOPES });
    await settle();
    t.auth.signOut();
    await settle();
    t.env.advance(2_900);
    await settle();
    assert.equal(t.reloads.length, 0);
    t.env.advance(200);
    await settle();
    assert.equal(t.reloads.length, 1);
  });
});

describe("account switch: a held session takes a token only after Google names the same account", () => {
  const SUB_A = "sub-account-a";
  const SUB_B = "sub-account-b";
  /** Every place B's token could be read or kept: the getter, every request but its userinfo lookups, both storages. */
  function bExposure(t, seen) {
    const out = [];
    if (seen.includes(TOKEN_B)) out.push("getAccessToken");
    for (const f of t.fetches) if (f.auth === `Bearer ${TOKEN_B}` && !f.url.includes("/userinfo")) out.push(`request ${f.url}`);
    if (JSON.stringify(t.w.sessionStorage.dump()).includes(TOKEN_B)) out.push("sessionStorage");
    if (JSON.stringify(t.w.localStorage.dump()).includes(TOKEN_B)) out.push("localStorage");
    return out;
  }
  const releaseLookups = (t) => { const held = t.who.held.splice(0); for (const go of held) go(); };

  it("a silent refresh answered by another account: nothing installed while Google is asked, then the session ends", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.byToken[TOKEN_B] = SUB_B;
    t.who.hold = true;
    const seen = [];
    let settled = null;
    const refreshed = t.auth.refreshAccessTokenSilently();
    refreshed.then((v) => { settled = v; });
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    seen.push(t.auth.getAccessToken());
    assert.equal(t.auth.getAccessToken(), TOKEN_A, "A's token stays while the lookup is held");
    assert.equal(settled, null, "the refresh is still pending");
    assert.equal(t.who.held.length, 1, "exactly one userinfo lookup, with B's token");
    assert.equal(t.fetches.filter((f) => f.auth === `Bearer ${TOKEN_B}`).length, 1);
    assert.deepEqual(bExposure(t, seen), []);
    releaseLookups(t);
    await settle();
    seen.push(t.auth.getAccessToken());
    assert.equal(settled, false, "the refresh failed");
    assert.equal(t.auth.getAccessToken(), null);
    assert.equal(t.reloads.length, 1);
    assert.deepEqual(parsedNotice(t), { kind: "account_changed", dropped: 0 });
    assert.deepEqual(bExposure(t, seen), [], "B's token was never readable, kept or used");
  });

  it("a 401 retrier: a write for A never goes out with B's token", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.rejected.add(TOKEN_A);
    t.who.byToken[TOKEN_B] = SUB_B;
    const write = t.w.JobBoredApp.sheetsWrite.updateSheetCell("Pipeline!L2", "Fictional value");
    await settle();
    assert.equal(t.gis.requests.filter((r) => r.prompt === "none").length, 1, "the 401 asked for a silent refresh");
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    assert.equal(await write, false);
    await settle();
    const sheetsWithB = t.fetches.filter((f) => f.url.includes("sheets.googleapis.com") && f.auth === `Bearer ${TOKEN_B}`);
    assert.deepEqual(sheetsWithB, [], "no Sheets request carries B's token");
    assert.equal(t.reloads.length, 1);
    assert.deepEqual(parsedNotice(t), { kind: "account_changed", dropped: 0 });
  });

  it("the same account: installed only after Google answers; the refresh succeeds and the page stays", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.byToken[TOKEN_B] = SUB_A;
    t.who.hold = true;
    let settled = null;
    const refreshed = t.auth.refreshAccessTokenSilently();
    refreshed.then((v) => { settled = v; });
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), TOKEN_A, "not installed before the answer");
    assert.equal(settled, null);
    t.who.hold = false;
    releaseLookups(t);
    await settle();
    assert.equal(settled, true);
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assert.equal(t.reloads.length, 0);
    assert.equal(t.ended(), undefined);
    assert.equal(t.cover(), null);
  });

  for (const fail of ["500", "throw", "nobody"]) {
    it(`the lookup fails (${fail}): not installed, the refresh fails, the session is not ended by this alone`, async () => {
      const t = mountPage();
      await t.signIn();
      t.who.fail = fail;
      const refreshed = t.auth.refreshAccessTokenSilently();
      t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
      assert.equal(await refreshed, false);
      await settle();
      assert.equal(t.auth.getAccessToken(), TOKEN_A, "the old token stays as it was");
      assert.equal(t.reloads.length, 0);
      assert.equal(t.ended(), undefined);
      assert.deepEqual(bExposure(t, []), []);
    });
  }

  it("the session ends while the lookup is held: the candidate is dropped and nothing is installed after", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.byToken[TOKEN_B] = SUB_A;
    t.who.hold = true;
    const refreshed = t.auth.refreshAccessTokenSilently();
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    t.auth.signOut();
    await settle();
    t.who.hold = false;
    releaseLookups(t);
    assert.equal(await refreshed, false);
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.deepEqual(parsedNotice(t), { kind: "signed_out", dropped: 0 });
    assert.deepEqual(bExposure(t, []), []);
  });

  it("a second interactive sign-in as another account on a held page: B is never installed; the session ends", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.byToken[TOKEN_B] = SUB_B;
    t.who.hold = true;
    const outcome = t.auth.signIn();
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), TOKEN_A);
    releaseLookups(t);
    assert.equal((await outcome).ok, false);
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.deepEqual(parsedNotice(t), { kind: "account_changed", dropped: 0 });
    assert.deepEqual(bExposure(t, []), []);
  });

  it("the account is not known yet (the first lookup never answered): today's path (installed at once; settleOwner's after-the-fact check remains)", async () => {
    const t = mountPage();
    t.who.hold = true;
    const first = t.auth.signIn();
    t.auth.handleTokenResponse({ access_token: TOKEN_A, expires_in: 3600, scope: SCOPES });
    await first;
    await settle();
    t.who.held.splice(0); // A's lookup never answers
    t.who.hold = false;
    t.who.byToken[TOKEN_B] = SUB_B;
    const refreshed = t.auth.refreshAccessTokenSilently();
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    assert.equal(await refreshed, true, "installed at once, as before");
    await settle();
    // The refresh's own lookup is the first naming: B becomes the session's account. Nothing ends.
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assert.equal(t.reloads.length, 0);
  });

  it("the app (W3-S3): a refresh the app answers with another kept account's token goes through the same gate", async () => {
    const t = mountPage({ desktop: "settles" });
    t.auth.initAuth();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_A, expiresIn: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.auth.getAccessToken(), TOKEN_A, "the app restored a held session; Google named A");
    t.who.byToken[TOKEN_B] = SUB_B;
    const refreshed = t.auth.refreshAccessTokenSilently();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_B, expiresIn: 3600, scope: SCOPES });
    assert.equal(await refreshed, false);
    await settle();
    assert.equal(t.auth.getAccessToken(), null);
    assert.deepEqual(parsedNotice(t), { kind: "account_changed", dropped: 0 });
    assert.deepEqual(bExposure(t, []), []);
  });

  it("a lookup that outlasts its refresh never puts its older token over a newer one", async () => {
    const OLDER = "token-reload-older-not-real";
    const NEWER = "token-reload-newer-not-real";
    const t = mountPage();
    await t.signIn();
    t.who.hold = true;
    const first = t.auth.refreshAccessTokenSilently();
    t.auth.handleTokenResponse({ access_token: OLDER, expires_in: 3600, scope: SCOPES });
    await settle();
    assert.equal(t.who.held.length, 1, "the first refresh's lookup is held");
    t.env.advance(25_000);
    assert.equal(await first, false, "the first refresh ran out of time");
    const heldFirst = t.who.held.splice(0);
    t.who.hold = false;
    const second = t.auth.refreshAccessTokenSilently();
    t.auth.handleTokenResponse({ access_token: NEWER, expires_in: 3600, scope: SCOPES });
    assert.equal(await second, true);
    await settle();
    assert.equal(t.auth.getAccessToken(), NEWER);
    const expiresAt = t.auth.getTokenExpiresAt();
    for (const go of heldFirst) go();
    await settle();
    assert.equal(t.auth.getAccessToken(), NEWER, "the late answer for the older token is dropped");
    assert.equal(t.auth.getTokenExpiresAt(), expiresAt, "and the newer token's expiry stands");
    assert.equal(t.reloads.length, 0);
  });

  it("a token's lifetime counts from when Google sent it, not from when the lookup answered", async () => {
    const t = mountPage();
    await t.signIn();
    t.who.hold = true;
    const refreshed = t.auth.refreshAccessTokenSilently();
    const sentAt = t.w.Date.now();
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    await settle();
    t.env.advance(10_000);
    t.who.hold = false;
    releaseLookups(t);
    assert.equal(await refreshed, true);
    assert.equal(t.auth.getAccessToken(), TOKEN_B);
    assert.equal(t.auth.getTokenExpiresAt(), sentAt + 3600 * 1000);
  });

  it("the app (W3-S3): after an account change the next page asks for a sign-in; it does not restore from the app", async () => {
    const t = mountPage({ desktop: "settles" });
    t.auth.initAuth();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_A, expiresIn: 3600, scope: SCOPES });
    await settle();
    t.who.byToken[TOKEN_B] = SUB_B;
    const refreshed = t.auth.refreshAccessTokenSilently();
    await settle();
    t.bridge.answer({ ok: true, accessToken: TOKEN_B, expiresIn: 3600, scope: SCOPES });
    assert.equal(await refreshed, false);
    await settle();
    assert.equal(t.reloads.length, 1, "the first page reloaded");
    /* The next page lifetime, with what the first left in sessionStorage; the app still holds B. */
    const next = mountPage({ desktop: "settles", session: t.w.sessionStorage.dump() });
    next.who.sub = SUB_B;
    next.auth.initAuth();
    await settle();
    assert.equal(next.bridge.tokenCalls, 0, "the app is not asked for a token");
    assert.equal(next.auth.getAccessToken(), null);
    assert.equal(next.counts.load, 0, "nothing loads");
    assert.ok(next.counts.gate >= 1, "the sign-in gate is shown");
    /* A manual reload before signing in asks again. */
    const again = mountPage({ desktop: "settles", session: next.w.sessionStorage.dump() });
    again.auth.initAuth();
    await settle();
    assert.equal(again.bridge.tokenCalls, 0);
    /* The user signs in themselves: the requirement is met and forgotten. */
    again.who.sub = SUB_B;
    void again.auth.signIn();
    await settle();
    again.bridge.answer({ ok: true, accessToken: TOKEN_B, expiresIn: 3600, scope: SCOPES });
    await settle();
    assert.equal(again.auth.getAccessToken(), TOKEN_B);
    const after = mountPage({ desktop: "settles", session: { ...again.w.sessionStorage.dump(), [RUNTIME_KEY]: undefined } });
    after.w.sessionStorage.removeItem(RUNTIME_KEY);
    after.auth.initAuth();
    await settle();
    assert.equal(after.bridge.tokenCalls, 1, "a later launch restores from the app as before");
  });

  it("the seam: a fixture without location.reload installs at once, as before", async () => {
    const t = mountPage({ reload: false });
    await t.signIn();
    t.who.byToken[TOKEN_B] = SUB_B;
    t.who.hold = true;
    const refreshed = t.auth.refreshAccessTokenSilently();
    t.auth.handleTokenResponse({ access_token: TOKEN_B, expires_in: 3600, scope: SCOPES });
    assert.equal(t.auth.getAccessToken(), TOKEN_B, "synchronous install");
    assert.equal(await refreshed, true);
  });
});

describe("the next page shows the notice once, from the enum only", () => {
  async function boot(seed) {
    const t = mountPage({ session: seed });
    t.auth.initAuth();
    await settle();
    return t;
  }

  it("signed_out: 'Signed out', then the key is gone", async () => {
    const t = await boot({ [NOTICE_KEY]: JSON.stringify({ kind: "signed_out", dropped: 0 }) });
    assert.deepEqual(t.toastTexts(), ["Signed out"]);
    assert.equal(t.notice(), null);
    t.auth.initAuth();
    await settle();
    assert.deepEqual(t.toastTexts(), ["Signed out"], "shown once");
  });

  it("signed_out_elsewhere and expired show their sentences", async () => {
    let t = await boot({ [NOTICE_KEY]: JSON.stringify({ kind: "signed_out_elsewhere", dropped: 0 }) });
    assert.deepEqual(t.toastTexts(), ["Signed out in another tab"]);
    t = await boot({ [NOTICE_KEY]: JSON.stringify({ kind: "expired", dropped: 0 }) });
    assert.deepEqual(t.toastTexts(), ["Session expired — please sign in again"]);
  });

  it("dropped > 0 adds the dropped-actions line", async () => {
    const t = await boot({ [NOTICE_KEY]: JSON.stringify({ kind: "signed_out", dropped: 2 }) });
    assert.deepEqual(t.toastTexts(), ["Signed out", "2 unsaved actions were dropped at sign-out and will not be sent."]);
  });

  it("an unknown kind, free text or a malformed value shows nothing and is removed", async () => {
    for (const raw of [
      JSON.stringify({ kind: "Harbor Analyst at Quillfeather Labs", dropped: 0 }),
      JSON.stringify({ kind: "signed_out", dropped: "two" }),
      JSON.stringify({ kind: "signed_out", dropped: -1 }),
      JSON.stringify(["signed_out"]),
      "{not json",
    ]) {
      const t = await boot({ [NOTICE_KEY]: raw });
      assert.deepEqual(t.toastTexts(), [], raw);
      assert.equal(t.notice(), null, raw);
    }
  });
});

describe("the cover hides everything else", () => {
  it("cover copy has no account, role or Sheet data; other body children are hidden from the a11y tree", async () => {
    const t = mountPage();
    await t.signIn();
    t.auth.showToast("Harbor Analyst at Quillfeather Labs saved", "success");
    t.auth.signOut();
    await settle();
    const cover = t.cover();
    assert.ok(cover);
    assert.equal(cover.parentNode, t.env.document.body, "a direct child of body");
    assert.match(cover.textContent, /^\s*Signed out\.\s*Reload\s*$/);
    for (const child of t.env.document.body.childNodes) {
      if (child === cover || child.nodeType !== 1) continue;
      assert.equal(child.getAttribute("aria-hidden"), "true", `${child.id || child.tagName} is hidden`);
    }
    const css = read("css/login-gate.css");
    assert.match(css, /html\[data-session-ended\]\s+body\s*>\s*:not\(#jbSessionCover\)\s*\{[^}]*display:\s*none\s*!important/);
    assert.equal(cover.id, "jbSessionCover", "the id the rule keeps visible");
  });

  it("expiry cover copy", async () => {
    const t = mountPage();
    await t.signIn();
    t.auth.clearSessionAuthState();
    await settle();
    assert.match(t.cover().textContent, /^\s*Your Google session ended\.\s*Reload\s*$/);
  });

  it("toasts and live regions are not written after the page is covered", async () => {
    const t = mountPage();
    await t.signIn();
    t.auth.signOut();
    await settle();
    const before = t.toastTexts();
    t.auth.showToast("Harbor Analyst at Quillfeather Labs saved", "error");
    t.env.flush();
    assert.deepEqual(t.toastTexts(), before, "no toast is added once covered");
    assert.ok(!before.some((x) => /Quillfeather/.test(x)), "sign-out's cleanup removed the earlier one");
    const live = [...t.env.document.querySelectorAll("[data-jb-a11y-live]")].map((n) => n.textContent).join("");
    assert.doesNotMatch(live, /Quillfeather/);
  });
});
