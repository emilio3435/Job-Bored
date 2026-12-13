/**
 * W1-PROV · inbox-controls.js draws only the run controls and the
 * Sheet-save problems into <div data-morning-slot="inbox-controls">.
 *
 * No DOM library ships with this repo, so the slot is a small stand-in
 * that keeps the markup the script writes and hands its click and change
 * listeners an element read from that markup. The markup is the contract
 * here: the hooks data-inbox-run, data-inbox-prepare-now and
 * data-inbox-nightly, plain text, no card of W2's.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../inbox-controls.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../inbox.css", import.meta.url), "utf8");

function attrsOf(tag) {
  const attrs = {};
  for (const m of Array.from(tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g)).slice(1)) attrs[m[1]] = m[2] ?? "";
  return attrs;
}

/** An element read from the slot's markup: enough for closest/hasAttribute/getAttribute. */
function element(tag, extra = {}) {
  const attrs = attrsOf(tag);
  const el = {
    tagName: tag.match(/^<(\w+)/)[1].toUpperCase(),
    disabled: "disabled" in attrs,
    checked: "checked" in attrs,
    hasAttribute: (name) => name in attrs,
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    closest: (sel) => (sel === "button" && el.tagName === "BUTTON" ? el : null),
    ...extra,
  };
  return el;
}

function fakeSlot() {
  const listeners = {};
  const slot = {
    innerHTML: "",
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    contains: () => false,
    querySelector: () => null,
    find(hook) {
      const tags = this.innerHTML.match(/<(button|input|a)\b[^>]*>/g) || [];
      const tag = tags.find((t) => new RegExp(`\\s${hook}(=|[\\s>])`).test(t));
      return tag ? element(tag) : null;
    },
    fire(type, target) { for (const fn of listeners[type] || []) fn({ target }); },
    text() { return this.innerHTML.replace(/<\/?span\b[^>]*>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); },
  };
  return slot;
}

function harness({ available = true, incidents = [], lastRun = null, settings = null } = {}) {
  const slot = fakeSlot();
  const document = new EventTarget();
  document.readyState = "complete";
  document.activeElement = null;
  document.querySelectorAll = (sel) => (sel === '[data-morning-slot="inbox-controls"]' ? [slot] : []);
  const calls = { prepare: 0, nightly: [], putBack: [], dismiss: [], settings: 0 };
  let open = incidents.slice();
  const window = {
    document, setTimeout: (fn) => fn(), clearTimeout() {},
    JobBoredInbox: {
      version: 1,
      getState: () => ({ status: "ready", applications: available ? "ok" : "unavailable", items: [], ...(lastRun ? { lastRun } : {}) }),
      refresh: async () => {},
      act: async () => ({ ok: true }),
      runs: {
        available: () => available,
        unavailableReason: () => "JobBored's local helper is not running, so prepared applications are not shown. Follow-ups and let-go still work.",
        prepareNow: async () => { calls.prepare += 1; return { ok: true, message: "Working on 2 roles." }; },
        getRunLog: async () => ({ ok: true, run: { id: "r1" }, events: [{ at: "2026-12-11T08:00:00.000Z", message: "Chose 2 of 9 new roles (fit 7 or higher)." }] }),
        getSettings: async () => { calls.settings += 1; return settings || { ok: true, settings: { nightly: false } }; },
        setNightly: async (on) => { calls.nightly.push(on); return { ok: true, settings: { nightly: on } }; },
      },
    },
    JobBoredApp: {
      sheetsWrite: {
        listWriteIncidents: () => open,
        putBackWriteIncident: async (id) => { calls.putBack.push(id); open = open.filter((i) => i.id !== id); return { ok: true }; },
        dismissWriteIncident: (id) => { calls.dismiss.push(id); open = open.filter((i) => i.id !== id); return true; },
      },
    },
  };
  const context = vm.createContext({ window, document, console });
  vm.runInContext(source, context, { filename: "inbox-controls.js" });
  return { window, document, slot, calls, settle: () => new Promise((r) => setImmediate(r)) };
}

const INCIDENT = {
  id: "wi-1", status: "open", sheetId: "sheet-1", canPutBack: true,
  intended: { company: "Acme", title: "Alpha Engineer" },
  landed: { row: 2, company: "Globex", title: "Beta Engineer" },
  cells: [{ column: "R", wrote: "2026-12-11", lastSeen: "" }, { column: "P", wrote: "2026-12-18", lastSeen: "2026-12-03" }],
};

describe("W1-PROV · inbox-controls.js run controls", () => {
  it("draws Prepare now, the last run, the log toggle and the nightly switch into the morning slot, and no card", async () => {
    const h = harness({ lastRun: { status: "ok", found: 2, researched: 2, drafted: 0, finishedAt: "2026-12-11T08:30:00.000Z" } });
    await h.settle();
    const markup = h.slot.innerHTML;
    assert.match(markup, /data-inbox-run\b/);
    assert.ok(h.slot.find("data-inbox-prepare-now"), "Prepare now has its hook");
    const nightly = h.slot.find("data-inbox-nightly");
    assert.ok(nightly, "the nightly switch has its hook");
    assert.equal(nightly.getAttribute("role"), "switch");
    assert.equal(nightly.checked, false, "off until the owner turns it on (S-1)");
    assert.match(h.slot.text(), /Prepare now/);
    assert.match(h.slot.text(), /Last run [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M: 2 roles chosen\. 2 researched\./);
    // The switch says what the night does (D-2): weekday search, then preparing; never a submit.
    assert.match(h.slot.text(), /Find and prepare roles overnight/);
    assert.match(h.slot.text(), /looks for new roles on weekday nights after 2 AM/);
    assert.match(h.slot.text(), /then prepares the best ones\. It never submits anything\./);
    assert.doesNotMatch(h.slot.text(), /never changes your Sheet/, "the search adds rows, so the copy must not promise otherwise");
    assert.doesNotMatch(markup, /data-morning-item|data-inbox-item|data-inbox-action/, "cards are W2's");
    // One solid primary per group (REPAINT-CONTRACT): the controls add none.
    assert.doesNotMatch(markup, /jb-btn--primary/);
  });

  it("Prepare now asks the provider once and shows its answer; the log opens with the run's lines", async () => {
    const h = harness({ lastRun: { status: "ok", found: 2, researched: 2, drafted: 0 } });
    await h.settle();
    h.slot.fire("click", h.slot.find("data-inbox-prepare-now"));
    await h.settle();
    assert.equal(h.calls.prepare, 1);
    assert.match(h.slot.text(), /Working on 2 roles\./);
    h.slot.fire("click", h.slot.find("data-inbox-log-toggle"));
    await h.settle();
    assert.match(h.slot.text(), /Chose 2 of 9 new roles/);
    assert.equal(h.slot.find("data-inbox-log-toggle").getAttribute("aria-expanded"), "true");
  });

  it("autopilot-w1-train-B5: an inbox reset (sign-out) closes the open log and forgets its lines", async () => {
    const h = harness({ lastRun: { status: "ok", found: 2, researched: 2, drafted: 0 } });
    await h.settle();
    h.slot.fire("click", h.slot.find("data-inbox-log-toggle"));
    await h.settle();
    assert.match(h.slot.text(), /Chose 2 of 9 new roles/);
    h.document.dispatchEvent(new Event("jb:inbox:reset"));
    await h.settle();
    assert.doesNotMatch(h.slot.text(), /Chose 2 of 9 new roles/, "the log's lines are gone");
    assert.equal(h.slot.find("data-inbox-log-toggle").getAttribute("aria-expanded"), "false");
  });

  it("the nightly switch saves the owner's choice", async () => {
    const h = harness();
    await h.settle();
    const sw = h.slot.find("data-inbox-nightly");
    sw.checked = true;
    h.slot.fire("change", sw);
    await h.settle();
    assert.deepEqual(h.calls.nightly, [true]);
    assert.equal(h.slot.find("data-inbox-nightly").checked, true);
    assert.match(h.slot.text(), /Overnight search and preparing is on\./);
    assert.match(h.slot.text(), /On\. On weekday nights after 2 AM, while this Mac is awake, JobBored looks for new roles and adds them to your Sheet, then prepares the best ones\. Weekend nights only prepare\. It never submits anything\./);
  });

  it("with the helper down: no Prepare now, one plain line, and the switch is not offered", async () => {
    const h = harness({ available: false });
    await h.settle();
    assert.equal(h.slot.find("data-inbox-prepare-now"), null);
    assert.equal(h.slot.find("data-inbox-nightly"), null);
    assert.match(h.slot.text(), /local helper is not running/);
    assert.match(h.slot.innerHTML, /data-inbox-run\b/, "the run hook stays so the section is findable");
  });
});

describe("W1-PROV · inbox-controls.js Sheet-save problems", () => {
  it("lists an open incident with company, title, row, columns and values, and offers Put back and Dismiss", async () => {
    const h = harness({ available: false, incidents: [INCIDENT] });
    await h.settle();
    const text = h.slot.text();
    assert.match(text, /A save landed on the wrong row/);
    assert.match(text, /meant for Acme, Alpha Engineer landed on row 2 \(Globex, Beta Engineer\)/);
    assert.match(text, /Last contact set to “2026-12-11”, Follow-up Date set to “2026-12-18”/);
    assert.ok(h.slot.find('data-inbox-incident-put-back="wi-1"'));
    assert.match(h.slot.innerHTML, /href="https:\/\/docs\.google\.com\/spreadsheets\/d\/sheet-1\/edit" target="_blank" rel="noopener noreferrer"/);
    h.slot.fire("click", h.slot.find('data-inbox-incident-put-back="wi-1"'));
    await h.settle();
    assert.deepEqual(h.calls.putBack, ["wi-1"]);
    assert.doesNotMatch(h.slot.text(), /landed on the wrong row/, "a settled incident leaves the list");
  });

  it("an incident whose earlier values are unknown offers no Put back; Dismiss settles it", async () => {
    const h = harness({ incidents: [{ ...INCIDENT, id: "wi-2", canPutBack: false }] });
    await h.settle();
    assert.equal(h.slot.find("data-inbox-incident-put-back"), null);
    assert.match(h.slot.text(), /check that row in your Sheet/);
    h.slot.fire("click", h.slot.find('data-inbox-incident-dismiss="wi-2"'));
    await h.settle();
    assert.deepEqual(h.calls.dismiss, ["wi-2"]);
  });

  it("a new incident redraws the slot on jb:write:incident", async () => {
    const h = harness();
    await h.settle();
    assert.doesNotMatch(h.slot.text(), /wrong row/);
    h.window.JobBoredApp.sheetsWrite.listWriteIncidents = () => [INCIDENT];
    h.document.dispatchEvent(new Event("jb:write:incident"));
    assert.match(h.slot.text(), /A save landed on the wrong row/);
  });

  it("escapes Sheet text it draws", async () => {
    const h = harness({ incidents: [{ ...INCIDENT, intended: { company: "<img src=x onerror=alert(1)>", title: "T" } }] });
    await h.settle();
    assert.doesNotMatch(h.slot.innerHTML, /<img/);
    assert.match(h.slot.innerHTML, /&lt;img/);
  });
});

describe("W1-PROV · inbox.css", () => {
  it("styles only its own classes, with tokens and no colour literals", () => {
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(code, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    const selectors = code.match(/^[^{}@]+(?=\{)/gm).join(",").split(",").map((s) => s.trim()).filter(Boolean);
    for (const sel of selectors) assert.match(sel, /^\.jb-inbox-controls/, `${sel} is a jb-inbox-controls rule`);
  });
});

describe("W1-INT · a refused settings read is not retried in a loop", () => {
  it("asks once, then waits, however often the slot is drawn again", async () => {
    const h = harness({ settings: { ok: false, reason: "The local helper answered HTTP 404." } });
    for (let i = 0; i < 10; i++) {
      h.document.dispatchEvent(new Event("jb:inbox:changed"));
      await h.settle();
    }
    assert.equal(h.calls.settings, 1, "one request, not one per render");
    assert.ok(h.slot.find("data-inbox-nightly"), "the switch is still drawn");
  });
});
