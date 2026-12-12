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
 * - No nightly search (decision D-2 is unconfirmed): the run prepares roles
 *   already in the Sheet.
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
  /** @type {any} */
  let checkHandle = null;
  /** @type {any} */
  let pollHandle = null;
  /** @type {string | null} */
  let watchedRun = null;
  let polling = false;
  /** @type {Set<string>} */
  const announced = new Set();
  /** Last reason a check did nothing, so the log says it once rather than every minute. */
  let lastQuiet = "";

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
    return { nightly: settings.nightly === true, hour };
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
      await claim(api, night, why);
    } finally {
      checking = false;
    }
  }

  /** @param {ApiSnapshot} api @param {string} night @param {string} why */
  async function claim(api, night, why) {
    let res;
    let body;
    try {
      res = await request(`${baseUrl(api)}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trigger: "nightly", slotKey: night }),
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
    power?.on("resume", onWake);
    power?.on("unlock-screen", onWake);
    checkHandle = setIntervalImpl(() => void checkNow("tick"), CHECK_INTERVAL_MS);
    void checkNow("startup");
  }

  function stop() {
    if (!started) return;
    started = false;
    power?.removeListener("resume", onWake);
    power?.removeListener("unlock-screen", onWake);
    if (checkHandle != null) clearIntervalImpl(checkHandle);
    checkHandle = null;
    stopPolling();
  }

  return { start, stop, checkNow, poll };
}
