import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** @param {string} code @param {string} message @param {number} [status] @returns {import("./workflow-types.d.mts").WorkflowError} */
export function workflowError(code, message, status = 409) {
  return Object.assign(new Error(message), { code, status, workflowError: /** @type {const} */ (true) });
}

/** @param {number} pid */
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH";
  }
}

/** The queue and its action receipts share a transaction so an acknowledged action can always be replayed. */
/** @param {string} directory */
export function createWorkflowStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "workflow.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS workflow_owner (
      slot INTEGER PRIMARY KEY CHECK (slot = 1), pid INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_roles (
      sheet_id TEXT NOT NULL, role_id TEXT NOT NULL, record TEXT NOT NULL,
      PRIMARY KEY (sheet_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS workflow_actions (
      action_id TEXT PRIMARY KEY, sheet_id TEXT NOT NULL, role_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_settings (
      name TEXT PRIMARY KEY, value TEXT NOT NULL
    );
  `);
  /** @template T @param {() => T} callback @returns {T} */
  function transaction(callback) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  try {
    transaction(() => {
      const owner = db.prepare("SELECT pid FROM workflow_owner WHERE slot = 1").get();
      if (owner && processAlive(Number(owner.pid))) {
        throw workflowError("workflow_in_use", "Another workflow API already owns this local state.", 503);
      }
      db.prepare("INSERT OR REPLACE INTO workflow_owner (slot, pid) VALUES (1, ?)").run(process.pid);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const getRole = db.prepare("SELECT record FROM workflow_roles WHERE sheet_id = ? AND role_id = ?");
  const putRole = db.prepare(`
    INSERT INTO workflow_roles (sheet_id, role_id, record) VALUES (?, ?, ?)
    ON CONFLICT (sheet_id, role_id) DO UPDATE SET record = excluded.record
  `);
  const getSheetRoles = db.prepare("SELECT record FROM workflow_roles WHERE sheet_id = ?");
  const getAllRoles = db.prepare("SELECT record FROM workflow_roles");
  const getAction = db.prepare("SELECT fingerprint FROM workflow_actions WHERE action_id = ?");
  const putAction = db.prepare(`
    INSERT INTO workflow_actions (action_id, sheet_id, role_id, fingerprint, created_at) VALUES (?, ?, ?, ?, ?)
  `);
  const getSetting = db.prepare("SELECT value FROM workflow_settings WHERE name = ?");
  const putSetting = db.prepare("INSERT OR REPLACE INTO workflow_settings (name, value) VALUES (?, ?)");
  let closed = false;
  return {
    transaction,
    /** @param {string} sheetId @param {string} roleId @returns {import("./workflow-types.d.mts").StoredRole | null} */
    get(sheetId, roleId) {
      const row = getRole.get(sheetId, roleId);
      return row ? JSON.parse(String(row.record)) : null;
    },
    /** @param {string} [sheetId] @returns {import("./workflow-types.d.mts").StoredRole[]} */
    list(sheetId) {
      const rows = sheetId ? getSheetRoles.all(sheetId) : getAllRoles.all();
      return rows.map((row) => JSON.parse(String(row.record)));
    },
    /** @param {import("./workflow-types.d.mts").StoredRole} role */
    save(role) {
      putRole.run(role.sheetId, role.roleId, JSON.stringify(role));
    },
    /** @param {string} actionId */
    action(actionId) {
      return getAction.get(actionId);
    },
    /** @param {import("./workflow-types.d.mts").WorkflowAction} action @param {string} fingerprint @param {string} now */
    addAction(action, fingerprint, now) {
      putAction.run(action.actionId, action.sheetId, action.roleId, fingerprint, now);
    },
    /** The owner's saved template family and when it was chosen; both "" before the page sent one. */
    template() {
      const saved = JSON.parse(String(getSetting.get("template")?.value ?? "{}"));
      return { family: String(saved.family ?? ""), at: String(saved.at ?? "") };
    },
    /** @param {{ family: string, at: string }} template */
    saveTemplate(template) {
      putSetting.run("template", JSON.stringify(template));
    },
    close() {
      if (closed) return;
      db.prepare("DELETE FROM workflow_owner WHERE slot = 1 AND pid = ?").run(process.pid);
      db.close();
      closed = true;
    },
  };
}
