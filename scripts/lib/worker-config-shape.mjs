/**
 * worker-config.json may hold its settings at the root, inside one direct
 * wrapper (`config`, `default`, `workerConfig`), or per sheet inside a group
 * (`sheets`, `workers`, `workspaces`, `bySheetId`, `configs`). The worker
 * reads and saves through pickSheetConfigPayload / applySheetConfigMutation
 * (integrations/browser-use-discovery/src/discovery/effective-intent.ts) and
 * normalizes schedules with normalizeScheduleConfig and resolves paths with
 * resolvePath (src/config.ts). This module is the same rules for Node scripts
 * and the desktop app, so the timer, the runner and the worker agree.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DIRECT_KEYS = Object.freeze(["config", "default", "workerConfig"]);
export const GROUP_KEYS = Object.freeze(["sheets", "workers", "workspaces", "bySheetId", "configs"]);
export const DEFAULT_SCHEDULE_HOUR = 8;
export const DEFAULT_SCHEDULE_MINUTE = 15;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value) {
  return value == null ? "" : String(value).trim();
}

/** @param {unknown} raw @returns {{ key: string, group: Record<string, any> } | null} */
function findGroup(raw) {
  if (!isPlainObject(raw)) return null;
  const record = /** @type {Record<string, any>} */ (raw);
  for (const key of DIRECT_KEYS) {
    if (isPlainObject(record[key])) return null;
  }
  for (const key of GROUP_KEYS) {
    if (isPlainObject(record[key])) return { key, group: record[key] };
  }
  return null;
}

/**
 * The settings object the worker would use. With no sheetId, a group wrapper
 * yields its first sheet, as the worker does.
 * @param {unknown} raw
 * @param {string} [sheetId]
 * @returns {Record<string, any>}
 */
export function pickWorkerConfigPayload(raw, sheetId = "") {
  if (!isPlainObject(raw)) return {};
  const record = /** @type {Record<string, any>} */ (raw);
  for (const key of DIRECT_KEYS) {
    if (isPlainObject(record[key])) return record[key];
  }
  const found = findGroup(raw);
  if (found) {
    const id = cleanString(sheetId);
    if (id) return isPlainObject(found.group[id]) ? found.group[id] : {};
    const first = Object.values(found.group).find((value) => isPlainObject(value));
    return first || {};
  }
  return record;
}

/**
 * The one sheet a config names: the root or direct-wrapper `sheetId`, or the
 * key of the only sheet inside a group wrapper. A group with several sheets
 * names none (the caller's --sheet-id decides).
 * @param {unknown} raw
 * @returns {string}
 */
export function configuredSheetIdCandidate(raw) {
  const found = findGroup(raw);
  if (found) {
    const ids = Object.keys(found.group).filter((id) => isPlainObject(found.group[id]));
    return ids.length === 1 ? ids[0] : "";
  }
  return cleanString(pickWorkerConfigPayload(raw).sheetId);
}

/** Same truth table as the worker's parseBoolean (src/config.ts). */
export function parseBooleanLike(value, fallback = false) {
  const text = cleanString(value).toLowerCase();
  if (!text) return fallback;
  if (["1", "true", "yes", "y", "on", "enabled"].includes(text)) return true;
  if (["0", "false", "no", "n", "off", "disabled"].includes(text)) return false;
  return fallback;
}

function parseIntInRange(value, min, max) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

/**
 * A settings payload's schedule as this Mac's daily timer sees it: on only
 * when the worker would call it an enabled "local" schedule (the same test the
 * worker's schedule-status uses to report it installed).
 * @param {Record<string, any>} payload
 * @returns {{ enabled: boolean, hour: number, minute: number }}
 */
export function normalizeScheduleSetting(payload) {
  const schedule = isPlainObject(payload) && isPlainObject(payload.schedule) ? payload.schedule : {};
  return {
    enabled: parseBooleanLike(schedule.enabled, false) && schedule.mode === "local",
    hour: parseIntInRange(schedule.hour, 0, 23) ?? DEFAULT_SCHEDULE_HOUR,
    minute: parseIntInRange(schedule.minute, 0, 59) ?? DEFAULT_SCHEDULE_MINUTE,
  };
}

/**
 * Which sheet this Mac's daily run is for, and its schedule. For a group
 * wrapper, the first sheet whose schedule is an enabled local one.
 * @param {unknown} raw
 * @returns {{ sheetId: string, enabled: boolean, hour: number, minute: number }}
 */
export function scheduledTarget(raw) {
  const found = findGroup(raw);
  if (found) {
    for (const [id, payload] of Object.entries(found.group)) {
      if (!isPlainObject(payload)) continue;
      const setting = normalizeScheduleSetting(payload);
      if (setting.enabled) return { sheetId: id, ...setting };
    }
    return { sheetId: "", enabled: false, hour: DEFAULT_SCHEDULE_HOUR, minute: DEFAULT_SCHEDULE_MINUTE };
  }
  const payload = pickWorkerConfigPayload(raw);
  return { sheetId: cleanString(payload.sheetId), ...normalizeScheduleSetting(payload) };
}

/**
 * Same expansion as the worker's resolvePath: `~` and `~/` expand to home,
 * anything else resolves against cwd.
 * @param {string} raw
 * @param {{ home?: string, cwd?: string }} [options]
 */
export function resolveConfigPath(raw, { home = homedir(), cwd = process.cwd() } = {}) {
  const value = cleanString(raw);
  if (!value) return "";
  if (value === "~") return home;
  if (value.startsWith("~/")) return join(home, value.slice(2));
  return resolve(cwd, value);
}
