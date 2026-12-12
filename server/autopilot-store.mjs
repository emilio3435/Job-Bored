import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_SETTINGS } from "./autopilot-plan.mjs";

/** @typedef {import("./autopilot-plan.mjs").AutopilotSettings} AutopilotSettings */
/** @typedef {import("./autopilot-plan.mjs").Candidate} Candidate */
/**
 * @typedef {{
 *   runId: string, slotKey: string | null, trigger: "nightly" | "manual", sheetId: string,
 *   state: "running" | "finished" | "stopped" | "timed_out", limits: AutopilotSettings,
 *   selection: Candidate[], considered: number, ticksUsed: number, startedAt: string,
 *   finishedAt: string | null, summary: Record<string, unknown> | null,
 * }} RunRecord
 */
/** @typedef {{ runId: string, roleId: string, outcome: string, detail: string, url: string, retryable: boolean, finishedAt: string }} RoleOutcome */
/** @typedef {{ seq: number, runId: string | null, at: string, level: string, roleId: string | null, code: string, message: string }} RunEvent */
/** @typedef {{ sheetId: string, itemId: string, decision: string, basis: string, decidedAt: string }} InboxDecision */

/** @param {unknown} value @returns {any} */
const json = (value) => (typeof value === "string" ? JSON.parse(value) : null);

/** @param {Record<string, any>} row @returns {RunRecord} */
function runFrom(row) {
  return {
    runId: String(row.run_id), slotKey: row.slot_key == null ? null : String(row.slot_key),
    trigger: row.trigger, sheetId: String(row.sheet_id), state: row.state,
    limits: { ...DEFAULT_SETTINGS, ...json(row.limits) }, selection: json(row.selection) ?? [],
    considered: Number(row.considered) || 0, ticksUsed: Number(row.ticks_used) || 0,
    startedAt: String(row.started_at), finishedAt: row.finished_at == null ? null : String(row.finished_at),
    summary: json(row.summary),
  };
}

/**
 * The unattended run's own state, in a file next to the workflow's so the workflow schema is untouched.
 * Opened only by the API process that already owns the workflow folder, so it has one writer.
 * @param {string} directory
 */
export function createAutopilotStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, "autopilot.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS runs (
      run_id TEXT PRIMARY KEY, slot_key TEXT UNIQUE, trigger TEXT NOT NULL, sheet_id TEXT NOT NULL,
      state TEXT NOT NULL, limits TEXT NOT NULL, selection TEXT NOT NULL, considered INTEGER NOT NULL DEFAULT 0,
      ticks_used INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, summary TEXT
    );
    CREATE TABLE IF NOT EXISTS run_roles (
      run_id TEXT NOT NULL, role_id TEXT NOT NULL, sheet_id TEXT NOT NULL, outcome TEXT NOT NULL,
      detail TEXT NOT NULL, url TEXT NOT NULL, retryable INTEGER NOT NULL DEFAULT 0, finished_at TEXT NOT NULL,
      PRIMARY KEY (run_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, at TEXT NOT NULL, level TEXT NOT NULL,
      role_id TEXT, code TEXT NOT NULL, message TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS candidates (
      sheet_id TEXT NOT NULL, role_id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (sheet_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decisions (
      sheet_id TEXT NOT NULL, item_id TEXT NOT NULL, decision TEXT NOT NULL, basis TEXT NOT NULL,
      decided_at TEXT NOT NULL, PRIMARY KEY (sheet_id, item_id)
    );
  `);
  /* It holds titles, companies, links and scores: readable by this user only. */
  for (const suffix of ["", "-wal", "-shm"]) {
    try { chmodSync(`${file}${suffix}`, 0o600); } catch { /* the WAL files appear on first write */ }
  }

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

  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const putMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  /** @param {string} key */
  const meta = (key) => {
    const row = getMeta.get(key);
    return row ? String(row.value) : null;
  };

  let closed = false;
  return {
    transaction,
    /** @returns {AutopilotSettings} */
    settings() {
      return { ...DEFAULT_SETTINGS, ...(json(meta("settings")) ?? {}) };
    },
    /** @param {AutopilotSettings} settings */
    saveSettings(settings) {
      putMeta.run("settings", JSON.stringify(settings));
    },
    /** Replace the stored row list for one Sheet. @param {string} sheetId @param {Candidate[]} rows @param {string} receivedAt */
    replaceCandidates(sheetId, rows, receivedAt) {
      transaction(() => {
        db.prepare("DELETE FROM candidates WHERE sheet_id = ?").run(sheetId);
        const insert = db.prepare("INSERT INTO candidates (sheet_id, role_id, row) VALUES (?, ?, ?)");
        for (const row of rows) insert.run(sheetId, row.roleId, JSON.stringify(row));
        putMeta.run(`candidates_at:${sheetId}`, receivedAt);
        putMeta.run("latest_sheet_id", sheetId);
      });
    },
    /**
     * Add rows to one Sheet's stored list. A role already there is kept as it is (the page's copy knows its
     * stage and dismissals); the list's age is not changed, so an old list stays old.
     * @param {string} sheetId @param {Candidate[]} rows @param {string} receivedAt used only when the Sheet has no list yet
     * @returns {{ appended: number, kept: number }}
     */
    appendCandidates(sheetId, rows, receivedAt) {
      return transaction(() => {
        const insert = db.prepare("INSERT INTO candidates (sheet_id, role_id, row) VALUES (?, ?, ?) ON CONFLICT (sheet_id, role_id) DO NOTHING");
        let appended = 0;
        for (const row of rows) appended += Number(insert.run(sheetId, row.roleId, JSON.stringify(row)).changes);
        if (!meta(`candidates_at:${sheetId}`)) putMeta.run(`candidates_at:${sheetId}`, receivedAt);
        return { appended, kept: rows.length - appended };
      });
    },
    /** @param {string} sheetId @returns {Candidate[]} */
    candidates(sheetId) {
      return db.prepare("SELECT row FROM candidates WHERE sheet_id = ? ORDER BY role_id").all(sheetId).map((row) => json(row.row));
    },
    /** @param {string} sheetId */
    candidatesAt(sheetId) {
      return meta(`candidates_at:${sheetId}`);
    },
    latestSheetId() {
      return meta("latest_sheet_id");
    },
    /** @param {string} sheetId @returns {InboxDecision[]} */
    decisions(sheetId) {
      return db.prepare("SELECT * FROM decisions WHERE sheet_id = ? ORDER BY item_id").all(sheetId).map((row) => ({
        sheetId: String(row.sheet_id), itemId: String(row.item_id), decision: String(row.decision),
        basis: String(row.basis), decidedAt: String(row.decided_at),
      }));
    },
    /** @param {InboxDecision} decision */
    putDecision({ sheetId, itemId, decision, basis, decidedAt }) {
      db.prepare(`INSERT INTO decisions (sheet_id, item_id, decision, basis, decided_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (sheet_id, item_id) DO UPDATE SET decision = excluded.decision, basis = excluded.basis, decided_at = excluded.decided_at`)
        .run(sheetId, itemId, decision, basis, decidedAt);
    },
    /** @param {string} sheetId @param {string} itemId */
    deleteDecision(sheetId, itemId) {
      db.prepare("DELETE FROM decisions WHERE sheet_id = ? AND item_id = ?").run(sheetId, itemId);
    },
    /** @param {Omit<RunRecord,"finishedAt"|"summary"|"ticksUsed"|"state">} run */
    insertRun(run) {
      db.prepare(`INSERT INTO runs (run_id, slot_key, trigger, sheet_id, state, limits, selection, considered, ticks_used, started_at)
        VALUES (?, ?, ?, ?, 'running', ?, ?, ?, 0, ?)`)
        .run(run.runId, run.slotKey, run.trigger, run.sheetId, JSON.stringify(run.limits), JSON.stringify(run.selection), run.considered, run.startedAt);
    },
    /** @param {string} runId @returns {RunRecord|null} */
    run(runId) {
      const row = db.prepare("SELECT * FROM runs WHERE run_id = ?").get(runId);
      return row ? runFrom(row) : null;
    },
    /** @param {string} slotKey @returns {RunRecord|null} */
    runBySlot(slotKey) {
      const row = db.prepare("SELECT * FROM runs WHERE slot_key = ?").get(slotKey);
      return row ? runFrom(row) : null;
    },
    /** The newest night ever claimed. Keys sort by date, so a clock set backwards cannot repeat a night. */
    latestSlotKey() {
      const row = db.prepare("SELECT MAX(slot_key) AS key FROM runs WHERE slot_key IS NOT NULL").get();
      return row?.key == null ? null : String(row.key);
    },
    /** @param {number} limit @param {string|null} [sheetId] only that Sheet's runs @returns {RunRecord[]} */
    runs(limit, sheetId = null) {
      if (sheetId !== null) {
        return db.prepare("SELECT * FROM runs WHERE sheet_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(sheetId, limit).map(runFrom);
      }
      return db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit).map(runFrom);
    },
    /** @returns {RunRecord[]} */
    runningRuns() {
      return db.prepare("SELECT * FROM runs WHERE state = 'running' ORDER BY started_at").all().map(runFrom);
    },
    /** @param {string} runId */
    useTick(runId) {
      db.prepare("UPDATE runs SET ticks_used = ticks_used + 1 WHERE run_id = ?").run(runId);
      return this.run(runId)?.ticksUsed ?? 0;
    },
    /** @param {string} runId @param {RunRecord["state"]} state @param {string} finishedAt @param {Record<string, unknown>} summary */
    finishRun(runId, state, finishedAt, summary) {
      db.prepare("UPDATE runs SET state = ?, finished_at = ?, summary = ? WHERE run_id = ? AND state = 'running'")
        .run(state, finishedAt, JSON.stringify(summary), runId);
    },
    /** @param {RoleOutcome & {sheetId:string}} outcome */
    setOutcome({ runId, roleId, sheetId, outcome, detail, url, retryable, finishedAt }) {
      db.prepare(`INSERT INTO run_roles (run_id, role_id, sheet_id, outcome, detail, url, retryable, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (run_id, role_id) DO NOTHING`).run(runId, roleId, sheetId, outcome, detail, url, retryable ? 1 : 0, finishedAt);
    },
    /** @param {string} runId @returns {RoleOutcome[]} */
    outcomes(runId) {
      return db.prepare("SELECT * FROM run_roles WHERE run_id = ?").all(runId).map((row) => ({
        runId: String(row.run_id), roleId: String(row.role_id), outcome: String(row.outcome), detail: String(row.detail),
        url: String(row.url), retryable: Boolean(row.retryable), finishedAt: String(row.finished_at),
      }));
    },
    /** How many earlier runs could not finish this role at this link. @param {string} sheetId @param {string} roleId @param {string} url */
    failures(sheetId, roleId, url) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM run_roles WHERE sheet_id = ? AND role_id = ? AND url = ?
        AND outcome IN ('needs_you', 'failed')`).get(sheetId, roleId, url);
      return Number(row?.n) || 0;
    },
    /** @param {Omit<RunEvent,"seq">} event */
    addEvent({ runId, at, level, roleId, code, message }) {
      db.prepare("INSERT INTO events (run_id, at, level, role_id, code, message) VALUES (?, ?, ?, ?, ?, ?)")
        .run(runId, at, level, roleId, code, message);
    },
    /** @param {string|null} runId @returns {RunEvent[]} */
    events(runId) {
      const rows = runId === null
        ? db.prepare("SELECT * FROM events WHERE run_id IS NULL ORDER BY seq DESC LIMIT 50").all().reverse()
        : db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").all(runId);
      return rows.map((row) => ({
        seq: Number(row.seq), runId: row.run_id == null ? null : String(row.run_id), at: String(row.at), level: String(row.level),
        roleId: row.role_id == null ? null : String(row.role_id), code: String(row.code), message: String(row.message),
      }));
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

/** @typedef {ReturnType<typeof createAutopilotStore>} AutopilotStore */
