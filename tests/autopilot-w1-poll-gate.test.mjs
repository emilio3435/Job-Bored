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

async function everyRefresh(h, sid = SHEET_ID) {
  await h.tickPoll();
  await h.fire("jb:workflow:changed", { sheetId: sid });
  await h.fire("visibilitychange");
  await h.fireWindow("online");
  await h.fireWindow("storage", { key: "jobBored:workflowAction:v1:x" });
  await h.workflow().refresh(0);
  await h.workflow().sync(sid);
  await h.runTimers();
  await h.tickPoll();
}

/** The helper reads (roles, prepared applications, run logs) sent for Sheet `sid`. */
function helperReadsFor(h, sid) {
  return h.net.helperReads.filter((line) => line.includes("sheetId=" + encodeURIComponent(sid)));
}

const NOT_READ = "sheet-y-not-read";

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
    await h.fire("jb:data:loaded", { sheetId: SHEET_ID });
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
    await everyRefresh(h, "sheet-not-read-yet");
    assert.equal(h.net.roleReads, reads, "no GET /roles?sheetId=sheet-not-read-yet");
    assert.deepEqual(helperReadsFor(h, "sheet-not-read-yet"), [], "and no prepared applications or run log for it either");
    h.switchSheet(SHEET_ID);
    await h.tickPoll();
    assert.ok(h.net.roleReads > reads, "back on the Sheet it read, the poll reads again");
  });

  it("adversary X3a: Settings points the page at Sheet Y while a refresh of Sheet X is on its way; X's late answer opens nothing for Y", async () => {
    const h = signOutWall({ realLoader: true });
    helperHoldsA(h);
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > 0, "A's roles for the Sheet A read, as before");
    // A refresh of Sheet X (Refresh, auto-refresh or the online event) is on its way.
    const slow = gate();
    h.net.holdSheets = slow.promise;
    h.net.holdSheetsMatch = /values\/Pipeline!A:ZZ/;
    const load = h.ctx.JobBoredApp.sheetsRead.loadAllData();
    await h.settle();
    // settings-modal.js sets the new Sheet at once and reloads the page 400 ms later.
    h.switchSheet(NOT_READ);
    h.net.holdSheets = null;
    h.net.holdSheetsMatch = null;
    slow.open();
    await load;
    await h.settle();
    const loaded = h.events.filter((e) => e.type === "jb:data:loaded").at(-1);
    assert.equal(loaded.detail.sheetId, SHEET_ID, "the loader names the Sheet it read, not the one configured now");
    await everyRefresh(h, NOT_READ);
    assert.deepEqual(helperReadsFor(h, NOT_READ), [], "nothing of Sheet Y is read from the helper into A's session");
  });

  it("adversary X3b: announcements that name another Sheet, or none, open nothing for the Sheet configured now", async () => {
    const h = signOutWall();
    helperHoldsA(h);
    await h.signIn("tok-a");
    h.switchSheet(NOT_READ);
    await h.fire("jb:data:loaded", { sheetId: SHEET_ID });
    await h.fire("jb:data:loaded", { sheetId: SHEET_ID });
    await h.fire("jb:data:loaded");
    await everyRefresh(h, NOT_READ);
    assert.deepEqual(helperReadsFor(h, NOT_READ), []);
    // The page's own load of Sheet Y is what opens it (Google answers 404 here: nothing opens).
    await h.ctx.JobBoredApp.core.host.loadAllData();
    await everyRefresh(h, NOT_READ);
    assert.deepEqual(helperReadsFor(h, NOT_READ), [], "a failed read of Y opens nothing");
    h.switchSheet(SHEET_ID);
    const before = h.net.roleReads;
    await everyRefresh(h);
    assert.ok(h.net.roleReads > before, "back on the Sheet A read in this session, the poll reads again");
  });
});
