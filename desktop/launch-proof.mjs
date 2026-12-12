/**
 * The app's side of the launch proof (Sol autopilot-w3-train-B1, B7):
 * a fresh challenge per probe and a constant-time check of the answer.
 * The servers compute the answer in server/launch-proof.mjs; this copy
 * lives in the app bundle, which does not ship server/, and a test keeps
 * the two equal.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const LAUNCH_CHALLENGE_HEADER = "x-jobbored-launch-challenge";
export const LAUNCH_PROOF_LABEL = "jobbored-launch-proof:";
/**
 * The discovery worker's own label. The worker holds the same per-launch token
 * as the API, so with one shared label each would be a proof oracle for the
 * other: a process on one port could relay the app's challenge to the other
 * server and return its answer. A separate label makes an API answer useless
 * as a worker proof, and the reverse.
 */
export const LAUNCH_PROOF_LABEL_WORKER = "jobbored-worker-launch-proof:";

/** A per-launch secret: 32 random bytes, base64url (runtime-env's token pattern). */
export function newLaunchSecret() {
  return randomBytes(32).toString("base64url");
}

/** A fresh challenge for one probe. */
export function newLaunchChallenge() {
  return randomBytes(24).toString("base64url");
}

/** @param {string} secret @param {string} challenge @param {string} [label] */
export function expectedLaunchProof(secret, challenge, label = LAUNCH_PROOF_LABEL) {
  return createHmac("sha256", String(secret)).update(label + String(challenge)).digest("base64url");
}

/**
 * True when `answer` is the proof for this challenge under this secret and label.
 * @param {string} secret @param {string} challenge @param {unknown} answer @param {string} [label]
 */
export function launchProofMatches(secret, challenge, answer, label = LAUNCH_PROOF_LABEL) {
  if (!secret || typeof answer !== "string" || !answer) return false;
  const want = Buffer.from(expectedLaunchProof(secret, challenge, label), "utf8");
  const got = Buffer.from(answer, "utf8");
  return want.length === got.length && timingSafeEqual(want, got);
}
