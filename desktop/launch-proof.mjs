/**
 * The app's side of the launch proof (Sol autopilot-w3-train-B1, B7):
 * a fresh challenge per probe and a constant-time check of the answer.
 * The servers compute the answer in scripts/lib/launch-proof.mjs; this copy
 * lives in the app bundle, which does not ship scripts/, and a test keeps
 * the two equal.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const LAUNCH_CHALLENGE_HEADER = "x-jobbored-launch-challenge";
export const LAUNCH_PROOF_LABEL = "jobbored-launch-proof:";

/** A per-launch secret: 32 random bytes, base64url (runtime-env's token pattern). */
export function newLaunchSecret() {
  return randomBytes(32).toString("base64url");
}

/** A fresh challenge for one probe. */
export function newLaunchChallenge() {
  return randomBytes(24).toString("base64url");
}

/** @param {string} secret @param {string} challenge */
export function expectedLaunchProof(secret, challenge) {
  return createHmac("sha256", String(secret)).update(LAUNCH_PROOF_LABEL + String(challenge)).digest("base64url");
}

/**
 * True when `answer` is the proof for this challenge under this secret.
 * @param {string} secret @param {string} challenge @param {unknown} answer
 */
export function launchProofMatches(secret, challenge, answer) {
  if (!secret || typeof answer !== "string" || !answer) return false;
  const want = Buffer.from(expectedLaunchProof(secret, challenge), "utf8");
  const got = Buffer.from(answer, "utf8");
  return want.length === got.length && timingSafeEqual(want, got);
}
