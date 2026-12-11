/**
 * What the owner sees when JobBored cannot show its own screens (W3-S1,
 * spec 3.4.3). Pure: main.mjs turns these into native dialogs.
 *
 * Any conflict on any of the three ports blocks opening the dashboard: a
 * foreign API is the same failure as a foreign dashboard, this build's page
 * over another build's data. So is our own dashboard or API failing.
 *
 * No "Stop the other copy" button: owner decision D-5 is unanswered, so the
 * dialog names the other copy and offers Try again and Quit only.
 */

export const TRY_AGAIN = 0;
export const QUIT = 1;
const BUTTONS = Object.freeze(["Try again", "Quit JobBored"]);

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
 * The native dialog for one blocker. Buttons are always Try again, Quit.
 * @param {Blocker} problem
 * @param {{ home?: string }} [opts]
 */
export function conflictDialog(problem, { home = "" } = {}) {
  const base = { type: /** @type {const} */ ("warning"), buttons: [...BUTTONS], defaultId: TRY_AGAIN, cancelId: QUIT };
  const { snap } = problem;
  const owner = snap.conflict?.owners?.[0];
  if (problem.kind === "other-jobbored") {
    const where = owner ? (owner.cwd ? tildify(owner.cwd, home) : owner.command) : "somewhere else on this Mac";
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
