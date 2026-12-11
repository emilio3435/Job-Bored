/**
 * BRIEF-MOVES — the Daily Brief's own sections, which Today does not show:
 *   leads     untouched roles, freshest first (apply early)
 *   recap     what changed since the last visit
 *   momentum  this week's actions against the user's goals
 *   letGo     applications with no reply for 30+ days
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
const dawnRendererSrc = readFileSync(join(repoRoot, "dawn.js"), "utf8");

const NOW = new Date(2026, 4, 20, 12, 0, 0); // Wed May 20 2026, local

function textElement(text) {
  return { textContent: String(text || "") };
}

/** A kanban card with the data-* attributes pipeline-render.js writes. */
function card({ key, stage, title = `Role ${key}`, company = `Co ${key}`, ...attrs }) {
  const map = {
    "data-stable-key": key,
    "data-index": key,
    "data-fit": attrs.fit != null ? String(attrs.fit) : null,
    "data-found-at": attrs.found || null,
    "data-posted-at": attrs.posted || null,
    "data-applied-at": attrs.applied || null,
    "data-follow-up": attrs.followUp || null,
    "data-last-contact": attrs.lastContact || null,
    "data-replied": attrs.replied || null,
    "data-salary": attrs.salary || null,
    "data-source": attrs.source || null,
  };
  return {
    className: `kanban-card kanban-card--stage-${stage}`,
    getAttribute: (n) => (Object.prototype.hasOwnProperty.call(map, n) ? map[n] : null),
    querySelector: (sel) =>
      sel === ".kanban-card__title" ? textElement(title) : sel === ".kanban-card__company" ? textElement(company) : null,
  };
}

function docOf(cards) {
  return {
    implementation: null,
    getElementById: () => null,
    querySelectorAll: (sel) => (sel === ".kanban-card[data-stable-key]" ? cards : []),
  };
}

function load(doc, extra = []) {
  const win = {};
  const ctx = { window: win, document: doc, Date, Number, Object, String, parseInt, console };
  vm.runInNewContext(dawnDataSrc, ctx);
  for (const src of extra) vm.runInNewContext(src, ctx);
  return win.JobBoredDawn.data;
}

function brief(cards, opts = {}) {
  const doc = docOf(cards);
  return load(doc).getDawnViewModel({ doc, now: NOW, ...opts });
}

describe("BRIEF-MOVES · freshness", () => {
  const api = load(docOf([]));

  it("should prefer the posting date and call a 1-day-old posting fresh", () => {
    const f = api.freshnessOf({ postedAt: "2026-05-19", foundAt: "2026-05-10" }, NOW);
    assert.equal(f.bucket, "fresh");
    assert.equal(f.basis, "posted");
    assert.equal(f.label, "Posted yesterday");
  });

  it("should fall back to Date Found and say so", () => {
    const f = api.freshnessOf({ foundAt: "2026-05-15" }, NOW);
    assert.equal(f.bucket, "aging");
    assert.equal(f.basis, "found");
    assert.equal(f.label, "Found 5 days ago");
  });

  it("should mark a posting older than a week late, and no date unknown", () => {
    assert.equal(api.freshnessOf({ postedAt: "2026-05-08" }, NOW).bucket, "late");
    assert.equal(api.freshnessOf({}, NOW).bucket, "unknown");
  });

  it("should read a date-only value as a local date, not UTC midnight", () => {
    assert.equal(api.freshnessOf({ postedAt: "2026-05-20" }, NOW).label, "Posted today");
  });
});

describe("BRIEF-MOVES · leads are untouched roles, freshest first", () => {
  const vmodel = brief([
    card({ key: "1", stage: "new", fit: 9, found: "2026-05-12" }),          // late, strong
    card({ key: "2", stage: "new", fit: 7, posted: "2026-05-19" }),         // fresh
    card({ key: "3", stage: "researching", fit: 9, posted: "2026-05-18" }), // fresh, stronger
    card({ key: "4", stage: "new", fit: 3, posted: "2026-05-20" }),         // fresh but low fit
    card({ key: "5", stage: "new", fit: 8, found: "2026-05-16" }),          // aging
    card({ key: "6", stage: "applied", fit: 10, posted: "2026-05-20" }),    // Today's job, not a lead
    card({ key: "7", stage: "interviewing", fit: 10 }),
  ]);

  it("should rank fresh before aging before late, better fit first inside a band, low fit last", () => {
    assert.deepEqual(Array.from(vmodel.leads).map((l) => l.key), ["3", "2", "5", "1", "4"]);
  });

  it("should leave roles you already applied to for Today", () => {
    assert.equal(vmodel.leads.some((l) => l.key === "6" || l.key === "7"), false);
  });

  it("should carry age, fit, salary and source facts with the pipeline's fit zones", () => {
    const v = brief([card({ key: "9", stage: "new", fit: 8, posted: "2026-05-19", salary: "$180k", source: "Greenhouse" })]);
    const facts = Object.fromEntries(v.leads[0].facts.map((f) => [f.label, f]));
    assert.equal(facts.POSTED.value, "yesterday");
    assert.equal(facts.FIT.value, "8/10");
    assert.equal(facts.FIT.tone, "fit-high");
    assert.equal(facts.SALARY.value, "$180k");
    assert.equal(facts.SOURCE.value, "Greenhouse");
    assert.equal(v.leads[0].freshness.chip, "Fresh");
  });
});

describe("BRIEF-MOVES · leads do not repeat Today (TR-14 superseded)", () => {
  it("should not pull an owed reply into the lead carousel; Today shows it", () => {
    const todaySrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");
    const cards = [
      card({ key: "0", stage: "new", fit: 10, title: "Shiny", company: "Echo" }),
      card({ key: "1", stage: "applied", fit: 2, replied: "Yes", title: "Replied", company: "Acme" }),
    ];
    const doc = docOf(cards);
    const v = load(doc, [todaySrc]).getDawnViewModel({ doc, now: NOW });
    assert.deepEqual(Array.from(v.leads).map((l) => l.company), ["Echo"]);
  });
});

describe("BRIEF-MOVES · this week's moves", () => {
  const cards = [
    card({ key: "1", stage: "applied", applied: "2026-05-18" }), // Mon this week
    card({ key: "2", stage: "applied", applied: "2026-05-20" }),
    card({ key: "3", stage: "applied", applied: "2026-05-15" }), // last week
    card({ key: "4", stage: "applied", applied: "2026-05-01", lastContact: "2026-05-19" }),
    card({ key: "5", stage: "rejected", applied: "2026-05-19" }), // a rejection still counts as an application sent
  ];

  it("should count applications and logged contacts from Monday, and last week's totals", () => {
    const m = brief(cards).momentum;
    const byKey = Object.fromEntries(m.items.map((i) => [i.key, i]));
    assert.equal(byKey.applied.done, 3);
    assert.equal(byKey.applied.lastWeek, 1);
    assert.equal(byKey.followUps.done, 1);
    assert.equal(m.activeDays, 3);
  });

  it("should use the user's goals and say when they are met", () => {
    const m = brief(cards, { goals: { applied: 3, followUps: 1 } }).momentum;
    assert.equal(m.allMet, true);
    assert.match(m.message, /goals met/);
  });

  it("should fall back to default goals for junk input", () => {
    const m = brief(cards, { goals: { applied: "lots", followUps: -2 } }).momentum;
    assert.deepEqual({ ...m.goals }, { applied: 5, followUps: 3 });
    assert.match(m.message, /2 more applications to your goal/);
  });
});

describe("BRIEF-MOVES · let these go", () => {
  const v = brief([
    card({ key: "1", stage: "applied", applied: "2026-04-10" }),                              // 40 days, cold
    card({ key: "2", stage: "applied", applied: "2026-03-01" }),                              // 80 days, colder
    card({ key: "3", stage: "applied", applied: "2026-04-10", replied: "Yes" }),              // replied
    card({ key: "4", stage: "applied", applied: "2026-04-10", lastContact: "2026-05-10" }),   // recent contact
    card({ key: "5", stage: "applied", applied: "2026-04-10", followUp: "2026-05-25" }),      // follow-up ahead
    card({ key: "6", stage: "applied", applied: "2026-05-10" }),                              // only 10 days
    card({ key: "7", stage: "phone-screen", applied: "2026-03-01" }),                         // in process
  ]);

  it("should list only silent applications past 30 days, oldest first", () => {
    assert.deepEqual(Array.from(v.letGo.items).map((i) => i.key), ["2", "1"]);
    assert.equal(v.letGo.total, 2);
    assert.equal(v.letGo.items[1].detail, "Applied 40 days ago · no reply");
  });
});

describe("BRIEF-MOVES · since you last looked", () => {
  const lastSeen = new Date(2026, 4, 19, 9, 0, 0).getTime();
  const cards = [
    card({ key: "1", stage: "new", fit: 9, found: "2026-05-20" }),              // after visit
    card({ key: "2", stage: "new", fit: 6, found: "2026-05-19" }),              // same day as visit, date-only: seen
    card({ key: "3", stage: "new", fit: 7, found: "2026-05-19T15:00:00" }),     // same day, later time: new
    card({ key: "4", stage: "applied", found: "2026-05-20" }),                  // already moved on
    card({ key: "5", stage: "applied", replied: "Yes", lastContact: "2026-05-20" }),
  ];

  it("should count roles and replies that landed after the last visit", () => {
    const r = brief(cards, { lastSeenMs: lastSeen }).recap;
    assert.equal(r.newCount, 2);
    assert.deepEqual(Array.from(r.top).map((t) => t.key), ["1", "3"]);
    assert.equal(r.strongCount, 1);
    assert.equal(r.replyCount, 1);
    assert.equal(r.sinceLabel, "since yesterday");
  });

  it("should look back one day on a first visit", () => {
    const r = brief(cards).recap;
    assert.equal(r.sinceLabel, "in the last day");
  });

  it("should put the recap and the week in the deck", () => {
    const v = brief(cards, { lastSeenMs: lastSeen });
    assert.match(v.deckCopy, /^2 new roles since yesterday · 1 reply logged/);
    assert.match(v.deckCopy, /of 5 applications this week\.$/);
  });
});

describe("BRIEF-MOVES · renderer", () => {
  it("should drop the counts grid and stage funnel that repeated the board", () => {
    assert.equal(dawnRendererSrc.includes("BY THE NUMBERS"), false);
    assert.equal(dawnRendererSrc.includes("PIPELINE · IN STAGE NOW"), false);
    assert.equal(dawnRendererSrc.includes("Lead with these"), false);
  });

  it("should render the recap, the week and the let-go list", () => {
    assert.ok(dawnRendererSrc.includes("recapHtml(vm.recap)"));
    assert.ok(dawnRendererSrc.includes("momentumHtml(vm.momentum)"));
    assert.ok(dawnRendererSrc.includes("letGoHtml(vm.letGo)"));
    assert.ok(dawnRendererSrc.includes("Apply while it\\u2019s fresh"));
  });
});
