/**
 * Which JobBored is this? (W3-S1, the own-servers rule.)
 *
 * The app shows only servers it can prove belong to this build. Each server
 * echoes JOBBORED_DESKTOP_BUILD in its health answer; a healthy JobBored that
 * echoes anything else (an older app, a source checkout, a LaunchAgent from a
 * past install) is someone else's copy and is never attached to.
 *
 * The fingerprint is public: an orphan of this same build, left running by
 * a crashed launch, echoes it too. So for the dashboard (whose page gets the
 * Google and setup bridge) and the API (which takes the nightly claim) the
 * app also asks for a launch proof, an HMAC of a fresh challenge under a
 * secret only this launch's children hold (launch-proof.mjs, Sol B1, B7).
 * A same-build server without it is another copy, not ours.
 *
 * Electron-free and side-effect free apart from one file read.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const BUILD_ID_FILE = "build-id.json";
const BUILD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

/** @typedef {"dashboard" | "api" | "worker"} ServiceName */
/** @typedef {"own" | "other-jobbored" | "own-broken" | "none"} HolderKind */

/**
 * Is this response a healthy JobBored server of the given kind? Shape only:
 * whose it is is classifyHolder's question.
 * @param {ServiceName} service
 * @param {number} status
 * @param {any} body
 */
export function isHealthyBody(service, status, body) {
  if (status !== 200 || !body || typeof body !== "object") return false;
  if (service === "dashboard") return body.ok === true && Array.isArray(body.routes) && body.routes.includes("ping");
  if (service === "api") return body.service === "command-center-job-scraper";
  return body.service === "browser-use-discovery-worker";
}

/**
 * This build's fingerprint: "<app version>+<buildId>" from the staged
 * bundle's build-id.json, or "<app version>+src:<hash>" for an unstaged
 * run, where the hash is of the checkout's resolved path, so two checkouts
 * never share one. A hash, not the path itself: a folder name with accents
 * or other non-ASCII letters must not stop the app (Sol S5).
 * @param {string} appRoot
 * @param {string | undefined} version
 * @param {{ readFile?: (path: string) => string }} [io]
 */
export function readBuildFingerprint(appRoot, version, { readFile = (p) => readFileSync(p, "utf8") } = {}) {
  const v = String(version || "0.0.0");
  let buildId = "";
  try {
    const parsed = JSON.parse(readFile(join(appRoot, BUILD_ID_FILE)));
    if (parsed && typeof parsed.buildId === "string" && BUILD_ID_PATTERN.test(parsed.buildId)) buildId = parsed.buildId;
  } catch {
    // No staged bundle (or an unreadable one): fall through to the source form.
  }
  if (buildId) return `${v}+${buildId}`;
  const folder = createHash("sha256").update(resolve(String(appRoot)).normalize("NFC"), "utf8").digest("hex").slice(0, 16);
  return `${v}+src:${folder}`;
}

/**
 * @param {ServiceName} service
 * @param {number} status
 * @param {any} body
 * @param {string} ourBuild
 * @param {{ required: boolean, ok: boolean }} [proof] whether this launch
 *   asked for a launch proof, and whether the answer carried the right one
 * @returns {HolderKind}
 */
export function classifyHolder(service, status, body, ourBuild, proof = { required: false, ok: false }) {
  if (!isHealthyBody(service, status, body)) return "none";
  // Without a fingerprint of our own nothing can be proven ours; an
  // undefined === undefined match must never count as "own".
  if (typeof ourBuild !== "string" || !ourBuild) return "other-jobbored";
  if (body.desktopBuild !== ourBuild) return "other-jobbored";
  // Same build, but not started by this launch: an orphan of an earlier one.
  if (proof.required && !proof.ok) return "other-jobbored";
  // The app's API must have mounted the dossier service; the page is forced
  // to use it, so an API without it is a broken install, not a running one.
  if (service === "api" && body.workflow !== true) return "own-broken";
  return "own";
}

/**
 * The version another JobBored reports about itself, if any.
 * @param {any} body
 */
export function reportedVersion(body) {
  if (!body || typeof body !== "object") return "";
  for (const key of ["desktopVersion", "version"]) {
    const value = body[key];
    if (typeof value === "string" && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(value)) return value;
  }
  return "";
}
