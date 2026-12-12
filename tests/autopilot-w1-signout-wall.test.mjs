/**
 * autopilot-w1-train-B5 (WAVE7 section 2, items 1 to 3) · the sign-out wall.
 *
 * Every case runs the REAL page modules loaded together (role-workflow.js
 * and its poll, auth-session.js, sheets-writeback.js, the transition
 * adapter, inbox-data.js, inbox-controls.js); only the network (Google and
 * the local helper) and the clock are fakes. See signout-wall-harness.mjs.
 *
 *   residual A  after sign-out the outbox's poll still read
 *               GET /api/workflow/roles?sheetId=... and fired
 *               jb:workflow:changed (the configured Sheet id outlives
 *               sign-out and getWorkflowSheetId answered it).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SHEET_ID, gate, roleTextIn, signOutWall } from "./signout-wall-harness.mjs";

const MARKET = "https://example.invalid/jobs/preview-market-operations";

function roleFor(h, link, title, company) {
  return { roleId: h.roleOf(link), title, company, url: link, stage: "Researching", jobs: {} };
}

describe("autopilot-w1-train-B5 residual A · no workflow read or event while signed out", () => {
  it("Sol round 2: after sign-out the poll, a data load, focus, online and an outbox write read nothing and fire nothing", async () => {
    const h = signOutWall();
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager", "Harbor Array")];
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > 0, "the poll reads the roles while signed in");
    assert.equal(h.writer().getWorkflowSheetId(), SHEET_ID);

    h.signOut();
    await h.settle();
    const reads = h.net.roleReads;
    const inboxReads = h.net.inboxGets;
    const mark = h.events.length;
    // The helper's answer changed since: a read now would fire jb:workflow:changed.
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager (updated)", "Harbor Array")];

    await h.tickPoll();
    await h.tickPoll();
    await h.fire("jb:data:loaded");
    await h.fire("visibilitychange");
    await h.fireWindow("online");
    await h.fireWindow("storage", { key: "jobBored:workflowAction:v1:other-tab" });
    await h.workflow().refresh(0);
    await h.workflow().sync(SHEET_ID);

    assert.equal(h.net.roleReads, reads, "no GET /api/workflow/roles while signed out");
    assert.deepEqual(h.workflowEventsSince(mark), [], "no jb:workflow:changed while signed out");
    assert.equal(h.net.inboxGets, inboxReads, "no GET /api/workflow/inbox while signed out");
    assert.equal(h.writer().getWorkflowSheetId(), "", "no workflow Sheet while signed out");
    assert.deepEqual(roleTextIn(h.pageText().split("\n").slice(2).join("\n")), [], "no role text drawn");
  });

  it("the poll resumes at the next sign-in", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.signOut();
    await h.settle();
    const reads = h.net.roleReads;
    await h.tickPoll();
    assert.equal(h.net.roleReads, reads);
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > reads, "signed in again, the poll reads again");
    assert.equal(h.writer().getWorkflowSheetId(), SHEET_ID);
  });

  it("a roles read on its way at sign-out lands after it: nothing is cached and no event fires", async () => {
    const h = signOutWall();
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager", "Harbor Array")];
    await h.signIn("tok-a");
    const held = gate();
    h.net.hold["GET /roles"] = held.promise;
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager (late)", "Harbor Array")];
    const before = h.net.roleReads;
    void h.tickPoll();
    await h.settle();
    h.signOut();
    await h.settle();
    const mark = h.events.length;
    held.open();
    await h.settle();
    assert.equal(h.net.roleReads, before + 1, "the read was on its way");
    assert.deepEqual(h.workflowEventsSince(mark), [], "its answer fires nothing");
    delete h.net.hold["GET /roles"];
    // Signed in again: the next read is a fresh one, and the late answer was never kept.
    h.net.roles = [];
    await h.signIn("tok-a");
    const market = h.jobs().find((job) => job.link === MARKET);
    assert.equal(h.workflow().getRole(market), null, "the ended session's answer is not this session's role");
  });

  it("the other order: signed in again before the ended session's read answers, its answer is dropped", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.hold["GET /roles"] = held.promise;
    h.net.roles = [roleFor(h, MARKET, "Ended Session Role", "Harbor Array")];
    void h.tickPoll();
    await h.settle();
    h.signOut();
    await h.settle();
    // A sign-in while the old read still waits; the new session's own read is answered first.
    delete h.net.hold["GET /roles"];
    const fresh = roleFor(h, MARKET, "Market Operations Manager", "Harbor Array");
    const late = h.net.roles;
    h.net.roles = [fresh];
    await h.signIn("tok-a");
    await h.tickPoll();
    const market = h.jobs().find((job) => job.link === MARKET);
    assert.equal(h.workflow().getRole(market)?.title, "Market Operations Manager");
    const mark = h.events.length;
    h.net.roles = late;
    held.open();
    await h.settle();
    assert.equal(h.workflow().getRole(market)?.title, "Market Operations Manager", "the late answer did not replace this session's role");
    assert.deepEqual(h.workflowEventsSince(mark), [], "the late answer fires nothing");
  });

  it("a sign-in as another account reads only for the new session; the ended session's roles are gone", async () => {
    const h = signOutWall();
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager", "Harbor Array")];
    await h.signIn("tok-a");
    await h.tickPoll();
    h.signOut();
    await h.settle();
    h.net.roles = [];
    await h.signIn("tok-b");
    await h.tickPoll();
    assert.equal(h.jobs().length, 0, "account B cannot read account A's Sheet");
    const market = { link: MARKET, title: "Market Operations Manager", company: "Harbor Array" };
    assert.equal(h.workflow().getRole(market), null, "no role from account A's session");
    assert.deepEqual(roleTextIn(h.pageText()), [], "no role text on the page for account B");
  });
});

/* ------------------------------------------------------------------ */

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const CEDAR = "https://example.invalid/jobs/preview-revenue-operations";
const OUTBOX = "jobBored:workflowAction:v1:";

const indexOf = (h, link) => h.jobs().findIndex((job) => job.link === link);
const outboxKeys = (h) => h.localStorage.entries().map(([k]) => k).filter((k) => k.startsWith(OUTBOX));
/** Every stored value that names one of account A's roles. */
const storedRoleText = (h) => h.stored().filter(([, v]) => roleTextIn(v).length).map(([k]) => k);
const dropLine = (h) => h.shown.filter((line) => /dropped/i.test(line));

/** A stage move through the real transition adapter, as a board drag does it. */
function stageMove(h, link, fromStage, toStage) {
  return h.adapter().move({ jobKey: indexOf(h, link), fromStage, toStage, source: "test" });
}

describe("autopilot-w1-train-B5 residual B · nothing queued in an ended session is posted in a later one", () => {
  it("Sol round 2: a queued stage move (the role's title in its snapshot) is gone after sign-out and never posted next session", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.net.helper = "down";
    const moved = await stageMove(h, GROWTH, "New", "Researching");
    assert.equal(moved.ok, true, "the Sheet took the move");
    await h.settle();
    assert.equal(h.outbox().length, 1, "the helper is down, so the move waits in the outbox");
    assert.equal(h.outbox()[0].action.role.title, "Growth Analyst", "with the role's title");

    h.signOut();
    await h.settle();
    assert.deepEqual(outboxKeys(h), [], "sign-out drops the queued move");
    assert.deepEqual(storedRoleText(h), [], "no stored value names a role");
    assert.equal(dropLine(h).length, 1, "one plain line says an unsaved action was dropped");

    h.net.helper = "up";
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.deepEqual(h.net.posted, [], "the ended session's move is never posted");
  });

  it("no line about dropped actions when nothing was queued", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.signOut();
    await h.settle();
    assert.deepEqual(dropLine(h), []);
    assert.ok(h.shown.includes("Signed out"));
  });

  it("a move whose Sheet write is on its way at sign-out is not queued when the write lands", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.holdSheetWrites = held.promise;
    const moving = stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    assert.equal(h.outbox().length, 1, "the move is recorded before its Sheet write");
    h.signOut();
    await h.settle();
    assert.deepEqual(outboxKeys(h), []);
    held.open();
    h.net.holdSheetWrites = null;
    await moving;
    await h.settle();
    assert.deepEqual(outboxKeys(h), [], "the late write does not put the move back");
    assert.deepEqual(storedRoleText(h), [], "nor any role text");
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.deepEqual(h.net.posted.filter((p) => p.type === "transition"), [], "and the next session posts nothing of it");
  });

  it("two moves in flight: sign-out while the first is being posted; the second is never posted", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.net.helper = "down";
    await stageMove(h, GROWTH, "New", "Researching");
    await stageMove(h, CEDAR, "New", "Researching");
    await h.settle();
    assert.equal(h.outbox().length, 2);
    h.net.helper = "up";
    const held = gate();
    h.net.hold["POST /actions"] = held.promise;
    void h.tickPoll();
    await h.settle();
    h.signOut();
    await h.settle();
    held.open();
    delete h.net.hold["POST /actions"];
    await h.settle();
    assert.equal(h.net.posted.length, 1, "only the action already on its way reached the helper");
    assert.deepEqual(outboxKeys(h), []);
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.equal(h.net.posted.length, 1, "nothing more after signing in again");
  });

  it("the reverse order: the helper refuses the first move after sign-out; no failure is stored", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.net.helper = "down";
    await stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    h.net.helper = "up";
    const held = gate();
    h.net.hold["POST /actions"] = held.promise;
    h.net.refuse["POST /actions"] = 409;
    void h.tickPoll();
    await h.settle();
    h.signOut();
    await h.settle();
    held.open();
    await h.settle();
    assert.deepEqual(outboxKeys(h), [], "a refusal after sign-out writes no failed entry back");
    assert.deepEqual(storedRoleText(h), []);
  });

  it("an Applying tap waiting on its Researching check at sign-out queues nothing when the check answers", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.holdSheets = held.promise;
    const tap = stageMove(h, MARKET, "Researching", "Applying");
    await h.settle();
    h.signOut();
    await h.settle();
    held.open();
    h.net.holdSheets = null;
    const result = await tap;
    await h.settle();
    assert.equal(result.ok, false, "the tap did not go through");
    assert.deepEqual(outboxKeys(h), [], "nothing was queued after sign-out");
    assert.deepEqual(storedRoleText(h), []);
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.deepEqual(h.net.posted, [], "and nothing is posted in the next session");
  });

  it("a stage move that lands on another row after sign-out keeps no incident naming either role", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.holdSheetWrites = held.promise;
    const moving = stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    // The owner sorts the Sheet in Google meanwhile: the move's row now holds another role.
    await h.google.edit((rows) => { [rows[1], rows[2]] = [rows[2], rows[1]]; });
    const mark = h.shown.length;
    const events = h.events.length;
    h.signOut();
    await h.settle();
    held.open();
    h.net.holdSheetWrites = null;
    const result = await moving;
    await h.settle();
    assert.equal(result.code, "wrong_row");
    assert.deepEqual(storedRoleText(h), [], "no incident with role names is stored after sign-out");
    assert.equal(h.localStorage.getItem("jobBored:writeIncident:v1"), null);
    const said = h.shown.slice(mark).join("\n");
    assert.deepEqual(roleTextIn(said), [], "what the owner reads names no role");
    assert.match(said, /landed on row 2 of your Sheet/, "but says which row changed");
    /* The adapter's failure event keeps its roleId (the posting link) so the page that started the move can
       free that card (WAVE6 operation ids); its words name no role, and nothing is drawn from it signed out. */
    const late = h.events.slice(events).map((e) => (e.type === "jb:write:failed" ? { ...e.detail, roleId: undefined } : e.detail));
    assert.deepEqual(roleTextIn(JSON.stringify(late)), [], "no event's words carry role text");
    assert.deepEqual(outboxKeys(h), []);
  });

  it("the same wrong-row write while still signed in keeps its incident as before (owner's evidence)", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.holdSheetWrites = held.promise;
    const moving = stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    await h.google.edit((rows) => { [rows[1], rows[2]] = [rows[2], rows[1]]; });
    held.open();
    h.net.holdSheetWrites = null;
    const result = await moving;
    assert.equal(result.code, "wrong_row");
    const kept = JSON.parse(h.localStorage.getItem("jobBored:writeIncident:v1"));
    assert.equal(kept.length, 1);
    assert.equal(kept[0].intended.title, "Growth Analyst", "signed in, the incident names both roles");
    h.signOut();
    await h.settle();
    assert.equal(h.localStorage.getItem("jobBored:writeIncident:v1"), null, "and sign-out removes it");
  });

  it("a move on a second tab's queue is dropped by this tab's sign-out too (one browser storage)", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    // Another tab of this browser queued a move on the same Sheet.
    h.localStorage.setItem(OUTBOX + "other-tab-1", JSON.stringify({
      action: { actionId: "other-tab-1", sheetId: SHEET_ID, roleId: h.roleOf(CEDAR), type: "transition",
        role: { title: "Revenue Operations Lead", company: "Cedar Relay" }, to: "Researching" },
      status: "ready", createdAt: Date.now(),
    }));
    h.signOut();
    await h.settle();
    assert.deepEqual(outboxKeys(h), []);
    assert.equal(dropLine(h).length, 1);
  });
});
