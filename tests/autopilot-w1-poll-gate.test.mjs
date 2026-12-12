/**
 * WAVE8 section 3 item 3 · the role-workflow poll reads GET /api/workflow/roles only for a Sheet the
 * signed-in account has read in this session (the gate the inbox uses: its rowsLoaded).
 *
 * The helper keeps roles per Sheet, not per Google account. Wave 7 stopped the poll while signed out,
 * but a sign-in as account B, who cannot read the configured Sheet (account A's), still polled
 * /roles?sheetId=<A's Sheet> every 4 seconds and cached A's role titles in B's session.
 *
 * REAL modules (role-workflow.js and its 4-second poll as app.js starts it, auth-session.js,
 * sheets-writeback.js, inbox-data.js, owner-records.js); only Google, the helper and the clock are fakes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SHEET_ID, gate, roleTextIn, signOutWall } from "./signout-wall-harness.mjs";

const MARKET = "https://example.invalid/jobs/preview-market-operations";

function helperHoldsA(h) {
  h.net.roles = [{ roleId: h.roleOf(MARKET), title: "Market Operations Manager", company: "Harbor Array", url: MARKET, stage: "Researching", jobs: {} }];
}

async function everyRefresh(h) {
  await h.tickPoll();
  await h.fire("jb:workflow:changed", { sheetId: SHEET_ID });
  await h.fire("visibilitychange");
  await h.fireWindow("online");
  await h.fireWindow("storage", { key: "jobBored:workflowAction:v1:x" });
  await h.workflow().refresh(0);
  await h.workflow().sync(SHEET_ID);
  await h.tickPoll();
}

describe("WAVE8 item 3 · the role-workflow poll reads /roles only for a Sheet this session has read", () => {
  it("reviewer: account B, who cannot read the configured Sheet, never reads its roles from the helper", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    const reads = h.net.roleReads;
    await h.signIn("tok-b");
    await everyRefresh(h);
    assert.equal(h.jobs().length, 0, "B cannot read A's Sheet");
    assert.equal(h.net.roleReads, reads, "no GET /roles for a Sheet B has not read");
    const market = { link: MARKET, title: "Market Operations Manager", company: "Harbor Array" };
    assert.equal(h.workflow().getRole(market), null, "no role of A's cached for B");
    assert.deepEqual(roleTextIn(JSON.stringify(h.events.map((e) => e.detail))), []);
  });

  it("account A reads its roles once its Sheet has loaded, as before", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > 0, "the poll reads the roles after the Sheet loaded");
    const index = h.jobs().findIndex((job) => job.link === MARKET);
    assert.equal(h.workflow().getRole(index)?.title, "Market Operations Manager");
  });

  it("a reorder: the poll ticks while A's Sheet read is still on its way; the roles are read only after it lands", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    const slow = gate();
    h.net.holdSheets = slow.promise;
    const signingIn = h.signIn("tok-a");
    await h.settle();
    await h.tickPoll();
    await h.tickPoll();
    assert.equal(h.net.roleReads, 0, "no roles read before this session read the Sheet");
    h.net.holdSheets = null;
    slow.open();
    await signingIn;
    await h.tickPoll();
    assert.ok(h.net.roleReads > 0, "read once it has");
  });

  it("a late event: a load announced after sign-out does not open the poll for the next account", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    await h.signIn("tok-a");
    h.signOut();
    await h.settle();
    await h.fire("jb:data:loaded");
    await h.signIn("tok-b");
    const reads = h.net.roleReads;
    await everyRefresh(h);
    assert.equal(h.net.roleReads, reads, "B reads nothing: A's earlier read was another session's");
  });

  it("A signs in again after sign-out: the gate is closed until A's Sheet loads again, then reads", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    await h.signIn("tok-a");
    h.signOut();
    await h.settle();
    const reads = h.net.roleReads;
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > reads, "the new session's own load opens it");
  });

  it("a second Sheet: A points the page at a Sheet this session has not read; no roles are read for it", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    await h.signIn("tok-a");
    await h.tickPoll();
    h.switchSheet("sheet-not-read-yet");
    const reads = h.net.roleReads;
    await h.tickPoll();
    await h.workflow().sync("sheet-not-read-yet");
    assert.equal(h.net.roleReads, reads, "no GET /roles?sheetId=sheet-not-read-yet");
    h.switchSheet(SHEET_ID);
    await h.tickPoll();
    assert.ok(h.net.roleReads > reads, "back on the Sheet it read, the poll reads again");
  });
});
