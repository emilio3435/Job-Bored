/**
 * The app's lifecycle decisions (W3-S2, spec 3.5.5). Pure, so the rules a
 * Mac user relies on (close hides, the Dock brings it back, Quit quits, a
 * login start stays quiet) are tested as behavior instead of as regexes
 * over main.mjs.
 */

import { DASHBOARD_URL } from "./protocol.mjs";

/**
 * What startup loads, and whether the window shows. Exactly one target:
 * a deep link or second launch that arrived while starting wins over the
 * dashboard. A login-item start (or a relaunch that asked to stay hidden)
 * keeps the window hidden with the Dock icon present (safe default S-11),
 * unless the owner asked for JobBored meanwhile.
 * @param {{ pendingTarget?: string | null, showRequested?: boolean, openedAtLogin?: boolean, relaunchHidden?: boolean }} input
 * @returns {{ target: string, show: boolean }}
 */
export function startupPlan({ pendingTarget = null, showRequested = false, openedAtLogin = false, relaunchHidden = false }) {
  const quiet = (openedAtLogin || relaunchHidden) && !pendingTarget && !showRequested;
  return { target: pendingTarget || DASHBOARD_URL, show: !quiet };
}

/**
 * The red button or Cmd-W. JobBored has overnight work, so closing the
 * window hides it; only a real quit lets it close.
 * @param {{ quitting: boolean }} input
 * @returns {"hide" | "close"}
 */
export function closeDecision({ quitting }) {
  return quitting ? "close" : "hide";
}

/**
 * The owner asked for JobBored: a Dock click (`activate`), a second launch,
 * the tray's Show item or a jobbored:// link.
 *   "queue"  startup has not created the window yet; startup shows it.
 *   "ignore" an `activate` before the window exists: macOS also sends one
 *            for the launch itself, and a login-item start must stay quiet.
 *   "create" the window was destroyed; make a new one and show it.
 *   "show"   show and focus the window that exists.
 * @param {{ startupSettled: boolean, hasWindow: boolean, source?: "activate" | "request" }} input
 * @returns {"queue" | "ignore" | "create" | "show"}
 */
export function showDecision({ startupSettled, hasWindow, source = "request" }) {
  if (hasWindow) return "show";
  if (startupSettled) return "create";
  return source === "activate" ? "ignore" : "queue";
}

/**
 * The last window closing never quits: the app keeps running.
 * @returns {"stay"}
 */
export function windowAllClosedDecision() {
  return "stay";
}

/**
 * The Dock icon is always present while the app runs, except in a smoke
 * run, where CI and local checks must not flash one.
 * @param {{ smoke: boolean }} input
 * @returns {"show" | "hide"}
 */
export function dockDecision({ smoke }) {
  return smoke ? "hide" : "show";
}
