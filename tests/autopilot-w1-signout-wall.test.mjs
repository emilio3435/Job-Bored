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
