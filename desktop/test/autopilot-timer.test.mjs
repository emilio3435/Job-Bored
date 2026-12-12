// W1-S5: the nightly timer. A fake clock, fake intervals, a fake power
// monitor and a fake local API that keeps the server's claim rules (one run
// per night key, older nights refused, nothing claimed while off). No real
// night, no Electron, no ports.
process.env.TZ = "America/Chicago";

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHECK_INTERVAL_MS, OFF_RETRY_MS, RUN_POLL_MS, TOKEN_HEADER,
  createAutopilotTimer, nightKeyFor, runFinishedNotice,
} from "../autopilot-timer.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz012345";
const MIN = 60_000;

/** Local wall-clock time in America/Chicago. */
const local = (/** @type {string} */ s) => new Date(s);

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * @param {{ at: Date, nightly?: boolean, hour?: number, api?: { own: boolean, state: string, port?: number }, smoke?: boolean }} options
 */
function world({ at, nightly = true, hour = 2, api = { own: true, state: "running", port: 19531 }, smoke = false }) {
  let ms = at.getTime();
  /** @type {Map<number, { fn: () => void, every: number, next: number }>} */
  const intervals = new Map();
  let nextHandle = 1;
  const power = new EventEmitter();
  const state = {
    api, nightly, hour,
    /** "up" | "down" (connection refused) | "500" */
    mode: "up",
    /** POSTs left to answer 500. */
    failPosts: 0,
    /** Forced next POST answer, used once. @type {any} */
    forcePost: null,
    /** @type {Map<string, { id: string, state: string, ready: number, needsYou: number, documentsReady: number, message: string }>} */
    runs: new Map(),
    /** @type {{ url: string, init: any, at: number }[]} */
    requests: [],
  };
  /** @type {any[]} */
  const finished = [];
  /** @type {string[]} */
  const logs = [];

  /** @param {string} url @param {any} [init] */
  const fetchImpl = async (url, init = {}) => {
    state.requests.push({ url, init, at: ms });
    await Promise.resolve();
    if (state.mode === "down") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (state.mode === "500") return new Response(JSON.stringify({ error: "boom", code: "internal" }), { status: 500 });
    const u = new URL(url);
    const json = (/** @type {any} */ body, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.pathname === "/api/workflow/autopilot/settings") return json({ settings: { nightly: state.nightly, hour: state.hour } });
    if (u.pathname === "/api/workflow/autopilot/runs" && init.method === "POST") {
      if (state.failPosts > 0) {
        state.failPosts -= 1;
        return json({ error: "boom", code: "internal" }, 500);
      }
      if (state.forcePost) {
        const forced = state.forcePost;
        state.forcePost = null;
        return json(forced);
      }
      const body = JSON.parse(init.body);
      const existing = state.runs.get(body.slotKey);
      if (existing) return json({ run: { ...existing } });
      if (!state.nightly) return json({ skipped: "off", reason: "Nightly work is off." });
      const latest = [...state.runs.keys()].sort().at(-1);
      if (latest && body.slotKey < latest) return json({ skipped: "older_night", reason: `A later night (${latest}) already ran.` });
      const run = { id: body.slotKey, state: "running", ready: 0, needsYou: 0, documentsReady: 0, message: "Working on 2 roles." };
      state.runs.set(body.slotKey, run);
      return json({ run: { ...run } }, 201);
    }
    const one = /^\/api\/workflow\/autopilot\/runs\/(.+)$/.exec(u.pathname);
    if (one && !init.method) {
      const run = state.runs.get(decodeURIComponent(one[1]));
      return run ? json({ run: { ...run }, roles: [], events: [] }) : json({ error: "missing" }, 404);
    }
    return json({ error: "unexpected" }, 404);
  };

  const timer = createAutopilotTimer({
    now: () => new Date(ms),
    fetch: /** @type {any} */ (fetchImpl),
    setInterval: (fn, every) => {
      const handle = nextHandle++;
      intervals.set(handle, { fn, every, next: ms + every });
      return handle;
    },
    clearInterval: (handle) => void intervals.delete(handle),
    power: /** @type {any} */ (power),
    apiState: () => state.api,
    apiPort: 19530,
    token: TOKEN,
    onRunFinished: (f) => finished.push(f),
    smoke,
    log: (line) => logs.push(line),
  });

  /** Time passes with the Mac awake: every due interval fires, in order. */
  async function advance(/** @type {number} */ span) {
    const end = ms + span;
    for (;;) {
      let due = null;
      for (const entry of intervals.values()) if (entry.next <= end && (!due || entry.next < due.next)) due = entry;
      if (!due) break;
      ms = due.next;
      due.next += due.every;
      due.fn();
      await flush();
    }
    ms = end;
  }
  /** The Mac sleeps: no interval fires; the clock jumps. */
  function sleepUntil(/** @type {Date} */ wake) {
    ms = wake.getTime();
    for (const entry of intervals.values()) entry.next = ms + entry.every;
  }
  const posts = () => state.requests.filter((r) => r.init.method === "POST");
  const postedNights = () => posts().map((r) => JSON.parse(r.init.body).slotKey);
  return { timer, state, power, intervals, finished, logs, advance, sleepUntil, posts, postedNights, now: () => new Date(ms) };
}

/** A night already run and finished before the scenario starts. */
function seedNight(/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ night) {
  w.state.runs.set(night, { id: night, state: "done", ready: 1, needsYou: 0, documentsReady: 0, message: "1 ready." });
}

// ---- the night key ---------------------------------------------------------------

test("nightKeyFor: before the hour it is still the previous date's night", () => {
  assert.equal(nightKeyFor(local("2026-12-11T01:59:00"), 2), "night-2026-12-10");
  assert.equal(nightKeyFor(local("2026-12-11T02:00:00"), 2), "night-2026-12-11");
  assert.equal(nightKeyFor(local("2026-12-11T23:59:00"), 2), "night-2026-12-11");
  assert.equal(nightKeyFor(local("2027-01-01T00:30:00"), 2), "night-2026-12-31");
  assert.equal(nightKeyFor(local("2026-03-01T01:00:00"), 2), "night-2026-02-28");
  assert.equal(nightKeyFor(local("2026-12-11T00:00:00"), 0), "night-2026-12-11");
  assert.equal(nightKeyFor(local("2026-12-11T22:59:00"), 23), "night-2026-12-10");
});

test("nightKeyFor: daylight-saving nights start at the owner's wall-clock hour", () => {
  // Autumn (America/Chicago, 2026-11-01): 01:00-01:59 happens twice; both stay in the previous night.
  const firstOneThirty = new Date("2026-11-01T06:30:00Z"); // 01:30 CDT
  const secondOneThirty = new Date("2026-11-01T07:30:00Z"); // 01:30 CST
  assert.equal(firstOneThirty.getHours(), 1);
  assert.equal(secondOneThirty.getHours(), 1);
  assert.equal(nightKeyFor(firstOneThirty, 2), "night-2026-10-31");
  assert.equal(nightKeyFor(secondOneThirty, 2), "night-2026-10-31");
  assert.equal(nightKeyFor(new Date("2026-11-01T08:00:00Z"), 2), "night-2026-11-01"); // 02:00 CST
  // Spring (2026-03-08): 02:00 does not exist; the night starts at 03:00 CDT.
  assert.equal(nightKeyFor(new Date("2026-03-08T07:59:00Z"), 2), "night-2026-03-07"); // 01:59 CST
  assert.equal(nightKeyFor(new Date("2026-03-08T08:00:00Z"), 2), "night-2026-03-08"); // 03:00 CDT
});

// ---- on / off ---------------------------------------------------------------------

test("off: with nightly work off the timer reads the switch and never posts, all day", async () => {
  const w = world({ at: local("2026-12-11T00:00:00"), nightly: false });
  w.timer.start();
  await flush();
  await w.advance(24 * 60 * MIN);
  assert.equal(w.posts().length, 0);
  assert.ok(w.state.requests.length > 1000, "the switch is read on every check");
  assert.ok(w.state.requests.every((r) => r.url.endsWith("/api/workflow/autopilot/settings")));
  assert.equal(w.logs.filter((l) => l.includes("nightly work is off")).length, 1, "said once, not every minute");
  w.timer.stop();
});

test("on: due at 02:00, not before; one post for the night and none after it", async () => {
  const w = world({ at: local("2026-12-11T01:00:00") });
  seedNight(w, "night-2026-12-10");
  w.timer.start();
  await flush();
  await w.advance(59 * MIN); // 01:59
  assert.deepEqual(w.postedNights(), ["night-2026-12-10"], "only last night's settled answer, nothing for tonight yet");
  await w.advance(1 * MIN); // 02:00
  assert.deepEqual(w.postedNights(), ["night-2026-12-10", "night-2026-12-11"]);
  const posted = w.posts().at(-1);
  assert.equal(new Date(/** @type {any} */ (posted).at).getHours(), 2);
  await w.advance(23 * 60 * MIN); // to 01:00 next day
  assert.deepEqual(w.postedNights(), ["night-2026-12-10", "night-2026-12-11"], "a second tick does not post again");
  w.timer.stop();
});

test("turning the switch on mid-day catches up that night at once", async () => {
  const w = world({ at: local("2026-12-11T09:00:00"), nightly: false });
  w.timer.start();
  await flush();
  await w.advance(30 * MIN);
  assert.equal(w.posts().length, 0);
  w.state.nightly = true;
  await w.advance(1 * MIN);
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  w.timer.stop();
});

// ---- own vs attached API -------------------------------------------------------------

for (const state of ["attached", "conflict", "failed", "starting"]) {
  test(`api not this app's own (${state}, own false): never posts`, async () => {
    const w = world({ at: local("2026-12-11T03:00:00"), api: { own: false, state } });
    w.timer.start();
    await flush();
    await w.advance(3 * 60 * MIN);
    w.power.emit("resume");
    await flush();
    assert.equal(w.state.requests.length, 0, "not even the settings read");
    assert.ok(w.logs.some((l) => l.includes(`not this app's own (state ${state})`)));
    w.timer.stop();
  });
}

test("an attached same-build API with own true is asked (PLAN C-6)", async () => {
  const w = world({ at: local("2026-12-11T03:00:00"), api: { own: true, state: "attached", port: 19532 } });
  w.timer.start();
  await flush();
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  assert.ok(w.posts()[0].url.startsWith("http://127.0.0.1:19532/"), "the snapshot's port");
  w.timer.stop();
});

test("the API becomes our own later: the night runs then, once", async () => {
  const w = world({ at: local("2026-12-11T03:00:00"), api: { own: false, state: "conflict" } });
  w.timer.start();
  await flush();
  await w.advance(10 * MIN);
  assert.equal(w.posts().length, 0);
  w.state.api = { own: true, state: "running", port: 19531 };
  await w.advance(1 * MIN);
  await w.advance(30 * MIN);
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  w.timer.stop();
});

// ---- sleep, late launch, double fire --------------------------------------------------

test("sleep catch-up: a wake at 08:15 posts once for the missed night", async () => {
  const w = world({ at: local("2026-12-10T23:00:00") });
  seedNight(w, "night-2026-12-10");
  w.timer.start();
  await flush();
  await w.advance(30 * MIN); // 23:30, then the lid closes
  const before = w.posts().length;
  w.sleepUntil(local("2026-12-11T08:15:00"));
  w.power.emit("resume");
  await flush();
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-11"]);
  assert.equal(new Date(/** @type {any} */ (w.posts().at(-1)).at).toTimeString().slice(0, 5), "08:15");
  w.power.emit("unlock-screen");
  await flush();
  await w.advance(2 * 60 * MIN);
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-11"], "unlock and later ticks do not post again");
  w.timer.stop();
});

test("a Mac asleep for three nights catches up with ONE run, for the current night only", async () => {
  const w = world({ at: local("2026-12-08T22:00:00") });
  seedNight(w, "night-2026-12-08");
  w.timer.start();
  await flush();
  const before = w.posts().length;
  w.sleepUntil(local("2026-12-11T10:00:00"));
  w.power.emit("resume");
  await flush();
  await w.advance(60 * MIN);
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-11"]);
  w.timer.stop();
});

test("late launch: an app opened at 14:00 runs that night once at startup", async () => {
  const w = world({ at: local("2026-12-11T14:00:00") });
  seedNight(w, "night-2026-12-10");
  w.timer.start();
  await flush();
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  await w.advance(11 * 60 * MIN + 59 * MIN); // 01:59 next day
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  w.timer.stop();
});

test("double fire in one night: wake, unlock and a tick at the same moment post once", async () => {
  const w = world({ at: local("2026-12-11T01:00:00") });
  seedNight(w, "night-2026-12-10");
  w.timer.start();
  await flush();
  const before = w.posts().length;
  w.sleepUntil(local("2026-12-11T03:00:00"));
  w.power.emit("resume");
  w.power.emit("unlock-screen");
  void w.timer.checkNow("tick");
  void w.timer.checkNow("tick");
  await flush();
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-11"]);
  w.timer.stop();
});

test("a relaunch the same night asks once more and gets the night's existing run: no second run", async () => {
  const at = local("2026-12-11T03:00:00");
  const first = world({ at });
  first.timer.start();
  await flush();
  first.timer.stop();
  assert.equal(first.state.runs.size, 1);
  // Same API data, new app launch (the timer has no memory).
  const second = world({ at: local("2026-12-11T05:00:00") });
  second.state.runs = first.state.runs;
  second.timer.start();
  await flush();
  assert.equal(second.state.runs.size, 1, "the API's night key makes the second ask a no-op");
  second.timer.stop();
});

// ---- token header ----------------------------------------------------------------------

test("token: every request carries X-JobBored-Autopilot-Token and no Origin", async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  w.timer.start();
  await flush();
  assert.ok(w.state.requests.length >= 2);
  for (const r of w.state.requests) {
    assert.equal(r.init.headers[TOKEN_HEADER], TOKEN);
    assert.equal(Object.keys(r.init.headers).some((k) => k.toLowerCase() === "origin"), false);
  }
  const post = w.posts()[0];
  assert.equal(post.url, "http://127.0.0.1:19531/api/workflow/autopilot/runs");
  assert.equal(post.init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(post.init.body), { trigger: "nightly", slotKey: "night-2026-12-11" });
  w.timer.stop();
});

// ---- failures ----------------------------------------------------------------------------

test("API down then up: nothing is claimed while down; the next tick after it is up posts", async () => {
  const w = world({ at: local("2026-12-11T02:30:00") });
  w.state.mode = "down";
  w.timer.start();
  await flush();
  await w.advance(5 * MIN);
  assert.equal(w.state.runs.size, 0);
  w.state.mode = "up";
  await w.advance(1 * MIN);
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  await w.advance(30 * MIN);
  assert.deepEqual(w.postedNights(), ["night-2026-12-11"]);
  w.timer.stop();
});

test("a failed post is retried on the next tick", async () => {
  const w = world({ at: local("2026-12-11T02:30:00") });
  w.state.failPosts = 1;
  w.timer.start();
  await flush();
  assert.equal(w.posts().length, 1);
  assert.equal(w.state.runs.size, 0, "the 500 claimed nothing");
  assert.ok(w.logs.some((l) => l.includes("refused the run for night-2026-12-11 (500 internal)")));
  await w.advance(CHECK_INTERVAL_MS - 1);
  assert.equal(w.posts().length, 1, "not before the next tick");
  await w.advance(1);
  assert.equal(w.posts().length, 2);
  assert.equal(w.state.runs.size, 1);
  await w.advance(30 * MIN);
  assert.equal(w.posts().length, 2);
  w.timer.stop();
});

test('skipped "off" (switch flipped between the read and the post) is asked again after 15 minutes, not sooner', async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  w.state.forcePost = { skipped: "off", reason: "Nightly work is off." };
  w.timer.start();
  await flush();
  assert.equal(w.posts().length, 1);
  await w.advance(OFF_RETRY_MS - 1);
  assert.equal(w.posts().length, 1);
  await w.advance(CHECK_INTERVAL_MS);
  assert.equal(w.posts().length, 2);
  assert.equal(w.state.runs.size, 1);
  w.timer.stop();
});

test("a clock moved back a day gets older_night and stops asking for that night", async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  seedNight(w, "night-2026-12-11");
  w.sleepUntil(local("2026-12-10T03:00:00"));
  w.timer.start();
  await flush();
  assert.deepEqual(w.postedNights(), ["night-2026-12-10"]);
  await w.advance(3 * 60 * MIN);
  assert.deepEqual(w.postedNights(), ["night-2026-12-10"]);
  assert.equal(w.state.runs.has("night-2026-12-10"), false);
  assert.ok(w.logs.some((l) => l.includes("older_night")));
  w.timer.stop();
});

for (const skipped of ["no_rows", "stale_rows", "nothing_to_do"]) {
  test(`skipped "${skipped}" settles the night: not asked again until the next night`, async () => {
    const w = world({ at: local("2026-12-11T03:00:00") });
    w.state.forcePost = { skipped, reason: "x" };
    w.timer.start();
    await flush();
    await w.advance(22 * 60 * MIN); // to 01:00
    assert.equal(w.posts().length, 1);
    await w.advance(60 * MIN); // 02:00 next night
    assert.deepEqual(w.postedNights(), ["night-2026-12-11", "night-2026-12-12"]);
    w.timer.stop();
  });
}

test('skipped "already_running" (a manual run is busy) claims nothing: asked again next tick', async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  w.state.forcePost = { skipped: "already_running", reason: "Another run is still working." };
  w.timer.start();
  await flush();
  await w.advance(CHECK_INTERVAL_MS);
  assert.deepEqual(w.postedNights(), ["night-2026-12-11", "night-2026-12-11"]);
  assert.equal(w.state.runs.size, 1);
  w.timer.stop();
});

// ---- daylight-saving nights end to end -----------------------------------------------------

test("autumn daylight-saving night: one post, at 02:00 standard time, despite the repeated hour", async () => {
  const w = world({ at: new Date("2026-11-01T04:00:00Z") }); // 23:00 CDT Oct 31
  seedNight(w, "night-2026-10-31");
  w.timer.start();
  await flush();
  await w.advance(6 * 60 * MIN); // through both 01:xx hours to 04:00 CST
  const nights = w.postedNights();
  assert.deepEqual(nights.filter((n) => n === "night-2026-11-01"), ["night-2026-11-01"]);
  const post = /** @type {any} */ (w.posts().find((r) => JSON.parse(r.init.body).slotKey === "night-2026-11-01"));
  assert.equal(new Date(post.at).toISOString(), "2026-11-01T08:00:00.000Z"); // 02:00 CST, not the first 01:00
  w.timer.stop();
});

test("spring daylight-saving night: one post, at the first minute after the skipped 02:00 (03:00)", async () => {
  const w = world({ at: new Date("2026-03-08T05:00:00Z") }); // 23:00 CST Mar 7
  seedNight(w, "night-2026-03-07");
  w.timer.start();
  await flush();
  await w.advance(6 * 60 * MIN);
  assert.deepEqual(w.postedNights().filter((n) => n === "night-2026-03-08"), ["night-2026-03-08"]);
  const post = /** @type {any} */ (w.posts().find((r) => JSON.parse(r.init.body).slotKey === "night-2026-03-08"));
  assert.equal(new Date(post.at).toISOString(), "2026-03-08T08:00:00.000Z"); // 03:00 CDT
  w.timer.stop();
});

test("the owner's hour from the settings is used (hour 5)", async () => {
  const w = world({ at: local("2026-12-11T04:00:00"), hour: 5 });
  seedNight(w, "night-2026-12-10");
  w.timer.start();
  await flush();
  await w.advance(59 * MIN);
  assert.ok(!w.postedNights().includes("night-2026-12-11"));
  await w.advance(1 * MIN);
  assert.ok(w.postedNights().includes("night-2026-12-11"));
  w.timer.stop();
});

// ---- the finished run ---------------------------------------------------------------------

test("a run it started is read every 15 seconds; when it ends onRunFinished fires once with the counts", async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  w.timer.start();
  await flush();
  const run = /** @type {any} */ (w.state.runs.get("night-2026-12-11"));
  await w.advance(RUN_POLL_MS - 1);
  const reads = () => w.state.requests.filter((r) => r.url.endsWith("/runs/night-2026-12-11")).length;
  assert.equal(reads(), 0);
  await w.advance(1);
  assert.equal(reads(), 1);
  await w.advance(RUN_POLL_MS * 3);
  assert.equal(w.finished.length, 0);
  Object.assign(run, { state: "done", ready: 3, needsYou: 1, documentsReady: 2, message: "3 ready." });
  await w.advance(RUN_POLL_MS);
  assert.deepEqual(w.finished, [{ runId: "night-2026-12-11", state: "done", message: "3 ready.", ready: 3, needsYou: 1, documentsOnly: 2 }]);
  const readsAtEnd = reads();
  await w.advance(10 * MIN);
  assert.equal(reads(), readsAtEnd, "polling stops");
  assert.equal(w.finished.length, 1);
  w.timer.stop();
});

test("a night that already ended before this launch is not announced again", async () => {
  const w = world({ at: local("2026-12-11T09:00:00") });
  seedNight(w, "night-2026-12-11");
  w.timer.start();
  await flush();
  await w.advance(5 * MIN);
  assert.equal(w.finished.length, 0);
  assert.equal(w.state.requests.filter((r) => r.url.includes("/runs/")).length, 0);
  w.timer.stop();
});

test("a resumed run still working at relaunch is watched and announced", async () => {
  const w = world({ at: local("2026-12-11T04:00:00") });
  w.state.runs.set("night-2026-12-11", { id: "night-2026-12-11", state: "running", ready: 0, needsYou: 0, documentsReady: 0, message: "" });
  w.timer.start();
  await flush();
  Object.assign(/** @type {any} */ (w.state.runs.get("night-2026-12-11")), { state: "timed_out", ready: 1 });
  await w.advance(RUN_POLL_MS);
  assert.equal(w.finished.length, 1);
  assert.equal(w.finished[0].ready, 1);
  w.timer.stop();
});

test("runFinishedNotice: badge counts what waits for approval; one sentence names the counts", () => {
  assert.deepEqual(runFinishedNotice({ ready: 3, needsYou: 1, documentsOnly: 0 }), {
    badge: 3, title: "JobBored prepared your roles", body: "3 applications are ready to review. 1 role needs you.",
  });
  assert.equal(runFinishedNotice({ ready: 1, documentsOnly: 2 }).badge, 3);
  assert.equal(runFinishedNotice({ ready: 1, documentsOnly: 2 }).body, "1 application is ready to review. 2 roles have documents ready.");
  assert.deepEqual(runFinishedNotice({ ready: 0, needsYou: 0, documentsOnly: 0 }), {
    badge: 0, title: "JobBored prepared your roles", body: "Nothing new is ready to review.",
  });
  assert.equal(runFinishedNotice({ ready: 250 }).badge, 99);
  assert.equal(runFinishedNotice({ ready: -2, needsYou: Number.NaN }).badge, 0);
});

// ---- lifecycle, smoke, never wakes ---------------------------------------------------------

test("stop removes the wake listeners and both intervals", async () => {
  const w = world({ at: local("2026-12-11T03:00:00") });
  w.timer.start();
  await flush();
  assert.equal(w.power.listenerCount("resume"), 1);
  assert.equal(w.power.listenerCount("unlock-screen"), 1);
  assert.equal(w.intervals.size, 2, "the clock check and the run poll");
  w.timer.stop();
  assert.equal(w.power.listenerCount("resume"), 0);
  assert.equal(w.power.listenerCount("unlock-screen"), 0);
  assert.equal(w.intervals.size, 0);
  const count = w.state.requests.length;
  w.power.emit("resume");
  await flush();
  assert.equal(w.state.requests.length, count);
});

test("smoke: the timer does nothing in a smoke run", async () => {
  const w = world({ at: local("2026-12-11T03:00:00"), smoke: true });
  w.timer.start();
  await flush();
  await w.advance(60 * MIN);
  assert.equal(w.state.requests.length, 0);
  assert.equal(w.intervals.size, 0);
  assert.equal(w.power.listenerCount("resume"), 0);
});

test("main.mjs wires the timer once, in runApp only, after the supervisor is ready, and stops it on quit", () => {
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  assert.equal(main.match(/createAutopilotTimer\(/g)?.length, 1);
  const runApp = main.indexOf("async function runApp(");
  const runSmoke = main.indexOf("async function runSmoke(");
  const construct = main.indexOf("createAutopilotTimer({");
  assert.ok(runApp > 0 && runSmoke > 0);
  assert.ok(construct > runApp && (runSmoke < runApp || construct < runSmoke), "constructed inside runApp, not the smoke run");
  assert.ok(construct > main.indexOf("await supervisorReady;", runApp), "after the supervisor is ready");
  const wiring = main.slice(construct, main.indexOf("autopilotTimer.start();", construct));
  assert.match(wiring, /token: autopilotToken/);
  assert.match(wiring, /apiState: \(\) => supervisor\?\.snapshot\(\)\.api/);
  assert.match(wiring, /app\.setBadgeCount\(notice\.badge\)/);
  assert.match(wiring, /new Notification\(/);
  const quit = main.slice(main.indexOf('app.on("before-quit"'));
  assert.match(quit, /autopilotTimer\?\.stop\(\)/);
});

test("never wakes the Mac: no power assertion, no launchd, no Electron in the timer", () => {
  const timer = readFileSync(join(DESKTOP, "autopilot-timer.mjs"), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  assert.doesNotMatch(timer, /from\s+"electron"/);
  assert.doesNotMatch(timer, /powerSaveBlocker|launchctl|LaunchAgents|pmset|caffeinate|setTimeout\(/);
  const main = readFileSync(join(DESKTOP, "main.mjs"), "utf8");
  assert.doesNotMatch(main, /powerSaveBlocker|pmset|caffeinate/);
});
