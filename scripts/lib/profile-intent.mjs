/**
 * Read the user's profile (built from the resume and the onboarding wizard)
 * and turn it into discovery search intent, so scheduled runs search for who
 * the user is today instead of a stale worker-config copy.
 *
 * The path rule mirrors server/user-profile.mjs resolveProfilePath():
 * JOBBORED_PROFILE_PATH (absolute) wins, else ~/.jobbored/profile.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * Profile seniority enum (fit-profile-schema.js) → the word the worker looks
 * for in a job title (lead-normalizer seniorityMatch is a substring check).
 * Levels with no reliable title word map to "".
 */
const SENIORITY_TITLE_WORD = Object.freeze({
  intern: "intern",
  entry: "",
  ic_mid: "",
  ic_senior: "senior",
  ic_staff: "staff",
  ic_principal: "principal",
  manager: "manager",
  director: "director",
  head: "head",
  vp: "vp",
  c_level: "",
  any: "",
});

/** Profile workMode enum → the dashboard's remotePolicy vocabulary. */
const WORK_MODE_REMOTE_POLICY = Object.freeze({
  remote_only: "remote",
  hybrid_ok: "hybrid",
  onsite_ok: "onsite",
  any: "",
});

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [home]
 */
export function resolveProfilePath(env = process.env, home = homedir()) {
  const fromEnv = String(env.JOBBORED_PROFILE_PATH || "").trim();
  if (fromEnv && isAbsolute(fromEnv)) return fromEnv;
  return join(home, ".jobbored", "profile.json");
}

/**
 * Returns the parsed profile object, or null when it is missing or unreadable.
 * @param {string} pathname
 */
export function readUserProfile(pathname) {
  if (!pathname || !existsSync(pathname)) return null;
  try {
    const parsed = JSON.parse(readFileSync(pathname, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const text = String(item || "").trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/**
 * Search intent derived from the profile. Every field is "" or [] when the
 * profile does not say, so callers can fall back field by field.
 * @param {Record<string, any> | null} profile
 * @returns {{ targetRoles: string[], seniority: string, remotePolicy: string, updatedAt: string }}
 */
export function profileToDiscoveryIntent(profile) {
  const identity =
    profile && profile.identity && typeof profile.identity === "object"
      ? profile.identity
      : {};
  const constraints =
    profile && profile.hardConstraints && typeof profile.hardConstraints === "object"
      ? profile.hardConstraints
      : {};
  const seniorityKey = String(identity.targetSeniority || "").trim().toLowerCase();
  const workModeKey = String(constraints.workMode || "").trim().toLowerCase();
  return {
    targetRoles: cleanList(identity.targetRoles),
    seniority: Object.hasOwn(SENIORITY_TITLE_WORD, seniorityKey)
      ? SENIORITY_TITLE_WORD[seniorityKey]
      : "",
    remotePolicy: Object.hasOwn(WORK_MODE_REMOTE_POLICY, workModeKey)
      ? WORK_MODE_REMOTE_POLICY[workModeKey]
      : "",
    updatedAt: String((profile && profile.updatedAt) || ""),
  };
}
