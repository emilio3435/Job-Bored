/**
 * W2-S1 — one ownership function for the morning page.
 * JobBoredToday.data.getOwnership decides which section owns each Sheet row
 * (ready, needs, fresh, letgo, or none) by what the row is, never by a
 * display cap. Data only: nothing here renders.
 * Dates are local calendar dates; "now" is Wed 2026-05-20, noon local.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const dawnDataSrc = readFileSync(join(repoRoot, "dawn-data.js"), "utf8");
const todayDataSrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");

const NOW = new Date(2026, 4, 20, 12, 0, 0);

/** The live page loads dawn-data.js before today-data.js; the cold rule
 *  lives in dawn-data.js, so both run in one context. */
function load({ withDawn = true } = {}) {
  const doc = { implementation: null, getElementById: () => null, querySelectorAll: () => [] };
  const win = {};
  const ctx = { window: win, document: doc, Date, Number, Object, String, parseInt, console };
  if (withDawn) vm.runInNewContext(dawnDataSrc, ctx);
  vm.runInNewContext(todayDataSrc, ctx);
  return win.JobBoredToday.data;
}

function row(over) {
  return { status: "New", title: "Role", company: "Co", link: "", appliedDate: "", followUpDate: "", lastHeardFrom: "", responseFlag: "", fitScore: null, ...over };
}

/* One row per owner, plus rows that have none. Index = jobKey. */
const ROWS = [
  row({ status: "New", company: "Fresh", fitScore: 8 }),                                              // 0 fresh
  row({ status: "New", company: "New with reply", responseFlag: "Yes", lastHeardFrom: "2026-05-18" }), // 1 needs (reply)
  row({ status: "Applied", company: "Cold", appliedDate: "2026-03-20" }),                             // 2 letgo
  row({ status: "Applied", company: "Slipped", appliedDate: "2026-04-01", followUpDate: "2026-05-10" }), // 3 needs (follow-up)
  row({ status: "Interviewing", company: "Far out", followUpDate: "2026-06-10" }),                     // 4 none
  row({ status: "Rejected", company: "Archived", fitScore: 9 }),                                      // 5 none (archived)
  row({ status: "New", company: "Dismissed", fitScore: 9, dismissedAt: "2026-05-19" }),               // 6 none (dismissed)
  row({ status: "Researching", company: "Unscored" }),                                                // 7 fresh
];

const keysOf = (items) => Array.from(items, (it) => String(it.jobKey));

describe("W2-S1 · getOwnership is published", () => {
  it("should publish getOwnership, NEEDS_BANDS and OWNERS on JobBoredToday.data", () => {
    const data = load();
    assert.equal(typeof data.getOwnership, "function");
    assert.deepEqual(Array.from(data.NEEDS_BANDS), ["reply", "prep", "follow-up", "due", "offer", "stale"]);
    assert.deepEqual(Array.from(data.OWNERS), ["ready", "needs", "fresh", "letgo"]);
  });
});

describe("W2-S1 · one owner per row", () => {
  const data = load();
  const own = data.getOwnership({ jobs: ROWS, now: NOW });

  it("should give each row the owner its kind decides", () => {
    assert.deepEqual({ ...own.byKey }, { 0: "fresh", 1: "needs", 2: "letgo", 3: "needs", 7: "fresh" });
  });

  it("should list every owned key in exactly one list", () => {
    const lists = [own.readyKeys, keysOf(own.needs.items), own.freshKeys, own.letGoKeys].map((l) => Array.from(l));
    const all = lists.flat();
    assert.equal(new Set(all).size, all.length, "no key in two lists");
    assert.deepEqual(all.slice().sort(), Object.keys(own.byKey).sort(), "lists and byKey agree");
    for (const [key, owner] of Object.entries(own.byKey)) {
      const list = { ready: own.readyKeys, needs: keysOf(own.needs.items), fresh: own.freshKeys, letgo: own.letGoKeys }[owner];
      assert.ok(Array.from(list).includes(key), `${key} is in the ${owner} list`);
    }
  });

  it("should file a New row with a logged reply under needs, not fresh", () => {
    assert.equal(own.byKey["1"], "needs");
    assert.equal(own.needs.items.find((it) => String(it.jobKey) === "1").reason, "reply");
    assert.equal(Array.from(own.freshKeys).includes("1"), false);
  });

  it("should file a cold application under letgo", () => {
    assert.equal(own.byKey["2"], "letgo");
    assert.deepEqual(Array.from(own.letGoKeys), ["2"]);
  });

  it("should give archived, dismissed and no-action rows no owner", () => {
    for (const key of ["4", "5", "6"]) assert.equal(own.byKey[key], undefined, `row ${key}`);
  });

  it("should order fresh roles best fit first, unscored last", () => {
    assert.deepEqual(Array.from(own.freshKeys), ["0", "7"]);
  });

  it("should make totals equal the list lengths", () => {
    assert.deepEqual({ ...own.totals }, {
      ready: own.readyKeys.length,
      needs: own.needs.items.length,
      fresh: own.freshKeys.length,
      letgo: own.letGoKeys.length,
    });
    const countSum = Object.values(own.needs.counts).reduce((a, b) => a + b, 0);
    assert.equal(countSum, own.totals.needs, "needs counts add up to the cards drawn from them");
    assert.deepEqual(Object.keys(own.needs.counts), Array.from(data.NEEDS_BANDS));
  });

  it("should keep the unchanged Today item shape on needs items", () => {
    const item = own.needs.items[0];
    for (const field of ["jobKey", "title", "company", "stage", "reason", "rank", "headline", "detail", "action", "more"]) {
      assert.ok(field in item, `needs item has ${field}`);
    }
    assert.equal(own.needs.items.some((it) => it.reason === "fit"), false, "no fit item in needs");
  });

  it("should stamp generatedAt from now", () => {
    assert.equal(own.generatedAt, NOW.toISOString());
  });
});

describe("W2-S1 · readyKeys wins", () => {
  const data = load();

  it("should hand fresh, needs and letgo rows to ready when the inbox holds them", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 0: true, 1: true, 2: true } });
    assert.equal(own.byKey["0"], "ready");
    assert.equal(own.byKey["1"], "ready");
    assert.equal(own.byKey["2"], "ready");
    assert.deepEqual(Array.from(own.readyKeys), ["0", "1", "2"]);
    assert.deepEqual(keysOf(own.needs.items), ["3"]);
    assert.deepEqual(Array.from(own.freshKeys), ["7"]);
    assert.deepEqual(Array.from(own.letGoKeys), []);
    assert.equal(own.needs.counts.reply, 0, "a ready-owned reply is not counted under needs");
    assert.deepEqual({ ...own.totals }, { ready: 3, needs: 1, fresh: 1, letgo: 0 });
  });

  it("should accept readyKeys as an array of keys", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: [0, "3"] });
    assert.deepEqual(Array.from(own.readyKeys), ["0", "3"]);
  });

  it("should not give archived or dismissed rows to ready", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 5: true, 6: true } });
    assert.equal(own.byKey["5"], undefined);
    assert.equal(own.byKey["6"], undefined);
    assert.deepEqual(Array.from(own.readyKeys), []);
  });

  it("should ignore keys with no row", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 99: true } });
    assert.deepEqual(Array.from(own.readyKeys), []);
  });
});

describe("W2-S1 · a reply on a role the inbox holds shows exactly once (F16)", () => {
  const data = load();
  /** Where the "They replied" line would be drawn: on a ready card (urgent)
   *  or as a needs item. */
  function replyLines(own, key) {
    let n = 0;
    if (own.urgent[key] && own.urgent[key].reason === "reply") n += 1;
    n += own.needs.items.filter((it) => String(it.jobKey) === key && it.reason === "reply").length;
    return n;
  }

  it("should keep an open ready role in ready and carry the reply as its urgent line", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 1: true } });
    assert.equal(own.byKey["1"], "ready");
    assert.equal(own.urgent["1"].reason, "reply");
    assert.equal(own.urgent["1"].headline, "They replied — you owe an answer");
    assert.equal(replyLines(own, "1"), 1);
  });

  it("should send a skipped role with a reply to needs, so the reply stays in Needs you today", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 1: "skipped" } });
    assert.equal(own.byKey["1"], "needs");
    assert.equal(own.urgent["1"], undefined);
    assert.equal(Array.from(own.readyKeys).includes("1"), false);
    assert.equal(replyLines(own, "1"), 1);
  });

  it("should keep a skipped role with nothing urgent in ready, so it is not drawn again in fresh", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 0: "skipped" } });
    assert.equal(own.byKey["0"], "ready");
    assert.equal(own.urgent["0"], undefined);
    assert.equal(Array.from(own.freshKeys).includes("0"), false);
  });

  it("should give a ready role with no Today reason no urgent line", () => {
    const own = data.getOwnership({ jobs: ROWS, now: NOW, readyKeys: { 0: true } });
    assert.deepEqual({ ...own.urgent }, {});
  });
});

describe("W2-S1 · no cap decides ownership", () => {
  const data = load();
  const quiet = [];
  for (let i = 0; i < 12; i += 1) {
    // Applied 20 days ago, no follow-up: quiet, not yet cold (30 days).
    quiet.push(row({ status: "Applied", company: `Quiet ${i}`, appliedDate: "2026-04-30" }));
  }

  it("should list all 12 quiet applications under needs", () => {
    const own = data.getOwnership({ jobs: quiet, now: NOW });
    assert.equal(own.needs.items.length, 12);
    assert.equal(own.needs.counts.stale, 12);
    assert.equal(own.totals.needs, 12);
    assert.ok(own.needs.items.every((it) => it.reason === "stale"));
  });

  it("should file the 8th-ranked New row with a reply once, under needs", () => {
    const rows = quiet.slice(0, 7).map((r) => ({ ...r, appliedDate: "2026-04-01", followUpDate: "2026-05-01" })); // 7 slipped follow-ups
    rows.push(row({ status: "New", company: "Late reply", responseFlag: "Yes" }));
    const own = data.getOwnership({ jobs: rows, now: NOW });
    assert.equal(own.byKey["7"], "needs");
    assert.equal(Array.from(own.freshKeys).includes("7"), false);
    assert.equal(own.needs.items.length, 8);
  });
});

describe("W2-S1 · without dawn-data.js", () => {
  it("should still classify needs and fresh, and leave a cold application in needs", () => {
    const own = load({ withDawn: false }).getOwnership({ jobs: ROWS, now: NOW });
    assert.equal(own.byKey["0"], "fresh");
    assert.equal(own.byKey["1"], "needs");
    // The cold rule lives in dawn-data.js; without it Today keeps the row as
    // a quiet application, as getTodayQueue always has. Still one owner.
    assert.equal(own.byKey["2"], "needs");
    assert.equal(own.needs.items.find((it) => String(it.jobKey) === "2").reason, "stale");
    assert.deepEqual(Array.from(own.letGoKeys), []);
  });
});

describe("W2-S1 · getTodayQueue gains bands and excludeKeys", () => {
  const data = load();

  it("should keep only the named bands while counting every band", () => {
    const q = data.getTodayQueue({ jobs: ROWS, now: NOW, bands: data.NEEDS_BANDS });
    assert.equal(q.items.some((it) => it.reason === "fit"), false);
    assert.equal(q.counts.fit, 2, "fit rows are still counted");
    assert.deepEqual(keysOf(q.items).sort(), ["1", "3"]);
  });

  it("should neither list nor count excluded rows", () => {
    const q = data.getTodayQueue({ jobs: ROWS, now: NOW, excludeKeys: ["1", 0] });
    assert.deepEqual(keysOf(q.items).sort(), ["3", "7"]);
    assert.equal(q.counts.reply, 0);
    assert.equal(q.counts.fit, 1);
  });

  it("should return the same queue as before when neither option is given", () => {
    const plain = data.getTodayQueue({ jobs: ROWS, now: NOW });
    const empty = data.getTodayQueue({ jobs: ROWS, now: NOW, excludeKeys: [], bands: undefined });
    assert.deepEqual(keysOf(plain.items), ["1", "3", "0", "7"]);
    assert.deepEqual(JSON.parse(JSON.stringify(empty)), JSON.parse(JSON.stringify(plain)));
  });
});
