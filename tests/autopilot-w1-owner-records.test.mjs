/**
 * WAVE8 section 2 and section 3 item 1 · private records kept in browser
 * storage belong to the Google account that made them.
 *
 * A session that ends by closing the tab, reloading or quitting the app runs
 * no clean-up. Before this, a queued stage move (the role's title in its
 * snapshot), the wrong-row incident and the recents list stayed in
 * localStorage and were posted or drawn when a DIFFERENT account signed in
 * next (wave 7 adversary).
 *
 * Every case runs the REAL page modules (owner-records.js, role-workflow.js
 * and its poll, auth-session.js, sheets-writeback.js, the transition
 * adapter, flowing-store.js, inbox-data.js, inbox-controls.js); only Google,
 * the helper and the clock are fakes (signout-wall-harness.mjs). A "new
 * page" is new module instances in a new context over the SAME
 * localStorage, Google and helper: a new tab or an app relaunch (fresh
 * sessionStorage), or a reload of the tab (`reload: true`, which keeps
 * sessionStorage and its token).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gate, roleTextIn, signOutWall } from "./signout-wall-harness.mjs";

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const CEDAR = "https://example.invalid/jobs/preview-revenue-operations";
const OUTBOX = "jobBored:workflowAction:v1:";
const INCIDENT = "jobBored:writeIncident:v1";
const RECENTS = "jb-v2-flowing-recents";

const indexOf = (h, link) => h.jobs().findIndex((job) => job.link === link);
const outboxKeys = (h) => h.localStorage.entries().map(([k]) => k).filter((k) => k.startsWith(OUTBOX));
const storedRoleText = (h) => h.stored().filter(([, v]) => roleTextIn(v).length).map(([k]) => k);
const transitions = (h) => h.net.posted.filter((p) => p.type === "transition");

/** Waits for Google's answer to settle the account (owner-records fires jb:owner:changed when it does), then lets its followers run. */
async function ownerNamed(h) {
  const owner = h.window.JobBoredOwner;
  if (!owner.known()) {
    await new Promise((resolve) => h.document.addEventListener(owner.EVENT, resolve, { once: true }));
  }
  assert.equal(owner.known(), true, "Google's answer named the account");
  await h.settle();
}

function stageMove(h, link, fromStage, toStage) {
  return h.adapter().move({ jobKey: indexOf(h, link), fromStage, toStage, source: "test" });
}

/** Account A, helper down: a stage move waits in the outbox with the role's title. */
async function queueMoveAsA(h, link = GROWTH) {
  if (!h.auth.getAccessToken()) await h.signIn("tok-a");
  h.net.helper = "down";
  const moved = await stageMove(h, link, "New", "Researching");
  assert.equal(moved.ok, true, "the Sheet took the move");
  await h.settle();
}

/** Account A: a save lands on another row (the owner sorted the Sheet), and A opened a role. */
async function incidentAndRecentAsA(h) {
  if (!h.auth.getAccessToken()) await h.signIn("tok-a");
  const held = gate();
  h.net.holdSheetWrites = held.promise;
  const moving = stageMove(h, CEDAR, "New", "Researching");
  await h.settle();
  await h.google.edit((rows) => { [rows[2], rows[3]] = [rows[3], rows[2]]; });
  held.open();
  h.net.holdSheetWrites = null;
  assert.equal((await moving).code, "wrong_row");
  h.window.JobBoredFlowing.recents.record({ jobKey: String(indexOf(h, GROWTH)), role: "Growth Analyst", company: "Northwind Studio" });
  await h.settle();
  assert.equal(h.incidents().length, 1, "A sees the incident");
  assert.equal(h.window.JobBoredFlowing.recents.list().length, 1, "and the recent role");
}

/** What a page shows: toasts, every event, the inbox, the run-controls slot, the incidents, recents, card states. */
function drawn(h) {
  const wf = h.workflow();
  return [
    h.pageText(),
    JSON.stringify(h.incidents()),
    JSON.stringify(h.window.JobBoredFlowing.recents.list()),
    JSON.stringify(h.jobs().map((job) => wf.statusFor(job))),
  ].join("\n");
}

describe("WAVE8 item 1 · a new page signed in as another account posts and draws nothing of A's", () => {
  it("adversary (a): A queues a move with the helper down; new page; B signs in: nothing of A's is posted or drawn", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    assert.equal(a.outbox().length, 1);
    assert.equal(a.outbox()[0].action.role.title, "Growth Analyst");

    // The tab is closed (no clean-up runs); a new one opens over the same browser storage.
    const b = signOutWall({ from: a });
    b.net.helper = "up";
    await b.tickPoll();
    await b.signIn("tok-b");
    await b.tickPoll();
    await b.fire("jb:data:loaded");
    await b.tickPoll();

    assert.deepEqual(transitions(b), [], "account A's queued move is never posted in B's session");
    assert.deepEqual(roleTextIn(drawn(b)), [], "nothing of A's is drawn for B");
    assert.deepEqual(outboxKeys(b), [], "A's queued move is deleted at B's sign-in");
    assert.deepEqual(storedRoleText(b), [], "and no stored value names A's roles");
  });

  it("adversary (b): A's wrong-row incident and recents list are neither drawn nor kept when B signs in on a new page", async () => {
    const a = signOutWall();
    await incidentAndRecentAsA(a);
    assert.ok(a.localStorage.getItem(INCIDENT), "the incident is kept for A");
    assert.ok(a.localStorage.getItem(RECENTS), "and the recents list");

    const b = signOutWall({ from: a });
    await b.signIn("tok-b");
    await b.settle();

    assert.equal(b.incidents().length, 0, "no incident listed for B");
    assert.deepEqual(roleTextIn(b.slot.innerHTML), [], "none drawn in the run controls");
    assert.equal(b.window.JobBoredFlowing.recents.list().length, 0, "no recent role listed for B");
    assert.deepEqual(roleTextIn(drawn(b)), []);
    assert.equal(b.localStorage.getItem(INCIDENT), null, "A's incident is deleted at B's sign-in");
    assert.equal(b.localStorage.getItem(RECENTS), null, "and A's recents");
    assert.deepEqual(storedRoleText(b), []);
  });

  it("(c) the same page sequence signing in as A again: A's queued move IS posted once and the incident is still shown", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    await incidentAndRecentAsA(a);

    const again = signOutWall({ from: a });
    again.net.helper = "up";
    await again.signIn("tok-a");
    await again.tickPoll();
    await again.tickPoll();
    await again.fire("jb:data:loaded");
    await again.tickPoll();

    assert.equal(transitions(again).length, 1, "A's queued move is posted exactly once");
    assert.equal(transitions(again)[0].role.title, "Growth Analyst");
    assert.deepEqual(outboxKeys(again), [], "and leaves the outbox once the helper took it");
    assert.equal(again.incidents().length, 1, "the incident is still shown to A");
    assert.match(again.slot.innerHTML, /Cedar Relay|Revenue Operations/, "in the run controls");
    assert.equal(again.window.JobBoredFlowing.recents.list().length, 1, "and A's recent role is listed");
  });

  it("a reload of A's tab (the token kept in sessionStorage) posts A's queued move once, before any new sign-in", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    await incidentAndRecentAsA(a);

    const reloaded = signOutWall({ from: a, reload: true });
    reloaded.net.helper = "up";
    await reloaded.settle();
    assert.equal(reloaded.auth.getAccessToken(), "tok-a", "the reload restored A's session");
    await reloaded.tickPoll();
    await reloaded.tickPoll();
    assert.equal(transitions(reloaded).length, 1, "posted once");
    assert.equal(reloaded.incidents().length, 1, "the incident is still shown");
  });
});

describe("WAVE8 item 1 · nothing owned is drawn or posted before the account is known", () => {
  it("while nobody is signed in on the new page, the poll, a load and every event post and draw nothing; A's records are kept", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    await incidentAndRecentAsA(a);

    const page = signOutWall({ from: a });
    page.net.helper = "up";
    await page.tickPoll();
    await page.fire("jb:data:loaded");
    await page.fire("jb:workflow:changed");
    await page.fireWindow("online");
    await page.fireWindow("storage", { key: OUTBOX + "x" });
    await page.tickPoll();

    assert.deepEqual(transitions(page), [], "nothing posted while signed out");
    assert.equal(page.incidents().length, 0);
    assert.equal(page.window.JobBoredFlowing.recents.list().length, 0);
    assert.deepEqual(roleTextIn(drawn(page)), [], "nothing drawn while signed out");
    assert.equal(outboxKeys(page).length, 1, "A's queued move is kept for A (a reload must not lose it)");
    assert.ok(page.localStorage.getItem(INCIDENT), "and A's incident");
  });

  it("two actions in flight: B signs in while Google's userinfo answer is on its way; nothing of A's goes out before or after it lands", async () => {
    const a = signOutWall();
    await queueMoveAsA(a, GROWTH);
    await queueMoveAsA(a, CEDAR);
    assert.equal(a.outbox().length, 2, "two moves wait");

    const b = signOutWall({ from: a });
    b.net.helper = "up";
    const held = gate();
    b.net.holdUserinfo = held.promise;
    await b.signIn("tok-b");
    // The token is B's but Google has not said whose: every refresh path runs meanwhile.
    await b.tickPoll();
    await b.fire("jb:data:loaded");
    await b.fire("jb:workflow:changed");
    await b.fireWindow("online");
    assert.deepEqual(transitions(b), [], "nothing posted before the account is known");
    assert.deepEqual(roleTextIn(drawn(b)), [], "nothing drawn before the account is known");
    held.open();
    b.net.holdUserinfo = null;
    await b.settle();
    await b.tickPoll();
    assert.deepEqual(transitions(b), [], "nor after it is: they were A's");
    assert.deepEqual(outboxKeys(b), [], "both deleted once B was named");
    assert.deepEqual(storedRoleText(b), []);
  });

  it("the other order of completion: A's own userinfo answer lands after B signed in over it; it adopts nothing for B", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    const page = signOutWall({ from: a });
    page.net.helper = "up";
    const slowA = gate();
    page.net.holdUserinfo = slowA.promise;
    await page.signIn("tok-a");
    // Before Google names A, the owner picks another account in a second sign-in.
    page.net.holdUserinfo = null;
    await page.signIn("tok-b");
    await page.tickPoll();
    assert.deepEqual(outboxKeys(page), [], "B's answer came first: A's move is deleted");
    slowA.open();
    await page.settle();
    await page.tickPoll();
    assert.deepEqual(transitions(page), [], "A's late answer posts nothing in B's session");
    assert.equal(page.window.JobBoredOwner.current().startsWith("a:"), true);
    assert.equal(page.window.JobBoredOwner.current(), "a:104200000000000000002", "the account is still B");
  });

  it("a late event: A's userinfo answer lands after sign-out; nothing is adopted or posted, and the next sign-in starts clean", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    const page = signOutWall({ from: a });
    page.net.helper = "up";
    const slow = gate();
    page.net.holdUserinfo = slow.promise;
    await page.signIn("tok-a");
    page.signOut();
    await page.settle();
    assert.deepEqual(outboxKeys(page), [], "Sign out drops every record");
    slow.open();
    page.net.holdUserinfo = null;
    await page.settle();
    assert.equal(page.window.JobBoredOwner.current(), "", "the late answer signs nobody in as owner");
    await page.signIn("tok-a");
    await page.tickPoll();
    assert.deepEqual(transitions(page), [], "nothing from before the sign-out is posted");
  });

  it("the app cannot learn the account (userinfo fails): A's earlier records are treated as not its own and deleted", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    await incidentAndRecentAsA(a);
    const page = signOutWall({ from: a });
    page.net.helper = "up";
    page.net.userinfo = "down";
    await page.signIn("tok-a");
    await page.tickPoll();
    assert.deepEqual(transitions(page), [], "not posted");
    assert.equal(page.incidents().length, 0, "not drawn");
    assert.deepEqual(outboxKeys(page), [], "deleted");
    assert.equal(page.localStorage.getItem(INCIDENT), null);
    assert.equal(page.localStorage.getItem(RECENTS), null);
  });

  it("a session whose account is never named still keeps and posts its own new work", async () => {
    const page = signOutWall();
    page.net.userinfo = "down";
    await page.signIn("tok-a");
    page.net.helper = "down";
    assert.equal((await stageMove(page, GROWTH, "New", "Researching")).ok, true);
    await page.settle();
    assert.equal(outboxKeys(page).length, 1, "queued under this session's own tag");
    page.net.helper = "up";
    await page.tickPoll();
    assert.equal(transitions(page).length, 1, "and posted in the same session");
  });

  it("only an address from Google (no account id): the tag is a SHA-256 of it, never the address", async () => {
    const a = signOutWall();
    a.net.userinfo = "no-sub";
    await queueMoveAsA(a);
    // The SHA-256 is computed off the page's thread; a move queued before it lands is adopted when it does
    // (autopilot-w1-owner-hash.test.mjs holds the digest for each order).
    await ownerNamed(a);
    const raw = a.localStorage.entries().find(([k]) => k.startsWith(OUTBOX))[1];
    assert.doesNotMatch(raw, /owner-a@example\.com/i, "the address is not stored");
    assert.match(JSON.parse(raw).owner, /^a:e[0-9a-f]{64}$/);
    const again = signOutWall({ from: a });
    again.net.helper = "up";
    await again.signIn("tok-a");
    await ownerNamed(again);
    await again.tickPoll();
    assert.equal(transitions(again).length, 1, "the same address is the same owner on a new page");
  });

  it("a record an older build wrote (no tag) is deleted at boot and never posted, even for A", async () => {
    const a = signOutWall();
    await a.signIn("tok-a");
    a.localStorage.setItem(OUTBOX + "old-build-1", JSON.stringify({
      action: { actionId: "old-build-1", sheetId: a.ctx.JobBored.getSheetId(), roleId: a.roleOf(CEDAR), type: "transition",
        role: { title: "Revenue Operations Lead", company: "Cedar Relay" }, to: "Researching" },
      status: "ready", createdAt: Date.now(),
    }));
    a.localStorage.setItem(INCIDENT, JSON.stringify([{ id: "wi-old", status: "open", intended: { title: "Growth Analyst" } }]));
    a.localStorage.setItem(RECENTS, JSON.stringify([{ jobKey: "0", role: "Growth Analyst", company: "Northwind Studio", ts: Date.now() }]));
    const page = signOutWall({ from: a });
    assert.deepEqual(outboxKeys(page), [], "the untagged move is gone before anyone signs in");
    assert.equal(page.localStorage.getItem(INCIDENT), null);
    assert.equal(page.localStorage.getItem(RECENTS), null);
    await page.signIn("tok-a");
    await page.tickPoll();
    assert.deepEqual(transitions(page), []);
  });

  it("a stored record carries the account's tag, not its address", async () => {
    const a = signOutWall();
    await queueMoveAsA(a);
    await incidentAndRecentAsA(a);
    for (const [key, value] of a.stored()) {
      if (!a.window.JobBoredOwner.owns(key)) continue;
      assert.equal(JSON.parse(value).owner, "a:104200000000000000001", key + " is A's");
      assert.doesNotMatch(value, /owner-a@example\.com/i, key + " holds no address");
    }
  });
});
