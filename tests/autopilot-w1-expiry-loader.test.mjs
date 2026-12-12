/**
 * WAVE8 section 3 item 2 · a session ended by expiry (or a 401) also ends
 * the Sheet loader's read in flight.
 *
 * Wave 7 ended the loader's read at Sign out only (auth-session.js
 * endSessionLocally). When the token ran out, or Google answered 401 to a
 * write, the session ended through clearSessionAuthState alone, and a read
 * still on its way kept its generation: its late answer painted account A's
 * rows while signed out, or the next sign-in for the same Sheet joined it
 * and A's rows filled account B's board (and fired jb:data:loaded, which
 * opens the inbox's helper reads).
 *
 * The REAL modules run: sheets-read-load.js (the loader), auth-session.js
 * (its expiry timers and clearSessionAuthState), sheets-writeback.js,
 * role-workflow.js, inbox-data.js and owner-records.js
 * (signout-wall-harness.mjs with realLoader). Only Google, the helper and
 * the clock are fakes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SHEET_ID, gate, roleTextIn, signOutWall } from "./signout-wall-harness.mjs";

const GROWTH = "https://example.invalid/jobs/preview-growth-analyst";
const loadedSince = (h, mark) => h.events.slice(mark).filter((e) => e.type === "jb:data:loaded");

async function signedInA() {
  const h = signOutWall({ realLoader: true });
  await h.signIn("tok-a");
  assert.ok(h.jobs().length > 0, "the real loader read A's Sheet");
  return h;
}

/** A refresh of the board whose Sheet read waits on the returned gate. */
async function readOnItsWay(h) {
  const slow = gate();
  h.net.holdSheets = slow.promise;
  // Only the loader's whole-tab read waits; a save's own row reads go through.
  h.net.holdSheetsMatch = /values\/Pipeline!A:ZZ/;
  const reads = h.net.sheetReads;
  const load = h.ctx.JobBoredApp.sheetsRead.loadAllData();
  await h.settle();
  assert.equal(h.net.sheetReads, reads + 1, "the read is on its way");
  return { load, open: () => { h.net.holdSheets = null; h.net.holdSheetsMatch = null; slow.open(); } };
}

describe("WAVE8 item 2 · expiry ends the Sheet loader's read in flight", () => {
  it("reviewer: the token runs out while a read is on its way; its late answer paints nothing while signed out", async () => {
    const h = await signedInA();
    const read = await readOnItsWay(h);
    await h.expireSession();
    assert.equal(h.auth.getAccessToken(), null, "the session ended by expiry");
    const mark = h.events.length;
    const shown = h.shown.length;
    read.open();
    assert.equal(await read.load, false, "the ended session's read reports no board");
    await h.settle();
    assert.equal(h.jobs().length, 0, "no rows painted while signed out");
    assert.deepEqual(loadedSince(h, mark), [], "no jb:data:loaded for it");
    assert.deepEqual(roleTextIn(h.shown.slice(shown).join("\n") + JSON.stringify(h.inbox().getState())), []);
  });

  it("the other order: B signs in before A's late answer; B's load is its own and A's rows never fill B's board", async () => {
    const h = await signedInA();
    const read = await readOnItsWay(h);
    await h.expireSession();
    const mark = h.events.length;
    const shown = h.shown.length;
    const inboxReads = h.net.inboxGets;
    h.net.holdSheets = null;
    const reads = h.net.sheetReads;
    await h.signIn("tok-b");
    assert.ok(h.net.sheetReads > reads, "B's sign-in made its own read instead of joining A's");
    read.open();
    await read.load;
    await h.settle();
    assert.equal(h.jobs().length, 0, "B cannot read A's Sheet, and A's late answer is not B's board");
    assert.deepEqual(loadedSince(h, mark), [], "no jb:data:loaded in B's session");
    assert.equal(h.net.inboxGets, inboxReads, "so the inbox reads nothing from the helper for B");
    const page = [h.shown.slice(shown).join("\n"), JSON.stringify(h.events.slice(mark).map((e) => e.detail)),
      JSON.stringify(h.inbox().getState()), h.slot.innerHTML, JSON.stringify(h.jobs())].join("\n");
    assert.deepEqual(roleTextIn(page), [], "nothing of A's on B's page");
  });

  it("a 401 on a Sheet write ends the session while a read is on its way: the read ends with it", async () => {
    const h = await signedInA();
    const read = await readOnItsWay(h);
    h.net.expired.add("tok-a");
    const index = h.jobs().findIndex((job) => job.link === GROWTH);
    const move = h.adapter().move({ jobKey: index, fromStage: "New", toStage: "Researching", source: "test" });
    // Google's silent refresh after the 401 goes unanswered until its wait runs out.
    for (let round = 0; round < 6 && h.auth.getAccessToken(); round += 1) await h.runTimers(Infinity);
    await move;
    assert.equal(h.auth.getAccessToken(), null, "the 401 ended the session");
    const mark = h.events.length;
    h.net.expired.delete("tok-a");
    read.open();
    await read.load;
    await h.settle();
    assert.equal(h.jobs().length, 0);
    assert.deepEqual(loadedSince(h, mark), []);
  });

  it("A signs in again after expiry: a fresh read loads A's board as before", async () => {
    const h = await signedInA();
    const read = await readOnItsWay(h);
    await h.expireSession();
    h.net.holdSheets = null;
    const mark = h.events.length;
    await h.signIn("tok-a");
    assert.ok(h.jobs().length > 0, "A's own new read paints A's board");
    assert.equal(loadedSince(h, mark).length, 1, "announced once");
    read.open();
    await read.load;
    await h.settle();
    assert.equal(loadedSince(h, mark).length, 1, "the ended session's late answer adds no second announcement");
  });

  it("the loader's own 401 (the read finds the token dead) still ends at the sign-in gate, as before", async () => {
    const h = signOutWall({ realLoader: true });
    h.net.expired.add("tok-a");
    const attempt = h.signIn("tok-a");
    for (let round = 0; round < 6 && h.auth.getAccessToken(); round += 1) await h.runTimers(Infinity);
    await attempt;
    await h.settle();
    assert.equal(h.auth.getAccessToken(), null, "the read's 401 ended the session");
    assert.equal(h.gates.at(-1), "signin", "and the page asks to sign in again instead of waiting on the load");
    assert.ok(h.shown.some((line) => /Your Google session ended/.test(line)), "with the loader's own notice");
  });

  it("adversary X2d: an older read's own 401 ends the session while a newer read is on its way; the newer read paints nothing", async () => {
    const h = await signedInA();
    const google = h.ctx.fetch;
    const first = gate();
    const second = gate();
    h.ctx.fetch = async (value, options) => {
      const url = decodeURIComponent(String(value));
      // Read 1 (another Sheet) finds the token dead; read 2 (A's Sheet) is answered 200, late.
      if (/sheet-other/.test(url) && /Pipeline!A:ZZ/.test(url)) {
        await first.promise;
        return { ok: false, status: 401, json: async () => ({}) };
      }
      if (url.includes(SHEET_ID) && /Pipeline!A:ZZ/.test(url)) {
        const answer = await google(value, options);
        const body = await answer.json();
        await second.promise;
        return { ok: answer.ok, status: answer.status, json: async () => body };
      }
      return google(value, options);
    };
    h.switchSheet("sheet-other");
    const read1 = h.ctx.JobBoredApp.sheetsRead.loadAllData();
    await h.settle();
    h.switchSheet(SHEET_ID);
    const read2 = h.ctx.JobBoredApp.sheetsRead.loadAllData();
    await h.settle();
    first.open();
    await h.settle();
    // The silent refresh gets no answer and gives up.
    for (let round = 0; round < 6 && h.auth.getAccessToken(); round += 1) await h.runTimers(Infinity);
    await h.settle();
    assert.equal(h.auth.getAccessToken(), null, "read 1's 401 ended the session");
    assert.equal(h.jobs().length, 0, "nothing of A's left on the board");
    const mark = h.events.length;
    second.open();
    await read1;
    assert.equal(await read2, false, "the newer read belonged to the ended session");
    await h.settle();
    assert.equal(h.jobs().length, 0, "its late answer paints nothing while signed out");
    assert.deepEqual(loadedSince(h, mark), [], "and announces nothing");
    const since = JSON.stringify(h.events.slice(mark).map((e) => e.detail));
    assert.deepEqual(roleTextIn(since + JSON.stringify(h.inbox().getState()) + JSON.stringify(h.jobs())), []);
  });
});
