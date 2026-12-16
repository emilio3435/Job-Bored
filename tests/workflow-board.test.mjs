import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const scripts = [
  "owner-records.js", "stage-registry.js", "pipeline-transitions.js", "role-workflow.js",
  "role-workflow-fixture.js", "sheets-writeback.js", "pipeline-transition-adapter.js",
].map((name) => [name, readFileSync(new URL("../" + name, import.meta.url), "utf8")]);

function response(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => value };
}

function makeStorage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: (index) => Array.from(items.keys())[index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

function harness(storage = makeStorage(), store = { actions: new Map(), roles: new Map() }) {
  const browser = { offline: false, writes: 0, reject: false, loseReply: false, blockReceipts: false };
  const events = [];
  let jobs = [];
  class CustomEvent {
    constructor(type, options) { this.type = type; this.detail = options.detail; }
  }
  const document = { dispatchEvent: (event) => events.push(event) };
  const host = { getAccessToken: () => "", getPipelineData: () => jobs, showToast() {}, showSheetAccessGate() {}, renderPipeline() {} };
  const window = {
    document, CustomEvent, localStorage: storage, crypto: { randomUUID }, location: { hostname: "127.0.0.1" },
    COMMAND_CENTER_CONFIG: { roleWorkflowEnabled: true, roleWorkflowFixture: true },
    JobBoredApp: { core: { host } }, JobBored: { getPipelineJobs: () => jobs },
    fetch: async (value, options) => {
      if (browser.offline) throw new Error("API offline");
      const url = new URL(value);
      if (url.pathname.endsWith("/actions")) {
        const action = JSON.parse(options.body);
        if (store.actions.has(action.actionId)) return response({ duplicate: true, role: store.roles.get(action.roleId) });
        store.actions.set(action.actionId, action);
        const role = store.roles.get(action.roleId) || { roleId: action.roleId, jobs: {} };
        if (action.type === "transition" && action.from === "New" && action.to === "Researching" && !action.input.undo) {
          role.jobs.research = { status: "queued", actionId: action.actionId };
        }
        if (action.type === "applying" || action.input?.applying) role.applying = { status: "preparing" };
        if (action.type === "cancelApplying" || action.type === "dismiss") role.applying = { status: "superseded" };
        store.roles.set(action.roleId, role);
        return response({ role });
      }
      assert.match(url.pathname, /\/roles$/);
      return response({ roles: [...store.roles.values()] });
    },
  };
  const context = vm.createContext({ window, document, CustomEvent, URL, URLSearchParams, console });
  for (const [name, source] of scripts) vm.runInContext(source, context, { filename: name });
  const fixture = window.JBRoleWorkflowFixture;
  const writer = window.JobBoredApp.sheetsWrite;
  const runtime = window.JBRoleWorkflow;
  const adapter = window.JobBoredPipelineTransitionAdapter;
  const send = fixture.fetch;
  fixture.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    const hasWrite = body?.requests?.some((request) => request.updateCells);
    if (browser.blockReceipts && url.endsWith("/developerMetadata:search") &&
        body.dataFilters[0].developerMetadataLookup.metadataKey.endsWith(".write.v1")) {
      throw new Error("Sheet offline");
    }
    if (hasWrite) {
      browser.writes += 1;
      if (browser.reject) return response({ error: { message: "Denied fixture write" } }, 403);
    }
    const result = await send(url, options);
    if (hasWrite && browser.loseReply) throw new Error("Lost response after commit");
    return result;
  };
  adapter.host = {
    getRow: (key) => jobs[key] && { sheetRow: jobs[key]._rawIndex + 2, status: jobs[key].status },
    patchApi: { applyCells: writer.applyCells },
    applyLocal: (key, patches) => {
      for (const patch of patches) {
        if (patch.column === "M") jobs[key].status = patch.value;
      }
    },
  };
  async function load() {
    jobs = fixture.rows("Pipeline").slice(1).map((row, index) => ({
      _rawIndex: index, title: row[1], company: row[2], link: row[4], status: row[12], dismissedAt: row[22],
    }));
    await writer.hydrateWorkflowRoleIds(jobs, fixture.sheetId);
    return jobs;
  }
  async function patchCell(range, value) {
    return send("https://sheets.googleapis.com/v4/spreadsheets/" + fixture.sheetId + "/values/" + range, {
      method: "PUT", body: JSON.stringify({ values: [[value]] }),
    });
  }
  const move = (jobKey, fromStage, toStage, fields) => adapter.move({ jobKey, fromStage, toStage, ...fields });
  return { browser, storage, store, fixture, window, writer, runtime, events, load, patchCell, move };
}

test("a configured preview role opens from a fresh board and preserves existing browser edits", async () => {
  const role = {
    title: "Growth Engineer", company: "Preview Company", url: "https://example.invalid/jobs/custom-preview",
    stage: "Researching", location: "Remote", workMode: "remote",
  };
  const first = harness();
  await first.patchCell("Pipeline!O2", "Existing browser note");
  const fresh = harness();
  for (const board of [first, fresh]) {
    board.window.COMMAND_CENTER_CONFIG.roleWorkflowPreviewRoles = [role, role];
    const matches = (await board.load()).filter((job) => job.link === role.url);
    assert.equal(matches.length, 1);
    assert.equal(board.runtime.roleIdFor(matches[0]), "posting:" + role.url);
    assert.equal(matches[0].status, "Researching");
  }
  assert.equal(first.fixture.rows("Pipeline")[1][14], "Existing browser note");
  await first.patchCell("Pipeline!M6", "Applied");
  assert.equal(first.fixture.rows("Pipeline").filter((row) => row[4] === role.url).length, 1);
  assert.equal(first.fixture.rows("Pipeline")[5][12], "Applied");
});

test("a committed Discovery move records one action and leaves loaded Researching rows idle", async () => {
  const h = harness();
  const jobs = await h.load();
  await h.runtime.sync();
  assert.equal(h.store.actions.size, 0);
  assert.equal(h.runtime.getRole(jobs[2]), null);
  await Promise.all([
    h.move(0, "Discovered", "researching"),
    h.move(0, "new", "researching"),
  ]);
  await h.runtime.sync();
  assert.equal(h.browser.writes, 1);
  const [action] = h.store.actions.values();
  assert.equal(h.store.actions.size, 1);
  assert.equal(action.from, "New");
  assert.equal(action.to, "Researching");
  assert.equal(action.sheetId, h.fixture.sheetId);
  assert.equal(action.roleId, "posting:https://example.invalid/jobs/preview-growth-analyst");
  assert.equal(action.input.sourceSnapshotRef, "sheet-transition:" + action.actionId);
  assert.equal(h.runtime.getRole(jobs[0]).jobs.draft, undefined);
});

test("failed, stale, unrelated, and synthetic success events do not start research", async () => {
  const h = harness();
  await h.load();
  h.window.document.dispatchEvent({ type: "jb:write:succeeded", detail: {
    kind: "pipeline:move", jobKey: 0, fromStage: "New", toStage: "Researching",
  } });
  h.browser.reject = true;
  const rejected = await h.move(0, "new", "researching");
  assert.equal(rejected.ok, false);
  h.browser.reject = false;
  await h.patchCell("Pipeline!M2", "Applied");
  assert.equal((await h.move(0, "new", "researching")).code, "stale_stage");
  assert.equal((await h.move(1, "new", "passed")).ok, true);
  await h.runtime.sync();
  assert.equal(h.store.actions.size, 0);
});

test("an API outage replays the committed action after reload and only in its Sheet", async () => {
  const first = harness();
  const jobs = await first.load();
  first.browser.offline = true;
  assert.equal((await first.move(0, "new", "researching")).ok, true);
  await first.runtime.sync();
  assert.equal(first.store.actions.size, 0);
  assert.equal(first.runtime.statusFor(jobs[0]).offline, true);
  assert.equal(first.runtime.statusFor(jobs[0]).queued, true);

  const next = harness(first.storage, first.store);
  await next.load();
  const active = next.writer.getWorkflowSheetId;
  next.writer.getWorkflowSheetId = () => "foreign-fixture";
  await next.runtime.sync();
  assert.equal(next.store.actions.size, 0);
  next.writer.getWorkflowSheetId = active;
  await next.runtime.sync();
  await next.runtime.sync();
  assert.equal(next.store.actions.size, 1);
});

test("an interrupted write waits for the exact Sheet receipt across a reload", async () => {
  const first = harness();
  await first.load();
  first.browser.loseReply = true;
  first.browser.blockReceipts = true;
  assert.equal((await first.move(0, "new", "researching")).code, "write_uncertain");
  await first.runtime.sync();
  assert.equal(first.store.actions.size, 0);
  assert.equal(first.fixture.rows("Pipeline")[1][12], "Researching");
  const next = harness(first.storage, first.store);
  await next.load();
  await next.runtime.sync();
  assert.equal(next.store.actions.size, 1);
});

test("a linkless role keeps a durable ID through renaming and reload", async () => {
  const first = harness();
  await first.patchCell("Pipeline!E2", "");
  const jobs = await first.load();
  assert.equal(first.runtime.roleIdFor(jobs[0]), "");
  assert.equal((await first.move(0, "new", "researching")).ok, true);
  await first.runtime.sync();
  const roleId = first.runtime.roleIdFor(jobs[0]);
  assert.match(roleId, /^manual:/);
  await first.patchCell("Pipeline!B2", "Renamed fixture role");
  const next = harness(first.storage, first.store);
  const refreshed = await next.load();
  assert.equal(next.runtime.roleIdFor(refreshed[0]), roleId);
  await next.runtime.sync();
  assert.equal(next.runtime.getRole(refreshed[0]).roleId, roleId);
});

test("a captured reference follows the same role after the browser list reorders", async () => {
  const h = harness();
  const jobs = await h.load();
  const ref = h.writer.jobRefAt(0);
  [jobs[0], jobs[1]] = [jobs[1], jobs[0]];
  assert.equal((await h.move(0, "new", "researching", { jobRef: ref })).ok, true);
  await h.runtime.sync();
  assert.equal(jobs[0].title, "Revenue Operations Lead");
  assert.equal(jobs[0].status, "New");
  assert.equal(jobs[1].status, "Researching");
  assert.equal(h.fixture.rows("Pipeline")[1][12], "Researching");
});

test("Applying and its cancellation leave the Sheet Researching and preserve dates and notes", async () => {
  const h = harness();
  const jobs = await h.load();
  const before = h.fixture.rows("Pipeline")[3];
  assert.equal((await h.move(2, "researching", "applying")).ok, true);
  await h.runtime.sync();
  assert.equal(h.runtime.projectStage(jobs[2], "researching"), "applying");
  assert.deepEqual(JSON.parse(JSON.stringify(h.fixture.rows("Pipeline")[3])), JSON.parse(JSON.stringify(before)));
  assert.equal((await h.move(2, "applying", "researching")).ok, true);
  await h.runtime.sync();
  assert.equal(h.runtime.projectStage(jobs[2], "researching"), "researching");
  assert.equal(h.browser.writes, 0);
  assert.deepEqual([...h.store.actions.values()].map((action) => action.type), ["applying", "cancelApplying"]);
});

test("a dismissal atomically writes the block and supersedes active preparation", async () => {
  const h = harness();
  const jobs = await h.load();
  await h.move(2, "researching", "applying");
  await h.runtime.sync();
  await h.writer.dismissJob(2);
  await h.runtime.sync();
  assert.equal(h.runtime.projectStage(jobs[2], "researching"), "researching");
  assert.match(h.fixture.rows("Pipeline")[3][22], /^\d{4}-\d\d-\d\dT/);
  assert.equal(h.fixture.rows("Blacklist")[1][0], jobs[2].link);
  assert.deepEqual([...h.store.actions.values()].map((action) => action.type), ["applying", "dismiss"]);
  assert.equal(await h.writer.restoreJob(2), true);
  await h.runtime.sync();
  assert.equal(h.fixture.rows("Pipeline")[3][22], "");
  assert.equal(h.fixture.rows("Blacklist").length, 1);
  const restore = [...h.store.actions.values()].at(-1);
  assert.equal(restore.from, "Dismissed");
  assert.equal(restore.to, "Researching");
  assert.equal(restore.input.undo, true);
});

test("B26 (r2): a later draft that goes through clears an earlier refused draft's message", async () => {
  const h = harness();
  const jobs = await h.load();
  const send = h.window.fetch;
  let refuse = true;
  h.window.fetch = async (url, options) => {
    const action = options?.body && JSON.parse(options.body);
    if (refuse && action?.type === "draft") { refuse = false; return response({ error: "These documents changed since you opened them." }, 409); }
    return send(url, options);
  };
  assert.equal((await h.runtime.request(jobs[2], "draft", { audience: "job", attempt: 1 })).ok, true);
  await h.runtime.sync();
  assert.match(h.runtime.statusFor(jobs[2]).error, /changed since you opened them/);
  assert.equal((await h.runtime.request(jobs[2], "draft", { audience: "job", attempt: 2 })).ok, true);
  await h.runtime.sync();
  assert.equal(h.runtime.statusFor(jobs[2]).error, "", "the superseded failure no longer shows");
});

test("B33 (r3): a success clears only a failure of the same document or retried job", async () => {
  const h = harness();
  const jobs = await h.load();
  const send = h.window.fetch;
  const refuse = new Set(["letter-edit", "audit"]);
  h.window.fetch = async (url, options) => {
    const action = options?.body && JSON.parse(options.body);
    const tag = action?.input?.tag || action?.input?.job;
    if (tag && refuse.has(tag)) { refuse.delete(tag); return response({ error: "Refused " + tag + "." }, 409); }
    return send(url, options);
  };
  await h.runtime.request(jobs[2], "draft", { tag: "letter-edit" }, { slot: "draft:coverLetter" });
  await h.runtime.sync();
  await h.runtime.request(jobs[2], "draft", { tag: "resume-edit" }, { slot: "draft:resume" });
  await h.runtime.sync();
  assert.match(h.runtime.statusFor(jobs[2]).error, /Refused letter-edit/, "a résumé edit leaves the failed letter edit");
  await h.runtime.request(jobs[2], "retry", { job: "audit" });
  await h.runtime.sync();
  await h.runtime.request(jobs[2], "retry", { job: "form" });
  await h.runtime.sync();
  const failures = [...Array(h.storage.length).keys()].map((index) => JSON.parse(h.storage.getItem(h.storage.key(index)) || "null")).filter((entry) => entry && entry.status === "failed");
  assert.deepEqual(failures.map((entry) => entry.action.input.tag || entry.action.input.job).sort(), ["audit", "letter-edit"]);
});

test("B37/B39/B44 (s3 r2): a draft failure saved before slots existed stays until the owner dismisses it", async () => {
  const h = harness();
  const jobs = await h.load();
  const send = h.window.fetch;
  let refuse = true;
  h.window.fetch = async (url, options) => {
    const action = options?.body && JSON.parse(options.body);
    if (refuse && action?.type === "draft") { refuse = false; return response({ error: "Legacy letter edit refused." }, 409); }
    return send(url, options);
  };
  await h.runtime.request(jobs[2], "draft", { tag: "legacy", revision: { resume: { claimIds: ["c-1"] } } });
  await h.runtime.sync();
  // Make the stored failure look like one saved before slots existed.
  for (let index = 0; index < h.storage.length; index++) {
    const key = h.storage.key(index);
    if (!key || !key.startsWith("jobBored:workflowAction:v1:")) continue;
    const entry = JSON.parse(h.storage.getItem(key));
    if (entry.status === "failed") { delete entry.slot; h.storage.setItem(key, JSON.stringify(entry)); }
  }
  assert.match(h.runtime.statusFor(jobs[2]).error, /Legacy letter edit refused/);
  // Nothing later can prove which document it was: no edit or retry clears it.
  await h.runtime.request(jobs[2], "draft", { tag: "resume", revision: { resume: { claimIds: ["c-1"] } } }, { slot: "draft:resume" });
  await h.runtime.request(jobs[2], "draft", { tag: "letter", revision: { letter: { paragraphs: ["New try."] } } }, { slot: "draft:coverLetter" });
  await h.runtime.request(jobs[2], "retry", { job: "draft" });
  await h.runtime.sync();
  assert.match(h.runtime.statusFor(jobs[2]).error, /Legacy letter edit refused/);
  // B44 (s3 r3): creating updated documents doesn't clear it either.
  await h.runtime.request(jobs[2], "draft", { tag: "update" });
  await h.runtime.sync();
  const shown = h.runtime.statusFor(jobs[2]);
  assert.match(shown.error, /Legacy letter edit refused/);
  assert.equal(shown.errorHasEdit, true);
  const queued = shown.queued;
  assert.equal(h.runtime.clearFailures(jobs[2], "someone-else").cleared, 0, "only the shown failure can be dismissed");
  assert.equal(h.runtime.clearFailures(jobs[2], shown.errorId).cleared, 1);
  assert.equal(h.runtime.statusFor(jobs[2]).error, "", "Dismiss clears it");
  assert.equal(h.runtime.statusFor(jobs[2]).queued, queued, "queued work is untouched");
});

test("an Applied row with no dossier can ask for its posting; a built one cannot", async () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const h = harness();
  const jobs = await h.load();
  const row = jobs[3];
  assert.equal(row.status, "Applied");
  const before = JSON.parse(JSON.stringify(h.fixture.rows("Pipeline")[4]));
  const description = "Customer Analytics Lead. You will own retention reporting, partner with product on experiments, and mentor two analysts across the customer team.";
  assert.deepEqual(plain(await h.runtime.request(row, "draft", { audience: "job" })), { ok: false, code: "not_researching" });
  assert.equal((await h.runtime.request(row, "research", { description })).ok, true);
  await h.runtime.sync();
  const sent = [...h.store.actions.values()];
  assert.deepEqual(sent.map((action) => [action.type, action.role.stage, action.input.description]), [["research", "Applied", description]]);
  assert.equal(h.browser.writes, 0, "asking for the posting writes nothing to the Sheet");
  assert.deepEqual(JSON.parse(JSON.stringify(h.fixture.rows("Pipeline")[4])), before);
  h.store.roles.set(sent[0].roleId, { roleId: sent[0].roleId, jobs: {}, dossier: { version: "dossier-built", status: "ready" } });
  await h.runtime.sync();
  assert.deepEqual(plain(await h.runtime.request(row, "research", {})), { ok: false, code: "not_researching" });
  h.store.roles.set(sent[0].roleId, { roleId: sent[0].roleId, jobs: {}, dossier: { status: "blocked" }, packet: { version: "packet-earlier" } });
  await h.runtime.sync();
  assert.deepEqual(plain(await h.runtime.request(row, "research", {})), { ok: false, code: "not_researching" });
  assert.equal(h.store.actions.size, 1);
});

test("dropping a Discovered role on Applying moves its row to Researching, then starts Applying in one action", async () => {
  const h = harness();
  const jobs = await h.load();
  const result = await h.move(0, "new", "applying", { opId: "drop-1" });
  assert.equal(result.ok, true);
  await h.runtime.sync();
  await h.runtime.sync();
  assert.equal(h.fixture.rows("Pipeline")[1][12], "Researching");
  assert.equal(h.browser.writes, 1);
  assert.deepEqual([...h.store.actions.values()].map((action) => [action.type, action.from || "", action.to || ""]), [["transition", "New", "Researching"]]);
  assert.equal([...h.store.actions.values()][0].input.applying, true);
  assert.equal(h.runtime.projectStage(jobs[0], "researching"), "applying");
  const moved = h.events.filter((event) => event.type === "jb:write:succeeded").map((event) => [event.detail.toStage, event.detail.opId]);
  assert.deepEqual(JSON.parse(JSON.stringify(moved)), [["applying", "drop-1"]], "one move, one answer");
  assert.equal((await result.undo()).ok, true);
  await h.runtime.sync();
  assert.equal(h.fixture.rows("Pipeline")[1][12], "New");
  assert.equal([...h.store.actions.values()].at(-1).input.undo, true);
});

test("Undo of Discovered to Applying is refused once the role left Applying", async () => {
  const h = harness();
  await h.load();
  const first = await h.move(0, "new", "applying");
  await h.runtime.sync();
  assert.equal((await h.move(0, "applying", "researching")).ok, true);
  await h.runtime.sync();
  assert.equal((await first.undo()).code, "stale_undo");
  assert.equal(h.fixture.rows("Pipeline")[1][12], "Researching");
});

test("B10: Discovered to Applying survives a lost Sheet reply and a reload", async () => {
  const first = harness();
  await first.load();
  first.browser.loseReply = true;
  first.browser.blockReceipts = true;
  assert.equal((await first.move(0, "new", "applying")).code, "write_uncertain");
  await first.runtime.sync();
  assert.equal(first.store.actions.size, 0);
  const next = harness(first.storage, first.store);
  const jobs = await next.load();
  await next.runtime.sync();
  assert.deepEqual([...next.store.actions.values()].map((action) => [action.type, action.input.applying]), [["transition", true]]);
  await next.runtime.sync();
  assert.equal(next.runtime.projectStage(jobs[0], "researching"), "applying");
});

test("B10: Discovered to Applying survives the board reloading during the write", async () => {
  const h = harness();
  await h.load();
  const send = h.fixture.fetch;
  let reloaded = null;
  h.fixture.fetch = async (url, options) => {
    const result = await send(url, options);
    if (options?.body?.includes("updateCells")) reloaded = await h.load();
    return result;
  };
  assert.equal((await h.move(0, "new", "applying")).ok, true);
  await h.runtime.sync();
  await h.runtime.sync();
  assert.equal(h.runtime.projectStage(reloaded[0], "researching"), "applying");
});

test("B10: a row already in Researching on the Sheet still starts Applying", async () => {
  const h = harness();
  const jobs = await h.load();
  await h.patchCell("Pipeline!M2", "Researching");
  assert.equal((await h.move(0, "new", "applying")).ok, true);
  await h.runtime.sync();
  assert.deepEqual([...h.store.actions.values()].map((action) => action.type), ["applying"]);
  assert.equal(h.runtime.projectStage(jobs[0], "researching"), "applying");
});

test("a refused Sheet write leaves a Discovered role where it was and starts nothing", async () => {
  const h = harness();
  const jobs = await h.load();
  h.browser.reject = true;
  const result = await h.move(0, "new", "applying", { opId: "drop-2" });
  assert.equal(result.ok, false);
  await h.runtime.sync();
  assert.equal(jobs[0].status, "New");
  assert.equal(h.store.actions.size, 0);
  const failed = h.events.filter((event) => event.type === "jb:write:failed");
  assert.equal(failed.length, 1, "one move, one answer");
  assert.equal(failed[0].detail.opId, "drop-2");
});

test("the saved template is sent once per change, before the queued actions", async () => {
  const h = harness();
  await h.load();
  const send = h.window.fetch;
  const calls = [];
  h.window.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (options?.method) calls.push(path.split("/").at(-1));
    if (!path.endsWith("/preferences")) return send(url, options);
    calls.push(options.method, JSON.parse(options.body).template);
    return response({ template: "ok" });
  };
  let chosen = null;
  h.window.CommandCenterUserContent = { getChosenMaterialsTemplate: async () => chosen };
  await h.runtime.sync();
  assert.deepEqual(calls, [], "a browser with no saved template says nothing");
  chosen = { template: "folio", chosenAt: "2026-12-10T10:00:00.000Z" };
  await h.move(0, "new", "researching");
  await h.runtime.sync();
  await h.runtime.sync();
  assert.deepEqual(calls, ["preferences", "PUT", "folio", "actions"]);
});

test("B4/B6: a template that can't be saved holds the actions back, and one read after sign-out is never sent", async () => {
  const h = harness();
  await h.load();
  const send = h.window.fetch;
  const calls = [];
  let status = 503;
  h.window.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (options?.method) calls.push(path.split("/").at(-1));
    if (!path.endsWith("/preferences")) return send(url, options);
    return status === 200 ? response({ template: "folio" }) : { ok: false, status, json: async () => ({}) };
  };
  let read = async () => ({ template: "folio", chosenAt: "" });
  h.window.CommandCenterUserContent = { getChosenMaterialsTemplate: () => read() };
  await h.move(0, "new", "researching");
  await h.runtime.sync();
  status = 401;
  await h.runtime.sync();
  assert.ok(calls.length >= 2 && calls.every((call) => call === "preferences"), "no action goes ahead of the template");
  status = 200;
  await h.runtime.sync();
  assert.equal(calls.at(-1), "actions");

  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  read = async () => { await held; return { template: "editorial", chosenAt: "later" }; };
  const before = calls.length;
  const syncing = h.runtime.sync();
  await Promise.resolve();
  h.runtime.endSession();
  release();
  await syncing;
  assert.equal(calls.length, before);
});

test("B6: signing out during a move to Applying announces nothing", async () => {
  const h = harness();
  await h.load();
  const writer = h.window.JobBoredApp.sheetsWrite;
  let ended = false;
  writer.isSessionEnded = () => ended;
  writer.verifyWorkflowResearching = async () => { ended = true; h.runtime.endSession(); return false; };
  const result = await h.move(2, "researching", "applying", { opId: "drop-3" });
  assert.equal(result.ended, true);
  assert.equal(h.events.filter((event) => event.type === "jb:write:failed").length, 0);
});
