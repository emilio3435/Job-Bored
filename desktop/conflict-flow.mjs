/**
 * What the owner sees when JobBored cannot show its own screens (W3-S1,
 * spec 3.4.3). Pure: main.mjs turns these into native dialogs.
 *
 * Any conflict on any of the three ports blocks opening the dashboard: a
 * foreign API is the same failure as a foreign dashboard, this build's page
 * over another build's data. So is our own dashboard or API failing.
 *
 * Decision D-5 (confirmed): the app may close another running copy of
 * JobBored when the owner clicks. For another JobBored the dialog asks
 * "Another JobBored is open. Close it and use this one?" with a button that
 * runs supervisor.stopForeign, which stops only the one process the dialog
 * named, after identifying it again by its fingerprint and its listening
 * socket. A copy that cannot be identified that way (no build fingerprint,
 * or more than one process on the address) is never offered a stop (Sol
 * B2); nor is another app, and nothing is stopped without the click.
 */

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
 * another JobBored (decision D-5), "Close the other copy" comes first.
 * `actions[response]` says what the owner chose: "stop" | "retry" | "quit".
 * @param {Blocker} problem
 * @param {{ home?: string }} [opts]
 */
export function conflictDialog(problem, { home = "" } = {}) {
  const base = {
    type: /** @type {const} */ ("warning"),
    buttons: [...BUTTONS],
    actions: [...ACTIONS],
    defaultId: TRY_AGAIN,
    cancelId: QUIT,
  };
  const { snap } = problem;
  const owner = snap.conflict?.responder || snap.conflict?.owners?.[0];
  if (problem.kind === "other-jobbored") {
    const where = owner ? (owner.cwd ? tildify(owner.cwd, home) : owner.command) : "somewhere else on this Mac";
    if (snap.conflict?.stoppable !== true) {
      return {
        ...base,
        message: "Another JobBored is open",
        detail:
          `It is running from ${where} (version ${snap.conflict?.version || "unknown"}). ` +
          "JobBored can't close it for you because it can't confirm exactly which program that is. " +
          "Quit that copy yourself, then choose Try again.",
      };
    }
    return {
      ...base,
      buttons: [...STOP_BUTTONS],
      actions: [...STOP_ACTIONS],
      defaultId: 0,
      cancelId: STOP_ACTIONS.indexOf("quit"),
      message: "Another JobBored is open. Close it and use this one?",
      detail: snap.conflict?.stale
        ? `An earlier launch of JobBored is still running from ${where}. ` +
          "This launch can't use it: its overnight work stays paused until that copy is closed. " +
          "Closing it does not delete anything."
        : `It is running from ${where} (version ${snap.conflict?.version || "unknown"}). ` +
          "JobBored can't show you the right screens while that copy is using its ports. " +
          "Closing it does not delete anything.",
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

/**
 * Until nothing blocks JobBored: tell the owner what is in the way, then
 * stop the other copy, try again or quit, as they choose. Resolves true when
 * the app's own servers are up. stopForeign runs only after the owner chose
 * "Close the other copy" on a dialog about another JobBored; any other
 * answer, Escape or closing the dialog never stops anything.
 * @param {object} deps
 * @param {() => { snapshot(): any, restart(): Promise<unknown>, stopForeign(name: string, expected?: any): Promise<{ ok: boolean, reason?: string }> } | null} deps.getSupervisor
 * @param {(options: any) => Promise<{ response: number }>} deps.showMessageBox
 * @param {() => Promise<boolean>} [deps.offerLaunchAgentMigration] true when an old install's helpers were turned off
 * @param {() => boolean} [deps.isQuitting]
 * @param {() => void} deps.quit
 * @param {string} [deps.home]
 * @param {(line: string) => void} [deps.log]
 */
export async function resolveConflicts({
  getSupervisor,
  showMessageBox,
  offerLaunchAgentMigration = async () => false,
  isQuitting = () => false,
  quit,
  home = "",
  log = () => {},
}) {
  let agentsOffered = false;
  for (;;) {
    const supervisor = getSupervisor();
    if (isQuitting() || !supervisor) return false;
    const problem = blockingProblem(supervisor.snapshot());
    if (!problem) return true;
    log(`blocked: ${problem.service} ${problem.kind} (${problem.snap.detail})`);
    /* An old install's LaunchAgents restart their servers by themselves, so
       asking the owner to quit that copy would not hold. Offer the migration
       again, even if it was declined before (spec 3.4.3 step 1). */
    if (problem.kind === "other-jobbored" && !agentsOffered) {
      agentsOffered = true;
      if (await offerLaunchAgentMigration()) {
        await supervisor.restart();
        continue;
      }
    }
    const shown = conflictDialog(problem, { home });
    const { response } = await showMessageBox(shown);
    if (isQuitting()) return false;
    const action = shown.actions[response] ?? "quit";
    if (action === "quit") {
      log("owner chose Quit at the conflict dialog");
      quit();
      return false;
    }
    if (action === "stop" && problem.kind === "other-jobbored") {
      // Only on this click, and only the process the dialog named, identified again now.
      log("owner chose to close the other copy");
      const result = await supervisor.stopForeign(problem.service, problem.snap.conflict?.responder ?? null);
      const followUp = stopResultDialog(result);
      if (followUp) {
        const { response: next } = await showMessageBox(followUp);
        if (isQuitting()) return false;
        if (followUp.actions[next] === "quit") {
          quit();
          return false;
        }
        await supervisor.restart();
      }
      continue;
    }
    log("owner chose Try again at the conflict dialog");
    await supervisor.restart();
  }
}
