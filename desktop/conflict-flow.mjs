/**
 * What the owner sees when JobBored cannot show its own screens (W3-S1,
 * spec 3.4.3). Pure: main.mjs turns these into native dialogs.
 *
 * Any conflict on any of the three ports blocks opening the dashboard: a
 * foreign API is the same failure as a foreign dashboard, this build's page
 * over another build's data. So is our own dashboard or API failing.
 *
 * Decision D-5 (may the app stop another copy on the owner's click?) is
 * relayed but not confirmed, so it ships off: the dialog names the other
 * copy and offers Try again and Quit only. Flipping OFFER_STOP_OTHER_COPY
 * to true asks "Another JobBored is open. Close it and use this one?" and
 * adds a button that runs supervisor.stopForeign, which stops only a
 * JobBored server it has just identified by its fingerprint.
 */

/** Owner decision D-5. Core logic, not a UI flag: one constant, both values tested. */
export const OFFER_STOP_OTHER_COPY = false;

export const TRY_AGAIN = 0;
export const QUIT = 1;
const BUTTONS = Object.freeze(["Try again", "Quit JobBored"]);
const STOP_BUTTONS = Object.freeze(["Close the other copy", "Try again", "Quit JobBored"]);
/** What each button of a dialog does, by index. */
const ACTIONS = Object.freeze(["retry", "quit"]);
const STOP_ACTIONS = Object.freeze(["stop", "retry", "quit"]);

/** Order matters: the first problem found is the one the owner is told about. */
const ORDER = /** @type {const} */ (["dashboard", "api", "worker"]);
const LABEL = { dashboard: "The dashboard", api: "The JobBored API", worker: "The discovery worker" };

/**
 * @typedef {import("./supervisor.mjs").ServiceSnapshot} ServiceSnapshot
 * @typedef {{ kind: "other-jobbored" | "other-app" | "failed", service: "dashboard" | "api" | "worker", snap: ServiceSnapshot }} Blocker
 */

/**
 * The one problem that stops JobBored from opening, or null.
 * Another JobBored first (it explains the other ports too), then another
 * app, then our own dashboard or API failing. A failed discovery worker does
 * not block: the dashboard works without discovery and the tray says so.
 * @param {Record<string, ServiceSnapshot> | null | undefined} snapshot
 * @returns {Blocker | null}
 */
export function blockingProblem(snapshot) {
  if (!snapshot) return null;
  for (const kind of /** @type {const} */ (["other-jobbored", "other-app"])) {
    for (const service of ORDER) {
      const snap = snapshot[service];
      if (snap?.state === "conflict" && (snap.conflict?.kind ?? "other-app") === kind) return { kind, service, snap };
    }
  }
  for (const service of /** @type {const} */ (["dashboard", "api"])) {
    const snap = snapshot[service];
    if (snap?.state === "failed") return { kind: "failed", service, snap };
  }
  return null;
}

/** @param {string} path @param {string} home */
function tildify(path, home) {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

/**
 * The native dialog for one blocker. Buttons are Try again and Quit; for
 * another JobBored with D-5 on, "Close the other copy" comes first.
 * `actions[response]` says what the owner chose: "stop" | "retry" | "quit".
 * @param {Blocker} problem
 * @param {{ home?: string, offerStop?: boolean }} [opts]
 */
export function conflictDialog(problem, { home = "", offerStop = OFFER_STOP_OTHER_COPY } = {}) {
  const base = {
    type: /** @type {const} */ ("warning"),
    buttons: [...BUTTONS],
    actions: [...ACTIONS],
    defaultId: TRY_AGAIN,
    cancelId: QUIT,
  };
  const { snap } = problem;
  const owner = snap.conflict?.owners?.[0];
  if (problem.kind === "other-jobbored") {
    const where = owner ? (owner.cwd ? tildify(owner.cwd, home) : owner.command) : "somewhere else on this Mac";
    if (offerStop) {
      return {
        ...base,
        buttons: [...STOP_BUTTONS],
        actions: [...STOP_ACTIONS],
        defaultId: 0,
        cancelId: STOP_ACTIONS.indexOf("quit"),
        message: "Another JobBored is open. Close it and use this one?",
        detail:
          `It is running from ${where} (version ${snap.conflict?.version || "unknown"}). ` +
          "JobBored can't show you the right screens while that copy is using its ports. " +
          "Closing it does not delete anything.",
      };
    }
    return {
      ...base,
      message: "Another copy of JobBored is already running",
      detail:
        `It is running from ${where} (version ${snap.conflict?.version || "unknown"}). ` +
        "JobBored can't show you the right screens while that copy is using its ports. " +
        "Quit that copy, then choose Try again. Quitting it does not delete anything.",
    };
  }
  if (problem.kind === "other-app") {
    const who = owner ? `${owner.command} (pid ${owner.pid})` : "another app";
    return {
      ...base,
      message: "Something else is using a port JobBored needs",
      detail: `Port ${snap.port} is in use by ${who}. Quit that app, then try again. JobBored never stops apps that are not JobBored.`,
    };
  }
  return {
    ...base,
    message: "JobBored could not start",
    detail: `${LABEL[problem.service]} did not start: ${snap.detail || "no reason was given"}. Choose Try again. If it keeps happening, the log is in ~/.jobbored/logs.`,
  };
}

/**
 * The last check before showing the dashboard: its ping must echo this
 * build's fingerprint. Closes the gap between monitor passes, when another
 * copy could have taken the port.
 * @param {any} ping
 * @param {string} ourBuild
 */
export function pingIsOurs(ping, ourBuild) {
  return Boolean(
    ping && typeof ping === "object" && ping.ok === true && typeof ourBuild === "string" && ourBuild && ping.desktopBuild === ourBuild,
  );
}

/**
 * After "Close the other copy": what to tell the owner when it did not
 * work. Null when it worked. Buttons are Try again and Quit only.
 * @param {{ ok: boolean, reason?: string }} result supervisor.stopForeign's answer
 */
export function stopResultDialog(result) {
  if (!result || result.ok) return null;
  const base = { type: /** @type {const} */ ("warning"), buttons: [...BUTTONS], actions: [...ACTIONS], defaultId: TRY_AGAIN, cancelId: QUIT };
  if (result.reason === "came-back") {
    return { ...base, message: "It started again by itself", detail: "Something on this Mac is set to keep it running. Quit it yourself, then try again." };
  }
  if (result.reason === "still-held") {
    return { ...base, message: "It did not stop", detail: "Quit it yourself, then try again." };
  }
  // The port changed hands before the click: nothing was stopped.
  return null;
}
