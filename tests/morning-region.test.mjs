/**
 * W2-S4 — the morning region: the page's head, "What changed" and the host
 * of "Ready for your approval" (morning-data.js, morning.js, morning.css).
 *
 * Pure cases run morning-data.js alone. DOM cases mount the real renderers
 * (morning.js, today.js, dawn.js) over the real data engines (today-data.js,
 * dawn-data.js) in the small DOM from tests/holes-board-dom.mjs, so a number
 * in the head is checked against the section it points at, not against a stub.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";
import { assertInboxState } from "./fixtures/inbox-contract.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");
const morningDataJs = read("morning-data.js");
const morningJs = read("morning.js");
const morningCss = read("morning.css");

function pureData(config) {
  const sandbox = { COMMAND_CENTER_CONFIG: config };
  sandbox.window = sandbox;
  vm.runInNewContext(morningDataJs, sandbox, { filename: "morning-data.js" });
  return sandbox.JobBoredMorning.data;
}

/* Values built in the vm realm: compare their plain JSON form. */
const plain = (v) => JSON.parse(JSON.stringify(v));

const REGIONS = '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

/**
 * Mount the three home-page regions with the real engines.
 *   rows      pipeline rows (raw Sheet shape, as getPipelineJobs returns)
 *   config    window.COMMAND_CENTER_CONFIG
 *   inbox     a provider to register as window.JobBoredInbox (optional)
 *   seen      a "since you last looked" snapshot to preload (optional)
 */
function mountPage({ rows = [], config = {}, inbox = null, bodyClass = "jb-v2", load = "loaded", roleIdFor = null, html = REGIONS } = {}) {
  const env = createBoardEnv({ bodyClass, html });
  const w = env.window;
  w.COMMAND_CENTER_CONFIG = config;
  w.JobBored = { getPipelineJobs: () => rows, getSheetId: () => "sheet-1" };
  if (roleIdFor) w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  if (inbox) w.JobBoredInbox = inbox;
  const opened = [];
  w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
  vm.runInNewContext(read("dawn-data.js"), w, { filename: "dawn-data.js" });
  vm.runInNewContext(read("dawn.js"), w, { filename: "dawn.js" });
  vm.runInNewContext(read("today-data.js"), w, { filename: "today-data.js" });
  vm.runInNewContext(read("today.js"), w, { filename: "today.js" });
  vm.runInNewContext(morningDataJs, w, { filename: "morning-data.js" });
  vm.runInNewContext(morningJs, w, { filename: "morning.js" });
  env.flush();
  if (load) emit(env, `jb:data:${load}`, { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const q = (sel) => env.document.querySelector(sel);
  return { ...env, w, q, opened, morning: q('[data-region="morning"]') };
}

/* Dates relative to the fake window's fixed clock. */
function dayAgo(w, n) {
  const d = new w.Date(w.Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function seededRows(w) {
  return [
    { status: "Applied", title: "Owed", company: "Orbit", link: "https://x.test/owed", appliedDate: dayAgo(w, 20), responseFlag: "Yes", lastHeardFrom: dayAgo(w, 2) },
    { status: "Applied", title: "Quiet", company: "Quill", link: "https://x.test/quiet", appliedDate: dayAgo(w, 12) },
    { status: "New", title: "Growth Analyst", company: "Northwind", link: "https://x.test/growth", fitScore: 9, dateFoundRaw: dayAgo(w, 0) },
    { status: "New", title: "Ops Lead", company: "Fabrikam", link: "https://x.test/ops", fitScore: 6, dateFoundRaw: dayAgo(w, 1) },
    { status: "Applied", title: "Cold", company: "Cold Co", link: "https://x.test/cold", appliedDate: dayAgo(w, 60) },
  ];
}

function provider(state, extra = {}) {
  const calls = { refresh: 0 };
  return {
    calls,
    version: 1,
    getState: () => (typeof state === "function" ? state() : state),
    refresh: () => { calls.refresh += 1; return extra.refresh ? extra.refresh() : Promise.resolve(); },
    act: () => Promise.resolve({ ok: true }),
  };
}

function item(over = {}) {
  return {
    id: "item-1",
    kind: "application",
    state: "ready",
    sheetId: "sheet-1",
    roleId: "posting:https://x.test/growth",
    title: "Growth Analyst",
    company: "Northwind",
    summary: "Résumé and cover letter tailored to the posting.",
    createdAt: "2026-12-11T07:00:00.000Z",
    verbs: ["approve", "edit", "skip"],
    approveEffect: "Approve moves this role to Researching. Nothing is sent.",
    sends: false,
    ...over,
  };
}

const roleIdFor = (row) => (row && row.link ? `posting:${row.link}` : "");

/* ------------------------------ pure ------------------------------ */

describe("W2-S4 · page state follows the Sheet read and the pipeline size", () => {
  const d = pureData({});
  it("should be ready whenever rows are held, even after a failed refresh", () => {
    assert.equal(d.pageStateOf({ dataState: "failed", size: 3 }), "ready");
    assert.equal(d.pageStateOf({ dataState: "loading", size: 3 }), "ready");
  });
  it("should be loading, failed or first-run with no rows, never empty while a read is pending", () => {
    assert.equal(d.pageStateOf({ dataState: "loading", size: 0 }), "loading");
    assert.equal(d.pageStateOf({ dataState: "failed", size: 0 }), "failed");
    assert.equal(d.pageStateOf({ dataState: "loaded", size: 0 }), "first-run");
    assert.equal(d.pageStateOf({ dataState: "loaded", size: null }), "loading", "no pipeline API yet");
  });
  it("should put no number in the head unless the page is ready", () => {
    for (const pageState of ["loading", "failed", "first-run"]) {
      const s = d.summaryOf({ pageState, counts: { ready: 2, needs: 3, fresh: 12 }, readyShown: true });
      assert.deepEqual(plain(s.jumps), []);
      assert.doesNotMatch(s.text, /\d/, pageState);
    }
    assert.equal(d.summaryOf({ pageState: "loading", counts: {} }).text, "Loading your pipeline…");
    assert.equal(d.summaryOf({ pageState: "failed", counts: {} }).text, "Your pipeline didn't load.");
    assert.equal(d.summaryOf({ pageState: "first-run", counts: {} }).text, "Your pipeline is empty.");
  });
  it("should jump to ready only when that section is shown", () => {
    const counts = { ready: 2, needs: 1, fresh: 12 };
    assert.deepEqual(plain(d.summaryOf({ pageState: "ready", counts, readyShown: true }).jumps.map((j) => j.label)),
      ["2 ready for approval", "1 needs you", "12 fresh roles"]);
    assert.deepEqual(plain(d.summaryOf({ pageState: "ready", counts, readyShown: false }).jumps.map((j) => j.section)), ["needs", "fresh"]);
  });
});

describe("W2-S4 · What changed: four lines, each only when it has something to say", () => {
  const d = pureData({});
  const recap = { sinceLabel: "since yesterday", newCount: 4, strongCount: 2, newKeys: ["3", "4", "5", "6"], replyCount: 1 };
  const byKey = { 3: "fresh", 4: "fresh", 5: "needs", 6: "ready" };

  it("should draw new roles, replies, drafted and the run, pointing at sections", () => {
    const at = new Date(2026, 11, 11, 2, 14).toISOString();
    const c = d.changedOf({ recap, byKey, readyShown: true, inbox: { status: "ready", items: [], lastRun: { status: "ok", finishedAt: at, found: 6, researched: 3, drafted: 2 } } });
    assert.equal(c.state, "ready");
    assert.deepEqual(plain(c.lines.map((l) => [l.id, l.text, l.jump])), [
      ["new-roles", "4 new roles, 2 strong fits", "fresh"],
      ["replies", "1 new reply", "needs"],
      ["drafted", "2 applications drafted", "ready"],
      ["run", "Overnight run finished 2:14 am: found 6, researched 3, drafted 2.", null],
    ]);
    assert.equal(c.lines[3].tone, "ok");
  });

  it("should show a failed run as a warning line, not hide it", () => {
    const c = d.changedOf({ recap: { ...recap, newCount: 0, replyCount: 0 }, inbox: { status: "ready", items: [], lastRun: { status: "failed", found: 0, researched: 0, drafted: 0, message: "the helper stopped" } } });
    assert.deepEqual(plain(c.lines.map((l) => [l.id, l.tone, l.text])), [["run", "warn", "Last night's run did not finish: the helper stopped."]]);
  });

  it("should point new roles at ready when the inbox holds every one of them", () => {
    const c = d.changedOf({ recap: { ...recap, newKeys: ["6"] }, byKey });
    assert.equal(c.lines[0].jump, "ready");
  });

  it("should say nothing is new, in the recap's own words, when no line applies", () => {
    const c = d.changedOf({ recap: { sinceLabel: "since yesterday", newCount: 0, strongCount: 0, newKeys: [], replyCount: 0 } });
    assert.equal(c.state, "empty");
    assert.equal(c.emptyText, "Nothing new since yesterday.");
  });

  it("should be loading, not empty, before the Brief has read the rows", () => {
    assert.equal(d.changedOf({ recap: null }).state, "loading");
  });

  it("should not count drafted applications when no inbox section is shown", () => {
    const c = d.changedOf({ recap: { ...recap, newCount: 0, replyCount: 0 }, readyShown: false, inbox: { lastRun: { status: "ok", found: 1, researched: 1, drafted: 1 } } });
    assert.equal(c.lines.some((l) => l.id === "drafted"), false);
  });
});

describe("W2-S4 · the sample inbox stands in only in the browser preview (PLAN 4.1)", () => {
  it("should allow the fixture only with roleWorkflowFixture === true outside the app", () => {
    assert.equal(pureData({}).mayRegisterFixture({ roleWorkflowFixture: true }), true);
    assert.equal(pureData({}).mayRegisterFixture({ roleWorkflowFixture: true, jobBoredRuntime: "desktop" }), false);
    assert.equal(pureData({}).mayRegisterFixture({ roleWorkflowFixture: "true" }), false);
    assert.equal(pureData({}).mayRegisterFixture({}), false);
  });
  it("should require a provider in the Mac app only", () => {
    assert.equal(pureData({}).inboxRequired({ jobBoredRuntime: "desktop" }), true);
    assert.equal(pureData({}).inboxRequired({ jobBoredRuntime: "source" }), false);
    assert.equal(pureData({ jobBoredRuntime: "desktop" }).inboxRequired(), true, "reads COMMAND_CENTER_CONFIG by default");
  });
});

/* ------------------------------ DOM ------------------------------ */

describe("W2-S4 · the morning region in the page", () => {
  it("should draw the head, What changed and the Ready host, with six section roots in DOM order", () => {
    const env = createBoardEnv({ html: "" });
    const rows = seededRows(env.window);
    const t = mountPage({ rows });
    assert.equal(t.morning.getAttribute("data-morning-page-state"), "ready");
    assert.equal(t.document.querySelectorAll("h1").length, 1, "one h1 on the page");
    assert.match(t.q("h1.morning-head__title").textContent, /^[A-Z][a-z]+day, [A-Z][a-z]{2} \d{1,2}$/);
    assert.equal(t.q("h1").getAttribute("id"), "jb-view-morning-title");
    const order = t.document.querySelectorAll("[data-morning-section]").map((n) => n.getAttribute("data-morning-section"));
    assert.deepEqual(order, ["changed", "ready", "needs", "fresh", "week", "letgo"]);
    for (const root of t.document.querySelectorAll("[data-morning-section]")) {
      const id = root.getAttribute("aria-labelledby");
      const h2 = id && t.document.getElementById(id);
      assert.ok(h2, `${root.getAttribute("data-morning-section")} is labelled by its heading`);
      assert.equal(h2.tagName.toLowerCase(), "h2");
      assert.ok(h2.classList.contains("morning-section__title"));
    }
    assert.equal(t.q('[data-region="today"] .today-head__title').textContent, "Needs you today");
    assert.equal(t.q('[data-region="today"] .today-head__eyebrow'), null, "the TODAY eyebrow is gone");
    assert.equal(t.q('[data-region="dawn"] .brief-masthead'), null);
    assert.equal(t.q('[data-region="dawn"] .brief-recap'), null);
  });

  it("should make every head number equal the count of the section it jumps to", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const jumps = t.morning.querySelectorAll(".morning-head [data-morning-jump]");
    assert.ok(jumps.length >= 2, "needs and fresh are both in the summary");
    for (const j of jumps) {
      const section = t.q(`[data-morning-section="${j.getAttribute("data-morning-jump")}"]`);
      const n = Number(j.textContent.match(/\d+/)[0]);
      assert.equal(String(n), section.getAttribute("data-morning-count"), j.textContent);
    }
  });

  it("should draw What changed from the Brief's recap, with jumps that point at sections and never at roles", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const changed = t.q('[data-morning-section="changed"]');
    assert.equal(changed.hasAttribute("hidden"), false);
    assert.equal(changed.getAttribute("data-morning-state"), "ready");
    const line = changed.querySelector('[data-morning-change="new-roles"]');
    assert.ok(line, "a first visit counts roles found in the last day");
    assert.match(line.textContent, /^2 new roles, 1 strong fit$/);
    assert.equal(line.querySelector("[data-morning-jump]").getAttribute("data-morning-jump"), "fresh");
    assert.equal(changed.querySelectorAll("[data-morning-card], [data-morning-role]").length, 0);
    assert.equal(changed.querySelector(".morning-section__since").textContent, "in the last day");
  });

  it("should move focus to the target section's h2 on a jump", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    t.morning.querySelector('.morning-head [data-morning-jump="needs"]').click();
    assert.equal(t.document.activeElement, t.q("#jb-view-today-title"));
    t.morning.querySelector('.morning-head [data-morning-jump="fresh"]').click();
    assert.equal(t.document.activeElement, t.q("#morning-section-fresh-title"));
  });

  it("should keep focus on the same control across a re-render", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const before = t.morning.querySelector('.morning-head [data-morning-jump="fresh"]');
    before.focus();
    emit(t, "jb:write:succeeded", {});
    const after = t.morning.querySelector('.morning-head [data-morning-jump="fresh"]');
    assert.ok(after !== before, "the node was rebuilt");
    assert.equal(t.document.activeElement, after);
  });

  it("should draw nothing when the v2 flag is off, and clear itself when it goes off", () => {
    const off = mountPage({ rows: [], bodyClass: "" });
    assert.equal(off.morning.childNodes.length, 0);
    assert.equal(off.morning.hasAttribute("data-morning-page-state"), false);
    const env = createBoardEnv({ html: "" });
    const on = mountPage({ rows: seededRows(env.window) });
    assert.ok(on.morning.childNodes.length > 0);
    on.document.body.className = "";
    for (const mo of on.observers.slice()) if (mo.targets.some((x) => x.target === on.document.body)) mo.cb([]);
    on.flush();
    assert.equal(on.morning.childNodes.length, 0);
  });

  it("should fire jb:morning:rendered with the page state and totals", () => {
    const env = createBoardEnv({ html: "" });
    const rows = seededRows(env.window);
    const t = mountPage({ rows, load: null });
    const seen = [];
    t.document.addEventListener("jb:morning:rendered", (e) => seen.push(e.detail));
    emit(t, "jb:data:loaded", { generation: 1 });
    const last = seen[seen.length - 1];
    assert.equal(last.pageState, "ready");
    assert.deepEqual(Object.keys(last.totals).sort(), ["fresh", "letgo", "needs", "ready"]);
    assert.equal(t.w.JobBoredMorning.pageState(), "ready");
    assert.equal(t.w.JobBoredMorning.getModel().totals.needs, last.totals.needs);
  });
});

describe("W2-S4 · page states in the region", () => {
  it("should say loading with no digits and hide What changed while the first read is in flight", () => {
    const t = mountPage({ rows: [], load: "loading" });
    assert.equal(t.morning.getAttribute("data-morning-page-state"), "loading");
    assert.equal(t.q("[data-morning-summary]").textContent, "Loading your pipeline…");
    assert.equal(t.q('[data-morning-section="changed"]').hasAttribute("hidden"), true);
  });

  it("should say the read failed, with no counts, when nothing is held", () => {
    const t = mountPage({ rows: [], load: "failed" });
    assert.equal(t.morning.getAttribute("data-morning-page-state"), "failed");
    assert.equal(t.q("[data-morning-summary]").textContent, "Your pipeline didn't load.");
    assert.doesNotMatch(t.q("[data-morning-summary]").textContent, /\d/);
    const changed = t.q('[data-morning-section="changed"]');
    assert.equal(changed.getAttribute("data-morning-state"), "failed");
    assert.equal(changed.hasAttribute("hidden"), true);
    assert.doesNotMatch(t.document.body.textContent, /Nothing new/, "not even in a hidden node");
  });

  it("should call an empty, loaded pipeline first-run", () => {
    const t = mountPage({ rows: [] });
    assert.equal(t.morning.getAttribute("data-morning-page-state"), "first-run");
    assert.equal(t.q("[data-morning-summary]").textContent, "Your pipeline is empty.");
  });
});

describe("W2-S4 · the Ready host and its states (PLAN 4.1, defect W2-1)", () => {
  it("should hide the section in the browser when no provider is registered", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.hasAttribute("hidden"), true);
    assert.equal(ready.getAttribute("data-morning-state"), "unavailable");
    assert.equal(t.morning.querySelector('.morning-head [data-morning-jump="ready"]'), null);
  });

  it("should draw a missing provider in the Mac app as failed, never hidden", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window), config: { jobBoredRuntime: "desktop" } });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.hasAttribute("hidden"), false);
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.match(ready.textContent, /Approvals did not load\./);
    assert.doesNotMatch(ready.textContent, /Nothing is waiting/);
  });

  /* UX Today take A: the run controls moved to Settings > Overnight
     preparation (tests/today-overnight.test.mjs pins them there); Today keeps
     the Sheet-save problems inbox-controls.js draws, in a slot that is moved,
     never rebuilt, the way the run controls' slot was. */
  it("should keep the Sheet-save problems' slot, and what was drawn in it, across re-renders, and no run controls on Today", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window), config: { jobBoredRuntime: "desktop" } });
    assert.equal(t.document.querySelectorAll('[data-region="morning"] [data-morning-slot="inbox-controls"]').length, 0, "the run controls are not on Today");
    const slot = t.q('[data-morning-section="ready"] [data-inbox-slot="incidents"]');
    assert.ok(slot, "the slot sits in the Ready section");
    slot.innerHTML = '<button type="button" data-inbox-incident-dismiss="wi-1">Dismiss</button>';
    emit(t, "jb:write:succeeded", {});
    const again = t.q('[data-morning-section="ready"] [data-inbox-slot="incidents"]');
    assert.ok(again === slot, "the same node, moved, not rebuilt");
    assert.ok(again.querySelector("[data-inbox-incident-dismiss]"));
    assert.equal(t.document.querySelectorAll('[data-inbox-slot="incidents"]').length, 1);
  });

  it("should show the provider's reason when it reports unavailable", () => {
    const env = createBoardEnv({ html: "" });
    const state = { status: "unavailable", reason: "Drafting runs in the JobBored app on this Mac.", applications: "unavailable", items: [] };
    assertInboxState(state);
    const t = mountPage({ rows: seededRows(env.window), inbox: provider(state) });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.hasAttribute("hidden"), false);
    assert.equal(ready.getAttribute("data-morning-state"), "unavailable");
    assert.match(ready.textContent, /Drafting runs in the JobBored app on this Mac\./);
  });

  it("should say it is checking while the provider loads", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window), inbox: provider({ status: "loading", applications: "ok", items: [] }) });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-state"), "loading");
    assert.match(ready.textContent, /Checking what's ready…/);
  });

  it("should show a failed provider with Try again, which calls refresh(), and never the empty line", async () => {
    const env = createBoardEnv({ html: "" });
    let status = "failed";
    /* A retry that works brings the helper's part back too: "ready" with
       applications still "failed" is a failure (Sol B6), not an empty list. */
    const p = provider(() => ({ status, reason: "The helper is not running.", applications: status === "ready" ? "ok" : "failed", items: [] }), {
      refresh: () => { status = "ready"; return Promise.resolve(); },
    });
    const t = mountPage({ rows: seededRows(env.window), inbox: p });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-state"), "failed");
    assert.match(ready.textContent, /Couldn't load what's ready\. The helper is not running\./);
    assert.doesNotMatch(ready.textContent, /Nothing is waiting/);
    t.q('[data-morning-action="inbox-retry"]').click();
    assert.equal(p.calls.refresh, 1);
    await Promise.resolve();
    await Promise.resolve();
    t.flush();
    assert.equal(t.q('[data-morning-section="ready"]').getAttribute("data-morning-state"), "empty");
    /* UX Today take A: the empty Ready is a calm card, "Nothing to approve". */
    assert.match(t.q('[data-morning-section="ready"]').textContent, /Nothing to approve/);
  });

  it("should say nothing is waiting, with the last run, when the provider lists nothing", () => {
    const env = createBoardEnv({ html: "" });
    const state = { status: "ready", applications: "ok", items: [], lastRun: { status: "ok", found: 4, researched: 2, drafted: 0 } };
    assertInboxState(state);
    const t = mountPage({ rows: seededRows(env.window), inbox: provider(state) });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-state"), "empty");
    assert.equal(ready.getAttribute("data-morning-count"), "0");
    assert.match(ready.textContent, /Nothing to approve/);
    assert.match(ready.textContent, /found 4, researched 2, drafted 0/);
    assert.match(ready.textContent, /Nothing here is sent to an employer\./);
  });

  it("should give an inbox role one card, in Ready, and take it out of the other sections", () => {
    const env = createBoardEnv({ html: "" });
    const rows = seededRows(env.window);
    const state = { status: "ready", applications: "ok", updatedAt: "2026-12-11T07:00:00.000Z", items: [item()] };
    assertInboxState(state);
    const t = mountPage({ rows, inbox: provider(state), roleIdFor });
    assert.deepEqual({ ...t.w.JobBoredMorning.readyKeys() }, { 2: true });
    const cards = t.document.querySelectorAll("[data-morning-card]");
    const roles = cards.map((n) => n.getAttribute("data-morning-role")).filter(Boolean);
    assert.deepEqual(roles.filter((k, i) => roles.indexOf(k) !== i), [], "no role drawn twice");
    const card = t.q('[data-morning-item="item-1"][data-morning-card]');
    assert.equal(card.getAttribute("data-morning-owner"), "ready");
    assert.equal(card.getAttribute("data-morning-role"), "2");
    assert.equal(t.q('[data-region="dawn"] [data-morning-role="2"]'), null, "not also a fresh card");
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-count"), "1");
    const jump = t.morning.querySelector('.morning-head [data-morning-jump="ready"]');
    assert.equal(jump.textContent, "1 ready for approval");
    assert.match(card.textContent, /Approve moves this role to Researching\. Nothing is sent\./);
    /* W2-S5: the item lists edit, so the card offers Edit (through act(),
       tests/morning-inbox.test.mjs) instead of a plain Open. */
    assert.ok(t.q('[data-morning-action="edit"][data-morning-item="item-1"]'));
    assert.equal(t.q('[data-morning-action="open"][data-morning-item="item-1"]'), null);
  });

  it("should refuse to open an item that matches no loaded row, and say why", () => {
    const env = createBoardEnv({ html: "" });
    const state = { status: "ready", applications: "ok", items: [item({ id: "gone", roleId: "posting:https://x.test/missing" })] };
    const t = mountPage({ rows: seededRows(env.window), inbox: provider(state), roleIdFor });
    const card = t.q('[data-morning-item="gone"][data-morning-card]');
    assert.equal(card.getAttribute("data-morning-role"), "");
    assert.equal(card.querySelector('[data-morning-action="edit"]').disabled, true);
    assert.match(card.textContent, /This role is not in your Pipeline right now\./);
    assert.deepEqual({ ...t.w.JobBoredMorning.readyKeys() }, {}, "an unmatched item owns no row");
  });

  it("should drop an item from another Sheet", () => {
    const env = createBoardEnv({ html: "" });
    const state = { status: "ready", applications: "ok", items: [item({ sheetId: "other-sheet" })] };
    const t = mountPage({ rows: seededRows(env.window), inbox: provider(state), roleIdFor });
    assert.equal(t.q("[data-morning-item]"), null);
    assert.equal(t.q('[data-morning-section="ready"]').getAttribute("data-morning-state"), "empty");
  });

  it("should list skipped items in a closed list that does not count as waiting", () => {
    const env = createBoardEnv({ html: "" });
    const state = { status: "ready", applications: "ok", items: [item({ state: "skipped", verbs: ["restore"] })] };
    const t = mountPage({ rows: seededRows(env.window), inbox: provider(state), roleIdFor });
    const ready = t.q('[data-morning-section="ready"]');
    assert.equal(ready.getAttribute("data-morning-count"), "0");
    /* UX Today take A: decided and skipped items share one closed "Done today (n)". */
    assert.equal(ready.querySelector("details.morning-ready__skipped summary").textContent, "Done today (1)");
    assert.deepEqual({ ...t.w.JobBoredMorning.readyKeys() }, { 2: "skipped" });
  });

  it("should re-read the provider on jb:inbox:changed in all three regions", () => {
    const env = createBoardEnv({ html: "" });
    const rows = seededRows(env.window);
    let items = [];
    const t = mountPage({ rows, inbox: provider(() => ({ status: "ready", applications: "ok", items })), roleIdFor });
    assert.ok(t.q('[data-region="dawn"] [data-morning-role="2"]'), "a fresh card before the inbox lists it");
    items = [item()];
    emit(t, "jb:inbox:changed");
    assert.equal(t.q('[data-region="dawn"] [data-morning-role="2"]'), null);
    assert.ok(t.q('[data-region="morning"] [data-morning-role="2"]'));
  });
});

describe("W2-S6 · page states, the sync bar, headings and one primary per group", () => {
  /* sheets-read-load.js puts its bar before the Today region, which is
     between Ready and Needs. */
  const WITH_SYNC_BAR = '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
    '<div class="jb-sync" id="jbSyncBar"><span id="jbSyncLabel">Synced just now</span>' +
    '<button type="button" id="jbSyncBlockedBtn">Blocked</button><button type="button" id="jbSyncRefreshBtn">Refresh</button></div>' +
    '<section data-region="today" id="region-today" aria-label="Today"></section>' +
    '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

  function order(t) {
    return t.document.body.childNodes.filter((n) => n.nodeType === 1).map((n) => n.getAttribute("id"));
  }

  it("should move the Synced / Blocked / Refresh bar to the head of the page, out from between Ready and Needs", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window), html: WITH_SYNC_BAR });
    assert.deepEqual(order(t), ["jbSyncBar", "region-morning", "region-today", "region-dawn"]);
    emit(t, "jb:write:succeeded", {});
    assert.deepEqual(order(t), ["jbSyncBar", "region-morning", "region-today", "region-dawn"], "a re-render leaves it there");
    assert.ok(t.q("#jbSyncRefreshBtn"), "the bar is moved, not rebuilt");
  });

  it("should not move the bar while focus is inside it", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window), html: WITH_SYNC_BAR, load: null });
    /* Put it back where sheets-read-load.js draws it, focus Refresh, re-render. */
    const bar = t.q("#jbSyncBar");
    t.document.body.insertBefore(bar, t.q("#region-today"));
    t.q("#jbSyncRefreshBtn").focus();
    emit(t, "jb:data:loaded", { generation: 2 });
    assert.deepEqual(order(t), ["region-morning", "jbSyncBar", "region-today", "region-dawn"]);
    assert.equal(t.document.activeElement, t.q("#jbSyncRefreshBtn"));
  });

  it("should leave the bar alone when the v2 page is off", () => {
    const t = mountPage({ rows: [], bodyClass: "", html: WITH_SYNC_BAR });
    assert.deepEqual(order(t), ["region-morning", "jbSyncBar", "region-today", "region-dawn"]);
  });

  /* UX Today take A: the goals and the week's counts are one tile, "This week". */
  it("should title the Brief's goals card \"This week\", apart from the repaint's \"Your week\" recap", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const h2 = t.q("#morning-section-week-title");
    assert.equal(h2.textContent, "This week");
    assert.doesNotMatch(t.q('[data-region="dawn"]').textContent, /Your week(?! )/);
  });

  it("should draw the fresh card's role headline as an h3 under the section's h2", () => {
    const env = createBoardEnv({ html: "" });
    const t = mountPage({ rows: seededRows(env.window) });
    const headline = t.q(".brief-lead__headline");
    assert.ok(headline);
    assert.equal(headline.tagName.toLowerCase(), "h3");
  });

  it("should skip no heading level and keep one h1, seeded and first-run", () => {
    const env = createBoardEnv({ html: "" });
    for (const rows of [seededRows(env.window), []]) {
      const t = mountPage({ rows });
      const levels = t.document.querySelectorAll("h1, h2, h3, h4, h5, h6")
        .filter((h) => !h.closest("[hidden]"))
        .map((h) => Number(h.tagName.slice(1)));
      assert.equal(levels.filter((n) => n === 1).length, 1);
      assert.equal(levels[0], 1);
      for (let i = 1; i < levels.length; i++) {
        assert.ok(levels[i] <= levels[i - 1] + 1, `h${levels[i - 1]} then h${levels[i]} (${rows.length} rows)`);
      }
    }
  });

  it("should make the needs section's three ways in the only first-run call to action", () => {
    const t = mountPage({ rows: [] });
    assert.equal(t.morning.getAttribute("data-morning-page-state"), "first-run");
    const adds = t.document.querySelectorAll("[data-today-empty], [data-brief-empty]");
    assert.deepEqual(adds.map((b) => b.getAttribute("data-today-empty")), ["url", "manual", "discovery"]);
    for (const id of ["fresh", "week"]) {
      const root = t.q(`[data-morning-section="${id}"]`);
      assert.ok(root, `${id} keeps its root`);
      assert.equal(root.hasAttribute("hidden"), true, `${id} is hidden`);
      assert.equal(root.getAttribute("data-morning-state"), "empty");
    }
    assert.equal(t.q('[data-morning-section="letgo"]'), null);
    assert.equal(t.q('[data-morning-section="changed"]').hasAttribute("hidden"), true);
    assert.doesNotMatch(t.q('[data-region="dawn"]').textContent, /No untouched roles waiting/);
    /* Today's own first-run card names the way in once each, as h3. */
    assert.deepEqual(t.document.querySelectorAll(".today-way__title").map((h) => h.tagName.toLowerCase()), ["h3", "h3", "h3"]);
  });

  it("should not call a loading or failed pipeline first-run in the Brief", () => {
    for (const load of ["loading", "failed"]) {
      const t = mountPage({ rows: [], load });
      const fresh = t.q('[data-morning-section="fresh"]');
      assert.equal(fresh.hasAttribute("hidden"), false, load);
      assert.equal(fresh.getAttribute("data-morning-state"), load);
      assert.equal(t.document.querySelectorAll("[data-brief-empty]").length, 0, load);
    }
  });

  it("should keep one solid primary button per group on a seeded page with Ready cards", () => {
    const env = createBoardEnv({ html: "" });
    const rows = seededRows(env.window);
    const t = mountPage({
      rows,
      roleIdFor,
      inbox: provider({
        status: "ready", updatedAt: new Date().toISOString(),
        items: [item(), item({ id: "f-1", kind: "follow-up", roleId: "posting:https://x.test/quiet", title: "Quiet", company: "Quill", verbs: ["approve", "skip", "retry"] })],
      }),
    });
    const PRIMARY = ".jb-btn--primary, .brief-btn--primary, .today-item__action--primary, .morning-card__action--primary";
    const groups = t.document.querySelectorAll(".morning-head, .morning-changed, .morning-card__acts, .today-item, .brief-lead__actions-primary, .brief-letgo__acts, .brief-leads-empty__acts, .today-empty__acts, .today-ways");
    assert.ok(groups.length >= 5, `groups found: ${groups.length}`);
    for (const g of groups) {
      assert.ok(g.querySelectorAll(PRIMARY).length <= 1, `${g.className}: ${g.querySelectorAll(PRIMARY).map((b) => b.textContent).join(", ")}`);
    }
    for (const quiet of t.document.querySelectorAll(".morning-head, .morning-changed")) {
      assert.equal(quiet.querySelectorAll(PRIMARY).length, 0, "the head's jumps are quiet");
    }
  });
});

describe("W2-S6 · static pins", () => {
  it("should lift every home-page button to 44px at 600px and below, in morning.css only", () => {
    const narrow = morningCss.slice(morningCss.lastIndexOf("@media (max-width: 600px)"));
    assert.match(narrow, /\[data-region="today"\] button/);
    assert.match(narrow, /\[data-region="dawn"\] button\.brief-btn/);
    assert.match(narrow, /min-height: 44px/);
  });

  it("should keep the Brief's hidden first-run sections hidden over the dawn sheet's display rules", () => {
    assert.match(morningCss, /\[data-region="dawn"\] \[data-morning-section\]\[hidden\] \{\s*display: none !important;/);
  });
});

describe("W2-S4 · static pins", () => {
  it("should observe no DOM subtree in morning.js", () => {
    assert.doesNotMatch(morningJs, /subtree\s*:\s*true/);
    const observes = morningJs.match(/\.observe\([^)]*\)/g) || [];
    assert.deepEqual(observes, ['.observe(document.body, { attributes: true, attributeFilter: ["class"] })']);
  });

  it("should keep morning.css scoped to v2 and on tokens only", () => {
    const rules = morningCss.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^{}]*\}/g) || [];
    for (const rule of rules) {
      const selectors = rule.slice(0, rule.indexOf("{")).trim();
      if (selectors.startsWith("@media")) continue;
      for (const sel of selectors.split(",").map((s) => s.trim()).filter(Boolean)) {
        assert.match(sel, /^(html )?body(\.jb-v2|:not\(\.jb-v2\))/, `unscoped selector: ${sel}`);
      }
    }
    assert.doesNotMatch(morningCss, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, "no colour literals");
  });

  it("should hide the morning host by default, reveal it once signed in, and hide it outside Today", () => {
    assert.match(morningCss, /body\.jb-v2 \[data-region="morning"\] \{\s*display: none !important;/);
    assert.match(morningCss, /body\.jb-v2\.jb-authed \[data-region="morning"\] \{\s*display: block !important;/);
    for (const view of ["pipeline", "role", "leads"]) {
      assert.ok(morningCss.includes(`html body.jb-v2[data-jb-view="${view}"]:has(#dashboard) [data-region="morning"]`), view);
    }
  });

  it("should place the host before Today and the Brief, and load the scripts after today.js", () => {
    const html = read("index.html");
    const morning = html.indexOf('<section data-region="morning" id="region-morning"');
    const today = html.indexOf('<section data-region="today"');
    const dawn = html.indexOf('<section data-region="dawn"');
    assert.ok(morning > 0 && morning < today && today < dawn);
    const todayJs = html.indexOf('<script src="today.js"');
    const dataJs = html.indexOf('<script src="morning-data.js"');
    const viewJs = html.indexOf('<script src="morning.js"');
    assert.ok(todayJs < dataJs && dataJs < viewJs);
    assert.ok(html.includes('<link rel="stylesheet" href="morning.css" />'));
  });

  it("should list the morning region first in the Today view", () => {
    assert.match(read("flowing-chrome.js"), /today: \["morning", "today", "dawn"\]/);
  });

  it("should check both new scripts in typecheck:repo", () => {
    const pkg = JSON.parse(read("package.json"));
    // main's typecheck:repo passes root scripts to check-syntax-parallel.mjs as one list.
    const checked = pkg.scripts["typecheck:repo"].split(/\s+/);
    assert.ok(checked.includes("morning-data.js") && checked.includes("morning.js"));
  });
});
