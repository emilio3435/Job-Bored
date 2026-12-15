/**
 * W2-S5 — "Ready for your approval": the inbox cards and what each button
 * does (W2 spec 3.8, 3.9, 6.1; PLAN 4.1; WAVE3 section 4).
 *
 * The real renderers (morning.js, today.js, dawn.js) run over the real data
 * engines in the HOLES BOARD fake DOM, against a provider the test steers
 * (tests/fixtures/inbox-provider.mjs), so a card is checked while the
 * provider is still saving, after it answers, and after it refuses.
 * The last blocks run the shipped sample provider (morning-inbox-fixture.js)
 * and the real flowing-store.js + flowing-chrome.js for the dossier's
 * return to the button that opened it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";
import { ITEM_KINDS, ITEM_STATES, ITEM_VERBS, assertInboxProvider, assertInboxState, validateInboxItem } from "./fixtures/inbox-contract.mjs";
import { createInboxProvider, inboxItem } from "./fixtures/inbox-provider.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");
/* Values built in the vm realm: compare their plain JSON form. */
const plain = (v) => JSON.parse(JSON.stringify(v));

const REGIONS = '<section data-region="morning" id="region-morning" aria-label="This morning"></section>' +
  '<section data-region="today" id="region-today" aria-label="Today"></section>' +
  '<section data-region="dawn" id="region-dawn" aria-label="Daily Brief"></section>';

const roleIdFor = (row) => (row && row.link ? `posting:${row.link}` : "");

function dayAgo(w, n) {
  const d = new w.Date(w.Date.now() - n * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/* Keys: 0 replied, 1 quiet, 2 fresh Growth Analyst, 3 fresh Ops, 4 cold, 5 follow-up slipped. */
function seededRows(w) {
  return [
    { status: "Applied", title: "Owed", company: "Orbit", link: "https://x.test/owed", appliedDate: dayAgo(w, 20), responseFlag: "Yes", lastHeardFrom: dayAgo(w, 2) },
    { status: "Applied", title: "Quiet", company: "Quill", link: "https://x.test/quiet", appliedDate: dayAgo(w, 12) },
    { status: "New", title: "Growth Analyst", company: "Northwind", link: "https://x.test/growth", fitScore: 9, dateFoundRaw: dayAgo(w, 0) },
    { status: "New", title: "Ops Lead", company: "Fabrikam", link: "https://x.test/ops", fitScore: 6, dateFoundRaw: dayAgo(w, 1) },
    { status: "Applied", title: "Cold", company: "Cold Co", link: "https://x.test/cold", appliedDate: dayAgo(w, 60) },
    { status: "Applied", title: "Slipped", company: "Slate", link: "https://x.test/slipped", appliedDate: dayAgo(w, 9), followUpDate: dayAgo(w, 2) },
  ];
}

function emit(env, type, detail) {
  env.fire(env.document, type, { detail });
  env.flush();
}

/* Let resolved promises run their callbacks, then drain frames and timers. */
async function settle(env) {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  env.flush();
}

/**
 * Mount the three home regions with the real engines.
 *   inbox   a createInboxProvider() result, or null for no provider
 *   rows    (w) => rows
 */
function mountPage({ inbox = null, rows = seededRows, config = {}, jobs = null } = {}) {
  const env = createBoardEnv({ html: REGIONS });
  const w = env.window;
  const list = jobs || rows(w);
  w.COMMAND_CENTER_CONFIG = config;
  w.JobBored = { getPipelineJobs: () => list, getSheetId: () => "sheet-1" };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  const announced = [];
  w.JobBoredA11y = { live: { announce: (text) => announced.push(text) } };
  const opened = [];
  w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
  if (inbox) w.JobBoredInbox = inbox.provider;
  for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  env.flush();
  emit(env, "jb:data:loaded", { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const q = (sel) => env.document.querySelector(sel);
  const qa = (sel) => env.document.querySelectorAll(sel);
  return { ...env, w, q, qa, opened, announced, rows: list, ready: () => q('[data-morning-section="ready"]') };
}

/* The role key catches two cards for one row; the title catches a card
   whose role tag is empty, which the key alone let through (Sol B5). */
function assertNoRoleTwice(t) {
  const cards = t.qa("[data-morning-card]");
  const roles = cards.map((n) => n.getAttribute("data-morning-role")).filter(Boolean);
  assert.deepEqual(roles.filter((k, i) => roles.indexOf(k) !== i), [], "no role drawn twice");
  const titles = cards.map((n) => {
    const h = n.querySelector(".morning-card__title, .today-item__title, .brief-lead__headline, .brief-letgo__title");
    return h ? h.textContent.trim() : "";
  });
  assert.equal(titles.every(Boolean), true, "every card names its role");
  assert.deepEqual(titles.filter((s, i) => titles.indexOf(s) !== i), [], "no role title drawn twice");
}

function countText(t, text) {
  return t.document.body.textContent.split(text).length - 1;
}

/* ------------------------------ sections ------------------------------ */

describe("W2-S5 · with no provider the page is the Sheet-only page", () => {
  it("should hide Ready, leave the head without a ready count and draw no inbox card or pointer", () => {
    const t = mountPage();
    assert.equal(t.ready().hasAttribute("hidden"), true);
    assert.equal(t.q('.morning-head [data-morning-jump="ready"]') === null, true);
    assert.equal(t.q("[data-morning-item]") === null, true);
    assert.equal(t.q("[data-morning-pointer]") === null, true);
    assert.ok(t.q('[data-region="today"] [data-today-band="follow-up"]'), "follow-ups stay in Needs you today");
    assert.ok(t.q('[data-region="dawn"] [data-morning-owner="letgo"]'), "cold roles stay in Let these go");
  });
});

describe("W2-S5 · cards drawn from JobBoredInbox.getState()", () => {
  function three() {
    return createInboxProvider({
      updatedAt: "2026-12-11T07:00:00.000Z",
      items: [
        inboxItem({ id: "lg", kind: "let-go", roleId: "posting:https://x.test/cold", title: "Cold", company: "Cold Co", summary: "Applied 60 days ago. No reply.", approveLabel: "Let it go", approveEffect: "Moves this role to Passed in your Sheet. Nothing is sent.", verbs: ["approve", "skip"], editTab: undefined }),
        inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", title: "Slipped", company: "Slate", summary: "Saves today as your last contact.", approveLabel: "Done", verbs: ["approve", "skip"], editTab: undefined }),
        inboxItem({ id: "app", roleId: "posting:https://x.test/growth" }),
      ],
    });
  }

  it("should order cards application, follow-up, let-go and take those roles out of every other section", () => {
    const inbox = three();
    assertInboxState(inbox.provider.getState());
    const t = mountPage({ inbox });
    const cards = t.ready().querySelectorAll("[data-morning-card]");
    assert.deepEqual(cards.map((c) => c.getAttribute("data-morning-kind")), ["application", "follow-up", "let-go"]);
    assert.deepEqual(cards.map((c) => c.getAttribute("data-morning-role")), ["2", "5", "4"]);
    for (const key of ["2", "5", "4"]) {
      assert.equal(t.q(`[data-region="today"] [data-morning-role="${key}"]`) === null, true, `${key} not in needs`);
      assert.equal(t.q(`[data-region="dawn"] [data-morning-role="${key}"]`) === null, true, `${key} not in fresh or let-go`);
    }
    assertNoRoleTwice(t);
    assert.equal(t.ready().getAttribute("data-morning-count"), "3");
    assert.equal(t.q('.morning-head [data-morning-jump="ready"]').textContent, "3 ready for approval");
  });

  it("should print the fixed line and each item's own effect sentence next to its buttons", () => {
    const t = mountPage({ inbox: three() });
    assert.equal(t.ready().querySelector(".morning-ready__rule").textContent, "Nothing here is sent to an employer.");
    assert.equal(countText(t, "Nothing here is sent to an employer."), 1);
    const lg = t.q('[data-morning-card][data-morning-item="lg"]');
    assert.equal(lg.querySelector(".morning-card__effect").textContent, "Moves this role to Passed in your Sheet. Nothing is sent.");
    assert.equal(lg.querySelector('[data-morning-action="approve"]').textContent, "Let it go");
    assert.equal(t.q('[data-morning-card][data-morning-item="fu"] [data-morning-action="approve"]').textContent, "Done");
  });

  it("should draw the item's verbs in the order approve, edit, skip, with one solid primary per card", () => {
    const t = mountPage({ inbox: three() });
    const app = t.q('[data-morning-card][data-morning-item="app"]');
    const buttons = app.querySelectorAll(".morning-card__acts button");
    assert.deepEqual(buttons.map((b) => b.getAttribute("data-morning-action")), ["approve", "edit", "skip"]);
    assert.deepEqual(buttons.map((b) => b.textContent), ["Approve", "Edit", "Skip"]);
    for (const card of t.ready().querySelectorAll("[data-morning-card]")) {
      assert.equal(card.querySelectorAll(".jb-btn--primary").length, 1, card.getAttribute("data-morning-item"));
    }
  });

  it("should keep Edit's name on an item that is not ready, offer Try again for retry, and stand Open in only without edit", () => {
    const inbox = createInboxProvider({ items: [
      inboxItem({ id: "w", state: "working", verbs: ["skip"], summary: "Still working." }),
      inboxItem({ id: "f", state: "failed", roleId: "posting:https://x.test/ops", verbs: ["retry", "edit"], failure: "the posting page did not load", summary: "Needs you." }),
    ] });
    const t = mountPage({ inbox });
    const working = t.q('[data-morning-card][data-morning-item="w"]');
    /* UX Today take A: an item still being written offers Skip only. */
    assert.deepEqual(working.querySelectorAll(".morning-card__acts button").map((b) => b.textContent), ["Skip"]);
    assert.match(working.textContent, /JobBored is still working on this role\./);
    const failed = t.q('[data-morning-card][data-morning-item="f"]');
    assert.deepEqual(failed.querySelectorAll(".morning-card__acts button").map((b) => b.textContent), ["Edit", "Try again"]);
    assert.equal(failed.querySelector(".jb-btn--primary").getAttribute("data-morning-action"), "retry");
    assert.equal(failed.querySelector('[data-morning-action="open"]') === null, true, "no Open beside an Edit");
    assert.match(failed.textContent, /The draft did not finish: the posting page did not load\./);
  });
});

/* ------------------------------ W2-X: every kind and state ------------------------------ */

describe("W2-X · a card offers the verbs its item lists, for every kind and state in the contract", () => {
  const VERB_LABEL = { edit: "Edit", retry: "Try again", skip: "Skip", restore: "Restore" };
  const ROLE_OF = { application: "posting:https://x.test/growth", "follow-up": "posting:https://x.test/slipped", "let-go": "posting:https://x.test/cold" };
  const LABEL_OF = { application: "Use these documents", "follow-up": "Done", "let-go": "Let it go" };
  /* Every verb at once, then the shapes W1's provider lists (inbox-data.js). */
  const VERB_SETS = [ITEM_VERBS.slice(), ["approve", "edit", "skip"], ["approve", "skip"], ["edit", "skip"], ["edit"], ["skip"], ["restore"], ["retry", "edit", "skip"]];

  function itemsFor(kind) {
    const out = [];
    for (const state of ITEM_STATES) {
      VERB_SETS.forEach((verbs, n) => {
        out.push(inboxItem({
          id: `${kind}-${state}-${n}`, kind, state, roleId: ROLE_OF[kind], verbs: verbs.slice(),
          approveLabel: LABEL_OF[kind], approveEffect: `Effect of ${kind} ${state} ${n}. Nothing is sent.`,
          failure: state === "failed" ? "the checks did not pass" : undefined,
        }));
      });
    }
    return out;
  }

  for (const kind of ITEM_KINDS) {
    it(`should draw each listed verb once, under its own label, with at most one solid primary (${kind})`, () => {
      const items = itemsFor(kind);
      for (const item of items) assert.deepEqual(validateInboxItem(item), [], item.id);
      const t = mountPage({ inbox: createInboxProvider({ items }) });
      showEverything(t);
      for (const item of items) {
        const card = t.q(`[data-morning-card][data-morning-item="${item.id}"]`);
        assert.ok(card, `${item.id} drawn`);
        const buttons = card.querySelectorAll(".morning-card__acts button");
        const acts = buttons.map((b) => b.getAttribute("data-morning-action"));
        /* UX Today take A: an item still being written offers Skip only. */
        if (item.state === "working") {
          assert.deepEqual(acts, item.verbs.includes("skip") ? ["skip"] : [], `${item.id}: Skip only while writing`);
          continue;
        }
        for (const verb of item.verbs) {
          const mine = buttons.filter((b) => b.getAttribute("data-morning-action") === verb);
          assert.equal(mine.length, 1, `${item.id}: one ${verb} button, got ${acts.join(",")}`);
          assert.equal(mine[0].hasAttribute("disabled"), false, `${item.id}: ${verb} enabled`);
          assert.equal(mine[0].textContent, verb === "approve" ? item.approveLabel : VERB_LABEL[verb], `${item.id}: ${verb} label`);
        }
        for (const verb of acts) {
          assert.ok(item.verbs.includes(verb) || (verb === "open" && !item.verbs.includes("edit")), `${item.id}: ${verb} is not listed`);
        }
        if (item.verbs.includes("approve")) {
          assert.equal(card.querySelector(".morning-card__effect").textContent, item.approveEffect, `${item.id}: effect beside Approve`);
        }
        const primary = card.querySelectorAll(".jb-btn--primary");
        assert.ok(primary.length <= 1, `${item.id}: ${primary.length} solid primaries`);
        if (acts.some((v) => v !== "skip")) assert.equal(primary.length, 1, `${item.id}: one solid primary`);
        if (primary.length) assert.notEqual(primary[0].getAttribute("data-morning-action"), "skip", `${item.id}: Skip is never the primary`);
        if (item.verbs.includes("approve")) assert.equal(primary[0].getAttribute("data-morning-action"), "approve", `${item.id}: Approve leads`);
      }
    });
  }

  it("should send each verb through act() with the item's id", async () => {
    const inbox = createInboxProvider({ items: [
      inboxItem({ id: "a", verbs: ITEM_VERBS.slice(), state: "failed", failure: "the checks did not pass", approveLabel: "Use these documents" }),
    ] });
    const t = mountPage({ inbox });
    for (const verb of ["approve", "retry", "skip", "restore"]) {
      t.q(`[data-morning-item="a"][data-morning-action="${verb}"]`).click();
      t.flush();
      inbox.answer(inbox.acts.length - 1, { ok: true });
      await settle(t);
    }
    assert.deepEqual(inbox.acts.map((a) => [a.itemId, a.verb]), [["a", "approve"], ["a", "retry"], ["a", "skip"], ["a", "restore"]]);
  });
});

/* Open the Show more and Skipped lists so every card is in the document. */
function showEverything(t) {
  const more = t.q('[data-morning-more="ready"]');
  if (more) { more.click(); t.flush(); }
}

/* ------------------------------ acting ------------------------------ */

describe("W2-S5 · Approve through act(): busy, then the provider's answer", () => {
  it("should mark the card busy while saving, ignore a second tap, then show the success line and Undo", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountPage({ inbox });
    const approve = t.q('[data-morning-action="approve"][data-morning-item="item-1"]');
    approve.focus();
    approve.click();
    assert.deepEqual(inbox.acts.map((a) => [a.itemId, a.verb]), [["item-1", "approve"]]);
    const card = t.q('[data-morning-card][data-morning-item="item-1"]');
    assert.equal(card.getAttribute("aria-busy"), "true");
    assert.equal(card.querySelector("[data-morning-status]").textContent, "Saving…");
    for (const b of card.querySelectorAll(".morning-card__acts button")) assert.equal(b.getAttribute("aria-disabled"), "true", b.textContent);
    const again = t.q('[data-morning-action="approve"][data-morning-item="item-1"]');
    assert.ok(t.document.activeElement === again, "focus stays on the pressed button");
    again.click();
    t.q('[data-morning-action="skip"][data-morning-item="item-1"]').click();
    assert.equal(inbox.acts.length, 1, "a second tap does nothing");

    let undone = 0;
    inbox.answer(0, { ok: true, message: "Approved. Nothing was sent.", undo: () => { undone += 1; return Promise.resolve({ ok: true }); } });
    await settle(t);
    const after = t.q('[data-morning-card][data-morning-item="item-1"]');
    assert.ok(after, "the card stays until the provider stops listing it");
    assert.equal(after.hasAttribute("aria-busy"), false);
    assert.equal(after.querySelector("[data-morning-status]").textContent, "Approved. Nothing was sent.");
    assert.equal(after.querySelector("[data-morning-status]").hasAttribute("aria-live"), false, "no second live region");
    assert.deepEqual(t.announced, ["Approved. Nothing was sent."], "one announcement");
    const undo = after.querySelector('[data-morning-action="undo"]');
    assert.ok(undo, "Undo is offered");
    undo.click();
    await settle(t);
    assert.equal(undone, 1);
    assert.equal(t.q('[data-morning-card][data-morning-item="item-1"] [data-morning-status]').textContent, "Undone.");
    assert.equal(t.q('[data-morning-card][data-morning-item="item-1"] [data-morning-action="undo"]') === null, true);
  });

  it("should say a plain default when the provider gives no message, and offer no Undo when none came", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="approve"]').click();
    inbox.answer(0, { ok: true });
    await settle(t);
    assert.equal(t.q("[data-morning-status]").textContent, "Approved. Nothing was sent.");
    assert.equal(t.q('[data-morning-action="undo"]') === null, true);
  });

  it("should give the buttons back and remove nothing when the provider refuses", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="approve"]').click();
    inbox.answer(0, { ok: false, reason: "Couldn't move this role to Researching. Nothing changed." });
    await settle(t);
    const card = t.q('[data-morning-card][data-morning-item="item-1"]');
    assert.ok(card);
    assert.equal(card.getAttribute("data-morning-act"), "failed-action");
    assert.equal(card.querySelector("[data-morning-status]").textContent, "Couldn't move this role to Researching. Nothing changed.");
    for (const b of card.querySelectorAll(".morning-card__acts button")) assert.equal(b.hasAttribute("aria-disabled"), false);
    assert.deepEqual(t.announced, ["Couldn't move this role to Researching. Nothing changed."]);
    t.q('[data-morning-action="approve"]').click();
    assert.equal(inbox.acts.length, 2, "it can be tried again");
  });

  it("should treat a thrown act() as not saved", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="skip"]').click();
    inbox.answer(0, new Error("boom"), { throws: true });
    await settle(t);
    assert.equal(t.q("[data-morning-status]").textContent, "That did not save. Nothing changed.");
    assert.ok(t.q('[data-morning-card][data-morning-item="item-1"]'));
  });

  it("should keep an Undo reachable after its card leaves the list", async () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "lg", kind: "let-go", roleId: "posting:https://x.test/cold", verbs: ["approve", "skip"], approveLabel: "Let it go" })] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="approve"]').click();
    let undone = 0;
    inbox.answer(0, { ok: true, message: "Moved Cold to Passed. Nothing was sent.", undo: () => { undone += 1; return Promise.resolve({ ok: true }); } });
    await settle(t);
    inbox.setItems([], t.document);
    t.flush();
    assert.equal(t.ready().querySelector("[data-morning-card]") === null, true, "the provider no longer lists it");
    const line = t.q('[data-morning-undo-for="lg"]');
    assert.ok(line);
    assert.match(line.textContent, /Moved Cold to Passed\. Nothing was sent\./);
    line.querySelector('[data-morning-action="undo"]').click();
    await settle(t);
    assert.equal(undone, 1);
    assert.equal(t.q('[data-morning-undo-for="lg"]') === null, true);
  });
});

describe("W2-S5 · skip, the closed Skipped list and Restore", () => {
  it("should move a skipped item into a closed Skipped (n) list whose Restore goes through act()", async () => {
    const inbox = createInboxProvider({ items: [inboxItem(), inboxItem({ id: "two", roleId: "posting:https://x.test/ops", title: "Ops Lead", company: "Fabrikam" })] });
    const t = mountPage({ inbox });
    t.q('[data-morning-action="skip"][data-morning-item="two"]').click();
    inbox.answer(0, { ok: true, message: "Skipped. Its documents are kept." });
    inbox.setItems([inboxItem(), inboxItem({ id: "two", roleId: "posting:https://x.test/ops", title: "Ops Lead", company: "Fabrikam", state: "skipped", verbs: ["restore"] })], t.document);
    await settle(t);
    const details = t.q("details.morning-ready__skipped");
    assert.ok(details);
    assert.equal(details.hasAttribute("open"), false, "closed");
    /* UX Today take A: decided and skipped items share one closed "Done today (n)". */
    assert.equal(details.querySelector("summary").textContent, "Done today (1)");
    assert.equal(t.ready().getAttribute("data-morning-count"), "1", "a skipped item is not waiting");
    const restore = details.querySelector('[data-morning-action="restore"][data-morning-item="two"]');
    assert.equal(restore.textContent, "Restore");
    restore.click();
    assert.deepEqual(inbox.acts.map((a) => [a.itemId, a.verb]), [["two", "skip"], ["two", "restore"]]);
    assertNoRoleTwice(t);
  });
});

describe("W2-S5 · refusals built into the renderer", () => {
  it("should draw no Approve for an item that does not promise sends: false, only Open and why", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ sends: true })] });
    const t = mountPage({ inbox });
    const card = t.q("[data-morning-card]");
    assert.equal(card.querySelector('[data-morning-action="approve"]') === null, true);
    assert.deepEqual(card.querySelectorAll(".morning-card__acts button").map((b) => b.getAttribute("data-morning-action")), ["open"]);
    assert.match(card.textContent, /Open it to review\. This page never sends anything\./);
  });

  it("should draw no Approve for an item with no effect sentence", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ approveEffect: "" })] });
    const t = mountPage({ inbox });
    assert.equal(t.q('[data-morning-action="approve"]') === null, true);
    assert.ok(t.q('[data-morning-action="edit"]'));
  });

  it("should disable Edit, with the reason, for an item that matches no loaded row", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ roleId: "posting:https://x.test/missing" })] });
    const t = mountPage({ inbox });
    const edit = t.q('[data-morning-action="edit"]');
    assert.equal(edit.disabled, true);
    assert.match(t.q("[data-morning-card]").textContent, /This role is not in your Pipeline right now\./);
    assert.equal(t.q("[data-morning-card]").getAttribute("data-morning-role"), "");
  });

  it("should offer no one-tap button for a role listed twice in the Sheet", () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountPage({
      inbox,
      rows: (w) => {
        const rows = seededRows(w);
        rows.push({ ...rows[2] });
        return rows;
      },
    });
    const card = t.q("[data-morning-card]");
    assert.equal(card.querySelectorAll("button").length, 0);
    assert.match(card.textContent, /This role is listed twice in your Sheet\. Open it from Pipeline\./);
  });

  it("should show a failed provider with Try again calling refresh(), never the empty line", () => {
    const inbox = createInboxProvider({ status: "failed", reason: "The helper is not running." });
    const t = mountPage({ inbox });
    assert.equal(t.ready().getAttribute("data-morning-state"), "failed");
    assert.doesNotMatch(t.ready().textContent, /Nothing is waiting/);
    t.q('[data-morning-action="inbox-retry"]').click();
    assert.equal(inbox.calls.refresh, 1);
  });
});

describe("W2-S5 · the urgent line is drawn exactly once (Sol F16)", () => {
  it("should carry the reply line on the Ready card and not draw the role in Needs you today", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "owed", roleId: "posting:https://x.test/owed", title: "Owed", company: "Orbit" })] });
    const t = mountPage({ inbox });
    const own = t.w.JobBoredToday.data.getOwnership({ readyKeys: t.w.JobBoredMorning.readyKeys() });
    const headline = own.urgent["0"].headline;
    assert.ok(headline, "the replied row has an urgent reason");
    const card = t.q('[data-morning-card][data-morning-item="owed"]');
    assert.equal(card.querySelectorAll("[data-morning-urgent]").length, 1);
    assert.equal(card.querySelector("[data-morning-urgent]").textContent, headline);
    assert.equal(t.q('[data-region="today"] [data-morning-role="0"]') === null, true);
    assert.equal(countText(t, headline), 1, "once on the page");
  });

  it("should not repeat the line when the item's own text already says it", () => {
    const probe = mountPage();
    const headline = probe.w.JobBoredToday.data.nextStepFor(probe.rows[5]).headline;
    const inbox = createInboxProvider({ items: [inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", summary: headline, verbs: ["approve", "skip"], approveLabel: "Done" })] });
    const t = mountPage({ inbox });
    assert.equal(t.q("[data-morning-urgent]") === null, true);
    assert.equal(countText(t, headline), 1);
  });
});

describe("W2-X · a follow-up card draws its headline once", () => {
  it("should not add the page's follow-up headline under the item's own summary", () => {
    const probe = mountPage();
    const headline = probe.w.JobBoredToday.data.nextStepFor(probe.rows[5]).headline;
    assert.match(headline, /^Follow-up slipped/);
    const summary = "Your follow-up is two days late.";
    const inbox = createInboxProvider({ items: [inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", title: "Slipped", company: "Slate", summary, verbs: ["approve", "skip"], approveLabel: "Done", editTab: undefined })] });
    const t = mountPage({ inbox });
    const card = t.q('[data-morning-card][data-morning-item="fu"]');
    assert.equal(card.getAttribute("data-morning-role"), "5", "the card owns the row");
    assert.equal(card.querySelector("[data-morning-urgent]") === null, true, "no urgent line");
    assert.equal(countText(t, summary), 1);
    assert.equal(countText(t, headline), 0, "the headline is not drawn again anywhere");
  });

  it("should still carry a reply on a follow-up card, which is a different reason", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/owed", title: "Owed", company: "Orbit", summary: "Follow up on your application.", verbs: ["approve", "skip"], approveLabel: "Done", editTab: undefined })] });
    const t = mountPage({ inbox });
    const card = t.q('[data-morning-card][data-morning-item="fu"]');
    assert.equal(card.querySelectorAll("[data-morning-urgent]").length, 1);
  });
});

describe("W2-X · matching an inbox item to its row by job ref", () => {
  /* Rows 2 and 3 are one posting listed twice (same link, so the same
     workflow role id) at two Sheet rows: only the job ref tells them apart. */
  function twinRows(w) {
    const rows = seededRows(w).map((r, i) => ({ ...r, _rawIndex: i }));
    rows[3] = { ...rows[2], _rawIndex: 3, title: "Growth Analyst (repost)" };
    return rows;
  }

  function mountWithWriter(writer) {
    let jobs = null;
    const inbox = createInboxProvider({ items: [inboxItem({ id: "twin", jobRef: { key: "link::https://x.test/growth", row: 5 } })] });
    const env = mountPage({
      inbox,
      rows: (w) => {
        jobs = twinRows(w);
        if (writer === "app") {
          w.JobBoredApp = { sheetsWrite: { indexOfJobRef: (ref) => jobs.findIndex((j) => j._rawIndex + 2 === ref.row) } };
        }
        return jobs;
      },
    });
    return env;
  }

  it("should read JobBoredApp.sheetsWrite.indexOfJobRef and land on the row the ref names", () => {
    const t = mountWithWriter("app");
    const card = t.q('[data-morning-card][data-morning-item="twin"]');
    assert.equal(card.getAttribute("data-morning-role"), "3");
    assert.deepEqual(card.querySelectorAll(".morning-card__acts button").map((b) => b.getAttribute("data-morning-action")), ["approve", "edit", "skip"]);
    assert.doesNotMatch(card.textContent, /listed twice/);
    assert.deepEqual(plain(t.w.JobBoredMorning.readyKeys()), { 3: true });
  });

  it("should fall back to the role id, and refuse the one-tap buttons, when no writer is loaded", () => {
    const t = mountWithWriter(null);
    const card = t.q('[data-morning-card][data-morning-item="twin"]');
    assert.match(card.textContent, /This role is listed twice in your Sheet\. Open it from Pipeline\./);
    assert.equal(card.querySelectorAll(".morning-card__acts button").length, 0);
  });
});

describe("W2-S5 · C-4: Today and the Brief point at Ready for what it holds", () => {
  it("should point Today's follow-ups at Ready, and stop claiming none are due", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "fu", kind: "follow-up", roleId: "posting:https://x.test/slipped", verbs: ["approve", "skip"], approveLabel: "Done" })] });
    const t = mountPage({ inbox });
    assert.equal(t.q('[data-region="today"] [data-today-band="follow-up"]') === null, true, "the band no longer holds that role");
    const pointer = t.q('[data-region="today"] [data-morning-pointer="follow-up"]');
    assert.ok(pointer);
    assert.equal(pointer.textContent, "1 follow-up in Ready for your approval");
    pointer.querySelector('[data-morning-jump="ready"]').click();
    assert.ok(t.document.activeElement === t.q("#morning-section-ready-title"));
  });

  it("should point the Brief's let-go list at Ready instead of saying nothing is cold", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "lg", kind: "let-go", roleId: "posting:https://x.test/cold", verbs: ["approve", "skip"], approveLabel: "Let it go" })] });
    const t = mountPage({ inbox });
    const letgo = t.q('[data-region="dawn"] [data-morning-section="letgo"]');
    assert.doesNotMatch(letgo.textContent, /Nothing to let go/);
    const pointer = letgo.querySelector('[data-morning-pointer="let-go"]');
    assert.ok(pointer);
    assert.equal(pointer.textContent, "1 role to let go in Ready for your approval");
    pointer.querySelector('[data-morning-jump="ready"]').click();
    assert.ok(t.document.activeElement === t.q("#morning-section-ready-title"));
  });

  it("should not point at skipped items", () => {
    const inbox = createInboxProvider({ items: [inboxItem({ id: "lg", kind: "let-go", state: "skipped", roleId: "posting:https://x.test/cold", verbs: ["restore"] })] });
    const t = mountPage({ inbox });
    assert.equal(t.q("[data-morning-pointer]") === null, true);
  });
});

describe("W2-S5 · one line of the discovery Summary on a card", () => {
  it("should show the row's Summary as one cut line, and nothing when the row has none", () => {
    const long = "Own the weekly growth model for a 40-person studio. " + "You will partner with product and marketing on experiments. ".repeat(5);
    const inbox = createInboxProvider({ items: [inboxItem(), inboxItem({ id: "ops", roleId: "posting:https://x.test/ops" })] });
    const t = mountPage({
      inbox,
      rows: (w) => {
        const rows = seededRows(w);
        rows[2] = { ...rows[2], summary: long };
        return rows;
      },
    });
    const about = t.q('[data-morning-card][data-morning-item="item-1"] [data-morning-about]');
    assert.ok(about);
    assert.ok(about.textContent.length <= 161, `one line, got ${about.textContent.length}`);
    assert.match(about.textContent, /^Own the weekly growth model/);
    assert.match(about.textContent, /…$/);
    assert.equal(t.q('[data-morning-card][data-morning-item="ops"] [data-morning-about]') === null, true);
  });
});

/* ------------------------------ Edit and the dossier's return ------------------------------ */

const CHROME_PAGE = REGIONS +
  '<section data-region="pipeline" id="region-pipeline" aria-label="Pipeline"></section>' +
  '<section data-region="leads" id="region-leads" aria-label="Leads"><h1 class="jbl-title">Leads</h1></section>' +
  '<section data-region="role" id="region-role" aria-label="Dossier"><h2 class="case__title-h">Role</h2></section>';

function mountWithChrome(inbox) {
  const env = createBoardEnv({ html: CHROME_PAGE });
  const w = env.window;
  const proto = Object.getPrototypeOf(env.document.body);
  if (typeof proto.prepend !== "function") proto.prepend = function (n) { this.insertBefore(n, this.firstChild); };
  w.history = { state: null, pushState() {}, replaceState() {}, back() {} };
  w.scrollY = 0;
  w.scrollTo = () => {};
  w.innerWidth = 1280;
  w.COMMAND_CENTER_CONFIG = {};
  const rows = seededRows(w);
  w.JobBored = { getPipelineJobs: () => rows, getSheetId: () => "sheet-1" };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => false };
  w.JobBoredInbox = inbox.provider;
  vm.runInNewContext(read("flowing-store.js"), w, { filename: "flowing-store.js" });
  vm.runInNewContext(read("flowing-chrome.js"), w, { filename: "flowing-chrome.js" });
  for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js"]) {
    vm.runInNewContext(read(f), w, { filename: f });
  }
  env.flush();
  emit(env, "jb:data:loaded", { generation: 1 });
  emit(env, "jb:pipeline:rendered");
  const tabs = [];
  env.document.addEventListener("jb:role:action", (e) => tabs.push({ ...e.detail }));
  return { ...env, w, q: (s) => env.document.querySelector(s), tabs };
}

/* What W1's provider does on Edit: open the role, then ask for the tab. */
function openLikeW1(t, key, tab) {
  t.w.JobBoredFlowing.openRole.set(String(key));
  t.w.setTimeout(() => t.document.dispatchEvent(new t.w.CustomEvent("jb:role:action", { detail: { action: "show-tab", tab, jobKey: String(key) } })), 0);
}

describe("W2-S5 · Edit opens the dossier on Drafts and closing comes back", () => {
  it("should send edit with the item's tab through act(), open the role and return focus to that Edit button", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountWithChrome(inbox);
    const edit = t.q('[data-morning-action="edit"][data-morning-item="item-1"]');
    edit.focus();
    edit.click();
    assert.deepEqual(plain(inbox.acts.map((a) => [a.itemId, a.verb, a.payload])), [["item-1", "edit", { tab: "drafts" }]]);
    openLikeW1(t, 2, inbox.acts[0].payload.tab);
    t.flush();
    assert.equal(t.document.body.getAttribute("data-jb-view"), "role");
    assert.equal(t.document.body.getAttribute("data-jb-view-origin"), "today");
    assert.deepEqual(t.tabs, [{ action: "show-tab", tab: "drafts", jobKey: "2" }]);
    inbox.answer(0, { ok: true, message: "Opened the role. Nothing was sent." });
    await settle(t);
    t.w.JobBoredFlowing.openRole.clear();
    t.flush();
    assert.equal(t.document.body.getAttribute("data-jb-view"), "today");
    assert.ok(t.document.activeElement === t.q('[data-morning-action="edit"][data-morning-item="item-1"]'));
  });

  it("should return focus to the Ready heading when the card is gone on close", async () => {
    const inbox = createInboxProvider({ items: [inboxItem()] });
    const t = mountWithChrome(inbox);
    const edit = t.q('[data-morning-action="edit"][data-morning-item="item-1"]');
    edit.focus();
    edit.click();
    openLikeW1(t, 2, "drafts");
    t.flush();
    inbox.answer(0, { ok: true });
    inbox.setItems([], t.document);
    await settle(t);
    t.w.JobBoredFlowing.openRole.clear();
    t.flush();
    assert.ok(t.document.activeElement === t.q("#morning-section-ready-title"));
  });

  it("should match the inbox opener by action and item in flowing-chrome.js", () => {
    assert.match(read("flowing-chrome.js"), /ae\.closest\("\[data-morning-action\]\[data-morning-item\]"\)/);
  });
});

/* ------------------------------ the sample provider ------------------------------ */

const fixtureJs = read("morning-inbox-fixture.js");

function previewRows() {
  const link = (slug) => `https://example.invalid/jobs/${slug}`;
  return [
    { status: "New", title: "Growth Analyst", company: "Northwind Studio", link: link("preview-growth-analyst"), fitScore: 9.1 },
    { status: "New", title: "Revenue Operations Lead", company: "Cedar Relay", link: link("preview-revenue-operations"), fitScore: 8.4 },
    { status: "Researching", title: "Market Operations Manager", company: "Harbor Array", link: link("preview-market-operations"), fitScore: 7.7 },
    { status: "Applied", title: "Customer Analytics Lead", company: "Fieldroom", link: link("preview-customer-analytics"), fitScore: 8.1 },
  ];
}

function runFixture({ config, existing = null, readyState = "complete" } = {}) {
  const env = createBoardEnv({ html: REGIONS });
  const w = env.window;
  env.document.readyState = readyState;
  w.COMMAND_CENTER_CONFIG = config;
  const rows = previewRows();
  w.JobBored = { getPipelineJobs: () => rows, getSheetId: () => "job-bored-workflow-preview-v1" };
  w.JBRoleWorkflow = { roleIdFor, enabled: () => true };
  const opened = [];
  w.JobBoredFlowing = { openRole: { set: (k) => opened.push(k) } };
  if (existing) w.JobBoredInbox = existing;
  vm.runInNewContext(read("morning-data.js"), w, { filename: "morning-data.js" });
  vm.runInNewContext(fixtureJs, w, { filename: "morning-inbox-fixture.js" });
  return { ...env, w, opened };
}

describe("W2-S5 · morning-inbox-fixture.js registers only where PLAN 4.1 allows", () => {
  it("should register with roleWorkflowFixture === true in the browser", () => {
    assert.ok(runFixture({ config: { roleWorkflowFixture: true } }).w.JobBoredInbox);
  });
  it("should not register in the Mac app, without the fixture switch, or over a real provider", () => {
    assert.equal(runFixture({ config: { roleWorkflowFixture: true, jobBoredRuntime: "desktop" } }).w.JobBoredInbox, undefined);
    assert.equal(runFixture({ config: { roleWorkflowFixture: "true" } }).w.JobBoredInbox, undefined);
    assert.equal(runFixture({ config: {} }).w.JobBoredInbox, undefined);
    const real = { version: 1, getState() {}, refresh() {}, act() {} };
    assert.equal(runFixture({ config: { roleWorkflowFixture: true }, existing: real }).w.JobBoredInbox, real);
  });
  it("should wait for DOMContentLoaded, when the config and every other provider have loaded", () => {
    const t = runFixture({ config: {}, readyState: "loading" });
    assert.equal(t.w.JobBoredInbox, undefined);
    t.w.COMMAND_CENTER_CONFIG = { roleWorkflowFixture: true };
    t.fire(t.document, "DOMContentLoaded");
    assert.ok(t.w.JobBoredInbox);
  });
  it("should be loaded after role-workflow-fixture.js and checked by typecheck:repo", () => {
    const html = read("index.html");
    const wf = html.indexOf('<script src="role-workflow-fixture.js" defer></script>');
    const mine = html.indexOf('<script src="morning-inbox-fixture.js" defer></script>');
    assert.ok(wf > 0 && mine > wf);
    assert.ok(JSON.parse(read("package.json")).scripts["typecheck:repo"].split(/\s+/).includes("morning-inbox-fixture.js"));
  });
});

describe("W2-S5 · the sample provider keeps the inbox contract and its promises", () => {
  /* UX Today take A: eight fictional items of the three kinds (the UX
     Today brief's fixture), all ready in the default preview state. */
  it("should pass the contract with eight items of the three kinds", () => {
    const t = runFixture({ config: { roleWorkflowFixture: true } });
    assertInboxProvider(t.w.JobBoredInbox);
    const st = t.w.JobBoredInbox.getState();
    assert.deepEqual(plain(st.items.map((i) => [i.kind, i.state, i.company])), [
      ["application", "ready", "Northwind Studio"],
      ["application", "ready", "Cedar Relay"],
      ["application", "ready", "Tidewater Labs"],
      ["application", "ready", "Alder & Finch"],
      ["application", "ready", "Brightloop"],
      ["follow-up", "ready", "Fieldroom"],
      ["follow-up", "ready", "Pinecrest Health"],
      ["let-go", "ready", "Harbor Array"],
    ]);
    assert.deepEqual([st.lastRun.found, st.lastRun.researched, st.lastRun.drafted], [5, 5, 5]);
    for (const i of st.items) assert.match(i.approveEffect, /nothing is saved to your Sheet or sent/);
    for (const i of st.items) assert.equal(i.sends, false);
  });

  it("should approve after a tick, offer an Undo that puts it back, and still pass the contract", async () => {
    const t = runFixture({ config: { roleWorkflowFixture: true } });
    const p = t.w.JobBoredInbox;
    let changes = 0;
    t.document.addEventListener("jb:inbox:changed", () => { changes += 1; });
    const pending = p.act("preview-inbox:growth-analyst", "approve");
    assert.equal(p.getState().items[0].state, "ready", "nothing happens before the tick");
    t.flush();
    const res = await pending;
    assert.equal(res.ok, true);
    assert.equal(res.message, "Approved. Nothing was sent.");
    assert.equal(p.getState().items[0].state, "approved");
    assertInboxProvider(p);
    const back = res.undo();
    t.flush();
    assert.equal((await back).ok, true);
    assert.equal(p.getState().items[0].state, "ready");
    assert.ok(changes >= 2);
  });

  it("should skip and restore, and open the role on Drafts for Edit", async () => {
    const t = runFixture({ config: { roleWorkflowFixture: true } });
    const p = t.w.JobBoredInbox;
    const skip = p.act("preview-inbox:customer-analytics", "skip");
    t.flush();
    assert.equal((await skip).ok, true);
    assert.equal(p.getState().items[5].state, "skipped");
    assert.deepEqual([...p.getState().items[5].verbs], ["restore"]);
    const restore = p.act("preview-inbox:customer-analytics", "restore");
    t.flush();
    assert.equal((await restore).ok, true);
    assert.equal(p.getState().items[5].state, "ready");
    const tabs = [];
    t.document.addEventListener("jb:role:action", (e) => tabs.push({ ...e.detail }));
    const edit = p.act("preview-inbox:growth-analyst", "edit", { tab: "drafts" });
    t.flush();
    assert.equal((await edit).ok, true);
    t.flush();
    assert.deepEqual(t.opened, ["0"]);
    assert.deepEqual(tabs, [{ action: "show-tab", tab: "drafts", jobKey: "0" }]);
  });

  it("should refuse a verb the item does not list", async () => {
    const t = runFixture({ config: { roleWorkflowFixture: true } });
    /* A follow-up lists no edit. */
    const res = await t.w.JobBoredInbox.act("preview-inbox:customer-analytics", "edit");
    assert.equal(res.ok, false);
  });

  it("should fill Ready with its cards on the preview rows, one card per role", () => {
    const env = createBoardEnv({ html: REGIONS });
    const w = env.window;
    w.COMMAND_CENTER_CONFIG = { roleWorkflowFixture: true };
    const rows = previewRows();
    w.JobBored = { getPipelineJobs: () => rows, getSheetId: () => "job-bored-workflow-preview-v1" };
    w.JBRoleWorkflow = { roleIdFor, enabled: () => true };
    w.JobBoredFlowing = { openRole: { set() {} } };
    for (const f of ["dawn-data.js", "dawn.js", "today-data.js", "today.js", "morning-data.js", "morning.js", "morning-inbox-fixture.js"]) {
      vm.runInNewContext(read(f), w, { filename: f });
    }
    env.flush();
    emit(env, "jb:data:loaded", { generation: 1 });
    emit(env, "jb:pipeline:rendered");
    const cards = env.document.querySelectorAll('[data-morning-section="ready"] [data-morning-card]');
    /* The four preview rows each hold one card (in kind order: two
       applications, the follow-up, the let-go); the four sample roles the
       preview Sheet lacks are drawn unmatched (no role). */
    assert.deepEqual(cards.map((c) => c.getAttribute("data-morning-role")).filter(Boolean), ["0", "1", "3", "2"]);
    assert.equal(cards.length, 8);
    const roles = env.document.querySelectorAll("[data-morning-card]").map((n) => n.getAttribute("data-morning-role")).filter(Boolean);
    assert.deepEqual(roles.filter((k, i) => roles.indexOf(k) !== i), []);
  });
});
