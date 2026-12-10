/**
 * Read the user's profile (built from the resume and the onboarding wizard)
 * and turn it into discovery search intent, so scheduled runs search for who
 * the user is today instead of a stale worker-config copy.
 *
 * The path rule mirrors server/user-profile.mjs resolveProfilePath():
 * JOBBORED_PROFILE_PATH (must be absolute) wins, else ~/.jobbored/profile.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * Profile seniority enum (fit-profile-schema.js) → the word the worker looks
 * for in a job title (lead-normalizer seniorityMatch is a substring check).
 * Levels with no reliable title word map to "": an explicit choice meaning
 * "do not match on level", never "fall back to the old config".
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

/**
 * Profile workMode enum → the matcher's remotePolicy. Only remote_only is
 * exclusive. hybrid_ok ("remote or hybrid") and onsite_ok ("remote, hybrid
 * or on-site") both accept remote jobs, while the matcher scores "hybrid" and
 * "onsite" as exclusive buckets (job-matcher.ts), so they map to no limit.
 */
const WORK_MODE_REMOTE_POLICY = Object.freeze({
  remote_only: "remote",
  hybrid_ok: "",
  onsite_ok: "",
  any: "",
});

/**
 * Same rule and same error as server/user-profile.mjs resolveProfilePath().
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [home]
 */
export function resolveProfilePath(env = process.env, home = homedir()) {
  const fromEnv = String(env.JOBBORED_PROFILE_PATH || "").trim();
  if (fromEnv) {
    if (!isAbsolute(fromEnv)) {
      throw new Error(`JOBBORED_PROFILE_PATH must be absolute; got "${fromEnv}"`);
    }
    return fromEnv;
  }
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

/**
 * The webhook payload carries roles as one delimited string and splits it on
 * `, ; |`, newlines and ` / ` (discovery-payload.js splitList), so a role such
 * as "Director, Growth Marketing" would become two roles. Keep it one role.
 * @param {unknown} role
 */
export function protectRoleDelimiters(role) {
  return String(role == null ? "" : role)
    .replace(/\s*[,;|\n]\s*/g, " - ")
    .replace(/\s+\/\s+/g, "/")
    .replace(/\s+/g, " ")
    .replace(/^[\s-]+|[\s-]+$/g, "")
    .trim();
}

function cleanRoles(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const text = protectRoleDelimiters(item);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/**
 * Search intent derived from the profile. A field is null (or [] for roles)
 * when the profile is silent, so callers fall back to the worker config; ""
 * is an explicit "no restriction" choice, such as "any", and must not fall
 * back.
 * @param {Record<string, any> | null} profile
 * @returns {{ targetRoles: string[], seniority: string | null, remotePolicy: string | null, updatedAt: string }}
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
    targetRoles: cleanRoles(identity.targetRoles),
    seniority: Object.hasOwn(SENIORITY_TITLE_WORD, seniorityKey)
      ? SENIORITY_TITLE_WORD[seniorityKey]
      : null,
    remotePolicy: Object.hasOwn(WORK_MODE_REMOTE_POLICY, workModeKey)
      ? WORK_MODE_REMOTE_POLICY[workModeKey]
      : null,
    updatedAt: String((profile && profile.updatedAt) || ""),
  };
}
