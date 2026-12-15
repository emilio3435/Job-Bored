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
 *   residual B  sign-out dropped only the inbox's queued Approve taps; a
 *               queued stage move (the role's title in its snapshot) stayed
 *               in localStorage and was posted in the next session.
 *   item 3      with everything loaded, sign out, fire every refresh path,
 *               let every answer on its way land, sign in as another
 *               account: no role text in the page, localStorage or
 *               sessionStorage. CLEARED_AT_SIGN_OUT lists the keys that hold
 *               role text while signed in; none holds any after sign-out.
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
    await h.fire("jb:data:loaded", { sheetId: SHEET_ID });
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

/* The transition adapter's answer to a move (jb:write:succeeded / jb:write:failed, kind "pipeline:move")
   keeps its roleId, the posting link, so the page that started the move can free that card (WAVE6
   operation ids). It is an id, not drawn: signed out no surface holds a card to draw it on. Its words
   are checked. */
function moveWords(event) {
  const detail = event.detail;
  return detail && detail.kind === "pipeline:move" ? { ...detail, roleId: undefined } : detail;
}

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
    /* Put back session boundary (2nd pass): the move's answer arrived after its session ended, so it is
       the ended-session answer, shown nowhere; the wrong-row landing goes to the console only. */
    assert.equal(result.code, "signed_out");
    assert.equal(result.ended, true);
    assert.deepEqual(storedRoleText(h), [], "no incident with role names is stored after sign-out");
    assert.equal(h.localStorage.getItem("jobBored:writeIncident:v1"), null);
    const said = h.shown.slice(mark).join("\n");
    assert.deepEqual(roleTextIn(said), [], "what the owner reads names no role");
    /* Put back session boundary: an ended session's wrong-row landing is no
       longer told on the page, not even its row (the console keeps it). */
    assert.doesNotMatch(said, /row 2|landed/, "nor which row changed");
    assert.deepEqual(roleTextIn(JSON.stringify(h.events.slice(events).map(moveWords))), [], "no event's words carry role text");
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
    const kept = JSON.parse(h.localStorage.getItem("jobBored:writeIncident:v1")).incidents;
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
      status: "ready", createdAt: Date.now(), owner: h.window.JobBoredOwner.current(),
    }));
    h.signOut();
    await h.settle();
    assert.deepEqual(outboxKeys(h), []);
    assert.equal(dropLine(h).length, 1);
  });
});

/* ------------------------------------------------------------------ */

const DAY = 86400000;
function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A prepared application the helper holds for Growth Analyst. */
function readyItem(h) {
  return {
    itemId: "application:" + h.roleOf(GROWTH), roleId: h.roleOf(GROWTH), title: "Growth Analyst", company: "Northwind Studio", url: GROWTH,
    state: "ready", phase: "checked", readiness: "application", problem: null, origin: "overnight", runId: "manual-1",
    preparedAt: "2026-12-11T08:00:00.000Z", fit: { backed: 4, gaps: 1, total: 5 }, packet: { version: "pk-1", edited: false, files: [] },
    handoff: { status: "ready-for-review", version: "h-1", destination: GROWTH + "/apply", requiredGrants: ["profile"], ownerDecisions: [] },
    approval: null, decision: null, intact: true,
  };
}

/* Keys that hold role text while signed in and are removed at sign-out. None stays by design: see the
   lane result for the keys outside this program and the dossier (pending favorites, posting enrichment). */
const CLEARED_AT_SIGN_OUT = [
  "jobBored:workflowAction:v1:",  // queued workflow actions (role snapshot)
  "jobBored:inbox:skip:v1:",      // today's skips (the role's link)
  "jobBored:writeIncident:v1",    // a save that landed on another row (both roles' names and values)
  "jb-v2-flowing-recents",        // recently opened roles (title and company)
];

describe("autopilot-w1-train-B5 · WAVE7 item 3: signed out with everything loaded, every refresh path finds no role text", () => {
  it("document, localStorage and sessionStorage hold no role text after sign-out, every refresh path, late answers and a sign-in as another account", async () => {
    const h = signOutWall();
    // A cold application: applied 40 days ago with no reply, so the inbox offers to let it go.
    await h.google.edit((rows) => {
      rows[4][13] = localDay(Date.now() - 40 * DAY);
      rows[4][15] = "";
    });
    h.net.items = [readyItem(h)];
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "Prepared Growth Analyst (secret run line)." };
    h.net.runEvents = [{ at: "2026-12-11T08:00:00.000Z", message: "Chose Growth Analyst at Northwind Studio (secret run line)." }];
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager", "Harbor Array")];
    await h.signIn("tok-a");
    await h.tickPoll();
    await h.inbox().refresh();
    await h.settle();

    /* ---- everything loaded ---- */
    assert.ok(h.inbox().getState().items.some((it) => it.id.startsWith("application:")), "a prepared card");
    const letGo = h.inbox().getState().items.find((it) => it.id.startsWith("let-go:"));
    assert.ok(letGo, "a let-go item");
    assert.equal((await h.inbox().act(letGo.id, "skip")).ok, true, "skipped for today");
    h.slot.fire("click", { disabled: false, closest: () => ({ disabled: false, hasAttribute: (n) => n === "data-inbox-log-toggle", getAttribute: () => "" }) });
    await h.settle();
    assert.match(h.slot.innerHTML, /secret run line/, "the run log is open");
    h.window.JobBoredFlowing.recents.record({ jobKey: String(indexOf(h, GROWTH)), role: "Growth Analyst", company: "Northwind Studio" });
    // A wrong-row save, kept as the owner's evidence while signed in.
    const wrong = gate();
    h.net.holdSheetWrites = wrong.promise;
    const misplaced = stageMove(h, CEDAR, "New", "Researching");
    await h.settle();
    await h.google.edit((rows) => { [rows[2], rows[3]] = [rows[3], rows[2]]; });
    wrong.open();
    h.net.holdSheetWrites = null;
    assert.equal((await misplaced).code, "wrong_row");
    // A stage move the helper has not taken yet.
    h.net.refuse["POST /actions"] = 503;
    await h.signIn("tok-a"); // the Sheet reloads after the owner's sort
    assert.equal((await stageMove(h, GROWTH, "New", "Researching")).ok, true);
    await h.tickPoll();
    delete h.net.refuse["POST /actions"];
    const before = h.stored().map(([k]) => k);
    for (const prefix of CLEARED_AT_SIGN_OUT) {
      assert.ok(before.some((k) => k.startsWith(prefix)), prefix + " holds something before sign-out");
    }
    assert.ok(storedRoleText(h).length >= CLEARED_AT_SIGN_OUT.length, "and it names roles");

    /* ---- answers on their way at sign-out ---- */
    const late = { inbox: gate(), roles: gate(), action: gate(), sheet: gate() };
    h.net.hold["GET /inbox"] = late.inbox.promise;
    h.net.hold["GET /roles"] = late.roles.promise;
    h.net.hold["POST /actions"] = late.action.promise;
    h.net.holdSheetWrites = late.sheet.promise;
    void h.inbox().refresh();
    void h.tickPoll();
    const lateMove = stageMove(h, MARKET, "Researching", "Interviewing");
    await h.settle();

    /* ---- sign-out ---- */
    const mark = h.events.length;
    const shownMark = h.shown.length;
    h.signOut();
    await h.settle();
    const reads = { roles: h.net.roleReads, inbox: h.net.inboxGets, runs: h.net.runReads, sheets: h.net.sheetReads };
    const posted = h.net.posted.length;

    /* ---- every refresh path ---- */
    let fired = 0;
    /* jb:data:loaded is fired only where no Sheet read can be claimed by it: signed out. The page sends it
       after a successful Sheet read, which account B never has. */
    const everyPath = async ({ dataLoaded = true } = {}) => {
      fired += 1;
      const names = ["jb:inbox:changed", "jb:workflow:changed", "jb:write:succeeded", "visibilitychange"];
      if (dataLoaded) names.push("jb:data:loaded");
      for (const name of names) {
        await h.fire(name, { sheetId: SHEET_ID });
      }
      await h.tickPoll();
      await h.runTimers();
      await h.fireWindow("online");
      await h.fireWindow("storage", { key: OUTBOX + "x" });
      await h.inbox().refresh();
    };
    await everyPath();
    for (const key of ["GET /inbox", "GET /roles", "POST /actions"]) delete h.net.hold[key];
    h.net.holdSheetWrites = null;
    late.inbox.open();
    late.roles.open();
    late.action.open();
    late.sheet.open();
    await lateMove;
    await h.settle();
    await everyPath();

    const page = [
      h.shown.slice(shownMark).join("\n"),
      JSON.stringify(h.events.slice(mark).map(moveWords)),
      JSON.stringify(h.inbox().getState()),
      h.slot.innerHTML,
    ].join("\n");
    assert.deepEqual(roleTextIn(page), [], "the page shows no role text after sign-out");
    assert.deepEqual(storedRoleText(h), [], "localStorage and sessionStorage hold no role text");
    assert.equal(h.workflowEventsSince(mark).length, fired, "no workflow event while signed out but the test's own");
    assert.equal(h.net.roleReads, reads.roles, "no roles read while signed out (the held one was sent before)");
    assert.equal(h.net.inboxGets, reads.inbox, "no inbox read while signed out");
    assert.equal(h.net.runReads, reads.runs, "no run read while signed out");
    assert.equal(h.net.posted.length, posted, "nothing more posted while signed out");
    assert.equal(h.inbox().getState().lastRun, undefined, "no run summary");
    assert.deepEqual(outboxKeys(h), [], "nothing queued");

    /* ---- a sign-in as another account ---- */
    await h.signIn("tok-b");
    await everyPath({ dataLoaded: false });
    assert.equal(h.jobs().length, 0, "account B cannot read account A's Sheet");
    assert.deepEqual(roleTextIn([h.shown.slice(shownMark).join("\n"), JSON.stringify(h.inbox().getState()), h.slot.innerHTML].join("\n")), [],
      "account B sees none of account A's roles, run or log");
    assert.deepEqual(storedRoleText(h), [], "and storage holds none");
    assert.equal(h.net.posted.length, posted, "and nothing account A queued is posted");
  });

  it("account B, signed in without access to the configured Sheet, reads none of the helper's run, log or cards", async () => {
    const h = signOutWall();
    h.net.items = [readyItem(h)];
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "1 ready (secret run line)." };
    h.net.runEvents = [{ at: "2026-12-11T08:00:00.000Z", message: "Chose Growth Analyst (secret run line)." }];
    await h.signIn("tok-a");
    assert.ok(h.inbox().getState().lastRun, "account A sees its run");
    h.signOut();
    await h.settle();
    // A load announced while signed out (a late Sheet answer of the ended session) opens nothing.
    await h.fire("jb:data:loaded", { sheetId: SHEET_ID });
    const before = { inbox: h.net.inboxGets, runs: h.net.runReads, started: h.net.posted.length };
    await h.signIn("tok-b");
    await h.inbox().refresh();
    const log = await h.inbox().runs.getRunLog();
    const prepare = await h.inbox().runs.prepareNow();
    await h.settle();
    assert.equal(log.ok, false, "no run log before this session has read the Sheet");
    assert.equal(prepare.ok, false, "no prepare either");
    assert.equal(h.net.inboxGets, before.inbox, "no inbox read for account B");
    assert.equal(h.net.runReads, before.runs, "no run read for account B");
    assert.equal(h.inbox().getState().lastRun, undefined);
    assert.deepEqual(roleTextIn(JSON.stringify(h.inbox().getState()) + h.slot.innerHTML + JSON.stringify(log)), []);
  });

  it("the other order: account A signs in again; the inbox reads the helper only after the Sheet loads, as before", async () => {
    const h = signOutWall();
    h.net.items = [readyItem(h)];
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "1 ready for your approval." };
    await h.signIn("tok-a");
    h.signOut();
    await h.settle();
    const before = h.net.inboxGets;
    await h.signIn("tok-a");
    assert.ok(h.net.inboxGets > before, "the Sheet loaded, so the inbox reads the helper");
    assert.ok(h.inbox().getState().items.some((it) => it.id.startsWith("application:")), "and shows the prepared card");
    assert.equal(h.inbox().getState().lastRun?.message, "1 ready for your approval.");
  });
});

/* ------------------------------------------------------------------ */

/* WAVE7 item 2 says nothing queued in an ended session is posted in a later one. A session ends three
   ways, and only the Sign out button (and the other tab's notice) ran the workflow's end: the token
   running out (auth-session.js scheduleTokenExpiryCheck) and a 401 from the Sheets API on a write
   (sheets-writeback.js) or a read (sheets-read-load.js) end it through clearSessionAuthState alone. The
   adversary's case: a move queued while the helper was down, the token ran out, account B signed in,
   and account A's move (its title in the snapshot) was posted in B's session. */
describe("autopilot-w1-train-B5 residual B · a session that ends without the Sign out button ends the workflow too", () => {
  it("adversary: the token runs out with a move queued; account B signs in; the move is never posted", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.net.helper = "down";
    await stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    assert.equal(h.outbox().length, 1, "the helper is down, so the move waits in the outbox");

    await h.expireSession();
    assert.equal(h.auth.getAccessToken(), null, "the session ran out");
    assert.ok(h.shown.some((line) => /Session expired/.test(line)), "the owner is told the session ended");
    assert.deepEqual(outboxKeys(h), [], "the ended session's queued move is dropped");
    assert.deepEqual(storedRoleText(h), [], "no stored value names a role");
    assert.equal(dropLine(h).length, 1, "one plain line says an unsaved action was dropped");
    assert.equal(h.writer().getWorkflowSheetId(), "", "no workflow Sheet once the session ended");

    h.net.helper = "up";
    await h.signIn("tok-b");
    await h.tickPoll();
    assert.deepEqual(h.net.posted, [], "account A's move is not posted in account B's session");
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.deepEqual(h.net.posted, [], "nor when account A signs in again");
  });

  it("a Sheet write refused with 401 ends the session: the queue goes, and nothing is posted next session", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    h.net.helper = "down";
    await stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    assert.equal(h.outbox().length, 1);

    // Google stops taking the token (revoked elsewhere, password changed); the next save gets a 401.
    h.net.expired.add("tok-a");
    const saving = h.writer().updateJobNotes(indexOf(h, CEDAR), "Call back Tuesday");
    await h.settle();
    await h.runTimers(30_000); // the silent refresh's 25-second wait runs out
    assert.equal(await saving, false, "the save did not reach the Sheet");
    await h.settle();
    assert.ok(h.shown.some((line) => /session ended/.test(line)), "the owner is told the session ended");
    assert.equal(h.auth.getAccessToken(), null, "the 401 ended the session");
    assert.deepEqual(outboxKeys(h), [], "every queued action of the ended session is dropped");
    assert.deepEqual(storedRoleText(h), [], "no stored value names a role");
    assert.ok(dropLine(h).length >= 1, "the owner is told an unsaved action was dropped");

    h.net.helper = "up";
    await h.signIn("tok-b");
    await h.tickPoll();
    assert.deepEqual(h.net.posted, [], "nothing of account A's is posted in account B's session");
  });

  it("after the token runs out, account B reads none of the helper's cards, run or log", async () => {
    const h = signOutWall();
    h.net.items = [readyItem(h)];
    h.net.lastRun = { id: "manual-1", state: "finished", found: 1, researched: 1, drafted: 1, message: "1 ready (secret run line)." };
    h.net.runEvents = [{ at: "2026-12-11T08:00:00.000Z", message: "Chose Growth Analyst (secret run line)." }];
    await h.signIn("tok-a");
    assert.ok(h.inbox().getState().lastRun, "account A sees its run");
    await h.expireSession();
    assert.equal(h.auth.getAccessToken(), null);
    const before = { inbox: h.net.inboxGets, runs: h.net.runReads };
    await h.signIn("tok-b");
    await h.inbox().refresh();
    const log = await h.inbox().runs.getRunLog();
    await h.settle();
    assert.equal(log.ok, false, "no run log before account B's session has read the Sheet");
    assert.equal(h.net.inboxGets, before.inbox, "no inbox read for account B");
    assert.equal(h.net.runReads, before.runs, "no run read for account B");
    assert.deepEqual(roleTextIn(JSON.stringify(h.inbox().getState()) + h.slot.innerHTML + JSON.stringify(log)), []);
  });

  it("a wrong-row incident kept while signed in is removed when the token runs out", async () => {
    const h = signOutWall();
    await h.signIn("tok-a");
    const held = gate();
    h.net.holdSheetWrites = held.promise;
    const moving = stageMove(h, GROWTH, "New", "Researching");
    await h.settle();
    await h.google.edit((rows) => { [rows[1], rows[2]] = [rows[2], rows[1]]; });
    held.open();
    h.net.holdSheetWrites = null;
    assert.equal((await moving).code, "wrong_row");
    await h.settle();
    assert.notEqual(h.localStorage.getItem("jobBored:writeIncident:v1"), null, "signed in, the incident is the owner's evidence");
    await h.expireSession();
    assert.equal(h.localStorage.getItem("jobBored:writeIncident:v1"), null, "the session ended, so it goes as at sign-out");
    assert.deepEqual(storedRoleText(h), []);
  });

  it("the same account signing in again after the token ran out keeps its rows' roles fresh, and the poll runs", async () => {
    const h = signOutWall();
    h.net.roles = [roleFor(h, MARKET, "Market Operations Manager", "Harbor Array")];
    await h.signIn("tok-a");
    await h.tickPoll();
    await h.expireSession();
    const reads = h.net.roleReads;
    await h.tickPoll();
    assert.equal(h.net.roleReads, reads, "no workflow read while the session is over");
    await h.signIn("tok-a");
    await h.tickPoll();
    assert.ok(h.net.roleReads > reads, "signed in again, the poll reads again");
    const market = h.jobs().find((job) => job.link === MARKET);
    assert.equal(h.workflow().getRole(market)?.title, "Market Operations Manager");
  });
});
