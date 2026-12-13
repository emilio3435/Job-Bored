/**
 * The nightly timer (W1-S5). The Mac app decides WHEN; the local API decides
 * WHAT. Once a night, while the app is open and the owner has turned nightly
 * work on, it asks this app's own API child to start the run for that night.
 *
 * - The API claims a night with one database row keyed `night-YYYY-MM-DD`, so
 *   this timer holds no durable state: a second ask for the same night gets
 *   the existing run back, and an older night is refused (`older_night`).
 * - It posts only when the supervisor says the API is this build's own
 *   (`api.own === true`), never to an attached stranger or a conflicting port
 *   owner (PLAN C-6, finding v2-B1).
 * - It never wakes the Mac: no power assertion, no launchd job. A Mac that
 *   slept through the hour catches up at the first check after it wakes,
 *   and only once, because the night key is the same until the next night.
 * - Nightly search first (W1-S6, decision D-2, NIGHTLY-SEARCH-CONTRACT.md):
 *   on Monday to Friday mornings only (the night key's date decides), the
 *   timer asks this app's own discovery worker to search, with a Google
 *   access token the main process mints once for that night, waits for the
 *   search (30 s polls, 40 minutes at most), then asks for the prepare run
 *   whatever the search did. One search per night: the worker is idempotent
 *   per Sheet and night, and a night the API already claimed is not searched
 *   again after a relaunch. The token is never logged and is sent only in
 *   the request body the contract names.
 *
 * Electron-free and clock-injected, in the style of supervisor.mjs and
 * updater.mjs; main.mjs supplies `powerMonitor`, `fetch` and the timers.
 */

export const AUTOPILOT_PATH = "/api/workflow/autopilot";
export const TOKEN_HEADER = "X-JobBored-Autopilot-Token";
/** How often the timer looks at the clock while the app is open. */
export const CHECK_INTERVAL_MS = 60_000;
/** After the API answers `skipped: "off"` (the switch was turned off in between), ask again this much later. */
export const OFF_RETRY_MS = 15 * 60_000;
/** While a run it started is working, how often it reads the run. */
export const RUN_POLL_MS = 15_000;
export const DEFAULT_HOUR = 2;
const REQUEST_TIMEOUT_MS = 10_000;
/** The nightly search: how often it is read, and how long the prepare run waits for it at most. */
export const SEARCH_POLL_MS = 30_000;
export const SEARCH_MAX_WAIT_MS = 40 * 60_000;
/** The most new leads one night may add; the worker's own cap still applies, whichever is lower. */
export const NIGHTLY_MAX_LEADS = 30;
/** The contract's ceiling on a raw Google access token. */
const MAX_GOOGLE_TOKEN_LENGTH = 4096;
/** The most rows a finished search lists in `writtenRows` (NIGHTLY-SEARCH-CONTRACT r4). */
const MAX_WRITTEN_ROWS = 200;
/* Tracking parameters the API drops from a Link (server/autopilot-plan.mjs STRIP_PARAMS). */
const STRIP_PARAMS = /^(utm_.+|ref|source|src|gh_src|lever-source|fbclid|gclid|trk)$/i;

/**
 * The identity the API's append route gives a row the search wrote: "posting:" + the normalized link, or ""
 * when the link is not a plain http(s) address (the API drops such a row). A copy of postingRoleId in
 * server/autopilot-plan.mjs, which the app bundle does not ship; a test keeps the two equal.
 * @param {unknown} link
 */
export function appendIdentity(link) {
  const trimmed = typeof link === "string" ? link.trim() : "";
  if (!trimmed) return "";
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return "";
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return "";
  url.hash = "";
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) url.port = "";
  const params = new URLSearchParams();
  for (const [key, value] of url.searchParams) if (!STRIP_PARAMS.test(key)) params.append(key, value);
  url.search = params.toString() ? `?${params.toString()}` : "";
  if (url.pathname && url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  const roleId = `posting:${url.toString()}`;
  return roleId.length <= 1500 && !/[\u0000- ]/u.test(roleId) ? roleId : "";
}

/**
 * The uncertain rows (NIGHTLY-SEARCH-CONTRACT r5: an append whose answer was lost, found in the Sheet by a
 * re-read) that are not already among the written rows, by the append route's identity, each once. A row with
 * no usable link is left out: the API would drop it.
 * @param {unknown[]} written @param {unknown} uncertain
 */
export function freshUncertainRows(written, uncertain) {
  if (!Array.isArray(uncertain) || !uncertain.length) return [];
  const seen = new Set(written.map((row) => appendIdentity(/** @type {any} */ (row)?.link)).filter(Boolean));
  /** @type {unknown[]} */
  const fresh = [];
  for (const row of uncertain) {
    const id = appendIdentity(/** @type {any} */ (row)?.link);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    fresh.push(row);
  }
  return fresh.slice(0, MAX_WRITTEN_ROWS);
}

/** What the run log says when the search's new rows could not be handed to this night's prepare run. */
export const PREPARED_LATER = "The new roles will be prepared the next night, or after you open JobBored.";
/**
 * What the run log says when Google refused the search's sign-in (NIGHTLY-SEARCH-CONTRACT r6: the worker's
 * `errorCode: "google_signin_expired"`, or an older worker's exact sign-in sentence). The same sentence the timer
 * already wrote for an expired sign-in before r6, as the timer's own words: the worker's message text is not copied.
 */
export const SIGN_IN_EXPIRED = "Nightly search did not finish: Google sign-in expired. Open JobBored and sign in again.";
/** The contract's fixed sign-in sentence an older worker (before r6, no `errorCode`) ends a refused run with. */
const WORKER_SIGN_IN_MESSAGE = "Google sign-in expired. Open JobBored and sign in again.";
/** The worker's stable code for a sign-in Google refused (r6). Any other code is ignored. */
const GOOGLE_SIGNIN_EXPIRED_CODE = "google_signin_expired";
/* Google refused the write to this Sheet (HTTP 403): signing in again does not help, sharing does. The worker sends
   this code once its 403 fix is on main; until then a 403 arrives as the sign-in code above. */
const GOOGLE_SHEET_FORBIDDEN_CODE = "google_sheet_forbidden";
export const SHEET_FORBIDDEN = "Nightly search did not finish: JobBored cannot write to this Sheet. Check that this Google account can edit it.";
/**
 * The one sentence the run log adds when the search could not confirm some of its saves (r6 `writeUnconfirmed`,
 * with `unconfirmedRowCount` capped at 200 by the worker). The rows are handed over as usual and the night is not
 * failed: a role saved without confirmation is in the Sheet and is picked up the next time JobBored reads it. A
 * count that is not a whole number from 1 to 200 is never written; the sentence then gives no number.
 * @param {any} run
 */
export function unconfirmedSentence(run) {
  if (!run || run.writeUnconfirmed !== true) return "";
  const n = run.unconfirmedRowCount;
  const count = Number.isInteger(n) && n > 0 && n <= MAX_WRITTEN_ROWS ? /** @type {number} */ (n) : 0;
  const who = !count ? "Some roles" : count === MAX_WRITTEN_ROWS ? `${MAX_WRITTEN_ROWS} or more roles` : `${count} role${count === 1 ? "" : "s"}`;
  const them = count === 1 ? "it" : "them";
  return `${who} may have been saved to your Sheet without confirmation; JobBored will pick ${them} up the next time it reads your Sheet.`;
}
/** A worker built before the nightly route (WAVE5 B6): it answers POST /runs with 404 or 405. */
export const NO_NIGHTLY_ROUTE = "Nightly search did not run: this build's search helper cannot run a nightly search yet. JobBored prepared the roles already in your Sheet.";

/* Answers after which this night is settled and the timer stops asking.
   `off` is the one exception (asked again after OFF_RETRY_MS);
   `already_running` claimed nothing (a manual run is busy), so the next
   check asks again. */
const SETTLED_SKIPS = new Set(["older_night", "no_rows", "stale_rows", "nothing_to_do"]);

const two = (/** @type {number} */ n) => String(n).padStart(2, "0");

/**
 * The night a moment belongs to, read from the LOCAL wall clock: before
 * `hour` o'clock it is still the previous date's night. Reading wall-clock
 * fields (not "now minus N hours") keeps the start at the owner's hour on
 * both daylight-saving nights: on the autumn night the repeated 01:00 hour
 * stays in the previous night, and on the spring night a skipped 02:00
 * starts the night at the first minute that exists after it (03:00).
 * @param {Date} date @param {number} [hour]
 */
export function nightKeyFor(date, hour = DEFAULT_HOUR) {
  let y = date.getFullYear();
  let m = date.getMonth();
  let d = date.getDate();
  if (date.getHours() < hour) {
    // Noon, so a zone whose midnight is skipped by daylight saving still has the date.
    const prev = new Date(y, m, d - 1, 12);
    y = prev.getFullYear();
    m = prev.getMonth();
    d = prev.getDate();
  }
  return `night-${y}-${two(m + 1)}-${two(d)}`;
}

/** The worker's `night` from a night key: the caller's local calendar date. @param {string} night */
export function searchNightOf(night) {
  return night.replace(/^night-/, "");
}

/**
 * Whether a night key's morning is Monday to Friday. The key's own date
 * decides (it is the morning the run fires on), so a Saturday or Sunday
 * morning never searches, whatever the zone.
 * @param {string} night `night-YYYY-MM-DD`
 */
export function isWeekdayNight(night) {
  const match = /^night-(\d{4})-(\d{2})-(\d{2})$/.exec(night);
  if (!match) return false;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return day >= 1 && day <= 5;
}

/* Plain sentences for each refusal the worker can give (contract "Refusals"). */
const SEARCH_REFUSALS = /** @type {Record<string, string>} */ ({
  token_required: "Nightly search was refused: the search helper did not accept this app's key. Quit and reopen JobBored.",
  origin_not_allowed: "Nightly search was refused: the search helper only takes requests from the JobBored app.",
  loopback_only: "Nightly search was refused: the search helper only takes requests from this Mac.",
  google_access_missing: "Nightly search did not run: no Google sign-in reached the search helper.",
  invalid_request: "Nightly search was refused: the request was not valid.",
});

/**
 * What the app shows when a run ends: the Dock badge is the number of roles
 * that wait in "Ready for your approval" (application-ready and
 * documents-ready alike), 0 clears it; one notification names the counts.
 * @param {{ ready?: number, needsYou?: number, documentsOnly?: number }} summary
 * @returns {{ badge: number, title: string, body: string }}
 */
export function runFinishedNotice(summary) {
  const count = (/** @type {unknown} */ n) => (Number.isInteger(n) && /** @type {number} */ (n) > 0 ? /** @type {number} */ (n) : 0);
  const ready = count(summary.ready);
  const documentsOnly = count(summary.documentsOnly);
  const needsYou = count(summary.needsYou);
  const waiting = ready + documentsOnly;
  const parts = [];
  if (ready) parts.push(`${ready} application${ready === 1 ? " is" : "s are"} ready to review.`);
  if (documentsOnly) parts.push(`${documentsOnly} ${documentsOnly === 1 ? "role has" : "roles have"} documents ready.`);
  if (needsYou) parts.push(`${needsYou} ${needsYou === 1 ? "role needs" : "roles need"} you.`);
  return {
    badge: Math.min(waiting, 99),
    title: "JobBored prepared your roles",
    body: parts.length ? parts.join(" ") : "Nothing new is ready to review.",
  };
}

/** @typedef {{ own?: boolean, state?: string, port?: number } | null | undefined} ApiSnapshot */
/** @typedef {{ runId: string, ready: number, needsYou: number, documentsOnly: number, state: string, message: string }} RunFinished */
/**
 * @typedef {{
 *   on(event: "resume" | "unlock-screen", listener: () => void): unknown,
 *   removeListener(event: "resume" | "unlock-screen", listener: () => void): unknown,
 * }} PowerEvents
 */

/**
 * @param {object} options
 * @param {() => Date} [options.now]
 * @param {typeof fetch} options.fetch
 * @param {(fn: () => void, ms: number) => any} [options.setInterval]
 * @param {(handle: any) => void} [options.clearInterval]
 * @param {PowerEvents | null} [options.power] Electron's powerMonitor: a check on `resume` and `unlock-screen`
 * @param {() => ApiSnapshot} options.apiState `supervisor.snapshot().api`
 * @param {number} [options.apiPort] used when the snapshot carries no port
 * @param {() => ApiSnapshot} [options.workerState] `supervisor.snapshot().worker`; the search is asked only when `own === true`
 * @param {number} [options.workerPort] used when the worker snapshot carries no port
 * @param {(() => Promise<string | null> | string | null) | null} [options.mintGoogleAccessToken] a fresh Google access
 *   token from the main process's sign-in store; null means nobody is signed in
 * @param {(ms: number) => Promise<void>} [options.wait] how the search waits between reads; default: one injected interval
 * @param {string} [options.token] the per-launch token the API child was given
 * @param {(finished: RunFinished) => void} [options.onRunFinished] once per run this timer saw working
 * @param {boolean} [options.smoke] a smoke run never starts the timer
 * @param {(line: string) => void} [options.log]
 */
export function createAutopilotTimer({
  now = () => new Date(),
  fetch: fetchImpl,
  setInterval: setIntervalImpl = setInterval,
  clearInterval: clearIntervalImpl = clearInterval,
  power = null,
  apiState,
  apiPort = 3847,
  workerState = () => null,
  workerPort = 8644,
  mintGoogleAccessToken = null,
  wait = undefined,
  token = "",
  onRunFinished = () => {},
  smoke = false,
  log = () => {},
}) {
  /** The night the API has answered for; nothing more is asked for it. @type {string | null} */
  let settledNight = null;
  /** @type {{ night: string, until: number } | null} */
  let offUntil = null;
  /** One check at a time: an interval tick and a wake event must not both post. */
  let checking = false;
  let started = false;
  /** Set by stop(): a search in progress gives up without asking for the prepare run. */
  let halted = false;
  /** @type {any} */
  let checkHandle = null;
  /** @type {any} */
  let pollHandle = null;
  /** @type {string | null} */
  let watchedRun = null;
  let polling = false;
  /** @type {Set<string>} */
  const announced = new Set();
  /* The search waits on the same injected interval the clock check uses, so
     tests drive it with the fake clock and the timer keeps one timing source. */
  const pause = wait ?? ((/** @type {number} */ ms) => new Promise((resolve) => {
    const handle = setIntervalImpl(() => {
      clearIntervalImpl(handle);
      resolve(undefined);
    }, ms);
  }));
  /** Last reason a check did nothing, so the log says it once rather than every minute. */
  let lastQuiet = "";
  /** The night whose search step is over (run, skipped or given up), and what it said for the run log. */
  let searchedNight = /** @type {string | null} */ (null);
  let searchLine = "";

  /** @param {string} reason */
  const quiet = (reason) => {
    if (reason !== lastQuiet) log(`autopilot timer: ${reason}`);
    lastQuiet = reason;
  };

  /** @param {ApiSnapshot} api */
  const baseUrl = (api) => `http://127.0.0.1:${api && Number.isInteger(api.port) ? api.port : apiPort}${AUTOPILOT_PATH}`;

  /** @param {RequestInit} [init] */
  function request(/** @type {string} */ url, init = {}) {
    /** @type {Record<string, string>} */
    const headers = { accept: "application/json", ...(/** @type {Record<string, string>} */ (init.headers ?? {})) };
    if (token) headers[TOKEN_HEADER] = token;
    return fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  /** @returns {ApiSnapshot} */
  function ownApi() {
    let api;
    try {
      api = apiState();
    } catch {
      api = null;
    }
    return api && api.own === true ? api : null;
  }

  /** Reads the owner's switch and hour from the API; null when it cannot be read. */
  async function readSettings(/** @type {ApiSnapshot} */ api) {
    const res = await request(`${baseUrl(api)}/settings`);
    if (!res.ok) throw new Error(`settings answered ${res.status}`);
    const body = /** @type {any} */ (await res.json());
    const settings = body && typeof body === "object" ? body.settings : null;
    if (!settings || typeof settings !== "object") throw new Error("settings answer had no settings");
    const hour = Number.isInteger(settings.hour) && settings.hour >= 0 && settings.hour <= 23 ? settings.hour : DEFAULT_HOUR;
    // The Sheet the page last sent rows for: the search and the prepare run work on the same one.
    const sheetId = typeof body.sheetId === "string" && body.sheetId.trim() ? body.sheetId.trim() : "";
    return { nightly: settings.nightly === true, hour, sheetId };
  }

  /**
   * One look at the clock. Posts at most once, and only for a night the API
   * has not answered yet.
   * @param {string} [why]
   */
  async function checkNow(why = "check") {
    if (checking) return;
    checking = true;
    try {
      const api = ownApi();
      if (!api) {
        const state = (() => {
          try {
            return apiState()?.state ?? "unknown";
          } catch {
            return "unknown";
          }
        })();
        quiet(`not asking: the API on this Mac is not this app's own (state ${state})`);
        return;
      }
      let settings;
      try {
        settings = await readSettings(api);
      } catch (err) {
        quiet(`could not read the nightly setting (${/** @type {Error} */ (err).message}); asking again in a minute`);
        return;
      }
      if (!settings.nightly) {
        quiet("nightly work is off");
        return;
      }
      const at = now();
      const night = nightKeyFor(at, settings.hour);
      if (night === settledNight) return;
      if (offUntil && offUntil.night === night && at.getTime() < offUntil.until) return;
      if (searchedNight !== night) {
        const search = await searchFirst(api, night, settings.sheetId);
        if (halted) return;
        const said = search.rows.length || search.uncertain.length ? await handOver(api, settings.sheetId, search) : search.line;
        searchLine = search.note ? `${said} ${search.note}` : said;
        if (halted) return;
        searchedNight = night;
        if (searchLine) log(`autopilot timer: ${night} ${searchLine}`);
      }
      await claim(api, night, why, settings.sheetId);
    } finally {
      checking = false;
    }
  }

  /**
   * The rows the search just wrote go to this app's API before the prepare run is asked for, so the same
   * night's run can choose them (W1 B7): the API knows only the rows the page last sent, and the page
   * does not refresh them while it is closed or hidden. A search that failed after some rows landed
   * lists those too (contract r4.1): they are in the Sheet, so they are handed over the same way, and
   * the run log says the search stopped. Rows whose save was not confirmed but that a re-read found in the
   * Sheet (`uncertain`, contract r5) are in the Sheet too: they go over in the same request (a second one only
   * past the route's 200-row limit), and the run log counts them apart. Never throws; returns the search's
   * log sentence.
   * @param {ApiSnapshot} api @param {string} sheetId @param {{ line: string, rows: unknown[], uncertain: unknown[], state?: string, note?: string }} search
   */
  async function handOver(api, sheetId, search) {
    const failed = search.state === "failed";
    const n = search.rows.length;
    const u = search.uncertain.length;
    const total = n + u;
    const more = n ? "more " : "";
    const found = u
      ? `${u} ${more}role${u === 1 ? " was" : "s were"} found already in your Sheet after a save JobBored could not confirm`
      : "";
    /* A failed search's sentence is finished by the outcome below; a done search's stands on its own. */
    const said = failed
      ? `${search.line} ${[n ? `It added ${n} role${n === 1 ? "" : "s"} to your Sheet before it stopped` : "", found].filter(Boolean).join(", and ")}`
      : `${search.line}${found ? ` ${found}.` : ""}`;
    const all = [...search.rows, ...search.uncertain];
    try {
      let refused = 0;
      for (let at = 0; at < all.length && !refused; at += MAX_WRITTEN_ROWS) {
        const res = await request(`${baseUrl(api)}/candidates/append`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sheetId, rows: all.slice(at, at + MAX_WRITTEN_ROWS) }),
        });
        if (!res.ok) refused = res.status;
      }
      if (!refused) {
        const unsure = u ? `, ${u} found after an unconfirmed save` : "";
        log(`autopilot timer: handed ${total} row${total === 1 ? "" : "s"}${u ? ` (${n} added${unsure})` : ""} from the ${failed ? "failed" : "finished"} search to tonight's prepare run`);
        if (failed) return `${said}; JobBored is preparing ${total === 1 ? "it" : "them"} tonight.`;
        return said;
      }
      log(`autopilot timer: the API did not take the search's new rows (${refused})`);
    } catch (err) {
      log(`autopilot timer: the search's new rows could not be handed over (${/** @type {Error} */ (err).message})`);
    }
    return failed ? `${said}. ${PREPARED_LATER}` : `${said} ${PREPARED_LATER}`;
  }

  /** @param {ApiSnapshot} api @param {string} night @param {string} why @param {string} [sheetId] */
  async function claim(api, night, why, sheetId = "") {
    let res;
    let body;
    try {
      res = await request(`${baseUrl(api)}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger: "nightly", slotKey: night, ...(searchLine ? { search: searchLine } : {}), ...(sheetId ? { sheetId } : {}),
        }),
      });
      body = /** @type {any} */ (await res.json().catch(() => null));
    } catch (err) {
      // Nothing is claimed until the API answers, so the next check simply asks again.
      quiet(`the run for ${night} could not be asked for (${/** @type {Error} */ (err).message}); asking again in a minute`);
      return;
    }
    if (!res.ok) {
      quiet(`the API refused the run for ${night} (${res.status}${body?.code ? ` ${body.code}` : ""}); asking again in a minute`);
      return;
    }
    lastQuiet = "";
    if (body && typeof body.skipped === "string") {
      if (body.skipped === "off") {
        offUntil = { night, until: now().getTime() + OFF_RETRY_MS };
        log(`autopilot timer: ${night} skipped, nightly work is off; asking again in 15 minutes`);
        return;
      }
      if (SETTLED_SKIPS.has(body.skipped)) {
        settledNight = night;
        offUntil = null;
        log(`autopilot timer: ${night} skipped (${body.skipped}): ${body.reason ?? ""}`.trim());
        return;
      }
      log(`autopilot timer: ${night} not started yet (${body.skipped}); asking again in a minute`);
      return;
    }
    const run = body && typeof body === "object" ? body.run : null;
    if (!run || typeof run.id !== "string") {
      quiet(`the API gave no run for ${night}; asking again in a minute`);
      return;
    }
    settledNight = night;
    offUntil = null;
    log(`autopilot timer: ${night} ${res.status === 201 ? "started" : "already claimed"} on ${why} (run ${run.id}, ${run.state})`);
    // A run that already ended before this launch was announced by the launch that saw it work.
    if (run.state === "running") watch(run.id);
  }

  /** @returns {ApiSnapshot} */
  function ownWorker() {
    let worker;
    try {
      worker = workerState();
    } catch {
      worker = null;
    }
    return worker && worker.own === true ? worker : null;
  }

  /**
   * The night's first step: ask this app's own worker to search, wait for it,
   * and return one plain sentence for the run log ("" when there is nothing
   * to say, as after a relaunch on a night already prepared). Never throws;
   * whatever happens, the prepare run is asked for next. `rows` are the rows a finished search wrote
   * (NIGHTLY-SEARCH-CONTRACT r4), empty when it listed none; `uncertain` are the rows it found in the Sheet
   * after an unconfirmed save that are not among `rows` (r5); `note` is the r6 sentence about saves the worker
   * could not confirm, added after everything else.
   * @param {ApiSnapshot} api @param {string} night @param {string} sheetId
   * @returns {Promise<{ line: string, rows: unknown[], uncertain: unknown[], state?: string, note?: string }>}
   */
  async function searchFirst(api, night, sheetId) {
    const line = await searchStep(api, night, sheetId);
    return typeof line === "string" ? { line, rows: [], uncertain: [] } : line;
  }

  /**
   * @param {ApiSnapshot} api @param {string} night @param {string} sheetId
   * @returns {Promise<string | { line: string, rows: unknown[], uncertain: unknown[], state?: string, note?: string }>}
   */
  async function searchStep(api, night, sheetId) {
    if (!isWeekdayNight(night)) return "No nightly search on Saturday or Sunday mornings.";
    const worker = ownWorker();
    if (!worker) return "Nightly search did not run: the search helper on this Mac is not this app's own.";
    if (!sheetId) return "Nightly search did not run: JobBored does not know your Sheet yet. Open JobBored once so it can.";
    // A night the API already claimed was searched (or skipped) by an earlier launch: one search per night.
    try {
      const res = await request(`${baseUrl(api)}/runs/${encodeURIComponent(night)}`);
      if (res.ok) return "";
    } catch {
      // The API may be restarting; the worker's own once-per-night rule still holds.
    }
    if (typeof mintGoogleAccessToken !== "function") {
      return "Nightly search did not run: nobody is signed in to Google in JobBored. Open JobBored and sign in.";
    }
    /** @type {unknown} */
    let minted;
    try {
      minted = await mintGoogleAccessToken();
    } catch {
      // The store's error is not logged: it is not ours to word, and it must never carry a token.
      return "Nightly search did not run: JobBored could not get a fresh Google sign-in. Open JobBored and sign in again.";
    }
    const googleAccessToken = typeof minted === "string" ? minted.trim() : "";
    if (!googleAccessToken) {
      return "Nightly search did not run: nobody is signed in to Google in JobBored. Open JobBored and sign in.";
    }
    if (googleAccessToken.length > MAX_GOOGLE_TOKEN_LENGTH) {
      return "Nightly search did not run: the Google sign-in could not be used. Open JobBored and sign in again.";
    }
    return runSearch(worker, night, sheetId, googleAccessToken);
  }

  /**
   * POST /runs, then read the run until it ends or 40 minutes pass. A busy
   * worker (a manual search is running) is asked again every 30 s within the
   * same 40 minutes; the token minted once is the one sent each time, and
   * only a request the worker accepts uses it.
   * @param {NonNullable<ApiSnapshot>} worker @param {string} night @param {string} sheetId @param {string} googleAccessToken
   * @returns {Promise<string | { line: string, rows: unknown[], uncertain: unknown[], state?: string, note?: string }>}
   */
  async function runSearch(worker, night, sheetId, googleAccessToken) {
    const base = `http://127.0.0.1:${Number.isInteger(worker.port) ? worker.port : workerPort}`;
    const deadline = now().getTime() + SEARCH_MAX_WAIT_MS;
    const payload = JSON.stringify({ trigger: "nightly", night: searchNightOf(night), sheetId, maxLeads: NIGHTLY_MAX_LEADS, googleAccessToken });
    /** @type {string} */
    let runId = "";
    let failedAtStart = false;
    for (;;) {
      if (halted) return "";
      let res;
      let body;
      try {
        res = await request(`${base}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: payload });
        body = /** @type {any} */ (await res.json().catch(() => null));
      } catch {
        return "Nightly search did not run: the search helper did not answer.";
      }
      if (res.ok && body && typeof body.runId === "string" && body.runId) {
        runId = body.runId;
        failedAtStart = body.state === "failed" && body.reused !== true;
        break;
      }
      const code = body && typeof body.code === "string" ? body.code : "";
      if (res.status === 404 || res.status === 405) return NO_NIGHTLY_ROUTE;
      if (res.status === 409 && code === "busy") {
        if (now().getTime() + SEARCH_POLL_MS > deadline) return "Nightly search did not run: another search was still running.";
        await pause(SEARCH_POLL_MS);
        continue;
      }
      return SEARCH_REFUSALS[code] ?? `Nightly search was refused (${res.status}${code ? ` ${code}` : ""}).`;
    }
    /* The token's work is done: from here on only the run id is used. The POST's `state` decides nothing but
       the "could not start" wording of a fresh failed run: the run is read at once, so a replayed POST (r6: it
       answers the same state as the GET) for a search that already ended is settled by that first read, never
       by a 40-minute wait. */
    for (;;) {
      if (halted) return "";
      /** @type {any} */
      let run = null;
      try {
        const res = await request(`${base}/runs/${encodeURIComponent(runId)}`);
        if (res.ok) run = await res.json();
      } catch {
        // The worker may be busy; the next read tries again.
      }
      if (run && (run.state === "done" || run.state === "failed")) {
        /* r4.1: done or failed, whatever rows landed are listed and handed over. A run that wrote rows
           started, however soon it failed (even before the POST answered). */
        const rows = Array.isArray(run.writtenRows) ? run.writtenRows.slice(0, MAX_WRITTEN_ROWS) : [];
        /* r5: rows whose save was not confirmed but that a re-read found in the Sheet; not counted in `written`. */
        const uncertain = freshUncertainRows(rows, run.uncertainRows);
        /* A run that wrote rows, or says some saves were not confirmed (r6), started: it never "could not start". */
        const line = searchSentence(run, failedAtStart && !rows.length && !uncertain.length && run.writeUnconfirmed !== true);
        /* r6: saves the worker could not confirm change nothing above (no retry, the night is not failed); one sentence more. */
        const note = unconfirmedSentence(run);
        if (rows.length || uncertain.length) return { line, rows, uncertain, state: run.state, note };
        /* An older worker lists no rows: whatever it added waits for the next night or the page's next send. */
        const said = Number.isInteger(run.written) && run.written > 0 ? `${line} ${PREPARED_LATER}` : line;
        return note ? { line: said, rows: [], uncertain: [], state: run.state, note } : said;
      }
      if (now().getTime() + SEARCH_POLL_MS > deadline) {
        return "Nightly search was still running after 40 minutes, so JobBored prepared the roles already in your Sheet.";
      }
      await pause(SEARCH_POLL_MS);
    }
  }

  /**
   * The run log's sentence for a search that ended, always in the timer's own words: the worker's `message` (or any
   * other free text in its answer) is never copied into the run log, a log line or a stored record (contract r6
   * caller follow-ups). A failed run Google refused (r6 `errorCode`) gets the timer's sign-in sentence; so does an
   * older worker's failed run whose message is exactly the contract's sign-in sentence (recognized, not copied), so
   * that worker reads as it did before r6. Any other failed run says only that it could not start or did not finish.
   * @param {any} run @param {boolean} failedAtStart
   */
  function searchSentence(run, failedAtStart) {
    if (run.state === "failed") {
      const signInRefused = run.errorCode === GOOGLE_SIGNIN_EXPIRED_CODE
        || (typeof run.message === "string" && run.message.trim() === WORKER_SIGN_IN_MESSAGE);
      if (run.errorCode === GOOGLE_SHEET_FORBIDDEN_CODE) return SHEET_FORBIDDEN;
      if (signInRefused) return SIGN_IN_EXPIRED;
      if (failedAtStart) return "Nightly search could not start. Fix your search settings, then use Find jobs to search now; tonight will not search again.";
      return "Nightly search did not finish.";
    }
    const count = (/** @type {unknown} */ n) => (Number.isInteger(n) && /** @type {number} */ (n) > 0 ? /** @type {number} */ (n) : 0);
    /* The worker's `found` is every role it looked at, ones already in the Sheet included; only
       `written` are new (WAVE7 item 5). */
    const written = count(run.written);
    /* Every role added was looked at: counts off the contract never say it looked at fewer than it added. */
    const looked = Math.max(count(run.found), written);
    if (!looked && !written) return "Nightly search looked at no roles and added nothing to your Sheet.";
    const lookedAt = `${looked} role${looked === 1 ? "" : "s"}`;
    const added = written ? `${written} new one${written === 1 ? "" : "s"}` : "no new ones";
    return `Nightly search looked at ${lookedAt} and added ${added} to your Sheet.`;
  }

  /** @param {string} runId */
  function watch(runId) {
    watchedRun = runId;
    if (pollHandle == null) pollHandle = setIntervalImpl(() => void poll(), RUN_POLL_MS);
  }

  function stopPolling() {
    if (pollHandle != null) clearIntervalImpl(pollHandle);
    pollHandle = null;
    watchedRun = null;
  }

  async function poll() {
    const runId = watchedRun;
    if (!runId || polling) return;
    const api = ownApi();
    if (!api) return;
    polling = true;
    try {
      const res = await request(`${baseUrl(api)}/runs/${encodeURIComponent(runId)}`);
      if (!res.ok) return;
      const body = /** @type {any} */ (await res.json());
      const run = body?.run;
      if (!run || run.state === "running") return;
      stopPolling();
      if (announced.has(runId)) return;
      announced.add(runId);
      const count = (/** @type {unknown} */ n) => (Number.isInteger(n) ? /** @type {number} */ (n) : 0);
      const finished = {
        runId, state: String(run.state), message: typeof run.message === "string" ? run.message : "",
        ready: count(run.ready), needsYou: count(run.needsYou), documentsOnly: count(run.documentsReady),
      };
      log(`autopilot timer: run ${runId} ended (${finished.state}): ${finished.message}`);
      try {
        onRunFinished(finished);
      } catch (err) {
        log(`autopilot timer: showing the finished run failed (${/** @type {Error} */ (err).message})`);
      }
    } catch {
      // The API may be restarting; the next poll reads it again.
    } finally {
      polling = false;
    }
  }

  const onWake = () => void checkNow("wake");

  function start() {
    if (started) return;
    if (smoke) {
      log("autopilot timer: not started in a smoke run");
      return;
    }
    started = true;
    halted = false;
    power?.on("resume", onWake);
    power?.on("unlock-screen", onWake);
    checkHandle = setIntervalImpl(() => void checkNow("tick"), CHECK_INTERVAL_MS);
    void checkNow("startup");
  }

  function stop() {
    if (!started) return;
    started = false;
    halted = true;
    power?.removeListener("resume", onWake);
    power?.removeListener("unlock-screen", onWake);
    if (checkHandle != null) clearIntervalImpl(checkHandle);
    checkHandle = null;
    stopPolling();
  }

  return { start, stop, checkNow, poll };
}
