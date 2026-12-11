/**
 * worker-config.json may hold its settings at the root, inside one direct
 * wrapper (`config`, `default`, `workerConfig`), or per sheet inside a group
 * (`sheets`, `workers`, `workspaces`, `bySheetId`, `configs`). The worker
 * reads through pickSheetConfigPayload
 * (integrations/browser-use-discovery/src/discovery/effective-intent.ts);
 * this is the same read rule for Node scripts.
 */

export const DIRECT_KEYS = Object.freeze(["config", "default", "workerConfig"]);
export const GROUP_KEYS = Object.freeze(["sheets", "workers", "workspaces", "bySheetId", "configs"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * The settings object the worker would use for a sheet. With no sheetId, a
 * group wrapper yields its first sheet, as the worker does.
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
  for (const key of GROUP_KEYS) {
    if (!isPlainObject(record[key])) continue;
    const group = record[key];
    const id = String(sheetId || "").trim();
    if (id) return isPlainObject(group[id]) ? group[id] : {};
    const first = Object.values(group).find((value) => isPlainObject(value));
    return first || {};
  }
  return record;
}
