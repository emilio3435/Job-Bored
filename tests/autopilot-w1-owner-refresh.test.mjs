/**
 * Owner records across a SILENT REFRESH (security review finding, train 4).
 *
 * auth-session.js used to assume a silently refreshed token belongs to the
 * account that was signed in. If the owner switched Google accounts in the
 * browser, the refreshed token is another account's, and until Google's
 * userinfo answered (or forever, if it failed) the earlier account's queued
 * moves, wrong-row incident and recents stayed readable and postable.
 *
 * Now a refresh leaves the account UNCONFIRMED: the remembered tag is kept,
 * but nothing stored under it is read, drawn or posted until userinfo names
 * the same account for this refresh. A tap made meanwhile is kept under the
 * session's own tag and adopted by whichever account Google names. A
 * failed userinfo keeps the records hidden and stored (a network blip must
 * not lose queued work); the next refresh asks again.
 *
 * Every case runs the REAL page modules through signout-wall-harness.mjs;
 * only Google, the helper and the clock are fakes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gate, signOutWall } from "./signout-wall-harness.mjs";

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const CEDAR = "https://example.invalid/jobs/preview-revenue-operations";
const MARKET = "https://example.invalid/jobs/preview-market-operations";
const FIELDROOM = "https://example.invalid/jobs/preview-customer-analytics";
const OUTBOX = "jobBored:workflowAction:v1:";
const INCIDENT = "jobBored:writeIncident:v1";
const RECENTS = "jb-v2-flowing-recents";
const A = "a:104200000000000000001";
const B = "a:104200000000000000002";
const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

const indexOf = (h, link) => h.jobs().findIndex((job) => job.link === link);
const outboxKeys = (h) => h.localStorage.entries().map(([k]) => k).filter((k) => k.startsWith(OUTBOX));
const transitions = (h) => h.net.posted.filter((p) => p.type === "transition");
const ownerOf = (h, key) => JSON.parse(h.localStorage.getItem(key)).owner;

function stageMove(h, link, fromStage, toStage) {
  return h.adapter().move({ jobKey: indexOf(h, link), fromStage, toStage, source: "test" });
}

/** A signed in and confirmed: a move waits in the outbox (helper down), a save landed on another row, a role was opened. */
async function signedInA() {
  const h = signOutWall();
  await h.signIn("tok-a");
  assert.equal(h.window.JobBoredOwner.current(), A, "Google named A");
  const held = gate();
  h.net.holdSheetWrites = held.promise;
  const moving = stageMove(h, CEDAR, "New", "Researching");
  await h.settle();
  await h.google.edit((rows) => { [rows[2], rows[3]] = [rows[3], rows[2]]; });
  held.open();
  h.net.holdSheetWrites = null;
  assert.equal((await moving).code, "wrong_row");
  h.window.JobBoredFlowing.recents.record({ jobKey: String(indexOf(h, GROWTH)), role: "Growth Analyst", company: "Northwind Studio" });
  h.net.helper = "down";
  assert.equal((await stageMove(h, GROWTH, "New", "Researching")).ok, true);
  await h.settle();
  assert.equal(outboxKeys(h).length, 1, "A's move waits");
  assert.equal(h.incidents().length, 1, "A sees the incident");
  assert.equal(h.window.JobBoredFlowing.recents.list().length, 1, "and the recent role");
  assert.equal(h.workflow().statusFor(h.jobs()[indexOf(h, GROWTH)]).queued, true, "and the card shows the move queued");
  return h;
}

/** Google's silent refresh answers with `token` (the browser's current Google account). */
async function silentRefresh(h, token) {
  const refreshed = h.auth.refreshAccessTokenSilently();
  h.gis.config.callback({ access_token: token, expires_in: 3600, scope: SCOPES });
  await h.settle();
  assert.equal(await refreshed, true, "the refresh took the token");
  assert.equal(h.auth.getAccessToken(), token);
}

/** Everything of A's the page could draw or post right now is hidden; asserted with `when` in each message. */
async function nothingOfA(h, when) {
  h.net.helper = "up";
  await h.tickPoll();
  await h.fire("jb:workflow:changed");
  await h.fireWindow("online");
  await h.tickPoll();
  assert.deepEqual(transitions(h), [], when + ": A's queued move is not posted");
  assert.equal(h.incidents().length, 0, when + ": A's incident is not listed");
  assert.doesNotMatch(h.slot.innerHTML, /Cedar Relay|Revenue Operations/, when + ": nor drawn in the run controls");
  assert.equal(h.window.JobBoredFlowing.recents.list().length, 0, when + ": A's recents are not listed");
  assert.equal(h.workflow().statusFor(h.jobs()[indexOf(h, GROWTH)]).queued, false, when + ": the card shows no queued move of A's");
}

describe("owner records across a silent refresh", () => {
  it("(a) the refresh brings B's token, userinfo held: nothing of A's is posted, drawn or listed; B's answer deletes A's records unposted", async () => {
    const h = await signedInA();
    const held = gate();
    h.net.holdUserinfo = held.promise;
    await silentRefresh(h, "tok-b");
    await nothingOfA(h, "before Google answers");
    held.open();
    h.net.holdUserinfo = null;
    await h.settle();
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), B, "the account is B");
    assert.deepEqual(transitions(h), [], "A's move is never posted");
    assert.deepEqual(outboxKeys(h), [], "and deleted");
    assert.equal(h.localStorage.getItem(INCIDENT), null, "A's incident is deleted");
    assert.equal(h.localStorage.getItem(RECENTS), null, "and A's recents");
    assert.equal(h.incidents().length, 0);
  });

  it("(b) the refresh brings A's token again, userinfo held then answers A: the move posts once and the incident is shown again", async () => {
    const h = await signedInA();
    const held = gate();
    h.net.holdUserinfo = held.promise;
    await silentRefresh(h, "tok-a");
    await nothingOfA(h, "before Google answers");
    assert.equal(outboxKeys(h).length, 1, "the move is kept meanwhile");
    held.open();
    h.net.holdUserinfo = null;
    await h.settle();
    await h.tickPoll();
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), A);
    assert.equal(transitions(h).length, 1, "A's move is posted exactly once");
    assert.equal(transitions(h)[0].role.title, "Growth Analyst");
    assert.equal(h.incidents().length, 1, "the incident is shown again");
    assert.equal(h.window.JobBoredFlowing.recents.list().length, 1, "and the recent role");
  });

  it("(c) userinfo is down after the refresh: A's records stay hidden and stored; a later refresh answered as A brings them back and posts once", async () => {
    const h = await signedInA();
    h.net.userinfo = "down";
    await silentRefresh(h, "tok-a");
    await nothingOfA(h, "userinfo failed");
    assert.equal(outboxKeys(h).length, 1, "A's queued move is NOT deleted by a network blip");
    assert.equal(ownerOf(h, outboxKeys(h)[0]), A, "and is still A's");
    assert.ok(h.localStorage.getItem(INCIDENT), "nor is A's incident");
    assert.ok(h.localStorage.getItem(RECENTS), "nor A's recents");
    // The next refresh asks Google again.
    h.net.userinfo = "up";
    await silentRefresh(h, "tok-a");
    await h.tickPoll();
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), A);
    assert.equal(transitions(h).length, 1, "posted exactly once");
    assert.equal(h.incidents().length, 1, "the incident is shown again");
    assert.equal(h.window.JobBoredFlowing.recents.list().length, 1);
  });

  it("(c2) userinfo is down after a refresh that brought B's token: nothing of A's is drawn or posted, and B's later answer deletes it", async () => {
    const h = await signedInA();
    h.net.userinfo = "down";
    await silentRefresh(h, "tok-b");
    await nothingOfA(h, "userinfo failed");
    assert.equal(outboxKeys(h).length, 1, "kept, hidden");
    h.net.userinfo = "up";
    await silentRefresh(h, "tok-b");
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), B);
    assert.deepEqual(transitions(h), [], "never posted");
    assert.deepEqual(outboxKeys(h), [], "deleted once B was named");
    assert.equal(h.localStorage.getItem(INCIDENT), null);
  });

  it("(d) a tap during the unconfirmed window is kept, and posted once when Google answers A", async () => {
    const h = await signedInA();
    const held = gate();
    h.net.holdUserinfo = held.promise;
    await silentRefresh(h, "tok-a");
    h.net.helper = "down";
    assert.equal((await stageMove(h, FIELDROOM, "Applied", "Researching")).ok, true, "the tap works in the window");
    await h.settle();
    assert.equal(outboxKeys(h).length, 2, "A's earlier move and the new one");
    // The helper is back before Google answers: only the window's own tap (made with this token) goes out.
    h.net.helper = "up";
    await h.tickPoll();
    assert.deepEqual(transitions(h).map((p) => p.role.title), ["Customer Analytics Lead"], "the window's tap posts; A's earlier move waits");
    held.open();
    h.net.holdUserinfo = null;
    await h.settle();
    await h.tickPoll();
    await h.tickPoll();
    const titles = transitions(h).map((p) => p.role.title).sort();
    assert.deepEqual(titles, ["Customer Analytics Lead", "Growth Analyst"], "each posted exactly once");
    assert.deepEqual(outboxKeys(h), []);
  });

  it("(d) under B: a record made with B's token in the window is adopted by B; A's are deleted", async () => {
    const h = await signedInA();
    const held = gate();
    h.net.holdUserinfo = held.promise;
    await silentRefresh(h, "tok-b");
    // B opens a role (B cannot write A's Sheet; opening a role is a tap that writes an owned record).
    h.window.JobBoredFlowing.recents.record({ jobKey: String(indexOf(h, MARKET)), role: "Market Operations", company: "Harbor Array" });
    assert.equal(h.window.JobBoredFlowing.recents.list().length, 1, "listed in the window");
    assert.match(ownerOf(h, RECENTS), /^s:/, "kept under the session's own tag");
    held.open();
    h.net.holdUserinfo = null;
    await h.settle();
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), B);
    assert.equal(ownerOf(h, RECENTS), B, "adopted by B");
    assert.deepEqual(h.window.JobBoredFlowing.recents.list().map((r) => r.role), ["Market Operations"], "only B's own recent role");
    assert.deepEqual(outboxKeys(h), [], "A's move is deleted");
    assert.deepEqual(transitions(h), [], "and never posted");
    assert.equal(h.localStorage.getItem(INCIDENT), null);
  });

  it("(e) a userinfo answer asked before the refresh lands late: it does not confirm the refreshed token's account", async () => {
    const h = await signedInA();
    const old = gate();
    h.net.holdUserinfo = old.promise;
    void h.auth.fetchUserEmail(); // asked with A's token, before the refresh
    await h.settle();
    const fresh = gate();
    h.net.holdUserinfo = fresh.promise;
    await silentRefresh(h, "tok-b");
    old.open(); // Google names A for the OLD token
    await h.settle();
    await nothingOfA(h, "after the stale answer");
    assert.equal(h.window.JobBoredOwner.known(), false, "the stale answer confirmed nobody");
    fresh.open();
    h.net.holdUserinfo = null;
    await h.settle();
    await h.tickPoll();
    assert.equal(h.window.JobBoredOwner.current(), B);
    assert.deepEqual(transitions(h), []);
    assert.deepEqual(outboxKeys(h), []);
  });

  it("a reload in the unconfirmed window keeps A's records hidden and stored, and a failed userinfo on the reload deletes nothing", async () => {
    const h = await signedInA();
    const held = gate();
    h.net.holdUserinfo = held.promise;
    await silentRefresh(h, "tok-a");
    const reloaded = signOutWall({ from: h, reload: true });
    reloaded.net.holdUserinfo = null;
    reloaded.net.userinfo = "down";
    await reloaded.settle();
    await nothingOfA(reloaded, "reloaded, userinfo failed");
    assert.equal(outboxKeys(reloaded).length, 1, "A's move is kept");
    assert.ok(reloaded.localStorage.getItem(INCIDENT), "and A's incident");
    reloaded.net.userinfo = "up";
    await silentRefresh(reloaded, "tok-a");
    await reloaded.tickPoll();
    await reloaded.tickPoll();
    assert.equal(transitions(reloaded).length, 1, "posted once after Google named A");
    assert.equal(reloaded.incidents().length, 1);
    held.open();
  });

  it("sign-out in the unconfirmed window drops everything, as before", async () => {
    const h = await signedInA();
    h.net.userinfo = "down";
    await silentRefresh(h, "tok-a");
    h.signOut();
    await h.settle();
    assert.deepEqual(outboxKeys(h), []);
    assert.equal(h.localStorage.getItem(INCIDENT), null);
    assert.equal(h.localStorage.getItem(RECENTS), null);
    assert.equal(h.window.JobBoredOwner.current(), "");
  });
});
