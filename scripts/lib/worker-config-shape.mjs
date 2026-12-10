/**
 * worker-config.json may hold its settings at the root, inside one direct
 * wrapper (`config`, `default`, `workerConfig`), or per sheet inside a group
 * (`sheets`, `workers`, `workspaces`). The worker reads and saves through
 * pickSheetConfigPayload / applySheetConfigMutation in
 * integrations/browser-use-discovery/src/discovery/effective-intent.ts; this
 * is the same read rule for Node scripts and the desktop app.
 */

const DIRECT_KEYS = Object.freeze(["config", "default", "workerConfig"]);
const GROUP_KEYS = Object.freeze(["sheets", "workers", "workspaces"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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
  for (const key of GROUP_KEYS) {
    if (!isPlainObject(record[key])) continue;
    const group = record[key];
    const id = String(sheetId || "").trim();
    if (id) return isPlainObject(group[id]) ? group[id] : {};
    const first = Object.values(group).find((value) => isPlainObject(value));
    if (first) return first;
  }
  return record;
}

/**
 * The sheet id a config names: the picked payload's own sheetId, else the
 * key of the single sheet inside a group wrapper.
 * @param {unknown} raw
 * @returns {string}
 */
export function configuredSheetIdCandidate(raw) {
  const picked = pickWorkerConfigPayload(raw);
  if (picked.sheetId) return String(picked.sheetId);
  if (!isPlainObject(raw)) return "";
  const record = /** @type {Record<string, any>} */ (raw);
  for (const key of GROUP_KEYS) {
    if (!isPlainObject(record[key])) continue;
    const ids = Object.keys(record[key]).filter((id) => isPlainObject(record[key][id]));
    return ids.length === 1 ? ids[0] : "";
  }
  return "";
}
