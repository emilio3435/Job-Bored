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

describe("BRIEF-MOVES · leads and Today read one ownership function (W2-S2)", () => {
  it("should lead with the high-fit New role and leave the owed reply to Today", () => {
    const todaySrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");
    const cards = [
      card({ key: "0", stage: "new", fit: 10, title: "Shiny", company: "Echo" }),
      card({ key: "1", stage: "applied", fit: 2, replied: "Yes", title: "Replied", company: "Acme" }),
    ];
    const doc = docOf(cards);
    const v = load(doc, [todaySrc]).getDawnViewModel({ doc, now: NOW });
    assert.deepEqual(Array.from(v.leads).map((l) => l.company), ["Echo"], "an untouched role is the Brief's fresh card");
    assert.deepEqual(Array.from(v.today).map((i) => i.company), ["Acme"], "Today holds only what needs the owner");
    assert.deepEqual({ ...v.owned }, { ready: 0, needs: 1, fresh: 1, letgo: 0 });
    assert.equal(v.freshTotal, 1);
  });

  it("should hand a role the inbox holds to neither Today nor the leads", () => {
    const todaySrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");
    const cards = [
      card({ key: "0", stage: "new", fit: 10, title: "Shiny", company: "Echo" }),
      card({ key: "1", stage: "new", fit: 9, title: "Drafted", company: "Ready Co" }),
    ];
    const doc = docOf(cards);
    const v = load(doc, [todaySrc]).getDawnViewModel({ doc, now: NOW, readyKeys: { 1: true } });
    assert.deepEqual(Array.from(v.leads).map((l) => l.company), ["Echo"]);
    assert.equal(v.owned.ready, 1);
  });
});


/** The live page: the brief reads every pipeline row (JobBored.getPipelineJobs),
 *  while the board's cards (the `doc`) are whatever filters left visible. */
function loadLive(rows, boardCards = [], extra = []) {
  const doc = docOf(boardCards);
  const win = { JobBored: { getPipelineJobs: () => rows } };
  const ctx = { window: win, document: doc, Date, Number, Object, String, parseInt, console };
  vm.runInNewContext(dawnDataSrc, ctx);
  for (const src of extra) vm.runInNewContext(src, ctx);
  return { api: win.JobBoredDawn.data, win };
}

function raw(over) {
  return { status: "New", title: "Role", company: "Co", link: "", dateFoundRaw: "", appliedDate: "", followUpDate: "", lastHeardFrom: "", responseFlag: "", fitScore: null, ...over };
}

describe("BRIEF-MOVES · this week's moves", () => {
  const cards = [
    card({ key: "1", stage: "applied", applied: "2026-05-18" }), // Mon this week
    card({ key: "2", stage: "applied", applied: "2026-05-20" }),
    card({ key: "3", stage: "applied", applied: "2026-05-15" }), // last week
    card({ key: "4", stage: "applied", applied: "2026-05-01", lastContact: "2026-05-19" }),
    card({ key: "5", stage: "rejected", applied: "2026-05-19" }), // a rejection still counts as an application sent
    card({ key: "6", stage: "applied", applied: "2026-05-22" }), // future-dated: not progress yet
  ];

  it("should count applications from Monday to today, roles contacted, and last week's applications", () => {
    const m = brief(cards).momentum;
    const byKey = Object.fromEntries(Array.from(m.items).map((i) => [i.key, i]));
    assert.equal(byKey.applied.done, 3);
    assert.equal(byKey.applied.lastWeek, 1);
    assert.equal(byKey.followUps.done, 1);
    assert.equal(byKey.followUps.lastWeek, null, "Last contact is overwritten, so last week is unknowable");
    assert.match(byKey.followUps.label, /roles? with a contact logged/);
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

describe("BRIEF-MOVES · week bounds across daylight saving (America/Chicago)", () => {
  let savedTz;
  const weekOf = (now, applied) => {
    const v = brief([card({ key: "1", stage: "applied", applied })], { now });
    return Object.fromEntries(Array.from(v.momentum.items).map((i) => [i.key, i])).applied;
  };

  it("should not count next Monday on the Sunday clocks spring forward", () => {
    savedTz = process.env.TZ;
    process.env.TZ = "America/Chicago";
    try {
      assert.equal(weekOf(new Date(2026, 2, 8, 12), "2026-03-09").done, 0);
      assert.equal(weekOf(new Date(2026, 2, 8, 12), "2026-03-02").done, 1);
    } finally {
      process.env.TZ = savedTz;
    }
  });

  it("should keep last Monday in last week on the Monday after clocks fall back", () => {
    savedTz = process.env.TZ;
    process.env.TZ = "America/Chicago";
    try {
      assert.equal(weekOf(new Date(2026, 10, 2, 12), "2026-10-26").lastWeek, 1);
    } finally {
      process.env.TZ = savedTz;
    }
  });
});

describe("BRIEF-MOVES · let these go", () => {
  const v = brief([
    card({ key: "1", stage: "applied", applied: "2026-04-10" }),                              // 40 days, cold
    card({ key: "2", stage: "applied", applied: "2026-03-01" }),                              // 80 days, colder
    card({ key: "3", stage: "applied", applied: "2026-04-10", replied: "Yes" }),              // replied
    card({ key: "4", stage: "applied", applied: "2026-04-10", lastContact: "2026-05-10" }),   // recent contact
    card({ key: "5", stage: "applied", applied: "2026-04-10", followUp: "2026-05-25" }),      // follow-up ahead
    card({ key: "8", stage: "applied", applied: "2026-03-01", followUp: "2026-04-01" }),      // overdue follow-up: Today's
    card({ key: "6", stage: "applied", applied: "2026-05-10" }),                              // only 10 days
    card({ key: "7", stage: "phone-screen", applied: "2026-03-01" }),                         // in process
  ]);

  it("should list only applications with no reply, contact or follow-up for 30+ days, oldest first", () => {
    assert.deepEqual(Array.from(v.letGo.items).map((i) => i.key), ["2", "1"]);
    assert.equal(v.letGo.total, 2);
    assert.equal(v.letGo.items[1].detail, "Applied 40 days ago · no reply");
  });
});

describe("BRIEF-MOVES · since you last looked (row snapshot)", () => {
  const before = [
    card({ key: "1", stage: "new", fit: 6, found: "2026-05-20" }),
    card({ key: "2", stage: "applied", replied: "Yes", lastContact: "2026-05-18" }),
    card({ key: "3", stage: "applied" }),
  ];
  const seen = brief(before).snapshot;

  const after = [
    card({ key: "1", stage: "new", fit: 6, found: "2026-05-20" }),               // seen this morning
    card({ key: "9", stage: "new", fit: 9, found: "2026-05-20" }),               // arrived the same day, date-only
    card({ key: "2", stage: "applied", replied: "Yes", lastContact: "2026-05-20" }), // "Mark answered": outbound, not a reply
    card({ key: "3", stage: "applied", replied: "Yes" }),                        // a reply that is new
  ];

  it("should count a same-day arrival the last visit did not have", () => {
    const r = brief(after, { seen }).recap;
    assert.equal(r.newCount, 1);
    assert.deepEqual(Array.from(r.newKeys), ["9"]);
    assert.equal(r.strongCount, 1);
    assert.equal(r.sinceLabel, "since earlier today");
  });

  it("should count only replies that are new since the last visit, not a restamped contact", () => {
    const r = brief(after, { seen }).recap;
    assert.equal(r.replyCount, 1);
  });

  it("should fall back to roles found in the last day, with no replies, on a first visit", () => {
    const r = brief(after).recap;
    assert.equal(r.sinceLabel, "in the last day");
    assert.equal(r.newCount, 2);
    assert.equal(r.replyCount, 0);
  });

  it("should name the visit day, and carry counts only: the morning page draws them, the Brief no deck", () => {
    const v = brief(after, { seen: { ...seen, at: new Date(2026, 4, 19, 9).getTime() } });
    assert.equal(v.recap.sinceLabel, "since yesterday");
    assert.equal(v.recap.newCount, 1);
    assert.equal(v.recap.replyCount, 1);
    for (const gone of ["deckCopy", "edition", "readTime", "title"]) assert.equal(gone in v, false, `${gone} is gone`);
    for (const gone of ["top", "replies"]) assert.equal(gone in v.recap, false, `recap.${gone} is gone`);
  });
});

describe("BRIEF-MOVES · the recap snapshot holds no readable Pipeline data", () => {
  const rows = [
    card({ key: "1", stage: "applied", title: "Staff Engineer", company: "Initech", replied: "Yes" }),
    card({ key: "2", stage: "new", title: "Analyst", company: "Hooli" }),
  ];

  it("should store only hashes: no titles, companies or links", () => {
    const linked = [{ ...rows[0] }];
    const snap = brief(rows).snapshot;
    const text = JSON.stringify(snap);
    for (const needle of ["Staff", "Engineer", "Initech", "Hooli", "Analyst", "initech", "hooli", "http"]) {
      assert.equal(text.includes(needle), false, needle + " must not be stored");
    }
    assert.equal(Object.keys(snap.rows).length, 2);
    assert.ok(linked.length);
  });

  it("should treat another Sheet's snapshot as no snapshot", () => {
    const seen = brief(rows, { sheet: "sheet-A" }).snapshot;
    const r = brief([...rows, card({ key: "3", stage: "new", title: "New", company: "Umbrella", found: "2026-05-01" })], { seen, sheet: "sheet-B" }).recap;
    assert.equal(r.sinceLabel, "in the last day", "falls back to the first-visit view");
    const same = brief([...rows, card({ key: "3", stage: "new", title: "New", company: "Umbrella" })], { seen, sheet: "sheet-A" }).recap;
    assert.equal(same.newCount, 1);
  });
});

describe("BRIEF-MOVES · recap edge cases", () => {
  it("should not count a reply when two rows share an identity", () => {
    const twin = { stage: "applied", title: "Ops", company: "Globex" };
    const rows = [card({ key: "1", ...twin, replied: "Yes" }), card({ key: "2", ...twin })];
    const seen = brief(rows).snapshot;
    assert.equal(Object.values(seen.rows)[0], -1, "stored as ambiguous");
    assert.equal(brief(rows, { seen }).recap.replyCount, 0);
  });

  it("should count roles Today is showing; the recap links no role at all", () => {
    const todaySrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");
    const before = [card({ key: "0", stage: "applied", title: "Ops", company: "Acme", applied: "2026-05-10" })];
    const seen = brief(before).snapshot;
    const after = [card({ key: "0", stage: "applied", title: "Ops", company: "Acme", applied: "2026-05-10", replied: "Yes" })];
    const doc = docOf(after);
    const v = load(doc, [todaySrc]).getDawnViewModel({ doc, now: NOW, seen });
    assert.equal(v.recap.replyCount, 1);
    assert.equal("replies" in v.recap, false, "Today's reply band is the one link to it");
  });
});

describe("BRIEF-MOVES · rows the writes cannot tell apart", () => {
  it("should flag a cold application whose identity another row shares", () => {
    const twin = { stage: "applied", title: "Ops", company: "Globex", applied: "2026-03-01" };
    const v = brief([card({ key: "1", ...twin }), card({ key: "2", ...twin, stage: "interviewing" }), card({ key: "3", stage: "applied", title: "Ops", company: "Acme", applied: "2026-03-01" })]);
    const byCo = Object.fromEntries(Array.from(v.letGo.items).map((i) => [i.company, i]));
    assert.equal(byCo.Globex.duplicate, true);
    assert.equal(byCo.Acme.duplicate, false);
  });
});

describe("BRIEF-MOVES · board filters do not change the brief", () => {
  it("should read every pipeline row, not the filtered board", () => {
    const rows = [
      raw({ status: "Applied", company: "A", appliedDate: "2026-05-19" }),
      raw({ status: "Applied", company: "B", appliedDate: "2026-05-18", lastHeardFrom: "2026-05-19" }),
      raw({ status: "New", company: "C", dateFoundRaw: "2026-05-20", fitScore: 8 }),
    ];
    // Favorites on: the board shows none of them.
    const { api } = loadLive(rows, []);
    const v = api.getDawnViewModel({ now: NOW });
    const byKey = Object.fromEntries(Array.from(v.momentum.items).map((i) => [i.key, i]));
    assert.equal(byKey.applied.done, 2);
    assert.equal(byKey.followUps.done, 1);
    assert.deepEqual(Array.from(v.leads).map((l) => l.company), ["C"]);
    assert.equal(v.leads[0].key, "2", "keys are pipeline indexes, the key the dossier opens");
  });

  it("should not call the pipeline empty when only the board is filtered empty", () => {
    const { api } = loadLive([raw({ status: "Applied", company: "Cold", appliedDate: "2026-03-01" })], []);
    const v = api.getDawnViewModel({ now: NOW });
    assert.equal(v.pipelineEmpty, false);
    assert.equal(v.letGo.items.length, 1);
  });
});

describe("BRIEF-MOVES · one owner per role across Today and the Brief", () => {
  const todaySrc = readFileSync(join(repoRoot, "today-data.js"), "utf8");
  const rows = [
    raw({ status: "Applied", company: "Cold", appliedDate: "2026-03-20" }),                                 // Brief: let go
    raw({ status: "Applied", company: "Slipped", appliedDate: "2026-03-20", followUpDate: "2026-05-10" }), // Today: follow-up slipped
  ];
  for (let i = 0; i < 9; i += 1) {
    rows.push(raw({ status: "New", company: `Fresh ${i}`, link: `https://x.test/${i}`, dateFoundRaw: "2026-05-19", fitScore: 9 - (i % 3) }));
  }

  it("should never list a role on both surfaces", () => {
    const { api, win } = loadLive(rows, [], [todaySrc]);
    const v = api.getDawnViewModel({ now: NOW });
    const own = win.JobBoredToday.data.getOwnership({ jobs: rows, now: NOW });
    const onToday = new Set(Array.from(own.needs.items).map((it) => String(it.jobKey)));
    const onBrief = [...Array.from(v.leads).map((l) => l.key), ...Array.from(v.letGo.items).map((l) => l.key)];
    assert.equal(onBrief.filter((k) => onToday.has(k)).length, 0);
    for (const k of onBrief) assert.ok(own.byKey[k] === "fresh" || own.byKey[k] === "letgo", `${k} is the Brief's by ownership`);
    assert.deepEqual(Array.from(v.letGo.items).map((i) => i.company), ["Cold"]);
    assert.ok(onToday.has("1"), "the slipped follow-up is Today's");
    assert.equal(onToday.has("0"), false, "the cold application left Today's stale band");
    assert.equal(v.leads.length, 5, "the carousel draws the top five fresh roles");
    assert.equal(v.freshTotal, 9, "and counts all nine, so See all reaches the rest");
  });

  it("should keep an 8th needs item on Today and out of the leads (no display cap decides owners)", () => {
    /* Eight owed replies; the New one ranks last (newest contact). It used
       to fall outside Today's 7-item slice and show in the carousel too. */
    const many = [];
    for (let i = 0; i < 7; i += 1) {
      many.push(raw({ status: "Applied", company: `Owed ${i}`, appliedDate: "2026-05-01", responseFlag: "Yes", lastHeardFrom: `2026-05-0${i + 1}` }));
    }
    many.push(raw({ status: "New", company: "Eighth", responseFlag: "Yes", lastHeardFrom: "2026-05-19", fitScore: 10, dateFoundRaw: "2026-05-19" }));
    const { api, win } = loadLive(many, [], [todaySrc]);
    const v = api.getDawnViewModel({ now: NOW });
    const own = win.JobBoredToday.data.getOwnership({ jobs: many, now: NOW });
    assert.equal(own.byKey["7"], "needs", "a New row with a reply is needs, not fresh");
    assert.equal(own.needs.items.length, 8, "no cap on the owned list");
    assert.equal(String(own.needs.items[7].jobKey), "7", "it is the 8th item");
    assert.equal(v.leads.some((l) => l.key === "7"), false, "so the carousel does not repeat it");
    assert.equal(v.today.length, 8);
  });
});

describe("BRIEF-MOVES · renderer", () => {
  it("should drop the counts grid and stage funnel that repeated the board", () => {
    assert.equal(dawnRendererSrc.includes("BY THE NUMBERS"), false);
    assert.equal(dawnRendererSrc.includes("PIPELINE · IN STAGE NOW"), false);
    assert.equal(dawnRendererSrc.includes("Lead with these"), false);
  });

  it("should no longer draw a masthead or recap, and publish its view-model instead", () => {
    for (const gone of ["recapHtml", "brief-masthead", "brief-recap", "brief-title", "brief-deck", "The Daily Brief</h1>"]) {
      assert.equal(dawnRendererSrc.includes(gone), false, `${gone} is gone`);
    }
    assert.match(dawnRendererSrc, /getLastViewModel = function/);
    assert.match(dawnRendererSrc, /"jb:brief:rendered"/);
  });

  it("should render the week and the let-go list", () => {
    assert.ok(dawnRendererSrc.includes("momentumHtml(vm.momentum)"));
    assert.ok(dawnRendererSrc.includes("letGoHtml(vm.letGo)"));
    assert.ok(dawnRendererSrc.includes("Apply while it\\u2019s fresh"));
  });

  it("should save the recap baseline only after a successful read", () => {
    assert.match(dawnRendererSrc, /if \(saveArmed && dataState === "loaded" && vm && vm\.snapshot\)/);
    assert.match(dawnRendererSrc, /if \(next === "loaded"\) saveArmed = true;/);
  });
});

describe("BRIEF-MOVES · a role the board filters out still opens its dossier (PR172-B3)", () => {
  it("should resolve a key missing from the filtered board from the full pipeline", () => {
    const rows = [{ status: "Applied", title: "Ops Lead", company: "Globex", link: "https://x.test/g" }];
    const win = {
      JobBored: { getPipelineJobs: () => rows },
      JobBoredApp: {
        pipelineRender: {
          getBoardCardModels: () => [], // Favorites on: nothing on the board
          kanbanCardModel: (job, i) => ({
            className: "kanban-card kanban-card--stage-applied",
            attrs: { "data-stable-key": String(i), "data-index": String(i), "data-job-url": job.link },
            title: job.title,
            company: job.company,
            tags: [],
          }),
        },
      },
    };
    const doc = docOf([]);
    const ctx = { window: win, document: doc, Date, Number, Object, String, parseInt, console };
    vm.runInNewContext(dawnDataSrc, ctx);
    const role = win.JobBoredDawn.data.getRoleViewModel("0");
    assert.equal(role.job.company, "Globex");
    assert.equal(role.job.role, "Ops Lead");
    assert.equal(win.JobBoredDawn.data.getRoleViewModel("7").job.company, "", "an unknown key stays empty");
  });
});
