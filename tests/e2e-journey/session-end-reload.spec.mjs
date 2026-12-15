/* global document, window, sessionStorage, localStorage -- evaluated in the browser page */
/**
 * One page holds one Google session (session-B1..B3, B6..B9), in a real
 * browser: Sign out reloads the page, the new page lands on the sign-in
 * gate with "Signed out", nothing signs it back in by itself, and the user
 * can sign in again.
 *
 * Hermetic: the harness fence answers Google, Sheets and every host path.
 * Google's script is replaced by a stub whose interactive request answers
 * with a fictional token; a silent request (prompt "none") is refused and
 * counted, so a silent sign-in after the reload would show.
 */

import { test, expect } from "@playwright/test";
import {
  DISPOSABLE_AUTH,
  corsHeaders,
  installHermeticNetworkFence,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";

let app;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  await app?.close();
});

const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

/** Google's script: an interactive request answers; a silent one is refused. Every ask is counted per page. */
function gisAnsweringStub() {
  return `window.__gisAsks = [];
window.google = { accounts: { oauth2: {
  initTokenClient: function (cfg) {
    return { requestAccessToken: function (req) {
      var prompt = (req && req.prompt) || "";
      window.__gisAsks.push(prompt);
      setTimeout(function () {
        if (prompt === "none") {
          if (cfg.error_callback) cfg.error_callback({ type: "popup_failed_to_open" });
          return;
        }
        cfg.callback({ access_token: "hermetic-access-token-again", expires_in: 3600, scope: ${JSON.stringify(SCOPES)}, token_type: "Bearer" });
      }, 0);
    } };
  },
  revoke: function (_token, callback) { if (callback) callback(); }
} } };`;
}

/** Signed in once, at the first load only: a reload must not stage the session again. */
async function stageSignedInOnce(page, auth = DISPOSABLE_AUTH) {
  await page.addInitScript(
    ({ clientId, discoveryWebhookUrl, materialsOrigin, sheetId, userEmail, accessToken, scopes }) => {
      if (sessionStorage.getItem("__jb_e2e_staged")) return;
      sessionStorage.setItem("__jb_e2e_staged", "1");
      const expiresAt = Date.now() + 60 * 60 * 1000;
      localStorage.setItem("command_center_config_overrides", JSON.stringify({
        sheetId, oauthClientId: clientId, discoveryWebhookUrl,
        discoveryWebhookSecret: "hermetic-secret", jobPostingScrapeUrl: materialsOrigin,
      }));
      localStorage.setItem("command_center_oauth_session", JSON.stringify({
        expiresAt, userEmail, grantedOauthScopes: scopes, oauthClientId: clientId, hasOauthSession: true,
      }));
      sessionStorage.setItem("command_center_oauth_runtime", JSON.stringify({
        accessToken, expiresAt, userEmail, grantedOauthScopes: scopes, oauthClientId: clientId, hasOauthSession: true,
      }));
      localStorage.setItem("command_center_discovery_coach_done", "1");
    },
    {
      clientId: auth.oauthClientId,
      discoveryWebhookUrl: auth.discoveryWebhookUrl,
      materialsOrigin: auth.materialsOrigin,
      sheetId: auth.sheetId,
      userEmail: auth.userEmail,
      accessToken: auth.accessToken,
      scopes: SCOPES,
    },
  );
}

test("should reload to the sign-in gate with 'Signed out' after Sign out, and sign in again", async ({ page }) => {
  await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  // Registered after the fence, so it answers Google's script instead.
  await page.route("https://accounts.google.com/gsi/client**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", headers: corsHeaders(), body: gisAnsweringStub() }));
  await stageSignedInOnce(page);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.JobBoredApp.auth.isSignedIn())).toBe(true);

  // Sign out from the account menu: the page reloads by itself.
  const reloaded = page.waitForEvent("framenavigated", { predicate: (f) => f === page.mainFrame() });
  await page.locator("#authMenuToggle").click();
  await page.locator("#signOutBtn").click();
  await reloaded;
  await page.waitForLoadState("load");

  // The new page: the sign-in gate, the notice once, and nobody signed in.
  await expect(page.locator("#sheetAccessGateScreen")).toBeVisible();
  await expect(page.locator("#toastContainer .toast-message", { hasText: "Signed out" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("jobbored.sessionEnd.notice"))).toBeNull();
  expect(await page.evaluate(() => document.documentElement.dataset.sessionEnded)).toBeUndefined();
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.JobBoredApp.auth.isSignedIn())).toBe(false);
  expect(await page.evaluate(() => window.__gisAsks.filter((p) => p === "none").length),
    "no silent Google request after sign-out").toBe(0);
  expect(await page.evaluate(() => [
    sessionStorage.getItem("command_center_oauth_runtime"),
    localStorage.getItem("command_center_oauth_session"),
  ])).toEqual([null, null]);

  // Signing in again works on the new page.
  await page.locator("#sheetAccessGateSignInBtn").click();
  await expect.poll(() => page.evaluate(() => window.JobBoredApp.auth.isSignedIn())).toBe(true);
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect(page.locator("#sheetAccessGateScreen")).toBeHidden();
});

test("should cover the whole page and wait for the user's Reload when a session-end reload just happened", async ({ page }) => {
  await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await page.route("https://accounts.google.com/gsi/client**", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", headers: corsHeaders(), body: gisAnsweringStub() }));
  await stageSignedInOnce(page);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#dashboard")).toBeVisible();
  // The loop breaker: a session-end reload 5 s ago (the app handing back a rejected token).
  await page.evaluate(() => sessionStorage.setItem("jobbored.sessionEnd.reloadedAt", String(Date.now() - 5000)));
  await page.evaluate(() => window.JobBoredApp.auth.signOut());

  const cover = page.locator("#jbSessionCover");
  await expect(cover).toBeVisible();
  await expect(cover.getByRole("heading", { level: 1 })).toHaveText("Signed out.");
  await expect(cover.getByRole("button", { name: "Reload" })).toBeFocused();
  await expect(page.locator("#dashboard")).toBeHidden();
  await expect(page.locator("#toastContainer")).toBeHidden();
  await page.evaluate(() => window.showToast("Fictional late toast", "error", true));
  await expect(page.getByText("Fictional late toast")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.innerText.trim()), "nothing but the cover is rendered").toMatch(/^Signed out\.\s+Reload$/);

  const reloaded = page.waitForEvent("framenavigated", { predicate: (f) => f === page.mainFrame() });
  await cover.getByRole("button", { name: "Reload" }).click();
  await reloaded;
  await page.waitForLoadState("load");
  await expect(page.locator("#sheetAccessGateScreen")).toBeVisible();
  await expect(page.locator("#toastContainer .toast-message", { hasText: "Signed out" })).toBeVisible();
});
