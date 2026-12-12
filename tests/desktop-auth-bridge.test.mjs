import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { makeFakeDocument, readRepoFile } from "./oneflow-l0-harness.mjs";
import { actionButton, loadArrival, renderedText } from "./oneflow-l1-harness.mjs";

/* ============================================================
   W3-S3 sign-in in the app window (spec 3.6.4, S3 acceptance 4-5).

   The real app-config-core.js, sheet-access-setup.js and auth-session.js
   run together over a fake DOM holding the gate's elements from
   index.html, with a fake window.jobboredDesktop bridge in place of the
   app. No Google script exists in these pages: the bridge is the only
   token source.
   ============================================================ */

const CLIENT_ID = "123-desktop.apps.googleusercontent.com";
const GATE_IDS = [
  "dashboard",
  "sheetAccessGateScreen",
  "sheetAccessGateTitle",
  "sheetAccessGateDetail",
  "sheetAccessGateStepTitle",
  "sheetAccessGateStepBody",
  "sheetAccessGateStatusBlock",
  "sheetAccessGateSignInBtn",
  "sheetAccessGateOpenSettingsBtn",
  "sheetAccessGateReloadBtn",
  "sheetAccessGateSpinner",
  "sheetAccessGateFoot",
  "sheetAccessGateSecondaryRow",
  "signInBtn",
  "signOutBtn",
  "authSection",
  "authUser",
  "authUserEmail",
  "authAvatar",
];

function storage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    get size() {
      return data.size;
    },
  };
}

/** Objects made inside the page's realm compare by value through JSON. */
const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 10; i += 1) await tick();
}

/**
 * A fake bridge. `answers` scripts getAccessToken by call: each entry is an
 * answer or a function of the request returning one (or a promise).
 */
function makeBridge({ clientId = CLIENT_ID, signedIn = false, answers = [], googleSignIn = true, chooseResult = { ok: false, reason: "cancelled" }, kept = null } = {}) {
  const calls = [];
  const queue = [...answers];
  let release = null;
  const google = {
    status: async () => {
      calls.push("status");
      return { configured: !!clientId, signedIn, ...(kept || {}) };
    },
    getAccessToken: (request) => {
      calls.push(["getAccessToken", request]);
      const next = queue.shift();
      const value = typeof next === "function" ? next(request) : next;
      if (value === "hold") {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(value || { ok: false, reason: "signed_out" });
    },
    cancelSignIn: async () => {
      calls.push("cancelSignIn");
      if (release) release({ ok: false, reason: "cancelled" });
    },
    signOut: async () => {
      calls.push("signOut");
      return { ok: true };
    },
    chooseClientFile: async () => {
      calls.push("chooseClientFile");
      return chooseResult;
    },
  };
  return {
    calls,
    release: (answer) => release && release(answer),
    bridge: {
      info: { version: "0.2.0", build: "b", platform: "mac", googleClientId: clientId, capabilities: { googleSignIn, handoff: false } },
      openInBrowser: async () => calls.push("openInBrowser"),
      ...(googleSignIn ? { google } : {}),
    },
  };
}

const TOKEN = { ok: true, accessToken: "ya29.from-the-app", expiresIn: 3600, scope: "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.email" };

function loadPage({ bridge = null, google, sheet = "sheet-abc", config = {} } = {}) {
  const doc = makeFakeDocument();
  for (const id of GATE_IDS) doc.register(id);
  // The gate's Google button holds its words in a <span>, as in index.html.
  const label = doc.createElement("span");
  label.textContent = "Log in with Google";
  doc.getElementById("sheetAccessGateSignInBtn").appendChild(label);
  doc.documentElement = { classList: { contains: () => false, remove() {} } };
  doc.addEventListener = () => {};
  doc.visibilityState = "visible";
  const toasts = [];
  const loads = [];
  const fetches = [];
  const ctx = {
    document: doc,
    console: { log() {}, info() {}, warn() {}, error() {} },
    localStorage: storage(),
    sessionStorage: storage(),
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    fetch: async (url, init) => {
      fetches.push({ url: String(url), auth: init && init.headers ? init.headers.Authorization : undefined });
      return { ok: true, status: 200, json: async () => ({ email: "owner@example.com", given_name: "Owner" }) };
    },
    URLSearchParams,
    Promise,
    COMMAND_CENTER_CONFIG: { oauthClientId: "web-client.apps.googleusercontent.com", ...config },
    JobBoredA11y: { live: { announce: (message) => toasts.push(String(message)) } },
  };
  if (google) ctx.google = google;
  if (bridge) ctx.jobboredDesktop = bridge;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(readRepoFile("app-config-core.js"), ctx, { filename: "app-config-core.js" });
  vm.runInContext(readRepoFile("sheet-access-setup.js"), ctx, { filename: "sheet-access-setup.js" });
  vm.runInContext(readRepoFile("auth-session.js"), ctx, { filename: "auth-session.js" });
  const app = ctx.JobBoredApp;
  const noop = () => {};
  app.core = {
    getSHEET_ID: () => sheet,
    setSHEET_ID() {},
    host: new Proxy(
      {
        getOAuthClientId: () => app.configCore.getOAuthClientId(),
        getSheetId: () => sheet,
        getSHEET_ID: () => sheet,
        getAccessToken: () => app.auth.getAccessToken?.() ?? null,
        signIn: (...args) => app.auth.signIn(...args),
        showSheetAccessGate: (...args) => app.setup.showSheetAccessGate(...args),
        loadAllData: () => {
          loads.push("loadAllData");
          return Promise.resolve(true);
        },
        revealDashboardShell: () => loads.push("revealDashboardShell"),
        revealSetupScreenAfterAuth: () => loads.push("revealSetupScreenAfterAuth"),
        getPendingSetupStarterSheetCreate: () => false,
      },
      { get: (target, key) => (key in target ? target[key] : noop) },
    ),
  };
  const el = (id) => doc.getElementById(id);
  const gate = () => ({
    shown: el("sheetAccessGateScreen").style.display === "flex",
    title: el("sheetAccessGateTitle").textContent,
    detail: el("sheetAccessGateDetail").textContent,
    button: label.textContent,
    action: el("sheetAccessGateSecondaryRow").children.find((c) => c.id === "sheetAccessGateDesktopActionBtn") || null,
  });
  return { ctx, app, el, gate, toasts, loads, fetches, label };
}

describe("W3-S3: the page signs in through the app's bridge", () => {
  it("initAuth builds no Google client and never waits for Google's script", async () => {
    let googleClients = 0;
    const google = { accounts: { oauth2: { initTokenClient: () => (googleClients += 1, { requestAccessToken() {} }), revoke() {} } } };
    const { bridge } = makeBridge();
    const page = loadPage({ bridge, google });
    page.app.auth.initAuth();
    await settle();
    assert.equal(googleClients, 0, "no Google token client, even with Google's script present");
    assert.equal(page.app.auth.isGoogleSignInReady(), true, "the bridge adapter is the client");
  });

  it("in the app the Desktop client ID comes from the bridge, never from config.js", () => {
    const { bridge } = makeBridge();
    assert.equal(loadPage({ bridge }).app.configCore.getOAuthClientId(), CLIENT_ID);
    assert.equal(loadPage({ bridge: makeBridge({ clientId: null }).bridge }).app.configCore.getOAuthClientId(), null);
    // A browser (no bridge) and the S2 interim bridge still read config.js.
    assert.equal(loadPage().app.configCore.getOAuthClientId(), "web-client.apps.googleusercontent.com");
    assert.equal(loadPage({ bridge: makeBridge({ googleSignIn: false }).bridge }).app.configCore.getOAuthClientId(), "web-client.apps.googleusercontent.com");
  });

  it("signIn() shows the waiting gate, resolves { ok: true } when the bridge answers, and the gate gives way to loading", async () => {
    const { bridge, calls, release } = makeBridge({ answers: ["hold"] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    assert.equal(page.gate().title, "Welcome back", "signed out: the plain sign-in gate");
    const outcome = page.app.auth.signIn();
    await settle();
    assert.deepEqual(plain(calls.at(-1)), ["getAccessToken", { interactive: true, forceConsent: false }]);
    assert.equal(page.gate().title, "Finish signing in in your browser");
    assert.equal(page.gate().detail, "This window updates by itself when you're done.");
    assert.equal(page.gate().button, "Open the sign-in page again");
    assert.equal(page.gate().action.textContent, "Cancel");
    assert.equal(page.gate().action.hidden, false);
    release(TOKEN);
    assert.deepEqual(plain(await outcome), { ok: true });
    await settle();
    assert.equal(page.app.auth.getAccessToken(), "ya29.from-the-app");
    assert.equal(page.gate().title, "Opening your workspace", "the waiting gate closed");
    assert.equal(page.gate().button, "Log in with Google", "the button's words are back");
    assert.equal(page.gate().action.hidden, true);
    assert.ok(page.loads.includes("loadAllData"));
    assert.ok(page.toasts.includes("Signed in"));
  });

  it("Cancel on the waiting gate cancels in the app and the gate returns with a plain message", async () => {
    const { bridge, calls } = makeBridge({ answers: ["hold"] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    const outcome = page.app.auth.signIn();
    await settle();
    page.gate().action.dispatch("click");
    assert.deepEqual(plain(await outcome), { ok: false, reason: "cancelled" });
    await settle();
    assert.ok(calls.includes("cancelSignIn"));
    assert.equal(page.gate().title, "Welcome back");
    assert.ok(page.toasts.some((t) => /cancelled/.test(t)));
    assert.equal(page.toasts.some((t) => /popup/i.test(t)), false, "no popup wording in the app");
  });

  it("a silent restore with a signed-in bridge loads data without any gate", async () => {
    const { bridge, calls } = makeBridge({ signedIn: true, answers: [TOKEN] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    assert.deepEqual(plain(calls.slice(0, 2)), ["status", ["getAccessToken", { interactive: false, forceConsent: false }]]);
    assert.equal(page.gate().shown, false, "no gate at all");
    assert.equal(page.app.auth.getAccessToken(), "ya29.from-the-app");
    assert.deepEqual(plain(page.loads.slice(0, 2)), ["loadAllData", "revealDashboardShell"]);
  });

  it("signed_out on a restore shows \"Your Google session ended\"", async () => {
    const { bridge } = makeBridge({ signedIn: true, answers: [{ ok: false, reason: "signed_out" }] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    assert.equal(page.gate().shown, true);
    assert.equal(page.gate().title, "Your Google session ended");
    assert.equal(page.app.auth.getAccessToken(), null);
  });

  it("the Testing-mode hint is added when the app says the sign-in expired within a week", async () => {
    const hint = "If Google keeps asking every week, your Google Cloud project is still in Testing mode.";
    const { bridge } = makeBridge({ signedIn: true, answers: [{ ok: false, reason: "signed_out", hint }] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    assert.equal(page.gate().title, "Your Google session ended");
    assert.ok(page.gate().detail.endsWith(hint));
  });

  it("signOut() calls the bridge, not Google's revoke, and the gate returns", async () => {
    let revoked = 0;
    const google = { accounts: { oauth2: { revoke: () => (revoked += 1) } } };
    const { bridge, calls } = makeBridge({ signedIn: true, answers: [TOKEN] });
    const page = loadPage({ bridge, google });
    page.app.auth.initAuth();
    await settle();
    page.app.auth.signOut();
    await settle();
    assert.ok(calls.includes("signOut"));
    assert.equal(revoked, 0);
    assert.equal(page.app.auth.getAccessToken(), null);
    assert.equal(page.gate().shown, true);
    assert.equal(page.gate().title, "Welcome back");
  });

  it("no client file yet: the gate shows the app's three steps and Choose file… asks the app", async () => {
    const { bridge, calls } = makeBridge({ clientId: null, chooseResult: { ok: false, reason: "not_desktop_client" } });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    assert.equal(page.gate().title, "Connect JobBored to Google");
    assert.match(page.gate().detail, /type "Desktop app"/);
    assert.match(page.gate().detail, /Download its JSON file/);
    assert.match(page.gate().detail, /Choose that file here/);
    assert.equal(page.gate().button, "Choose file…");
    assert.equal(calls.filter((c) => Array.isArray(c)).length, 0, "no token asked for without a client");
    const outcome = await page.app.auth.signIn();
    assert.deepEqual(plain(outcome), { ok: false, reason: "not_desktop_client" });
    assert.ok(calls.includes("chooseClientFile"));
    assert.ok(page.toasts.some((t) => /web app/.test(t) && /Desktop app/.test(t)));
  });

  it("an interactive failure from the app is a plain message, never popup advice", async () => {
    for (const [reason, pattern] of [
      ["scope_missing", /Sheets/],
      ["timeout", /too long/],
      ["denied", /access/],
      ["network", /couldn't reach Google/],
    ]) {
      const { bridge } = makeBridge({ answers: [{ ok: false, reason }] });
      const page = loadPage({ bridge });
      page.app.auth.initAuth();
      await settle();
      const outcome = await page.app.auth.signIn();
      await settle();
      assert.deepEqual(plain(outcome), { ok: false, reason }, reason);
      assert.ok(page.toasts.some((t) => pattern.test(t)), reason);
      assert.equal(page.toasts.some((t) => /popup/i.test(t)), false, reason);
      assert.equal(page.gate().title, "Welcome back", reason);
    }
  });

  it("a 401-style silent refresh goes through the bridge without opening anything", async () => {
    const { bridge, calls } = makeBridge({ signedIn: true, answers: [TOKEN, { ...TOKEN, accessToken: "ya29.second" }] });
    const page = loadPage({ bridge });
    page.app.auth.initAuth();
    await settle();
    const ok = await page.app.auth.refreshAccessTokenSilently();
    assert.equal(ok, true);
    assert.equal(page.app.auth.getAccessToken(), "ya29.second");
    assert.deepEqual(calls.filter((c) => Array.isArray(c)).map((c) => c[1].interactive), [false, false]);
    assert.equal(page.gate().shown, false);
  });
});

describe("W3-S3: a browser tab (no bridge) is unchanged", () => {
  it("waits for Google's script and builds Google's token client", () => {
    let googleClients = 0;
    const google = { accounts: { oauth2: { initTokenClient: () => (googleClients += 1, { requestAccessToken() {} }), revoke() {} } } };
    const page = loadPage({ google });
    page.app.auth.initAuth();
    assert.equal(googleClients, 1);
    assert.equal(page.gate().title === "Connect JobBored to Google", false);
  });
});

describe("W3-S3: onboarding's Google step in the app asks for the Desktop client file", () => {
  async function openBeat({ clientId = null, chooseResult = { ok: false, reason: "unreadable" } } = {}) {
    const env = loadArrival({ host: { getOAuthClientId: () => clientId || "" } });
    const { bridge, calls } = makeBridge({ clientId, chooseResult });
    env.window.jobboredDesktop = bridge;
    await env.flow.open("google");
    return { env, calls };
  }

  it("without a client: the app's three steps and Choose file…, not the Web-client detour", async () => {
    const { env, calls } = await openBeat({ chooseResult: { ok: false, reason: "not_desktop_client" } });
    const mount = env.mount();
    const text = renderedText(mount);
    assert.match(text, /type "Desktop app"/);
    assert.match(text, /Download its JSON file/);
    assert.match(text, /Choose that file here/);
    assert.equal(/Paste your Client ID|Authorized JavaScript origins/.test(text), false);
    const choose = mount.querySelector(".jb-desktop-choose-client");
    assert.ok(choose);
    choose.dispatch("click");
    await settle();
    assert.ok(calls.includes("chooseClientFile"));
    // Continue with no client asks for the file too.
    actionButton(mount, "google_continue").dispatch("click", { preventDefault() {}, stopPropagation() {} });
    await settle();
    assert.equal(calls.filter((c) => c === "chooseClientFile").length, 2);
    assert.match(renderedText(mount), /That file is for a web app/);
  });

  it("with a client: no setup steps at all", async () => {
    const { env } = await openBeat({ clientId: CLIENT_ID });
    assert.equal(env.mount().querySelector(".jb-desktop-client-steps"), null);
    assert.equal(/First time\? Make a free Google Client ID/.test(renderedText(env.mount())), false);
  });

  it("a browser (no bridge) still shows the Web-client detour", async () => {
    const env = loadArrival({ host: { getOAuthClientId: () => "" } });
    await env.flow.open("google");
    assert.match(renderedText(env.mount()), /First time\? Make a free Google Client ID/);
  });
});

describe("W3-F decision D-4: the Google step in the app says where the sign-in is kept", () => {
  async function openSignedIn(kept) {
    const env = loadArrival({
      host: { getOAuthClientId: () => CLIENT_ID, isSignedIn: () => true, getSheetId: () => "sheet-1", getSHEET_ID: () => "sheet-1", getUserEmail: () => "owner@example.com" },
    });
    const { bridge } = makeBridge({ signedIn: true, kept });
    env.window.jobboredDesktop = bridge;
    await env.flow.open("google");
    await settle();
    return env;
  }

  it("keychain: the status line says the sign-in is locked with the login keychain", async () => {
    const env = await openSignedIn({ keptIn: "keychain", keptNote: "Your sign-in is kept on this Mac, locked with your login keychain." });
    const note = env.mount().querySelector(".jb-desktop-kept-note");
    assert.ok(note, "the note is drawn in the app");
    assert.equal(note.hidden, false);
    assert.match(renderedText(env.mount()), /Signed in as owner@example\.com · Sheet connected/);
    assert.match(renderedText(env.mount()), /locked with your login keychain/);
  });

  it("memory fallback: the status line says it lasts until JobBored quits", async () => {
    const env = await openSignedIn({ keptIn: "memory", keptNote: "Your Mac's keychain was not available, so your sign-in lasts until you quit JobBored." });
    assert.match(renderedText(env.mount()), /lasts until you quit JobBored/);
  });

  it("an app that says nothing leaves no empty line", async () => {
    const env = await openSignedIn(null);
    const note = env.mount().querySelector(".jb-desktop-kept-note");
    assert.ok(note);
    assert.equal(note.hidden, true);
  });
});
