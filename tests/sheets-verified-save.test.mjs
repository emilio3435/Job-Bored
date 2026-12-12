/**
 * W1-S0 · Verified Sheet saves.
 *
 * Google Sheets cannot write "only if this row still holds this role", so a
 * save (1) finds the row again by identity and refuses a missing or
 * duplicated role, (2) refuses when a value the owner saw has changed,
 * (3) writes its row range and reads it back in the same request, and
 * (4) proves from that reply which role it changed. A save that landed on
 * another role is never undone by itself (W1-6): an incident names the row,
 * the cells and the last values the page saw, and "Put back" is the
 * owner's tap. Stage moves get the same proof, and their lost-reply
 * recovery is bound to the row (F14).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";
import {
  COL,
  HEADERS,
  createFakeSheets,
  loadWriteback,
  pipelineRow,
  rowByLink,
} from "./holes-sheets-fake.mjs";

const A = "https://boards.greenhouse.io/acme/jobs/101";
const B = "https://jobs.lever.co/globex/b-202";
const C = "https://jobs.ashbyhq.com/initech/c-303";

function seed(extra = []) {
  return createFakeSheets({
    Pipeline: [
      HEADERS.slice(),
      pipelineRow({ title: "Alpha Engineer", company: "Acme", link: A, status: "Applied", followUpDate: "2026-12-01" }),
      pipelineRow({ title: "Beta Engineer", company: "Globex", link: B, status: "Applied", followUpDate: "2026-12-03" }),
      pipelineRow({ title: "Gamma Engineer", company: "Initech", link: C, status: "New" }),
      ...extra,
    ],
  });
}

function setup(extra) {
  const fake = seed(extra);
  const env = loadWriteback(fake);
  env.load();
  return { fake, env, ref: (link) => env.sw.jobRefAt(env.indexOf(link)) };
}

const snapshot = (fake) => fake.rows("Pipeline").map((r) => r.join("|"));
const writes = (fake) => fake.writes();
/** Swap two data rows of the fake (1-based Sheet rows). */
function swapRows(fake, a, b) {
  const rows = fake.rows("Pipeline");
  [rows[a - 1], rows[b - 1]] = [rows[b - 1], rows[a - 1]];
}

describe("W1-S0 · commitRow proves which role it changed", () => {
  it("the right row: one request writes the row and returns it, and the page copy follows", async (t) => {
    const { fake, env, ref } = setup();
    const result = await env.sw.commitRow(ref(B), { set: { R: "2026-12-11", P: "2026-12-18" } });
    assert.equal(result.ok, true);
    assert.equal(result.row, 3);
    const row = rowByLink(fake, B);
    assert.equal(row[COL.lastHeardFrom], "2026-12-11");
    assert.equal(row[COL.followUpDate], "2026-12-18");
    const [write] = writes(fake);
    assert.equal(writes(fake).length, 1, "one write request");
    assert.match(write.url, /\/values:batchUpdate$/);
    assert.equal(write.body.includeValuesInResponse, true);
    assert.equal(write.body.responseValueRenderOption, "FORMATTED_VALUE");
    assert.deepEqual(write.body.data.map((d) => d.range), ["Pipeline!A3:Z3"]);
    const sent = write.body.data[0].values[0];
    assert.equal(sent.filter((v) => v !== null).length, 2, "every untouched cell is null (skipped)");
    // The request a reviewer can read: it writes two cells and the reply
    // carries the whole row it landed on.
    t.diagnostic("verified save request: " + JSON.stringify({ url: write.url, body: write.body }));
    t.diagnostic("its reply row: " + JSON.stringify(result.cells));
    assert.equal(result.cells[COL.title], "Beta Engineer");
    const job = env.state.data[env.indexOf(B)];
    assert.equal(job.lastHeardFrom, "2026-12-11");
    assert.equal(job.followUpDate, "2026-12-18");
    assert.equal(env.sw.listWriteIncidents().length, 0);
  });

  it("a row moved before the check is found again by identity", async () => {
    const { fake, env, ref } = setup();
    const r = ref(A);
    fake.sortPipeline((row) => (row[COL.link] === A ? "z" : row[COL.title]));
    const result = await env.sw.commitRow(r, { set: { P: "2026-12-20", R: "2026-12-11" } });
    assert.equal(result.ok, true);
    assert.equal(result.row, 4);
    assert.equal(rowByLink(fake, A)[COL.followUpDate], "2026-12-20");
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-03");
  });

  it("a deleted row is refused and nothing is written", async () => {
    const { fake, env, ref } = setup();
    const r = ref(B);
    fake.deletePipelineRow((row) => row[COL.link] === B);
    const before = snapshot(fake);
    const result = await env.sw.commitRow(r, { set: { R: "2026-12-11" } });
    assert.equal(result.ok, false);
    assert.equal(result.code, "missing");
    assert.equal(writes(fake).length, 0);
    assert.deepEqual(snapshot(fake), before);
  });

  it("F1: two rows sharing a posting URL are refused before writing, even on the loaded row", async () => {
    const { fake, env, ref } = setup();
    const r = ref(A);
    // Another role with the same posting URL appears below; Alpha is still
    // on its loaded row, which used to skip the duplicate scan.
    fake.rows("Pipeline").push(pipelineRow({ title: "Alpha Engineer II", company: "Acme", link: A }));
    const result = await env.sw.commitRow(r, { set: { R: "2026-12-11" } });
    assert.equal(result.code, "ambiguous");
    assert.equal(writes(fake).length, 0);
  });

  it("F1: a different role now sitting at the loaded row with the same URL is not this role", async () => {
    const { fake, env, ref } = setup();
    const r = ref(A);
    const rows = fake.rows("Pipeline");
    rows[1] = pipelineRow({ title: "Sales Lead", company: "Other Co", link: A, status: "New" });
    const result = await env.sw.commitRow(r, { set: { R: "2026-12-11" } });
    assert.equal(result.code, "missing");
    assert.equal(writes(fake).length, 0);
    const check = await env.sw.checkRow(r, {});
    assert.equal(check.ok, false, "the read-only check refuses it too");
  });

  it("a value the card showed that changed in the Sheet refuses the save, nothing written", async () => {
    const { fake, env, ref } = setup();
    fake.rows("Pipeline")[2][COL.followUpDate] = "2026-12-24"; // someone pushed Beta's follow-up
    const result = await env.sw.commitRow(ref(B), {
      set: { R: "2026-12-11", P: "2026-12-18" },
      expect: { P: "2026-12-03" },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "changed");
    assert.match(result.message, /changed in your Sheet, so nothing was saved/);
    assert.equal(writes(fake).length, 0);
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-24");
  });

  it("checkRow reads and compares without writing", async () => {
    const { fake, env, ref } = setup();
    assert.equal((await env.sw.checkRow(ref(A), { M: "Applied", P: "2026-12-01" })).ok, true);
    const stale = await env.sw.checkRow(ref(A), { P: "2026-11-30" });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, "changed");
    assert.equal(writes(fake).length, 0);
  });
});

describe("W1-S0 · a save that lands on another role is reported, never undone by itself", () => {
  function shiftUnderTheSave(fake) {
    // Between the check and the write, Alpha and Beta trade rows.
    fake.beforeNextWrite(() => swapRows(fake, 2, 3));
  }

  it("the other role's copy is current: not restored, an incident offers Put back, and Put back restores it", async () => {
    const { fake, env, ref } = setup();
    shiftUnderTheSave(fake);
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11", P: "2026-12-18" } });
    assert.equal(result.ok, false);
    assert.equal(result.code, "wrong_row");
    // Not undone automatically: Beta holds the values meant for Alpha.
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "2026-12-11");
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-18");
    assert.equal(writes(fake).length, 1, "exactly one write: no automatic undo, no retry");
    const [incident] = env.sw.listWriteIncidents();
    assert.ok(incident, "a lasting incident is kept");
    assert.equal(incident.intended.company, "Acme");
    assert.equal(incident.intended.title, "Alpha Engineer");
    assert.equal(incident.landed.row, 2);
    assert.equal(incident.landed.company, "Globex");
    assert.equal(incident.landed.title, "Beta Engineer");
    assert.deepEqual(
      incident.cells.map((c) => [c.column, c.wrote, c.lastSeen]),
      [["R", "2026-12-11", ""], ["P", "2026-12-18", "2026-12-03"]],
    );
    assert.equal(incident.canPutBack, true);
    const toast = env.toasts.find((x) => /landed on row 2 \(Globex, Beta Engineer\)/.test(x.message));
    assert.ok(toast, "the owner is told which row and which role");
    assert.equal(toast.action.label, "Put back");
    assert.ok(env.events.some((e) => e.type === "jb:write:incident"));

    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true);
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "");
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-03");
    assert.equal(env.sw.listWriteIncidents().length, 0, "the incident is settled");
  });

  it("the other role changed since the page loaded: not restored, the incident names company, title, columns and values; Put back uses the row's own earlier values", async () => {
    const { fake, env, ref } = setup();
    // Beta's Notes changed in the Sheet after the page loaded, so the
    // page's copy of Beta is stale.
    fake.rows("Pipeline")[2][COL.notes] = "Recruiter called";
    shiftUnderTheSave(fake);
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    assert.equal(result.code, "wrong_row");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "2026-12-11", "not restored");
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.landed.company, "Globex");
    assert.equal(incident.landed.title, "Beta Engineer");
    assert.equal(incident.intended.company, "Acme");
    assert.deepEqual(incident.cells.map((c) => [c.column, c.wrote]), [["R", "2026-12-11"]]);
    /* W1 B3: Put back never writes the page's stale copy; it writes the row's own values from the save's
       check, read just before the write, so it can be offered here. */
    assert.equal(incident.canPutBack, true);
    assert.deepEqual(incident.before, { R: "" });
    const toast = env.toasts.find((x) => /landed on row 2/.test(x.message));
    assert.match(toast.message, /Last contact set to “2026-12-11”/);
    assert.match(toast.message, /Put back restores what that row held before the save/);
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true);
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "");
    assert.equal(rowByLink(fake, B)[COL.notes], "Recruiter called", "the newer note is untouched");
  });

  it("autopilot-w1-train-B3: Put back restores the row's values from before the save, not the page's older copy", async () => {
    const { fake, env, ref } = setup();
    // Beta's follow-up moved to 2026-12-21 in the Sheet after the page loaded (the page still shows 2026-12-03).
    fake.rows("Pipeline")[2][COL.followUpDate] = "2026-12-21";
    shiftUnderTheSave(fake);
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11", P: "2026-12-18" } });
    assert.equal(result.code, "wrong_row");
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.canPutBack, true, "the row's values before the save are known exactly");
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true);
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-21", "the newer Sheet value comes back, not 2026-12-03");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "");
  });

  it("autopilot-w1-train-B3: Put back leaves a cell someone changed after the bad save, and names both values", async () => {
    const { fake, env, ref } = setup();
    shiftUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { R: "2026-12-11", P: "2026-12-18" } });
    const [incident] = env.sw.listWriteIncidents();
    fake.rows("Pipeline")[1][COL.followUpDate] = "2026-12-24"; // Beta, now on row 2: its follow-up edited again
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true);
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "", "the cell still holding the bad value is restored");
    assert.equal(rowByLink(fake, B)[COL.followUpDate], "2026-12-24", "the newer value is kept");
    assert.match(back.message, /Follow-up Date/);
    assert.match(back.message, /2026-12-24/);
    assert.match(back.message, /2026-12-18/);
  });

  it("autopilot-w1-train-B5: open incidents are not readable signed out, nor from another Sheet", async () => {
    const { fake, env, ref } = setup();
    shiftUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    assert.equal(env.sw.listWriteIncidents().length, 1);
    env.state.token = ""; // signed out
    assert.equal(env.sw.listWriteIncidents().length, 0, "no titles or companies without a session");
    env.state.token = "test-token";
    env.host.getActiveSheetId = () => "sheet-other";
    assert.equal(env.sw.listWriteIncidents().length, 0, "another Sheet's incident is not shown");
  });

  it("Put back refuses when the landed row changed again since the incident", async () => {
    const { fake, env, ref } = setup();
    shiftUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    const [incident] = env.sw.listWriteIncidents();
    fake.rows("Pipeline")[1][COL.lastHeardFrom] = "2026-12-12"; // Beta, now on row 2, edited again
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, false);
    assert.equal(back.code, "changed");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "2026-12-12");
  });

  it("a guarded value write (updateJobStatus) gets the same proof and the same incident", async () => {
    const { fake, env } = setup();
    fake.beforeNextWrite(() => swapRows(fake, 3, 4)); // Gamma and Beta trade rows
    const ok = await env.sw.updateJobStatus(env.indexOf(C), "Interviewing");
    assert.equal(ok, false);
    const [write] = writes(fake);
    assert.equal(write.body.includeValuesInResponse, true);
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.intended.company, "Initech");
    assert.equal(incident.landed.company, "Globex");
    assert.ok(incident.cells.some((c) => c.column === "M" && c.wrote === "Interviewing"));
    assert.equal(env.state.data[env.indexOf(C)].status, "New", "the page does not claim the move");
  });

  it("a one-cell save reads its row back right after writing", async () => {
    const { fake, env, ref } = setup();
    fake.beforeNextWrite(() => swapRows(fake, 2, 4));
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    assert.equal(result.code, "wrong_row");
    const [write] = writes(fake);
    assert.equal(write.method, "PUT");
    assert.match(decodeURIComponent(write.url), /Pipeline!R2\?/);
    assert.match(write.url, /includeValuesInResponse=true/);
    assert.equal(env.sw.listWriteIncidents()[0].landed.company, "Initech");
  });

  it("a one-cell save is not fooled by rows that moved and moved back around the write", async () => {
    const { fake, env, ref } = setup();
    // Beta takes Alpha's row just before the write and gives it back just
    // after, so the read-back shows Alpha on row 2 again, unchanged.
    fake.beforeNextWrite(() => swapRows(fake, 2, 3));
    fake.afterNextWrite(() => swapRows(fake, 2, 3));
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    assert.equal(result.ok, false, "the save is not reported as saved");
    assert.equal(result.code, "wrong_row");
    assert.equal(rowByLink(fake, A)[COL.lastHeardFrom] || "", "", "Alpha was not changed");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "2026-12-11", "not undone by itself");
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.intended.company, "Acme");
    assert.equal(incident.landed.company, "Globex");
    assert.equal(incident.landed.row, 3, "names the row Beta is on now");
    assert.deepEqual(incident.cells.map((c) => [c.column, c.wrote]), [["R", "2026-12-11"]]);
  });

  it("a one-cell save whose value reached its own row passes even when another role already held that value", async () => {
    const { fake, env, ref } = setup();
    fake.rows("Pipeline")[2][COL.lastHeardFrom] = "2026-12-11"; // Beta already shows it
    const result = await env.sw.commitRow(ref(A), { set: { R: "2026-12-11" } });
    assert.equal(result.ok, true);
    assert.equal(rowByLink(fake, A)[COL.lastHeardFrom], "2026-12-11");
    assert.equal(env.sw.listWriteIncidents().length, 0);
  });
});

/* ---------------- stage moves (workflow fixture Sheet) ---------------- */

const workflowScripts = [
  "owner-records.js", "stage-registry.js", "pipeline-transitions.js", "role-workflow.js",
  "role-workflow-fixture.js", "sheets-writeback.js", "pipeline-transition-adapter.js",
].map((name) => [name, readFileSync(new URL("../" + name, import.meta.url), "utf8")]);

function memory() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: (i) => Array.from(items.keys())[i] ?? null,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: (k) => items.delete(k),
  };
}

function workflowHarness() {
  const storage = memory();
  const store = { actions: new Map() };
  const toasts = [];
  const net = { shift: false, loseReply: false };
  let jobs = [];
  class CustomEvent {
    constructor(type, options) { this.type = type; this.detail = options && options.detail; }
  }
  const document = { dispatchEvent() { return true; } };
  const host = {
    getAccessToken: () => "", getPipelineData: () => jobs, showSheetAccessGate() {}, renderPipeline() {},
    showToast: (message, type, persistent, action) => { toasts.push({ message, type, action }); },
  };
  const window = {
    document, CustomEvent, localStorage: storage, crypto: { randomUUID }, location: { hostname: "127.0.0.1" },
    COMMAND_CENTER_CONFIG: { roleWorkflowEnabled: true, roleWorkflowFixture: true },
    JobBoredApp: { core: { host } }, JobBored: { getPipelineJobs: () => jobs },
    fetch: async (value, options) => {
      const url = new URL(value);
      if (url.pathname.endsWith("/actions")) {
        const action = JSON.parse(options.body);
        store.actions.set(action.actionId, action);
        return { ok: true, status: 200, json: async () => ({ role: { roleId: action.roleId, jobs: {} } }) };
      }
      return { ok: true, status: 200, json: async () => ({ roles: [] }) };
    },
  };
  const context = vm.createContext({ window, document, CustomEvent, URL, URLSearchParams, console });
  for (const [name, source] of workflowScripts) vm.runInContext(source, context, { filename: name });
  const fixture = window.JBRoleWorkflowFixture;
  const writer = window.JobBoredApp.sheetsWrite;
  const sheetKey = "jobBored:fixtureSheet:" + fixture.sheetId;
  const send = fixture.fetch;
  fixture.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    const isMove = body?.requests?.some((request) => request.updateCells);
    if (isMove && net.shift) {
      // Between the check and the write, rows 2 and 3 trade places.
      const state = JSON.parse(storage.getItem(sheetKey));
      const p = state.tabs.Pipeline;
      [p[1], p[2]] = [p[2], p[1]];
      storage.setItem(sheetKey, JSON.stringify(state));
      net.shift = false;
    }
    const result = await send(url, options);
    if (isMove && net.loseReply) throw new Error("Lost response after commit");
    return result;
  };
  async function load() {
    fixture.rows("Pipeline"); // materialize the synthetic Sheet
    if (!storage.getItem(sheetKey)) {
      await send("https://sheets.googleapis.com/v4/spreadsheets/" + fixture.sheetId + "/values/Pipeline!O2", {
        method: "PUT", body: JSON.stringify({ values: [[""]] }),
      });
    }
    jobs = fixture.rows("Pipeline").slice(1).map((row, index) => ({
      _rawIndex: index, title: row[1], company: row[2], link: row[4], status: row[12], dismissedAt: row[22],
    }));
    await writer.hydrateWorkflowRoleIds(jobs, fixture.sheetId);
    return jobs;
  }
  const sheet = () => JSON.parse(storage.getItem(sheetKey));
  const outbox = () => Array.from({ length: storage.length }, (_, i) => storage.key(i))
    .filter((key) => key.startsWith("jobBored:workflowAction:v1:"))
    .map((key) => JSON.parse(storage.getItem(key)));
  return { window, writer, runtime: window.JBRoleWorkflow, fixture, store, toasts, net, load, sheet, outbox };
}

/* Sol round 2 on W1 B3: Put back trimmed the earlier values ("  Contact prefers email.\n" came back as
   "Contact prefers email.") and reported success without comparing. These run the real writer against the
   fake Sheets network only. */
describe("autopilot-w1-train-B3 · Put back restores the exact earlier values or says it could not", () => {
  const NOTE = "  Contact prefers email.\n";
  function setupWithNote(wrapFetch) {
    const fake = seed();
    fake.rows("Pipeline")[2][COL.notes] = NOTE; // Beta, row 3
    const net = wrapFetch ? { ...fake, fetch: wrapFetch(fake) } : fake;
    const env = loadWriteback(net);
    env.load();
    return { fake, env, ref: (link) => env.sw.jobRefAt(env.indexOf(link)) };
  }
  const swapUnderTheSave = (fake) => fake.beforeNextWrite(() => swapRows(fake, 2, 3));

  it("Sol's case: a wrong-row Notes save is put back with its spaces and line break intact", async () => {
    const { fake, env, ref } = setupWithNote();
    swapUnderTheSave(fake);
    const result = await env.sw.commitRow(ref(A), { set: { O: "Call Friday", R: "2026-12-11" } });
    assert.equal(result.code, "wrong_row");
    assert.equal(rowByLink(fake, B)[COL.notes], "Call Friday", "the bad save landed on Beta");
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.canPutBack, true);
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true, back.message);
    assert.equal(rowByLink(fake, B)[COL.notes], NOTE, "the exact earlier note, untrimmed");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "");
    assert.equal(env.sw.listWriteIncidents().length, 0);
  });

  it("a row inserted above the role before Put back: the message names the row the role is on now", async () => {
    const { fake, env, ref } = setupWithNote();
    swapUnderTheSave(fake);
    const result = await env.sw.commitRow(ref(A), { set: { O: "Call Friday" } });
    assert.equal(result.code, "wrong_row");
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.landed.row, 2);
    fake.rows("Pipeline").splice(1, 0, pipelineRow({ title: "Delta Engineer", company: "Umbrella", link: "https://jobs.example.invalid/d-404", status: "New" }));
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true, back.message);
    assert.equal(rowByLink(fake, B)[COL.notes], NOTE);
    assert.match(back.message, /^Put back row 3 \(Globex, Beta Engineer\)/, back.message);
  });

  it("the Sheet keeps a different value than the one put back: no success, the incident stays with the Sheet link", async () => {
    let normalise = false;
    // Google re-reads typed text (USER_ENTERED) and can drop the edge spaces: the put-back write is trimmed here.
    const { fake, env, ref } = setupWithNote((inner) => async (url, init) => {
      if (normalise && init && init.method === "POST" && /values:batchUpdate/.test(String(url))) {
        const body = JSON.parse(init.body);
        for (const d of body.data) d.values = d.values.map((row) => row.map((v) => (typeof v === "string" ? v.trim() : v)));
        return inner.fetch(url, { ...init, body: JSON.stringify(body) });
      }
      return inner.fetch(url, init);
    });
    swapUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { O: "Call Friday" } });
    const [incident] = env.sw.listWriteIncidents();
    normalise = true;
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, false, "the Sheet does not hold the exact earlier value, so Put back did not work");
    assert.equal(back.code, "put_back_unverified");
    assert.match(back.message, /Notes/);
    assert.match(back.message, /Open the Sheet/);
    const [still] = env.sw.listWriteIncidents();
    assert.ok(still, "the incident is still shown");
    assert.equal(still.id, incident.id);
    assert.equal(still.canPutBack, false, "no second Put back over a value it cannot reproduce: the Sheet link instead");
    assert.ok(!env.toasts.some((x) => /^Put back row/.test(x.message)), "no success toast");
  });

  it("an incident kept before exact values were held (trimmed copy) offers the Sheet, not Put back", async () => {
    const { fake, env, ref } = setupWithNote();
    swapUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { O: "Call Friday" } });
    const key = "jobBored:writeIncident:v1";
    const kept = JSON.parse(env.context.localStorage.getItem(key));
    const stored = kept.incidents;
    // What the round-1 build stored: trimmed earlier values and no exactness mark.
    stored[0].before = { O: "Contact prefers email." };
    delete stored[0].beforeExact;
    for (const c of stored[0].cells) delete c.shown;
    env.context.localStorage.setItem(key, JSON.stringify(kept));
    const [incident] = env.sw.listWriteIncidents();
    assert.equal(incident.canPutBack, false);
    const writesBefore = writes(fake).length;
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, false);
    assert.equal(back.code, "unknown_values");
    assert.equal(writes(fake).length, writesBefore, "nothing written");
    assert.equal(rowByLink(fake, B)[COL.notes], "Call Friday");
  });

  it("two Put back taps in flight write once", async () => {
    const { fake, env, ref } = setupWithNote();
    swapUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { O: "Call Friday" } });
    const [incident] = env.sw.listWriteIncidents();
    const writesBefore = writes(fake).length;
    const [first, second] = await Promise.all([
      env.sw.putBackWriteIncident(incident.id),
      env.sw.putBackWriteIncident(incident.id),
    ]);
    assert.deepEqual([first.ok, second.ok].sort(), [false, true]);
    assert.equal(writes(fake).length, writesBefore + 1, "one write");
    assert.equal(rowByLink(fake, B)[COL.notes], NOTE);
  });

  it("a whitespace-only edit after the bad save counts as a newer value and is kept", async () => {
    const { fake, env, ref } = setupWithNote();
    swapUnderTheSave(fake);
    await env.sw.commitRow(ref(A), { set: { O: "Call Friday", R: "2026-12-11" } });
    const [incident] = env.sw.listWriteIncidents();
    fake.rows("Pipeline")[1][COL.notes] = "Call Friday "; // Beta, now row 2: someone added a space
    const back = await env.sw.putBackWriteIncident(incident.id);
    assert.equal(back.ok, true, back.message);
    assert.equal(rowByLink(fake, B)[COL.notes], "Call Friday ", "the owner's newer text stays");
    assert.equal(rowByLink(fake, B)[COL.lastHeardFrom], "");
    assert.match(back.message, /Kept the newer Notes/);
  });
});

describe("W1-S0 · a stage move proves its row too", () => {
  it("a move that lands on another role: outbox entry rejected, markers removed, incident kept", async () => {
    const h = workflowHarness();
    await h.load();
    h.net.shift = true;
    const result = await h.writer.applyWorkflowTransition(
      { fromStage: "new", toStage: "researching" }, h.writer.jobRefAt(0),
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, "wrong_row");
    const pipeline = h.sheet().tabs.Pipeline;
    // The write hit Cedar Relay (now on row 2); it is reported, not undone.
    assert.equal(pipeline[1][2], "Cedar Relay");
    assert.equal(pipeline[1][12], "Researching");
    assert.equal(pipeline[2][2], "Northwind Studio");
    assert.equal(pipeline[2][12], "New");
    assert.deepEqual(h.outbox(), [], "the outbox entry was rejected");
    const markers = h.sheet().metadata.filter((item) => item.metadataKey === "jobBored.workflow.write.v1");
    assert.deepEqual(markers, [], "the receipt marker was removed");
    await h.runtime.sync();
    assert.equal(h.store.actions.size, 0, "the workflow never hears of the move");
    const [incident] = h.writer.listWriteIncidents();
    assert.equal(incident.intended.company, "Northwind Studio");
    assert.equal(incident.landed.company, "Cedar Relay");
    assert.deepEqual({ ...incident.cells.find((c) => c.column === "M") }, { column: "M", wrote: "Researching", shown: "Researching", lastSeen: "New" });
  });

  it("a move on the right row asks Google for the row in the same request and commits", async () => {
    const h = workflowHarness();
    await h.load();
    let request = null;
    const send = h.fixture.fetch;
    h.fixture.fetch = async (url, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.requests?.some((r) => r.updateCells)) request = body;
      return send(url, options);
    };
    const result = await h.writer.applyWorkflowTransition(
      { fromStage: "new", toStage: "researching" }, h.writer.jobRefAt(0),
    );
    assert.equal(result.ok, true);
    assert.equal(request.includeSpreadsheetInResponse, true);
    assert.deepEqual(request.responseRanges, ["Pipeline!A2:Z2"]);
    assert.equal(request.responseIncludeGridData, true);
    const receipt = request.requests.find((r) => r.createDeveloperMetadata?.developerMetadata.metadataKey === "jobBored.workflow.write.v1");
    assert.ok(receipt.createDeveloperMetadata.developerMetadata.location.dimensionRange, "the receipt is bound to the row");
    await h.runtime.sync();
    assert.equal(h.store.actions.size, 1);
  });

  it("F14: a lost reply is delivered only when the receipt's row holds the role and the change", async () => {
    // Control: the write lands on the right row and its reply is lost.
    const right = workflowHarness();
    await right.load();
    right.net.loseReply = true;
    const first = await right.writer.applyWorkflowTransition(
      { fromStage: "new", toStage: "researching" }, right.writer.jobRefAt(0),
    );
    assert.equal(first.code, "write_uncertain");
    right.net.loseReply = false;
    await right.runtime.sync();
    assert.equal(right.store.actions.size, 1, "a proven receipt is delivered");

    // The same lost reply after the write landed on another role.
    const wrong = workflowHarness();
    await wrong.load();
    wrong.net.shift = true;
    wrong.net.loseReply = true;
    const second = await wrong.writer.applyWorkflowTransition(
      { fromStage: "new", toStage: "researching" }, wrong.writer.jobRefAt(0),
    );
    assert.equal(second.code, "write_uncertain");
    wrong.net.loseReply = false;
    await wrong.runtime.sync();
    assert.equal(wrong.store.actions.size, 0, "a receipt on another role's row is not delivered");
    assert.equal(wrong.outbox().length, 1, "the action stays unresolved for the owner");
    assert.equal(wrong.outbox()[0].status, "verifying");
  });
});

describe("autopilot-w1-train-B2 · a metadata-backed save is checked against the role it was meant for", () => {
  const ROLE_KEY = "jobBored.workflow.role.v1";
  /** Northwind (row 2) and Cedar (row 3) lose their links, so each needs a manual role marker. */
  async function linkless() {
    const h = workflowHarness();
    await h.load();
    const key = "jobBored:fixtureSheet:" + h.fixture.sheetId;
    const state = JSON.parse(h.window.localStorage.getItem(key));
    state.tabs.Pipeline[1][4] = "";
    state.tabs.Pipeline[2][4] = "";
    h.window.localStorage.setItem(key, JSON.stringify(state));
    const jobs = await h.load();
    return { h, jobs, key };
  }
  const roleMarkers = (h) => h.sheet().metadata.filter((item) => item.metadataKey === ROLE_KEY);

  it("rows that move just before the marker is created: the marker is not adopted, and no save reaches the other role", async () => {
    const { h, jobs, key } = await linkless();
    const send = h.fixture.fetch;
    h.fixture.fetch = async (url, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.requests?.some((r) => r.createDeveloperMetadata?.developerMetadata?.metadataKey === ROLE_KEY)) {
        // Northwind and Cedar trade rows in the instant before the marker lands.
        const state = JSON.parse(h.window.localStorage.getItem(key));
        const p = state.tabs.Pipeline;
        [p[1], p[2]] = [p[2], p[1]];
        h.window.localStorage.setItem(key, JSON.stringify(state));
        h.fixture.fetch = send;
      }
      return send(url, options);
    };
    const roleId = await h.writer.ensureWorkflowRoleId(jobs[0]);
    assert.equal(roleId, "", "a marker that landed on Cedar's row is not adopted for Northwind");
    assert.deepEqual(roleMarkers(h), [], "and it is removed");
    assert.equal(jobs[0]._workflowRoleId || "", "");
    const cedarBefore = h.sheet().tabs.Pipeline[1].slice();
    assert.equal(cedarBefore[2], "Cedar Relay");
    const ref = h.writer.jobRefAt(0);
    const check = await h.writer.checkRow(ref, {});
    if (check.ok) assert.equal(check.cells[2], "Northwind Studio", "a passing check is Northwind's row");
    const saved = await h.writer.commitRow(ref, { set: { R: "2026-12-11" } });
    assert.deepEqual(h.sheet().tabs.Pipeline[1], cedarBefore, "Cedar's row is untouched");
    if (saved.ok) assert.equal(h.sheet().tabs.Pipeline[2][17], "2026-12-11", "the save went to Northwind");
  });

  it("a marker that sits on another role's row: checkRow and commitRow refuse, nothing is written", async () => {
    const { h, jobs, key } = await linkless();
    // A marker for Northwind now on row 3 (Cedar's row), as after rows moved under an older marker.
    const state = JSON.parse(h.window.localStorage.getItem(key));
    state.metadata.push({
      metadataKey: ROLE_KEY, metadataValue: "manual:b2-northwind", visibility: "DOCUMENT", metadataId: 999,
      location: { dimensionRange: { sheetId: 100, dimension: "ROWS", startIndex: 2, endIndex: 3 } },
    });
    h.window.localStorage.setItem(key, JSON.stringify(state));
    jobs[0]._workflowRoleId = "manual:b2-northwind";
    const ref = h.writer.jobRefAt(0);
    assert.equal(ref.roleId, "manual:b2-northwind");
    const before = JSON.stringify(h.sheet().tabs.Pipeline);
    const check = await h.writer.checkRow(ref, {});
    assert.equal(check.ok, false, "the row at the marker holds Cedar, not Northwind");
    const saved = await h.writer.commitRow(ref, { set: { R: "2026-12-11" } });
    assert.equal(saved.ok, false);
    assert.equal(JSON.stringify(h.sheet().tabs.Pipeline), before, "nothing was written");
  });
});
