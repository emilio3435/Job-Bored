/**
 * The proof a JobBored server gives that it was started by the running
 * desktop app (Sol autopilot-w3-train-B1, B7).
 *
 * The build fingerprint in a health answer is public: any copy of the same
 * build, such as an orphan left by a crashed launch, echoes it. So the app
 * gives each launch's children a secret (the dashboard its launch key, the
 * API the nightly timer's token) and, when it probes, sends a fresh
 * challenge. A server that holds the secret answers
 * HMAC-SHA256(secret, LABEL + challenge); the secret itself never leaves the
 * process, and an answer is useless for any other challenge.
 *
 * desktop/launch-proof.mjs computes the same value on the app's side; the
 * two are kept equal by tests/w3-launch-proof.test.mjs. It lives in server/
 * so the server-only image (server/ copied alone) still boots.
 */

import { createHmac } from "node:crypto";

export const LAUNCH_CHALLENGE_HEADER = "x-jobbored-launch-challenge";
export const LAUNCH_PROOF_LABEL = "jobbored-launch-proof:";
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

/** @param {unknown} value */
export function isLaunchChallenge(value) {
  return typeof value === "string" && CHALLENGE_PATTERN.test(value);
}

/**
 * The proof for one challenge, or "" when there is no secret or the
 * challenge is malformed (the field is then left out of the answer).
 * @param {string | undefined} secret
 * @param {unknown} challenge the request's x-jobbored-launch-challenge header
 */
export function launchProof(secret, challenge) {
  const key = String(secret || "").trim();
  if (!key || !isLaunchChallenge(challenge)) return "";
  return createHmac("sha256", key).update(LAUNCH_PROOF_LABEL + String(challenge)).digest("base64url");
}
