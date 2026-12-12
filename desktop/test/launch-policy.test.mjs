// W3-S2 (spec 3.5.5, acceptance 2): a normal Mac app lifecycle, as behavior.
import { test } from "node:test";
import assert from "node:assert/strict";
import { closeDecision, dockDecision, showDecision, startupPlan, windowAllClosedDecision } from "../launch-policy.mjs";
import { DASHBOARD_URL } from "../protocol.mjs";

const BEAT = `${DASHBOARD_URL}?beat=google`;

test("a normal launch shows the window and loads exactly one target: the dashboard", () => {
  assert.deepEqual(startupPlan({}), { target: DASHBOARD_URL, show: true });
});

test("a queued link wins over the default target, and shows", () => {
  assert.deepEqual(startupPlan({ pendingTarget: BEAT }), { target: BEAT, show: true });
  assert.deepEqual(startupPlan({ pendingTarget: BEAT, openedAtLogin: true }), { target: BEAT, show: true });
});

test("a login-item start is quiet: the dashboard loads, hidden (S-11)", () => {
  assert.deepEqual(startupPlan({ openedAtLogin: true }), { target: DASHBOARD_URL, show: false });
});

test("a relaunch that asked to stay hidden is quiet too", () => {
  assert.deepEqual(startupPlan({ relaunchHidden: true }), { target: DASHBOARD_URL, show: false });
});

test("a Dock click during a quiet start still shows the window", () => {
  assert.deepEqual(startupPlan({ openedAtLogin: true, showRequested: true }), { target: DASHBOARD_URL, show: true });
});

test("close hides unless the app is quitting", () => {
  assert.equal(closeDecision({ quitting: false }), "hide");
  assert.equal(closeDecision({ quitting: true }), "close");
});

test("activate and second launch show the window, recreate it, or wait for startup", () => {
  assert.equal(showDecision({ startupSettled: true, hasWindow: true }), "show");
  assert.equal(showDecision({ startupSettled: false, hasWindow: true }), "show");
  assert.equal(showDecision({ startupSettled: true, hasWindow: false }), "create");
  assert.equal(showDecision({ startupSettled: false, hasWindow: false }), "queue");
});

test("the launch's own activate does not break a quiet login start; a Dock click on the hidden window shows it", () => {
  assert.equal(showDecision({ startupSettled: false, hasWindow: false, source: "activate" }), "ignore");
  assert.equal(showDecision({ startupSettled: false, hasWindow: true, source: "activate" }), "show");
  assert.equal(showDecision({ startupSettled: true, hasWindow: false, source: "activate" }), "create");
});

test("closing the last window never quits", () => {
  assert.equal(windowAllClosedDecision(), "stay");
});

test("the Dock icon is present except in a smoke run", () => {
  assert.equal(dockDecision({ smoke: false }), "show");
  assert.equal(dockDecision({ smoke: true }), "hide");
});
