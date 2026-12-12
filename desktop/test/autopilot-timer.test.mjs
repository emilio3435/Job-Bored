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
  CHECK_INTERVAL_MS, NIGHTLY_MAX_LEADS, OFF_RETRY_MS, RUN_POLL_MS, SEARCH_MAX_WAIT_MS, SEARCH_POLL_MS, TOKEN_HEADER,
  SIGN_IN_EXPIRED, appendIdentity, createAutopilotTimer, isWeekdayNight, nightKeyFor, runFinishedNotice, unconfirmedSentence,
} from "../autopilot-timer.mjs";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz012345";
const MIN = 60_000;
/** A sample Google access token; real ones never reach a test. */
const GOOGLE = "ya29.sample-google-access-token-for-tests";
const SHEET_ID = "sheet-abc123";
const WORKER_PORT = 19541;

/** Local wall-clock time in America/Chicago. */
const local = (/** @type {string} */ s) => new Date(s);

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A fake discovery worker that keeps the contract's rules: one run per Sheet
 * and night (a second POST answers `reused: true`), the gate order, and a
 * run that ends after a set number of reads.
 */
function fakeWorker() {
  return {
    /** "up" | "down" (connection refused) */
    mode: "up",
    /** Answer every POST with this refusal. @type {{ status: number, body: any } | null} */
    refuse: null,
    /** POSTs left to answer `409 busy`. */
    busy: 0,
    busyWithRunId: true,
    /** The night cannot start: saved as one failed run. */
    failAtStart: false,
    /** Fields a night that cannot start carries on its one failed run (r6 adversary cases). @type {Record<string, unknown>} */
    startExtra: {},
    /** Reads before a run ends; Infinity never ends. */
    readsToFinish: 2,
    final: { state: "done", found: 3, written: 2, message: "Added 2 new roles to Pipeline." },
    /** @type {Map<string, any>} */
    runs: new Map(),
    /** Searches actually started. */
    searches: 0,
  };
}

/**
 * @param {{ at: Date, nightly?: boolean, hour?: number, api?: { own: boolean, state: string, port?: number }, smoke?: boolean,
 *   worker?: { own: boolean, state: string, port?: number } | null, mint?: (() => any) | null, sheetId?: string,
 *   shared?: { runs: Map<string, any>, search: ReturnType<typeof fakeWorker> } }} options
 */
function world({
  at, nightly = true, hour = 2, api = { own: true, state: "running", port: 19531 }, smoke = false,
  worker = null, mint = undefined, sheetId = SHEET_ID, shared = undefined,
}) {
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
    worker, sheetId,
    search: shared?.search ?? fakeWorker(),
    mints: 0,
    /** Bodies the timer posted to /candidates/append; `appendStatus` other than 200 refuses them. @type {any[]} */
    appended: [],
    appendStatus: 200,
  };
  if (shared) state.runs = shared.runs;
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
    if (Number(u.port) === WORKER_PORT) return workerAnswer(u, init, json);
    if (u.pathname === "/api/workflow/autopilot/settings") {
      return json({ settings: { nightly: state.nightly, hour: state.hour }, ...(state.sheetId ? { sheetId: state.sheetId } : {}) });
    }
    if (u.pathname === "/api/workflow/autopilot/candidates/append" && init.method === "POST") {
      if (state.appendStatus !== 200) return json({ error: "Refused.", code: "autopilot_append_refused" }, state.appendStatus);
      const body = JSON.parse(init.body);
      state.appended.push(body);
      return json({ appended: body.rows.length, kept: 0 });
    }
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
      const run = { id: body.slotKey, state: "running", ready: 0, needsYou: 0, documentsReady: 0, message: "Working on 2 roles.", search: body.search };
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

  /** @param {URL} u @param {any} init @param {(body: any, status?: number) => Response} json */
  function workerAnswer(u, init, json) {
    const w = state.search;
    if (w.mode === "down") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (u.pathname === "/runs" && init.method === "POST") {
      if (w.refuse) return json(w.refuse.body, w.refuse.status);
      const body = JSON.parse(init.body);
      const key = `${body.sheetId}|${body.night}`;
      const existing = w.runs.get(key);
      if (existing) return json({ runId: existing.runId, state: existing.state, reused: true });
      if (w.busy > 0) {
        w.busy -= 1;
        return json({ error: "A search is already running.", code: "busy", ...(w.busyWithRunId ? { runId: "manual-run-1" } : {}) }, 409);
      }
      const run = {
        runId: `nightly-${body.night}`, trigger: "scheduled", kind: "nightly", night: body.night,
        state: w.failAtStart ? "failed" : "running", found: 0, written: 0, reads: 0,
        message: w.failAtStart ? "No saved roles or keywords for this Sheet." : "Searching.",
        ...(w.failAtStart ? w.startExtra : {}),
      };
      w.runs.set(key, run);
      if (!w.failAtStart) w.searches += 1;
      return json({ runId: run.runId, state: run.state, reused: false });
    }
    const one = /^\/runs\/(.+)$/.exec(u.pathname);
    if (one && !init.method) {
      const run = [...w.runs.values()].find((r) => r.runId === decodeURIComponent(one[1]));
      if (!run) return json({ error: "missing" }, 404);
      run.reads += 1;
      if (run.state === "running" && run.reads >= w.readsToFinish) Object.assign(run, w.final);
      const { reads: _reads, ...shown } = run;
      return json(shown);
    }
    return json({ error: "unexpected" }, 404);
  }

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
    workerState: () => state.worker,
    workerPort: 19540,
    mintGoogleAccessToken: mint === null ? null : async () => {
      state.mints += 1;
      return mint ? mint() : GOOGLE;
    },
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
  const posts = () => state.requests.filter((r) => r.init.method === "POST" && new URL(r.url).pathname === "/api/workflow/autopilot/runs");
  const workerRequests = () => state.requests.filter((r) => Number(new URL(r.url).port) === WORKER_PORT);
  const workerPosts = () => workerRequests().filter((r) => r.init.method === "POST");
  const workerReads = () => workerRequests().filter((r) => !r.init.method);
  const postedNights = () => posts().map((r) => JSON.parse(r.init.body).slotKey);
  return {
    timer, state, power, intervals, finished, logs, advance, sleepUntil, posts, postedNights, now: () => new Date(ms),
    workerPosts, workerReads, workerRequests,
  };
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
  assert.deepEqual(JSON.parse(post.init.body), {
    trigger: "nightly", slotKey: "night-2026-12-11",
    search: "Nightly search did not run: the search helper on this Mac is not this app's own.",
    sheetId: SHEET_ID,
  });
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
  // W1-S6: the worker's port and ownership, and the injected Google token minter.
  assert.match(wiring, /workerState: \(\) => supervisor\?\.snapshot\(\)\.worker/);
  assert.match(wiring, /workerPort: DEFAULT_PORTS\.worker/);
  assert.match(wiring, /mintGoogleAccessToken/);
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

// ---- W1-S6: the nightly search first (NIGHTLY-SEARCH-CONTRACT.md) ------------------------

const OWN_WORKER = { own: true, state: "running", port: WORKER_PORT };
/** Enough microtask turns for a whole chain of fake requests. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await flush();
};
/** The sentence the prepare run carried for its log. */
const searchSaid = (/** @type {ReturnType<typeof world>} */ w) => JSON.parse(w.posts().at(-1)?.init.body ?? "{}").search;
/** The Google token appears nowhere but the one worker POST body. */
function assertTokenOnlyInWorkerPost(/** @type {ReturnType<typeof world>} */ w, expectedSends = 1) {
  const carrying = w.state.requests.filter((r) => JSON.stringify(r).includes(GOOGLE));
  assert.equal(carrying.length, expectedSends, "the Google token is sent once");
  for (const r of carrying) assert.equal(r.url, `http://127.0.0.1:${WORKER_PORT}/runs`);
  for (const line of w.logs) assert.ok(!line.includes(GOOGLE), `never logged: ${line}`);
  for (const r of w.posts()) assert.ok(!r.init.body.includes(GOOGLE), "never sent to the API");
}

test("isWeekdayNight: the night key's own date decides, Monday to Friday", () => {
  assert.equal(isWeekdayNight("night-2026-12-14"), true); // Monday
  assert.equal(isWeekdayNight("night-2026-12-18"), true); // Friday
  assert.equal(isWeekdayNight("night-2026-12-12"), false); // Saturday
  assert.equal(isWeekdayNight("night-2026-12-13"), false); // Sunday
  assert.equal(isWeekdayNight("tonight"), false);
});

test("weekday: search first with the contract's body and header, read every 30 s, then the prepare run names the result", async () => {
  const w = world({ at: local("2026-12-14T01:59:00"), worker: OWN_WORKER });
  seedNight(w, "night-2026-12-13");
  w.timer.start();
  await settle();
  const before = w.posts().length;
  await w.advance(1 * MIN); // 02:00 Monday
  await settle();
  assert.equal(w.workerPosts().length, 1, "one search asked for");
  const post = w.workerPosts()[0];
  assert.equal(post.url, `http://127.0.0.1:${WORKER_PORT}/runs`);
  assert.equal(post.init.headers[TOKEN_HEADER], TOKEN);
  assert.equal(Object.keys(post.init.headers).some((k) => k.toLowerCase() === "origin"), false);
  assert.deepEqual(JSON.parse(post.init.body), {
    trigger: "nightly", night: "2026-12-14", sheetId: SHEET_ID, maxLeads: NIGHTLY_MAX_LEADS, googleAccessToken: GOOGLE,
  });
  assert.equal(w.posts().length, before, "the prepare run waits for the search");
  await w.advance(SEARCH_POLL_MS);
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  const reads = w.workerReads();
  assert.equal(reads.length, 2);
  assert.equal(reads[0].url, `http://127.0.0.1:${WORKER_PORT}/runs/nightly-2026-12-14`);
  assert.equal(reads[1].at - reads[0].at, SEARCH_POLL_MS, "read every 30 s");
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-14"], "then the prepare run, once");
  /* This worker lists no writtenRows (an older build), so the new roles wait for the next night (W1 B7). */
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet. The new roles will be prepared the next night, or after you open JobBored.");
  assert.equal(w.state.runs.get("night-2026-12-14").search, searchSaid(w), "the API got the sentence for its run log");
  assert.equal(w.state.mints, 1, "the token is requested once");
  assertTokenOnlyInWorkerPost(w);
  await w.advance(6 * 60 * MIN);
  await settle();
  assert.equal(w.workerPosts().length, 1, "no second search that night");
  assert.equal(w.state.search.searches, 1);
  w.timer.stop();
});

test("weekend: no search on Saturday or Sunday mornings; the prepare run still starts and says so", async () => {
  for (const at of ["2026-12-12T03:00:00", "2026-12-13T03:00:00", "2026-12-14T01:00:00"]) {
    // 2026-12-14 01:00 is still Sunday's night: the key's date decides, not the wall clock's.
    const w = world({ at: local(at), worker: OWN_WORKER });
    w.timer.start();
    await settle();
    assert.equal(w.workerRequests().length, 0, `${at}: nothing asked of the worker`);
    assert.equal(w.state.mints, 0, `${at}: no Google token minted`);
    assert.equal(w.posts().length, 1, `${at}: the prepare run starts`);
    assert.equal(searchSaid(w), "No nightly search on Saturday or Sunday mornings.");
    w.timer.stop();
  }
});

test("nobody signed in (the minter answers null): no search is posted; the run log says so; the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER, mint: () => null });
  w.timer.start();
  await settle();
  assert.equal(w.state.mints, 1);
  assert.equal(w.workerPosts().length, 0);
  assert.equal(w.posts().length, 1);
  assert.match(searchSaid(w), /nobody is signed in to Google in JobBored/);
  assert.ok(w.logs.some((l) => /nobody is signed in/.test(l)), "the app log says it too");
  w.timer.stop();
});

test("no minter wired, or a minter that throws: no search, plain sentence, prepare run starts, no error text logged", async () => {
  const unwired = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER, mint: null });
  unwired.timer.start();
  await settle();
  assert.equal(unwired.workerPosts().length, 0);
  assert.match(searchSaid(unwired), /nobody is signed in/);
  unwired.timer.stop();
  const throwing = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER, mint: () => { throw new Error(`refresh failed for ${GOOGLE}`); } });
  throwing.timer.start();
  await settle();
  assert.equal(throwing.workerPosts().length, 0);
  assert.match(searchSaid(throwing), /could not get a fresh Google sign-in/);
  for (const line of throwing.logs) assert.ok(!line.includes(GOOGLE));
  throwing.timer.stop();
});

for (const worker of [null, { own: false, state: "attached", port: WORKER_PORT }, { own: false, state: "conflict", port: WORKER_PORT }]) {
  test(`the worker is not this build's own (${worker ? worker.state : "no snapshot"}): nothing is posted to it, no token minted`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker });
    w.timer.start();
    await settle();
    assert.equal(w.workerRequests().length, 0);
    assert.equal(w.state.mints, 0);
    assert.equal(w.posts().length, 1, "the prepare run still starts");
    assert.match(searchSaid(w), /not this app's own/);
    w.timer.stop();
  });
}

test("no Sheet known to the API: no search, no token; the prepare run is still asked for", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER, sheetId: "" });
  w.timer.start();
  await settle();
  assert.equal(w.workerRequests().length, 0);
  assert.equal(w.state.mints, 0);
  assert.match(searchSaid(w), /does not know your Sheet yet/);
  w.timer.stop();
});

const REFUSALS = [
  { status: 401, code: "token_required", said: /did not accept this app's key/ },
  { status: 403, code: "origin_not_allowed", said: /only takes requests from the JobBored app/ },
  { status: 403, code: "loopback_only", said: /only takes requests from this Mac/ },
  { status: 409, code: "google_access_missing", said: /no Google sign-in reached the search helper/ },
  { status: 422, code: "invalid_request", said: /request was not valid/ },
  { status: 500, code: "internal", said: /refused \(500 internal\)/ },
];
for (const refusal of REFUSALS) {
  test(`refusal ${refusal.status} ${refusal.code}: asked once, not read, and the prepare run still starts`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.refuse = { status: refusal.status, body: { error: "Refused.", code: refusal.code } };
    w.timer.start();
    await settle();
    assert.equal(w.workerPosts().length, 1);
    assert.equal(w.workerReads().length, 0);
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.match(searchSaid(w), refusal.said);
    assertTokenOnlyInWorkerPost(w);
    w.timer.stop();
  });
}

for (const withRunId of [true, false]) {
  test(`busy (${withRunId ? "with" : "without"} a runId): asked again after 30 s with the token minted once, then searched`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.busy = 2;
    w.state.search.busyWithRunId = withRunId;
    w.timer.start();
    await settle();
    assert.equal(w.workerPosts().length, 1);
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(w.workerPosts().length, 2);
    assert.equal(w.workerPosts()[1].at - w.workerPosts()[0].at, SEARCH_POLL_MS);
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(w.workerPosts().length, 3, "the third ask is accepted");
    await w.advance(2 * SEARCH_POLL_MS);
    await settle();
    assert.equal(w.state.mints, 1, "requested once, whatever the retries");
    assert.equal(w.state.search.searches, 1);
    assert.equal(w.posts().length, 1);
    assert.match(searchSaid(w), /looked at 3 roles and added 2 new ones/);
    // Only the accepted request started a run with the token; the two refused asks used nothing.
    assertTokenOnlyInWorkerPost(w, 3);
    w.timer.stop();
  });
}

test("busy all night: gives up within 40 minutes and the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.busy = 10_000;
  w.timer.start();
  await settle();
  for (let i = 0; i < 90; i += 1) {
    await w.advance(SEARCH_POLL_MS);
    await settle();
  }
  assert.equal(w.posts().length, 1);
  assert.equal(searchSaid(w), "Nightly search did not run: another search was still running.");
  assert.ok(w.posts()[0].at - local("2026-12-14T03:00:00").getTime() <= SEARCH_MAX_WAIT_MS);
  assert.equal(w.state.mints, 1);
  w.timer.stop();
});

test("a night that cannot start (one failed run): the log points at Find jobs and the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.failAtStart = true;
  w.timer.start();
  await settle();
  assert.equal(w.posts().length, 1);
  /* The worker's own reason ("No saved roles or keywords for this Sheet.") is not repeated (r6 repair F1). */
  assert.equal(searchSaid(w), "Nightly search could not start. Fix your search settings, then use Find jobs to search now; tonight will not search again.");
  w.timer.stop();
});

test("Google rejects the token mid-run: the run ends failed with the sign-in sentence; the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 0, message: "Google sign-in expired. Open JobBored and sign in again." };
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1);
  assert.equal(searchSaid(w), "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.");
  w.timer.stop();
});

test("a slow search: read every 30 s for at most 40 minutes, then the prepare run starts anyway", async () => {
  const start = local("2026-12-14T03:00:00");
  const w = world({ at: start, worker: OWN_WORKER });
  w.state.search.readsToFinish = Infinity;
  w.timer.start();
  await settle();
  for (let i = 0; i < 39 * 2; i += 1) {
    await w.advance(SEARCH_POLL_MS);
    await settle();
  }
  assert.equal(w.posts().length, 0, "still waiting at 39 minutes");
  for (let i = 0; i < 6; i += 1) {
    await w.advance(SEARCH_POLL_MS);
    await settle();
  }
  assert.equal(w.posts().length, 1, "the prepare run starts once the 40 minutes are up");
  assert.ok(w.posts()[0].at - start.getTime() <= SEARCH_MAX_WAIT_MS, "never later than 40 minutes");
  assert.ok(w.workerReads().length <= SEARCH_MAX_WAIT_MS / SEARCH_POLL_MS + 1);
  assert.match(searchSaid(w), /still running after 40 minutes/);
  w.timer.stop();
});

test("the worker does not answer: plain sentence, the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.mode = "down";
  w.timer.start();
  await settle();
  assert.equal(w.posts().length, 1);
  assert.equal(searchSaid(w), "Nightly search did not run: the search helper did not answer.");
  w.timer.stop();
});

test("sleep catch-up: a Mac asleep at 02:00 searches once on waking, then prepares; later wakes ask nothing", async () => {
  const w = world({ at: local("2026-12-13T23:00:00"), worker: OWN_WORKER });
  seedNight(w, "night-2026-12-13");
  w.timer.start();
  await settle();
  const before = w.posts().length; // the startup answer for the already-run Sunday night
  w.sleepUntil(local("2026-12-14T08:15:00"));
  w.power.emit("resume");
  w.power.emit("unlock-screen");
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  w.power.emit("resume");
  await settle();
  await w.advance(3 * 60 * MIN);
  await settle();
  assert.equal(w.workerPosts().length, 1, "one search for the missed night");
  assert.equal(JSON.parse(w.workerPosts()[0].init.body).night, "2026-12-14");
  assert.deepEqual(w.postedNights().slice(before), ["night-2026-12-14"]);
  assert.equal(w.state.mints, 1);
  w.timer.stop();
});

test("asleep for three nights: one search, for the current night only", async () => {
  const w = world({ at: local("2026-12-14T22:00:00"), worker: OWN_WORKER });
  seedNight(w, "night-2026-12-14");
  w.timer.start();
  await settle();
  w.sleepUntil(local("2026-12-17T10:00:00"));
  w.power.emit("resume");
  await settle();
  await w.advance(60 * MIN);
  await settle();
  assert.deepEqual(w.workerPosts().map((r) => JSON.parse(r.init.body).night), ["2026-12-17"]);
  w.timer.stop();
});

test("relaunch after the night was prepared: the API's claimed night means no second search and no token", async () => {
  const first = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  first.timer.start();
  await settle();
  await first.advance(2 * SEARCH_POLL_MS);
  await settle();
  first.timer.stop();
  assert.equal(first.posts().length, 1);
  const second = world({ at: local("2026-12-14T06:00:00"), worker: OWN_WORKER, shared: { runs: first.state.runs, search: first.state.search } });
  second.timer.start();
  await settle();
  assert.equal(second.workerPosts().length, 0, "no second search");
  assert.equal(second.state.mints, 0, "no token asked for");
  assert.equal(first.state.search.searches, 1);
  second.timer.stop();
});

test("relaunch mid-search (quit before the prepare run): the worker answers reused, so still one search", async () => {
  const first = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  first.state.search.readsToFinish = 4;
  first.timer.start();
  await settle();
  first.timer.stop(); // quit while the search runs
  await first.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(first.posts().length, 0, "a stopped timer asks for nothing more");
  const second = world({ at: local("2026-12-14T03:10:00"), worker: OWN_WORKER, shared: { runs: first.state.runs, search: first.state.search } });
  second.timer.start();
  await settle();
  for (let i = 0; i < 4; i += 1) {
    await second.advance(SEARCH_POLL_MS);
    await settle();
  }
  assert.equal(first.state.search.searches, 1, "the worker started one search for the night");
  assert.deepEqual(second.postedNights(), ["night-2026-12-14"]);
  assert.match(searchSaid(second), /looked at 3 roles and added 2 new ones/);
  second.timer.stop();
});

// ---- Wave 5 fixes: autopilot-w1-train-B6 and B7 ------------------------------------

/** Two rows as the worker wrote them (NIGHTLY-SEARCH-CONTRACT r4). */
const WRITTEN_ROWS = [
  { title: "Growth Analyst", company: "Northwind Studio", link: "https://example.invalid/jobs/growth", location: "Remote", source: "Nightly search", salary: "", fitScore: 9, status: "New", dateFound: "2026-12-14", summary: "" },
  { title: "Data Lead", company: "Cedar Relay", link: "https://example.invalid/jobs/data-lead", location: "Remote", source: "Nightly search", salary: "", fitScore: 8, status: "New", dateFound: "2026-12-14", summary: "" },
];

test("autopilot-w1-train-B7: after a done search the written rows go to the API before the prepare run, which names the Sheet", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { ...w.state.search.final, writtenRows: WRITTEN_ROWS };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1, "the rows were handed to the API once");
  assert.deepEqual(w.state.appended[0], { sheetId: SHEET_ID, rows: WRITTEN_ROWS });
  const append = w.state.requests.find((r) => new URL(r.url).pathname === "/api/workflow/autopilot/candidates/append");
  assert.equal(append?.init.headers[TOKEN_HEADER], TOKEN, "with the app's token");
  assert.equal(Object.keys(append?.init.headers ?? {}).some((k) => k.toLowerCase() === "origin"), false, "and no Origin");
  const claim = w.posts()[0];
  assert.ok(append && claim && w.state.requests.indexOf(append) < w.state.requests.indexOf(claim), "appended before the prepare run is asked for");
  assert.equal(JSON.parse(claim.init.body).sheetId, SHEET_ID, "the claim is pinned to the searched Sheet");
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet.");
  assertTokenOnlyInWorkerPost(w);
  w.timer.stop();
});

test("autopilot-w1-train-B7: a search that wrote rows but did not list them says when they will be prepared", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 0, "nothing to hand over");
  assert.equal(w.posts().length, 1, "the prepare run starts as before");
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet. The new roles will be prepared the next night, or after you open JobBored.");
  w.timer.stop();
});

test("autopilot-w1-train-B7: an API that refuses the rows still gets the prepare run, and the log says when they will be prepared", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { ...w.state.search.final, writtenRows: WRITTEN_ROWS };
  w.state.appendStatus = 403;
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1);
  assert.match(searchSaid(w), /The new roles will be prepared the next night, or after you open JobBored\.$/);
  w.timer.stop();
});

for (const status of [404, 405]) {
  test(`autopilot-w1-train-B6: a search helper without the nightly route (${status}) is named in plain words and the prepare run starts`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.refuse = { status, body: { ok: false, message: status === 405 ? "Method not allowed" : "Not found" } };
    w.timer.start();
    await settle();
    assert.equal(w.workerPosts().length, 1, "asked once");
    assert.equal(w.workerReads().length, 0);
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.equal(searchSaid(w), "Nightly search did not run: this build's search helper cannot run a nightly search yet. JobBored prepared the roles already in your Sheet.");
    assertTokenOnlyInWorkerPost(w);
    w.timer.stop();
  });
}

// ---- Wave 6: contract r4.1, the rows a FAILED search wrote ---------------------------

const EXPIRED = "Google sign-in expired. Open JobBored and sign in again.";

test("r4.1: a failed search that wrote rows hands them to the API before the prepare run, and the log says it stopped", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 0, message: EXPIRED, writtenRows: WRITTEN_ROWS };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1, "the rows that landed were handed over");
  assert.deepEqual(w.state.appended[0], { sheetId: SHEET_ID, rows: WRITTEN_ROWS });
  const append = w.state.requests.find((r) => new URL(r.url).pathname === "/api/workflow/autopilot/candidates/append");
  const claim = w.posts()[0];
  assert.ok(append && claim && w.state.requests.indexOf(append) < w.state.requests.indexOf(claim), "appended before the prepare run");
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight.`);
  assertTokenOnlyInWorkerPost(w);
  w.timer.stop();
});

test("r4.1: a failed search that wrote one row says it is preparing it, not them", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 1, written: 0, message: EXPIRED, writtenRows: WRITTEN_ROWS.slice(0, 1) };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1);
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} It added 1 role to your Sheet before it stopped; JobBored is preparing it tonight.`);
  w.timer.stop();
});

test("r4.1: a done search that wrote rows says it finished; the same rows are handed over", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { ...w.state.search.final, writtenRows: WRITTEN_ROWS.slice(0, 1) };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1);
  assert.equal(w.state.appended[0].rows.length, 1);
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet.");
  assert.ok(w.logs.some((line) => /handed 1 row from the finished search to tonight's prepare run/.test(line)), w.logs.join("\n"));
  w.timer.stop();
});

test("r4.1: a failed search whose rows the API refuses still gets the prepare run, and the log says when they will be prepared", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 0, message: EXPIRED, writtenRows: WRITTEN_ROWS };
  w.state.appendStatus = 500;
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} It added 2 roles to your Sheet before it stopped. The new roles will be prepared the next night, or after you open JobBored.`);
  w.timer.stop();
});

test("r4.1: a failed search with an empty writtenRows hands nothing over and says only that it did not finish", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 0, written: 0, message: EXPIRED, writtenRows: [] };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 0);
  assert.equal(searchSaid(w), `Nightly search did not finish: ${EXPIRED}`);
  w.timer.stop();
});

test("r4.1: relaunch after a failed search with rows: the worker answers reused, the rows go over once more and nothing is searched again", async () => {
  const first = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  first.state.search.final = { state: "failed", found: 4, written: 0, message: EXPIRED, writtenRows: WRITTEN_ROWS };
  first.state.search.readsToFinish = 4;
  first.timer.start();
  await settle();
  first.timer.stop(); // quit while the search runs, before anything was handed over
  const second = world({ at: local("2026-12-14T03:10:00"), worker: OWN_WORKER, shared: { runs: first.state.runs, search: first.state.search } });
  second.timer.start();
  await settle();
  for (let i = 0; i < 4; i += 1) {
    await second.advance(SEARCH_POLL_MS);
    await settle();
  }
  assert.equal(first.state.search.searches, 1, "one search for the night");
  assert.equal(second.state.appended.length, 1, "the relaunched timer handed the rows over");
  assert.match(searchSaid(second), /before it stopped; JobBored is preparing them tonight\.$/);
  second.timer.stop();
});

test("r4.1: at most 200 rows from a failed search are handed over", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  const many = Array.from({ length: 250 }, (_, i) => ({ ...WRITTEN_ROWS[0], link: `https://example.invalid/jobs/n-${i}` }));
  w.state.search.final = { state: "failed", found: 250, written: 0, message: EXPIRED, writtenRows: many };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended[0].rows.length, 200);
  assert.match(searchSaid(w), /It added 200 roles to your Sheet before it stopped/);
  w.timer.stop();
});

test("r4.1: a search that failed before its POST answered but wrote rows reads as stopped, not as unable to start", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.failAtStart = true; // the POST already answers state "failed"
  w.state.search.final = { state: "failed", found: 4, written: 0, message: EXPIRED, writtenRows: WRITTEN_ROWS };
  w.state.search.readsToFinish = 1;
  // The failed run lists the rows that landed before Google refused the token.
  const realRuns = w.state.search.runs;
  const set = realRuns.set.bind(realRuns);
  realRuns.set = (key, run) => set(key, Object.assign(run, { writtenRows: WRITTEN_ROWS, message: EXPIRED }));
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1);
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight.`);
  w.timer.stop();
});

/* WAVE7 item 5: the worker's `found` counts every role it looked at, including ones already in the Sheet, so
   the run log never calls them "new". Only `written` (the rows it added) are new. */
for (const [label, counts, said] of [
  ["all already in the Sheet", { found: 5, written: 0 }, "Nightly search looked at 5 roles and added no new ones to your Sheet."],
  ["one looked at, one added", { found: 1, written: 1 }, "Nightly search looked at 1 role and added 1 new one to your Sheet."],
  ["nothing at all", { found: 0, written: 0 }, "Nightly search looked at no roles and added nothing to your Sheet."],
  /* Adversary: counts off the contract (written above found, a text or fractional found) never make a
     sentence that looks at fewer roles than it adds. */
  ["written above found", { found: 2, written: 7 }, "Nightly search looked at 7 roles and added 7 new ones to your Sheet."],
  ["found as text", { found: "3", written: 2 }, "Nightly search looked at 2 roles and added 2 new ones to your Sheet."],
  ["a fractional found", { found: 2.5, written: 2 }, "Nightly search looked at 2 roles and added 2 new ones to your Sheet."],
]) {
  test(`WAVE7 item 5: a done search with ${label} says what it looked at and what it added`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { state: "done", ...counts, message: "Done.", writtenRows: [] };
    w.timer.start();
    await settle();
    await w.advance(2 * SEARCH_POLL_MS);
    await settle();
    // A worker that added rows without listing them also says when they will be prepared (W1 B7).
    assert.ok(searchSaid(w).startsWith(said), searchSaid(w));
    assert.doesNotMatch(searchSaid(w), /found \d+ new role/, "never 'found N new roles'");
    w.timer.stop();
  });
}

// ---- NIGHTLY-SEARCH-CONTRACT r5: rows found in the Sheet after an unconfirmed save -------------------------
// `uncertainRows` has the writtenRows shape: an append whose answer was lost, and a re-read found the row. It is
// in the Sheet, so it goes to the API with the written rows, each role once by the append route's identity.

/** A row whose save Google did not confirm, found by the re-read. */
const UNCERTAIN_ROW = { ...WRITTEN_ROWS[0], title: "Ops Analyst", company: "Birch Ledger", link: "https://example.invalid/jobs/ops", fitScore: 7 };
/** The first written row again, as the worker could list it in both lists (tracking parameter and trailing slash). */
const SAME_AS_WRITTEN = { ...WRITTEN_ROWS[0], link: "https://example.invalid/jobs/growth/?utm_source=nightly" };

/* The app bundle does not ship server/ (nor its dependencies), so equality with the API's postingRoleId is checked
   in tests/autopilot-append-identity.test.mjs; here, the identities themselves. */
test("r5: appendIdentity normalizes a link as the append route does", () => {
  for (const [link, id] of /** @type {Array<[unknown, string]>} */ ([
    ["https://example.invalid/jobs/growth", "posting:https://example.invalid/jobs/growth"],
    ["https://example.invalid/jobs/growth/?utm_source=nightly#top", "posting:https://example.invalid/jobs/growth"],
    ["HTTPS://Example.invalid:443/a?b=1&ref=x", "posting:https://example.invalid/a?b=1"],
    ["http://example.invalid:80/", "posting:http://example.invalid/"],
    ["https://user:pw@example.invalid/x", ""], ["mailto:hr@example.invalid", ""], ["not a link", ""], ["", ""], [42, ""], [null, ""],
  ])) assert.equal(appendIdentity(link), id, String(link));
});

test("r5: a done search with uncertain rows only hands them over before the prepare run, and the log counts them", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "done", found: 3, written: 0, message: "Done.", writtenRows: [], uncertainRows: [UNCERTAIN_ROW] };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1);
  assert.deepEqual(w.state.appended[0], { sheetId: SHEET_ID, rows: [UNCERTAIN_ROW] });
  const append = w.state.requests.find((r) => new URL(r.url).pathname === "/api/workflow/autopilot/candidates/append");
  const claim = w.posts()[0];
  assert.ok(append && claim && w.state.requests.indexOf(append) < w.state.requests.indexOf(claim), "appended before the prepare run");
  assert.equal(searchSaid(w),
    "Nightly search looked at 3 roles and added no new ones to your Sheet. 1 role was found already in your Sheet after a save JobBored could not confirm.");
  assert.ok(w.logs.some((l) => l.includes("handed 1 row (0 added, 1 found after an unconfirmed save) from the finished search")), w.logs.join("\n"));
  assertTokenOnlyInWorkerPost(w);
  w.timer.stop();
});

test("r5: a done search with written and uncertain rows hands both over in one request; the log says how many of each", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS, uncertainRows: [UNCERTAIN_ROW] };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1, "one append call");
  assert.deepEqual(w.state.appended[0].rows, [...WRITTEN_ROWS, UNCERTAIN_ROW]);
  assert.equal(searchSaid(w),
    "Nightly search looked at 3 roles and added 2 new ones to your Sheet. 1 more role was found already in your Sheet after a save JobBored could not confirm.");
  assert.equal(w.posts().length, 1);
  w.timer.stop();
});

test("r5: a row listed in both writtenRows and uncertainRows is posted once", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = {
    state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS,
    uncertainRows: [SAME_AS_WRITTEN, UNCERTAIN_ROW, { ...UNCERTAIN_ROW, link: "https://example.invalid/jobs/ops#again" }],
  };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.state.appended.length, 1);
  const ids = w.state.appended[0].rows.map((/** @type {any} */ r) => appendIdentity(r.link));
  assert.equal(new Set(ids).size, ids.length, "each role once");
  assert.deepEqual(w.state.appended[0].rows, [...WRITTEN_ROWS, UNCERTAIN_ROW]);
  assert.match(searchSaid(w), /added 2 new ones to your Sheet\. 1 more role was found already in your Sheet after a save JobBored could not confirm\.$/);
  w.timer.stop();
});

test("r5: neither list (absent or empty uncertainRows) changes nothing", async () => {
  for (const uncertainRows of [undefined, []]) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { ...w.state.search.final, writtenRows: [], ...(uncertainRows ? { uncertainRows } : {}) };
    w.timer.start();
    await settle();
    await w.advance(2 * SEARCH_POLL_MS);
    await settle();
    assert.equal(w.state.appended.length, 0, "nothing to hand over");
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet. The new roles will be prepared the next night, or after you open JobBored.");
    assert.ok(!w.logs.some((l) => /unconfirmed/.test(l)));
    w.timer.stop();
  }
  // Written rows only, uncertainRows empty: exactly the r4 hand-over.
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { ...w.state.search.final, writtenRows: WRITTEN_ROWS, uncertainRows: [] };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet.");
  w.timer.stop();
});

test("r5: a failed search with written and uncertain rows hands both over and says it stopped", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 2, message: EXPIRED, writtenRows: WRITTEN_ROWS, uncertainRows: [UNCERTAIN_ROW] };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.deepEqual(w.state.appended[0].rows, [...WRITTEN_ROWS, UNCERTAIN_ROW]);
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} It added 2 roles to your Sheet before it stopped, and 1 more role was found already in your Sheet after a save JobBored could not confirm; JobBored is preparing them tonight.`);
  w.timer.stop();
});

test("r5: a failed search with only uncertain rows reads as stopped and hands the row over", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 1, written: 0, message: EXPIRED, writtenRows: [], uncertainRows: [UNCERTAIN_ROW] };
  w.state.appendStatus = 500;
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(searchSaid(w),
    `Nightly search did not finish: ${EXPIRED} 1 role was found already in your Sheet after a save JobBored could not confirm. The new roles will be prepared the next night, or after you open JobBored.`);
  w.timer.stop();
});

test("r5: more than 200 rows across both lists go over in a second request, never past the route's limit", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  const written = Array.from({ length: 150 }, (_, i) => ({ ...WRITTEN_ROWS[0], link: `https://example.invalid/jobs/w-${i}` }));
  const uncertain = Array.from({ length: 80 }, (_, i) => ({ ...UNCERTAIN_ROW, link: `https://example.invalid/jobs/u-${i}` }));
  w.state.search.final = { state: "done", found: 230, written: 150, message: "Done.", writtenRows: written, uncertainRows: uncertain };
  w.timer.start();
  await settle();
  await w.advance(2 * SEARCH_POLL_MS);
  await settle();
  assert.deepEqual(w.state.appended.map((b) => b.rows.length), [200, 30]);
  assert.match(searchSaid(w), /80 more roles were found already in your Sheet after a save JobBored could not confirm\.$/);
  w.timer.stop();
});

// ---- NIGHTLY-SEARCH-CONTRACT r6 (a): Google refused the sign-in, said by a stable code -------------------------
// The worker adds `errorCode: "google_signin_expired"` next to its sign-in message. The timer keys its own
// sign-in sentence on that code and never repeats the worker's text; a failed run without the code (an older
// worker) says only that it did not finish, unless its message is exactly the contract's sign-in sentence.

const SIGNIN_CODE = "google_signin_expired";
/** Text the timer must never repeat: a marker and a token-shaped string inside the worker's message. */
const MARKER = "WORKER-FREE-TEXT-7f3c9a";
const FAKE_LEAKED = "ya29.fake-leaked-provider-token-0000";
const NOISY_MESSAGE = `${MARKER}: Sheets said 401 for Bearer ${FAKE_LEAKED}`;

/** Everything the timer wrote: its log lines, every request body it sent to the API, and what it announced. */
function everythingWritten(/** @type {ReturnType<typeof world>} */ w) {
  const toApi = w.state.requests.filter((r) => Number(new URL(r.url).port) !== WORKER_PORT).map((r) => r.init.body ?? "");
  return [...w.logs, ...toApi, JSON.stringify(w.finished), JSON.stringify([...w.state.runs.values()])].join("\n");
}

test("r6: a failed search with the sign-in code says the timer's own sign-in sentence; the prepare run starts", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 0, message: EXPIRED, errorCode: SIGNIN_CODE };
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(SIGN_IN_EXPIRED, "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.");
  assert.equal(searchSaid(w), "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.");
  assert.equal(w.workerPosts().length, 1, "not searched again");
  w.timer.stop();
});

test("r6: a failed search with the Sheet-forbidden code says the Sheet cannot be written, not to sign in again", async () => {
  /* The worker words a 403 as a sign-in problem in its message; the code wins, whatever the message says. */
  for (const message of [undefined, EXPIRED, NOISY_MESSAGE]) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { state: "failed", found: 2, written: 0, errorCode: "google_sheet_forbidden", ...(message === undefined ? {} : { message }) };
    w.timer.start();
    await settle();
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(searchSaid(w), "Nightly search did not finish: JobBored cannot write to this Sheet. Check that this Google account can edit it.", String(message));
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.equal(w.workerPosts().length, 1, "not searched again");
    assert.ok(!everythingWritten(w).includes(MARKER) && !everythingWritten(w).includes(FAKE_LEAKED));
    w.timer.stop();
  }
});

test("r6: with the sign-in code the sentence is the same whatever the worker's message says, or with none", async () => {
  for (const message of [undefined, "", "Something else entirely.", NOISY_MESSAGE]) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { state: "failed", found: 1, written: 0, errorCode: SIGNIN_CODE, ...(message === undefined ? {} : { message }) };
    w.timer.start();
    await settle();
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(searchSaid(w), "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.", String(message));
    w.timer.stop();
  }
});

test("r6: a failed search with the sign-in code that wrote rows hands them over and says to sign in again", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 2, message: EXPIRED, errorCode: SIGNIN_CODE, writtenRows: WRITTEN_ROWS };
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
  assert.equal(searchSaid(w),
    "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again. It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight.");
  w.timer.stop();
});

test("r6: a night that could not start because Google refused the sign-in says to sign in again, not to fix the settings", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.failAtStart = true;
  const realRuns = w.state.search.runs;
  const set = realRuns.set.bind(realRuns);
  realRuns.set = (key, run) => set(key, Object.assign(run, { message: EXPIRED, errorCode: SIGNIN_CODE }));
  w.timer.start();
  await settle();
  assert.equal(searchSaid(w), "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.");
  w.timer.stop();
});

test("r6: a failed search without the code (an older worker) says it did not finish, without the worker's words", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "failed", found: 4, written: 0, message: "The search stopped early." };
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(searchSaid(w), "Nightly search did not finish.");
  const bare = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  bare.state.search.final = { state: "failed", found: 4, written: 0, message: "" };
  bare.timer.start();
  await settle();
  await bare.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(searchSaid(bare), "Nightly search did not finish.");
  w.timer.stop();
  bare.timer.stop();
});

test("r6: an unknown code, a code in the wrong case or a code that is not text is ignored", async () => {
  for (const errorCode of ["google_quota_exceeded", "GOOGLE_SIGNIN_EXPIRED", true, 401, { code: SIGNIN_CODE }]) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { state: "failed", found: 4, written: 0, message: "The search stopped early.", errorCode };
    w.timer.start();
    await settle();
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(searchSaid(w), "Nightly search did not finish.", JSON.stringify(errorCode));
    w.timer.stop();
  }
});

test("r6: a done search carrying the sign-in code still reads as done (the code only names why a run failed)", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "done", found: 3, written: 2, message: NOISY_MESSAGE, errorCode: SIGNIN_CODE, writtenRows: WRITTEN_ROWS };
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet.");
  w.timer.stop();
});

test("r6: the worker's message text and a token in it reach no log line, no request to the API and no stored record", async () => {
  const answers = [
    { state: "failed", found: 4, written: 2, message: NOISY_MESSAGE, errorCode: SIGNIN_CODE, writtenRows: WRITTEN_ROWS },
    { state: "failed", found: 4, written: 0, message: NOISY_MESSAGE, errorCode: SIGNIN_CODE, writeUnconfirmed: true, unconfirmedRowCount: 3 },
    { state: "done", found: 3, written: 2, message: NOISY_MESSAGE, writtenRows: WRITTEN_ROWS, uncertainRows: [UNCERTAIN_ROW] },
    { state: "done", found: 3, written: 0, message: NOISY_MESSAGE, writeUnconfirmed: true, unconfirmedRowCount: 200 },
    { state: "done", found: 3, written: 2, message: NOISY_MESSAGE, errorCode: SIGNIN_CODE },
    /* The real r6 worker: a confirming read that fails after a lost append ends the run failed, with no code. */
    { state: "failed", found: 2, written: 0, message: NOISY_MESSAGE, writtenRows: [], writeUnconfirmed: true, unconfirmedRowCount: 1 },
    { state: "failed", found: 4, written: 2, message: NOISY_MESSAGE, writtenRows: WRITTEN_ROWS, writeUnconfirmed: true },
  ];
  for (const final of answers) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = final;
    w.timer.start();
    await settle();
    await w.advance(SEARCH_POLL_MS);
    await settle();
    // The prepare run ends too, so the announcement is part of what is checked.
    Object.assign(w.state.runs.get("night-2026-12-14"), { state: "done", ready: 1, message: "1 ready." });
    await w.advance(RUN_POLL_MS);
    await settle();
    assert.equal(w.finished.length, 1, "the prepare run was announced");
    const written = everythingWritten(w);
    assert.ok(written.length > 0);
    assert.ok(!written.includes(MARKER), `the worker's text was repeated: ${JSON.stringify(final)}\n${written}`);
    assert.ok(!written.includes(FAKE_LEAKED), `a token was repeated: ${JSON.stringify(final)}`);
    assert.ok(!written.includes(GOOGLE), "the Google access token sent tonight is not repeated");
    assert.ok(!written.includes(TOKEN), "the app's key is not repeated");
    w.timer.stop();
  }
});

test("r6: a failed run without the code never repeats a message carrying tonight's Google token or the app's key", async () => {
  for (const message of [`Sheets refused ${GOOGLE}.`, `Bad key ${TOKEN}.`]) {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.final = { state: "failed", found: 4, written: 0, message };
    w.timer.start();
    await settle();
    await w.advance(SEARCH_POLL_MS);
    await settle();
    assert.equal(searchSaid(w), "Nightly search did not finish.");
    const written = everythingWritten(w);
    assert.ok(!written.includes(GOOGLE) && !written.includes(TOKEN));
    w.timer.stop();
  }
});

// ---- NIGHTLY-SEARCH-CONTRACT r6 (b): saves the worker could not confirm ------------------------------------------
// `writeUnconfirmed: true` (with `unconfirmedRowCount`, at most 200) says a confirming read failed: some rows may be
// in the Sheet without being listed. The rows that are listed go over as before, nothing is searched again, the
// night is not failed, and the run log adds one plain sentence.

const UNSURE_SOME = "Some roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.";
const unsure = (/** @type {string} */ who, them = "them") =>
  `${who} may have been saved to your Sheet without confirmation; JobBored will pick ${them} up the next time it reads your Sheet.`;

/** One night with the given search answer, read through to the prepare run. */
async function nightWith(/** @type {any} */ final) {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = final;
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  await w.advance(6 * SEARCH_POLL_MS);
  await settle();
  return w;
}

test("r6: unconfirmedSentence gives the count, 200 or more at the worker's cap, and no number for a bad count", () => {
  assert.equal(unconfirmedSentence({ writeUnconfirmed: true, unconfirmedRowCount: 1 }),
    "1 role may have been saved to your Sheet without confirmation; JobBored will pick it up the next time it reads your Sheet.");
  assert.equal(unconfirmedSentence({ writeUnconfirmed: true, unconfirmedRowCount: 3 }),
    "3 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  assert.equal(unconfirmedSentence({ writeUnconfirmed: true, unconfirmedRowCount: 199 }), unsure("199 roles"));
  assert.equal(unconfirmedSentence({ writeUnconfirmed: true, unconfirmedRowCount: 200 }),
    "200 or more roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  for (const bad of [undefined, null, 0, -3, 2.5, "3", "200", 201, 1e9, Number.MAX_SAFE_INTEGER + 2, Infinity, NaN, true, [3], { n: 3 }]) {
    assert.equal(unconfirmedSentence({ writeUnconfirmed: true, unconfirmedRowCount: bad }), UNSURE_SOME, String(bad));
  }
  for (const flag of [undefined, false, "true", 1, "yes", {}, [true], null]) {
    assert.equal(unconfirmedSentence({ writeUnconfirmed: flag, unconfirmedRowCount: 3 }), "", String(flag));
  }
});

test("r6: a done search with unconfirmed saves hands its rows over, is not searched again, is not failed, and says so once", async () => {
  const w = await nightWith({
    state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS, uncertainRows: [UNCERTAIN_ROW],
    writeUnconfirmed: true, unconfirmedRowCount: 3,
  });
  assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: [...WRITTEN_ROWS, UNCERTAIN_ROW] }], "written and uncertain rows go over exactly as before");
  assert.equal(w.workerPosts().length, 1, "the search is not asked again");
  assert.equal(w.workerReads().length, 2, "read until it ended (the second read), then never again");
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(searchSaid(w),
    "Nightly search looked at 3 roles and added 2 new ones to your Sheet. 1 more role was found already in your Sheet after a save JobBored could not confirm. "
    + "3 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  assert.doesNotMatch(searchSaid(w), /did not finish|could not start|stopped/, "the night is not failed");
  assert.equal(searchSaid(w).split("without confirmation").length, 2, "one sentence, once");
  assert.ok(w.logs.some((l) => l.includes("handed 3 rows (2 added, 1 found after an unconfirmed save) from the finished search")), w.logs.join("\n"));
  w.timer.stop();
});

test("r6: unconfirmed saves on a done search that listed no rows: nothing handed over, the sentence still added", async () => {
  const w = await nightWith({ state: "done", found: 3, written: 0, message: "Done.", writtenRows: [], writeUnconfirmed: true, unconfirmedRowCount: 1 });
  assert.equal(w.state.appended.length, 0);
  assert.equal(w.posts().length, 1);
  assert.equal(searchSaid(w),
    "Nightly search looked at 3 roles and added no new ones to your Sheet. 1 role may have been saved to your Sheet without confirmation; JobBored will pick it up the next time it reads your Sheet.");
  w.timer.stop();
});

test("r6: unconfirmed saves at the worker's cap of 200 say 200 or more", async () => {
  const w = await nightWith({ state: "done", found: 250, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS, writeUnconfirmed: true, unconfirmedRowCount: 200 });
  assert.equal(searchSaid(w),
    "Nightly search looked at 250 roles and added 2 new ones to your Sheet. 200 or more roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  w.timer.stop();
});

for (const [label, count] of /** @type {Array<[string, unknown]>} */ ([
  ["negative", -41], ["fractional", 2.75], ["text", "37"], ["huge", 987654321], ["above the cap", 201], ["zero", 0], ["absent", undefined],
])) {
  test(`r6: an unconfirmed count that is ${label} never reaches the log; the sentence has no number`, async () => {
    const w = await nightWith({
      state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS, writeUnconfirmed: true,
      ...(count === undefined ? {} : { unconfirmedRowCount: count }),
    });
    assert.equal(searchSaid(w),
      "Nightly search looked at 3 roles and added 2 new ones to your Sheet. Some roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
    if (count !== undefined && count !== 0) {
      const written = everythingWritten(w);
      assert.ok(!written.includes(String(count)), `${String(count)} never written`);
    }
    w.timer.stop();
  });
}

for (const [label, flag] of /** @type {Array<[string, unknown]>} */ ([["absent", undefined], ["false", false], ["the text \"true\"", "true"], ["1", 1]])) {
  test(`r6: writeUnconfirmed ${label} changes nothing`, async () => {
    const w = await nightWith({
      state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS,
      ...(flag === undefined ? {} : { writeUnconfirmed: flag }), unconfirmedRowCount: 3,
    });
    assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
    assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet.");
    assert.ok(!w.logs.some((l) => /without confirmation/.test(l)));
    w.timer.stop();
  });
}

test("r6: a failed search with unconfirmed saves keeps its failed sentence and hand-over, then adds the one sentence", async () => {
  const w = await nightWith({
    state: "failed", found: 4, written: 2, message: EXPIRED, errorCode: SIGNIN_CODE, writtenRows: WRITTEN_ROWS,
    writeUnconfirmed: true, unconfirmedRowCount: 2,
  });
  assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
  assert.equal(w.workerPosts().length, 1, "not searched again");
  assert.equal(searchSaid(w),
    "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again. It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight. "
    + "2 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  w.timer.stop();
});

test("r6: unconfirmed saves when the API refuses the rows: the later-preparation sentence, then the unconfirmed one", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.final = { state: "done", found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS, writeUnconfirmed: true, unconfirmedRowCount: 5 };
  w.state.appendStatus = 500;
  w.timer.start();
  await settle();
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(searchSaid(w),
    "Nightly search looked at 3 roles and added 2 new ones to your Sheet. The new roles will be prepared the next night, or after you open JobBored. "
    + "5 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  w.timer.stop();
});

// ---- NIGHTLY-SEARCH-CONTRACT r6 (c): a replayed POST /runs answers the GET's state -----------------------------
// The timer never took a replay to mean "running": it reads GET /runs/:id at once after any accepted POST and
// follows that state. These tests pin it.

/** A worker that already has tonight's run, as after a relaunch. */
function replayWorld(/** @type {any} */ run) {
  const w = world({ at: local("2026-12-14T03:10:00"), worker: OWN_WORKER });
  w.state.search.runs.set(`${SHEET_ID}|2026-12-14`, { runId: "nightly_replayed", trigger: "scheduled", kind: "nightly", night: "2026-12-14", reads: 0, ...run });
  return w;
}

for (const [state, final, said] of /** @type {Array<[string, any, string]>} */ ([
  ["done", { found: 3, written: 2, message: "Done.", writtenRows: WRITTEN_ROWS }, "Nightly search looked at 3 roles and added 2 new ones to your Sheet."],
  ["failed", { found: 4, written: 0, message: EXPIRED, errorCode: SIGNIN_CODE }, "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again."],
])) {
  test(`r6: a replayed POST that answers ${state} is settled by one read at once, never a 40-minute wait`, async () => {
    const w = replayWorld({ state, ...final });
    const start = w.now().getTime();
    w.timer.start();
    await settle();
    assert.equal(w.workerPosts().length, 1);
    const answer = w.state.search.runs.get(`${SHEET_ID}|2026-12-14`);
    assert.equal(answer.state, state, "the worker kept the ended run");
    assert.equal(w.workerReads().length, 1, "read once, straight after the POST");
    assert.equal(w.workerReads()[0].at, start, "with no wait before it");
    assert.equal(w.posts().length, 1, "the prepare run starts at once");
    assert.equal(w.posts()[0].at, start);
    assert.equal(w.state.search.searches, 0, "nothing searched again");
    assert.equal(searchSaid(w), said);
    if (state === "done") assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
    w.timer.stop();
  });
}

test("r6: a replayed POST that answers running is read every 30 s until the GET says it ended", async () => {
  const w = replayWorld({ state: "running", found: 0, written: 0, message: "Searching." });
  w.state.search.readsToFinish = 3;
  w.timer.start();
  await settle();
  assert.equal(w.workerReads().length, 1);
  assert.equal(w.posts().length, 0, "the prepare run waits while the GET says running");
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 0);
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.workerReads().length, 3);
  assert.equal(w.posts().length, 1);
  assert.equal(searchSaid(w), "Nightly search looked at 3 roles and added 2 new ones to your Sheet. The new roles will be prepared the next night, or after you open JobBored.");
  w.timer.stop();
});

test("r6: the GET decides, not the POST: a POST that says done while the GET still says running is waited for", async () => {
  const w = replayWorld({ state: "running", found: 0, written: 0, message: "Searching." });
  w.state.search.readsToFinish = 2;
  const realGet = w.state.search.runs.get.bind(w.state.search.runs);
  // The POST's replay reads the stored run; make only that answer claim "done".
  let first = true;
  w.state.search.runs.get = (key) => {
    const run = realGet(key);
    if (first && run) {
      first = false;
      return { ...run, state: "done" };
    }
    return run;
  };
  w.timer.start();
  await settle();
  assert.equal(w.workerReads().length, 1);
  assert.equal(w.posts().length, 0, "still running by the GET");
  await w.advance(SEARCH_POLL_MS);
  await settle();
  assert.equal(w.posts().length, 1);
  assert.match(searchSaid(w), /looked at 3 roles and added 2 new ones/);
  w.timer.stop();
});

/* Proof finding (feat/autopilot-nightly-proof, real worker e2555efd): a confirming read that fails after a lost
   append ends the worker's run `failed` with no code and its write error as the message ("Sheet write failed during
   append phase: Failed to read Pipeline!E2:E: HTTP 503 ..."). That text is not the owner's to read. */
test("r6: a failed search that says some saves were unconfirmed never repeats the worker's message", async () => {
  const technical = "Discovery found leads, but couldn't write them to Google Sheets. Sheet write failed during append phase: Failed to read Pipeline!E2:E: HTTP 503 - UNAVAILABLE Retry this run's write after fixing the connection.";
  const w = await nightWith({ state: "failed", found: 2, written: 0, message: technical, writtenRows: [], writeUnconfirmed: true, unconfirmedRowCount: 1 });
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(w.workerPosts().length, 1, "not searched again");
  assert.equal(searchSaid(w),
    "Nightly search did not finish. 1 role may have been saved to your Sheet without confirmation; JobBored will pick it up the next time it reads your Sheet.");
  const rows = await nightWith({ state: "failed", found: 4, written: 2, message: technical, writtenRows: WRITTEN_ROWS, writeUnconfirmed: true, unconfirmedRowCount: 3 });
  assert.deepEqual(rows.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
  assert.equal(searchSaid(rows),
    "Nightly search did not finish. It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight. "
    + "3 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  for (const world of [w, rows]) assert.ok(!everythingWritten(world).includes("Pipeline!E2:E"), "the worker's text is nowhere");
  w.timer.stop();
  rows.timer.stop();
});

test("r6: a failed search with a non-boolean unconfirmed flag reads as any failed run, with no unconfirmed sentence", async () => {
  const w = await nightWith({ state: "failed", found: 4, written: 0, message: "The search stopped early.", writeUnconfirmed: "true", unconfirmedRowCount: 3 });
  assert.equal(searchSaid(w), "Nightly search did not finish.");
  w.timer.stop();
});

// ---- r6 repair (adversary F1, F2) ----------------------------------------------------------------------------------
// F1: the timer never copies the worker's message into the run log, a log line or a stored record, on ANY path: an
// older worker's failed run without the code included. Newlines, markup and token fragments therefore cannot reach the
// owner. The one exception is not a copy: an older worker's sign-in sentence (the contract's fixed words) still reads
// as the timer's own sign-in sentence, exactly as before r6.
// F2: a night whose saves could not be confirmed is never called one that "could not start".

const FORGED = "MARKER-<b>evil</b>\n**md** [x](http://e) autopilot timer: FORGED Bearer ya29.sample-google-access";
const DID_NOT_FINISH = "Nightly search did not finish.";
const COULD_NOT_START = "Nightly search could not start. Fix your search settings, then use Find jobs to search now; tonight will not search again.";

/** Nothing of the worker's text, no part of a token and no extra line anywhere the timer wrote. */
function assertNoWorkerText(/** @type {ReturnType<typeof world>} */ w, /** @type {string} */ label) {
  const written = everythingWritten(w);
  for (const bit of ["MARKER", "FORGED", "<b>", "**md**", "http://e", "ya29.sample", "Bearer", TOKEN.slice(0, 12), TOKEN.slice(0, 12).toUpperCase(), "Pipeline!E2:E", "HTTP 503"]) {
    assert.ok(!written.includes(bit), `${label}: ${JSON.stringify(bit)} was repeated\n${written}`);
  }
  for (const line of w.logs) assert.ok(!line.includes("\n"), `${label}: a log line holds a newline: ${JSON.stringify(line)}`);
}

for (const [label, message] of /** @type {Array<[string, string]>} */ ([
  ["a newline, markup and a forged log line", FORGED],
  ["part of tonight's Google token", `auth header Bearer ${GOOGLE.slice(0, 18)}`],
  ["the app's key in upper case", `key=${encodeURIComponent(TOKEN).toUpperCase()}`],
  ["the real r6 worker's write error", "Sheet write failed during append phase: Failed to read Pipeline!E2:E: HTTP 503 - UNAVAILABLE"],
  ["a plain sentence from an older worker", "The search stopped early."],
])) {
  test(`r6 repair F1: a failed search without the code never repeats a message holding ${label}`, async () => {
    const w = await nightWith({ state: "failed", found: 2, written: 0, message });
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.equal(searchSaid(w), DID_NOT_FINISH);
    assertNoWorkerText(w, label);
    w.timer.stop();
  });

  test(`r6 repair F1: a night that could not start never repeats a message holding ${label}`, async () => {
    const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
    w.state.search.failAtStart = true;
    w.state.search.startExtra = { message };
    w.timer.start();
    await settle();
    assert.equal(w.posts().length, 1, "the prepare run starts");
    assert.equal(searchSaid(w), COULD_NOT_START);
    assertNoWorkerText(w, label);
    w.timer.stop();
  });
}

test("r6 repair F1: a failed search with rows and no code says it stopped in the timer's words only", async () => {
  const w = await nightWith({ state: "failed", found: 4, written: 2, message: FORGED, writtenRows: WRITTEN_ROWS });
  assert.deepEqual(w.state.appended, [{ sheetId: SHEET_ID, rows: WRITTEN_ROWS }]);
  assert.equal(searchSaid(w), "Nightly search did not finish. It added 2 roles to your Sheet before it stopped; JobBored is preparing them tonight.");
  assertNoWorkerText(w, "rows");
  w.timer.stop();
});

test("r6 repair F1: an older worker's sign-in sentence (no code) still reads as the timer's sign-in sentence, mid-run or at the start", async () => {
  const mid = await nightWith({ state: "failed", found: 4, written: 0, message: `  ${EXPIRED}  ` });
  assert.equal(searchSaid(mid), SIGN_IN_EXPIRED);
  const start = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  start.state.search.failAtStart = true;
  start.state.search.startExtra = { message: EXPIRED };
  start.timer.start();
  await settle();
  assert.equal(searchSaid(start), SIGN_IN_EXPIRED);
  /* Only the contract's exact words: anything around them is the worker's own text and is not repeated. */
  const longer = await nightWith({ state: "failed", found: 4, written: 0, message: `${EXPIRED}\nautopilot timer: FORGED` });
  assert.equal(searchSaid(longer), DID_NOT_FINISH);
  for (const w of [mid, start, longer]) w.timer.stop();
});

test("r6 repair F2: a night whose saves were not confirmed never reads as one that could not start", async () => {
  const w = world({ at: local("2026-12-14T03:00:00"), worker: OWN_WORKER });
  w.state.search.failAtStart = true;
  w.state.search.startExtra = { message: "x", writeUnconfirmed: true, unconfirmedRowCount: 2 };
  w.timer.start();
  await settle();
  assert.equal(w.posts().length, 1, "the prepare run starts");
  assert.equal(w.workerPosts().length, 1, "not searched again");
  assert.equal(searchSaid(w),
    "Nightly search did not finish. 2 roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet.");
  assert.doesNotMatch(searchSaid(w), /could not start|search settings/);
  w.timer.stop();
});
