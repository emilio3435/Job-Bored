/* ============================================
   COMMAND CENTER — Sheets write-back (Google Sheets API v4)
   Extracted from app.js. Classic-global IIFE under window.JobBoredApp.sheetsWrite.
   Loaded AFTER materials-feature.js, BEFORE app.js.
   ============================================ */
(() => {
  const root = window.JobBoredApp || (window.JobBoredApp = {});
  const sheetsWrite = root.sheetsWrite || (root.sheetsWrite = {});

  function host() {
    return window.JobBoredApp.core.host;
  }

  function sheetsRead() {
    return window.JobBoredApp.sheetsRead;
  }

  function sheetId() {
    const fixture = workflowFixture();
    if (fixture) return fixture.sheetId;
    const h = host();
    return (h.getActiveSheetId && h.getActiveSheetId()) || h.getSheetId() || "";
  }

  function workflowFixture() {
    const fixture = window.JBRoleWorkflowFixture;
    return fixture && fixture.enabled() ? fixture : null;
  }

  /* bridge-registry.js gives this module its host after every page script has
     loaded. A draw that comes before that (the inbox redraws on an account
     event, and a slow script load leaves room for one) has no session to ask
     yet: that is "no write access", not an error. */
  function hasWriteAccess() {
    if (workflowFixture()) return true;
    const core = window.JobBoredApp && window.JobBoredApp.core;
    const wired = core && core.host;
    return !!(wired && wired.getAccessToken());
  }

  /* Set by sign-out (auth-session.js endSessionLocally). The preview Sheet
     needs no Google token, so without it a signed-out preview would still
     have a workflow Sheet. A real sign-in brings a token, which reopens. */
  let previewEnded = false;
  /* Bumped by sign-out. A write pins it with its Sheet; an answer that lands
     after the session it started in ended keeps no role text (W1 B5). */
  let sessionEpoch = 0;

  function workflowSessionOpen() {
    try {
      if (host().getAccessToken()) return true;
    } catch (_) {}
    return !!workflowFixture() && !previewEnded;
  }

  /* W1 B5: the Sheet the browser's workflow reads and posts for. The
     configured Sheet id outlives a sign-out; answering it then let the
     outbox's poll read the ended session's roles back (Sol round 2). While
     signed out there is no workflow Sheet, so nothing is read or fired. */
  function workflowSheetId() {
    return workflowSessionOpen() ? sheetId() : "";
  }

  function endWorkflowSession() {
    previewEnded = true;
    sessionEpoch += 1;
  }

  function endedSession(target) {
    return !!target && target.session != null && target.session !== sessionEpoch;
  }

  /* The answer to a save or Put back whose session ended: nothing is sent
     for it any more and nothing is shown. `ended` tells it apart from a live
     session's 401, so the modules that pass answers on show nothing. */
  function sessionGone() {
    return { ok: false, code: "signed_out", message: "Your Google session ended.", ended: true };
  }

  /** Before a request: throw (err.ended) when the session `session` was pinned in has ended. */
  function assertSession(session) {
    if (session !== sessionEpoch) throw Object.assign(new Error(sessionGone().message), { ended: true });
  }

  function fetchSheets(url, options) {
    const fixture = workflowFixture();
    return fixture ? fixture.fetch(url, options) : fetch(url, options);
  }

// ============================================
// Row identity guard (HOLES A4, A9, A15)
// ============================================
// A job's Sheet row is mapped once, at load (_rawIndex). The person can sort
// the Sheet or delete rows after that, so a write passes { guard: true } and
// the writer re-reads each target row right before writing: its Link must
// still match (Title + Company for a link-less row). A row that moved is
// found again by that key; a row that is gone, or a key that now sits on two
// rows, is refused with a visible error, never guessed. Mirrors the worker's
// resolveRowsByLink (integrations/browser-use-discovery/src/sheets/sheets-client.ts).

const PIPELINE_ROW_RANGE = /^Pipeline!([A-Z]+)(\d+)$/;
const W_INDEX = 22; // Pipeline column W (Dismissed At), 0-based
const PIPELINE_LAST_COLUMN = "Z";
const PIPELINE_ALL = `Pipeline!A1:${PIPELINE_LAST_COLUMN}`;
const PIPELINE_WIDTH = 26;
const IDENTITY_COL = { title: 1, company: 2, link: 4, notes: 14 };
const NOTES_COLUMN = "O";

function identityText(value) {
  return String(value == null ? "" : value).trim().toLowerCase();
}

/** The key a job is found by after any await (A15): its Link, else Title + Company. */
function jobKeyOf(job) {
  if (!job) return "";
  if (job._workflowRoleId) return job._workflowRoleId;
  const link = normalizeLeadUrlClient(job.link || "");
  if (link) return `link::${link}`;
  const title = identityText(job.title);
  const company = identityText(job.company);
  return title || company ? `synthetic::${company}::${title}` : "";
}

/** STEP F: the key a role's stage history is kept under. jobKeyOf's, except
 *  that a link-less role's synthetic key also carries its Date Found, so two
 *  roles with the same title and company never share a history. The Sheet
 *  row locator (jobKeyOf) is unchanged. */
function historyKeyOf(job) {
  const key = jobKeyOf(job);
  if (!key.startsWith("synthetic::")) return key;
  const found = identityText(job.dateFound);
  return found ? `${key}::${found}` : key;
}

function targetForJob(job) {
  if (!job || job._rawIndex == null) return null;
  const notesBase = job._notesBase != null ? job._notesBase : job._rawNotes;
  return {
    job,
    // The spreadsheet this write is for, pinned before any await: every
    // request of the write, its 401 retry and its rollback go here.
    sid: sheetId(),
    session: sessionEpoch,
    key: jobKeyOf(job),
    row: job._rawIndex + 2,
    roleId: job._workflowRoleId || "",
    link: normalizeLeadUrlClient(job.link || ""),
    title: identityText(job.title),
    company: identityText(job.company),
    notesBase: notesBase == null ? "" : String(notesBase),
  };
}

/** Capture, at call time, the job a write is for. */
function writeTarget(dataIndex) {
  return targetForJob((host().getPipelineData() || [])[dataIndex]);
}

/** The live copy of a target's job after an await: same object, else same key. */
function liveJob(target) {
  if (!target) return null;
  if (target.sid && sheetId() !== target.sid) return null; // another Sheet's rows now
  const data = host().getPipelineData() || [];
  if (data.indexOf(target.job) !== -1) return target.job;
  if (!target.key) return null;
  const matches = data.filter((job) => jobKeyOf(job) === target.key);
  return matches.length === 1 ? matches[0] : null;
}

function liveIndex(target) {
  const job = liveJob(target);
  return job ? (host().getPipelineData() || []).indexOf(job) : -1;
}

/** Which job each Pipeline row in `updates` is for, read before any await. */
function targetsForUpdates(updates) {
  const data = host().getPipelineData() || [];
  const rows = [];
  for (const u of updates) {
    const m = PIPELINE_ROW_RANGE.exec((u && u.range) || "");
    if (m && rows.indexOf(Number(m[2])) === -1) rows.push(Number(m[2]));
  }
  return rows.map((row) => {
    const job = data.find((j) => j && j._rawIndex != null && j._rawIndex + 2 === row);
    return targetForJob(job) || { job: null, key: "", row };
  });
}

/* F1: a row is the role only when its Link AND its Title and Company match
   what the page loaded (Title + Company alone for a link-less row). A Link
   alone is not enough: two roles can share one posting URL, and a row that
   now holds another role at the same URL must not take this role's save. */
function rowMatchesTarget(cells, target) {
  if (!target.job) return false;
  const row = cells || [];
  const link = normalizeLeadUrlClient(row[IDENTITY_COL.link] || "");
  if (link !== (target.link || "")) return false;
  return (
    identityText(row[IDENTITY_COL.title]) === target.title &&
    identityText(row[IDENTITY_COL.company]) === target.company
  );
}

/** Rows (1-based) that claim the target's key: its Link, else Title + Company. */
function rowsSharingKey(rows, target) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i] || [];
    const link = normalizeLeadUrlClient(cells[IDENTITY_COL.link] || "");
    if (target.link ? link === target.link : !link && rowMatchesTarget(cells, target)) out.push(i + 1);
  }
  return out;
}

/** found {row, cells} | missing | ambiguous {rows}, one per target.
 *  One read of the whole Pipeline tab: it shows the row and also whether
 *  any other row claims the same key, so a duplicate is refused BEFORE the
 *  write even when the role still sits on its loaded row (F1). A dossier
 *  role is found by its row metadata, which moves with the row. */
async function resolveTargets(targets, sid) {
  /* No read goes out for a target whose session ended (Put back across a sign-out). */
  const live = () => {
    if (targets.some(endedSession)) throw Object.assign(new Error("Your Google session ended."), { ended: true });
  };
  live();
  if (targets.some((target) => target.roleId)) {
    const gridId = await workflowGridId(sid);
    live();
    const metadata = await workflowMetadata(sid, WORKFLOW_ROLE_METADATA);
    live();
    for (const target of targets) {
      if (!target.roleId) continue;
      const locations = metadata.filter((item) => item.metadataValue === target.roleId &&
        item.location?.dimensionRange?.sheetId === gridId);
      target.expectedRow = locations.length === 1 ? locations[0].location.dimensionRange.startIndex + 1 : null;
    }
  }
  const rows = (await sheetsValuesGet(PIPELINE_ALL, sid)).values || [];
  /* W1 B2: the marker says where the role should be, not that it is there.
     The row is the role only when it still shows the Link, Title and Company
     captured with the reference; a later write is proved against that. */
  const results = targets.map((t) => {
    if (!t.roleId) return null;
    const cells = t.expectedRow ? rows[t.expectedRow - 1] || [] : [];
    return cells.length && rowMatchesTarget(cells, t) ? { status: "found", row: t.expectedRow, cells } : { status: "missing" };
  });
  /* Targets that share a key are one save over that many rows (a Restore
     clears W on each copy of a role). The Sheet must show exactly that many
     rows for the key; any more is a duplicate nobody asked about. */
  const groups = new Map();
  targets.forEach((t, i) => {
    if (results[i]) return;
    if (!t.job) {
      results[i] = { status: "missing" };
      return;
    }
    const key = t.link ? "link::" + t.link : "synthetic::" + t.company + "::" + t.title;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  for (const members of groups.values()) {
    const claimed = rowsSharingKey(rows, targets[members[0]]);
    if (claimed.length !== members.length) {
      const status = claimed.length > members.length ? { status: "ambiguous", rows: claimed } : { status: "missing" };
      members.forEach((i) => { results[i] = status; });
      continue;
    }
    members.slice().sort((a, b) => targets[a].row - targets[b].row).forEach((i, k) => {
      const cells = rows[claimed[k] - 1] || [];
      results[i] = rowMatchesTarget(cells, targets[i])
        ? { status: "found", row: claimed[k], cells }
        : { status: "missing" };
    });
  }
  // The tab as the check read it: a one-cell save compares it with its
  // read-back to see where its value went (commitRows, step 4).
  results.rows = rows;
  return results;
}

/* A9: notes merge, never overwrite from a stale copy. `base` is the cell as
   loaded (or what this tab last meant to write, see recordNotesWritten),
   `mine` what this write wants, `theirs` the cell now. When nobody
   else touched it, `mine` is written as is; otherwise a loaded line they
   deleted (or edited) stays gone, and each line someone added since the
   load is kept: on top when they prepended (the dated, newest-first
   entries), else at the end. */
function mergeNotes(base, mine, theirs) {
  const b = base == null ? "" : String(base);
  const m = mine == null ? "" : String(mine);
  const t = theirs == null ? "" : String(theirs);
  if (t === b || t === m) return m;
  const baseLines = new Set(b.split("\n").map((line) => line.trim()));
  const theirLines = t.split("\n");
  const theirSet = new Set(theirLines.map((line) => line.trim()));
  const kept = m
    .split("\n")
    .filter((line) => !(line.trim() && baseLines.has(line.trim()) && !theirSet.has(line.trim())));
  const known = new Set([...baseLines, ...kept.map((line) => line.trim())]);
  const added = theirLines.filter((line) => line.trim() && !known.has(line.trim()));
  const ours = kept.join("\n");
  if (!added.length) return ours;
  if (!ours.trim()) return added.join("\n");
  return theirLines[0].trim() === added[0].trim()
    ? `${added.join("\n")}\n${ours}`
    : `${ours}\n${added.join("\n")}`;
}

function refreshFromSheet() {
  const read = sheetsRead();
  if (read && typeof read.loadAllData === "function") void read.loadAllData();
}

function sessionEnded() {
  host().clearSessionAuthState();
  host().renderPipeline();
  host().showToast("Your Google session ended — sign in again", "error", true, {
    label: "Sign in",
    onClick: () => host().showSheetAccessGate("signin"),
  });
}

// ============================================
// Verified save (W1-S0)
// ============================================
/* Google Sheets has no "write only if this row still holds this role", so a
   row can shift in the instant between the check above and the write. A
   save therefore writes its row range (null cells are skipped) with
   includeValuesInResponse, and the write's own response says which role the
   cells landed on. A save that landed on another role is never undone by
   itself: the page's copy of that role may be stale, and a guessed undo
   could overwrite newer work. The owner gets an incident naming the row,
   the cells and the last values the page saw, and "Put back" is his tap.

   Rows are addressed by number. Addressing them by their row metadata
   (values:batchUpdateByDataFilter) would close the instant itself; that
   needs a spike against a live Sheet first (W1-7), and only
   rowWriteRequest() and resolveTargets() would change. */

const SAVE_MESSAGES = {
  missing: "Couldn’t save — that role moved or was removed in your Sheet. Refresh, then try again.",
  ambiguous: "Couldn’t save — that role now appears more than once in your Sheet. Refresh, then try again.",
  changed: "It changed in your Sheet, so nothing was saved. Refresh, then try again.",
  sheetChanged: "The active Sheet changed, so nothing was saved.",
  unverified: "Your Sheet took the change, but JobBored could not confirm which row. Refresh to check.",
};
const COLUMN_NAMES = {
  B: "Title", C: "Company", D: "Location", G: "Salary", L: "Contact", M: "Status",
  N: "Applied Date", O: "Notes", P: "Follow-up Date", R: "Last contact", S: "Did they reply?",
  V: "Favorite", W: "Dismissed At", Y: "Edit Lock",
};
/* The page's own copy of each cell a save can touch (sheets-read-load.js
   parsePipelineCSV), so an incident can say what the page last saw. */
const JOB_FIELD_BY_COLUMN = {
  B: "title", C: "company", D: "location", G: "salary", L: "contact", M: "status",
  N: "appliedDate", O: "_rawNotes", P: "followUpDate", R: "lastHeardFrom", S: "responseFlag",
  V: "favorite", W: "dismissedAt", Y: "_editLock",
};
const WRITE_INCIDENT_KEY = "jobBored:writeIncident:v1";
const WRITE_INCIDENT_LIMIT = 20;

function columnIndexOf(letter) {
  return /^[A-Z]$/.test(letter) ? letter.charCodeAt(0) - 65 : -1;
}

function cellText(value) {
  return String(value == null ? "" : value).trim();
}

/** The identity cells (Title, Company, Link) the row should show after `set`. */
function identityAfter(cells, set) {
  const out = [];
  for (const i of [IDENTITY_COL.title, IDENTITY_COL.company, IDENTITY_COL.link]) {
    const letter = String.fromCharCode(65 + i);
    out[i] = set && Object.prototype.hasOwnProperty.call(set, letter) ? set[letter] : (cells || [])[i];
  }
  return out;
}

function sameIdentity(cells, expected) {
  const row = cells || [];
  return (
    normalizeLeadUrlClient(row[IDENTITY_COL.link] || "") === normalizeLeadUrlClient(expected[IDENTITY_COL.link] || "") &&
    identityText(row[IDENTITY_COL.title]) === identityText(expected[IDENTITY_COL.title]) &&
    identityText(row[IDENTITY_COL.company]) === identityText(expected[IDENTITY_COL.company])
  );
}

/** The cell exactly as the Sheet returned it: spaces and line breaks are part of a value Put back restores. */
function exactCell(value) {
  return value == null ? "" : String(value);
}

function expectMismatch(cells, expect, exact) {
  const read = exact ? exactCell : cellText;
  for (const column of Object.keys(expect || {})) {
    const i = columnIndexOf(column);
    if (i < 0 || read((cells || [])[i]) !== read(expect[column])) return column;
  }
  return "";
}

function rowRange(row) {
  return `Pipeline!A${row}:${PIPELINE_LAST_COLUMN}${row}`;
}

function rowWriteRequest(entry) {
  const values = new Array(PIPELINE_WIDTH).fill(null);
  for (const column of Object.keys(entry.set)) {
    const value = entry.set[column];
    values[columnIndexOf(column)] = value == null ? "" : value;
  }
  return { range: rowRange(entry.target.found.row), majorDimension: "ROWS", values: [values] };
}

/** The value the page holds for `column` of a loaded job, as Sheet text. */
function lastSeenValue(job, column) {
  const field = JOB_FIELD_BY_COLUMN[column];
  if (!job || !field) return null;
  if (column === "V") return job.favorite ? "★" : "";
  const value = job[field];
  return value == null ? "" : String(value);
}

/** The one loaded job whose identity matches `cells`, else null. */
function loadedJobFor(cells) {
  const matches = (host().getPipelineData() || []).filter((job) => job &&
    sameIdentity(cells, [, job.title, job.company, , job.link]));
  return matches.length === 1 ? matches[0] : null;
}

function incidentStorage() {
  return typeof localStorage !== "undefined" ? localStorage : window.localStorage;
}

/* The incidents belong to the Google account whose save it was (owner-records.js): kept across a
   reload, shown only while that account is signed in (WAVE8 section 2). */
function incidentOwner() {
  return (typeof window !== "undefined" && window.JobBoredOwner) || null;
}

function readWriteIncidents() {
  try {
    const records = incidentOwner();
    const kept = records ? records.read(WRITE_INCIDENT_KEY, incidentStorage()) : null;
    const list = kept && kept.incidents;
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function saveWriteIncidents(list) {
  try {
    const records = incidentOwner();
    if (records) records.write(WRITE_INCIDENT_KEY, { incidents: list.slice(-WRITE_INCIDENT_LIMIT) }, incidentStorage());
  } catch (_) {
    // The toast and the event still name the row; only the lasting copy is lost.
  }
}

function emitIncidents(incident) {
  try {
    document.dispatchEvent(new CustomEvent("jb:write:incident", { detail: { incident } }));
  } catch (_) {}
}

function describeLanded(landed) {
  const who = [landed.company, landed.title].filter(Boolean).join(", ");
  return who ? `row ${landed.row} (${who})` : `row ${landed.row}`;
}

function incidentMessage(incident) {
  /* A caller may show this message: an ended session's names no row. */
  if (incident.ended) return sessionGone().message;
  const meant = [incident.intended.company, incident.intended.title].filter(Boolean).join(", ") || "this role";
  const cells = incident.cells
    .map((c) => `${COLUMN_NAMES[c.column] || "column " + c.column} set to “${c.wrote}”`)
    .join(", ");
  const next = incident.canPutBack
    ? "Nothing was undone; Put back restores what that row held before the save."
    : "Nothing was undone. Open the Sheet to check that row.";
  return `Your Sheet changed while saving. The change meant for ${meant} landed on ` +
    `${describeLanded(incident.landed)}: ${cells}. ${next}`;
}

/** The one row of the tab as the check read it (before the write) that holds
 *  the role `landedCells` shows, else null: two copies, or none, and the
 *  earlier values are not known (W1 B3). */
function priorCellsFor(landedCells, rowsBefore) {
  if (!rowsBefore || !landedCells || !landedCells.length) return null;
  const key = rowIdentityKey(landedCells);
  const hits = [];
  for (let r = 1; r < rowsBefore.length; r++) {
    if (rowIdentityKey(rowsBefore[r]) === key) hits.push(rowsBefore[r] || []);
  }
  return hits.length === 1 ? hits[0] : null;
}

/** A save landed on another role's row: keep a lasting record, tell the
 *  owner, and leave any repair to his tap. `rowsBefore` is the tab as the
 *  save's own check read it, just before the write. */
function recordWriteIncident(entry, landedCells, sid, valueInputOption, landedRow, rowsBefore) {
  /* The save started in a session that has ended (signed out, maybe in as
     someone else): nothing on the page says so, in any later state. No
     toast, no announcement, no record and no event; only the console keeps
     the row number and the columns. */
  if (endedSession(entry.target)) {
    const ended = {
      id: "wi-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
      ended: true, sheetId: sid, landed: { row: landedRow || entry.target.found.row },
      columns: Object.keys(entry.set), canPutBack: false, status: "open",
    };
    console.error("[JobBored] A save from an ended session landed on another row", { row: ended.landed.row, columns: ended.columns });
    return ended;
  }
  const cells = landedCells || [];
  const other = cells.length ? loadedJobFor(cells) : null;
  const prior = priorCellsFor(cells, rowsBefore);
  const columns = Object.keys(entry.set);
  const incident = {
    id: "wi-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
    at: new Date().toISOString(),
    sheetId: sid,
    valueInputOption: valueInputOption || "USER_ENTERED",
    intended: {
      title: String((entry.target.job && entry.target.job.title) || ""),
      company: String((entry.target.job && entry.target.job.company) || ""),
    },
    landed: {
      row: landedRow || entry.target.found.row,
      title: String(cells[IDENTITY_COL.title] || ""),
      company: String(cells[IDENTITY_COL.company] || ""),
      link: String(cells[IDENTITY_COL.link] || ""),
    },
    cells: columns.map((column) => ({
      column,
      wrote: cellText(entry.set[column]),
      /* What the row showed right after the bad save, exactly: Put back restores a cell only while it
         still shows this, so even a whitespace-only edit since then counts as newer. */
      shown: exactCell(cells[columnIndexOf(column)]),
      lastSeen: lastSeenValue(other, column),
    })),
    status: "open",
  };
  /* W1 B3: "Put back" restores the row's exact values from the save's own
     check, read just before the write, and only when that row is uniquely
     bound to the role it landed on. The page's loaded copy can be older
     than the Sheet, so it is never what Put back writes; without the exact
     earlier values the owner is sent to the Sheet instead of a guess. */
  /* Untrimmed (Sol round 2): a note's leading spaces and line breaks are the owner's text. */
  incident.before = prior ? Object.fromEntries(columns.map((column) => [column, exactCell(prior[columnIndexOf(column)])])) : null;
  incident.beforeExact = !!incident.before;
  incident.canPutBack = !!incident.before;
  saveWriteIncidents(readWriteIncidents().concat(incident));
  console.error("[JobBored] Sheet save landed on another role", incident);
  host().showToast(
    incidentMessage(incident),
    "error",
    true,
    incident.canPutBack
      ? { label: "Put back", onClick: () => { void putBackWriteIncident(incident.id); } }
      : { label: "Refresh", onClick: refreshFromSheet },
  );
  emitIncidents(incident);
  return incident;
}

/* A 401 answers the session that sent the request. When that session has
   ended since, the 401 is not the live session's: no refresh, no retry. */
async function postValuesBatch(sid, body, isRetry) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate`;
  const resp = await fetchSheets(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${host().getAccessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (resp.status === 401 && !isRetry && session === sessionEpoch &&
      (await host().refreshAccessTokenSilently()) && session === sessionEpoch) {
    return postValuesBatch(sid, body, true);
  }
  return resp;
}

async function putValuesCell(sid, range, value, valueInputOption, isRetry) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encodeURIComponent(range)}` +
    `?valueInputOption=${valueInputOption}&includeValuesInResponse=true&responseValueRenderOption=FORMATTED_VALUE`;
  const resp = await fetchSheets(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${host().getAccessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ range, majorDimension: "ROWS", values: [[value]] }),
  });
  if (resp.status === 401 && !isRetry && session === sessionEpoch &&
      (await host().refreshAccessTokenSilently()) && session === sessionEpoch) {
    return putValuesCell(sid, range, value, valueInputOption, true);
  }
  return resp;
}

/**
 * Check, write and prove one or more Pipeline rows.
 *   entries: [{ target, set: { M: "Applied", … }, expect?: { P: "2026-12-01" } }]
 *   opts: { sid, valueInputOption, silent, rollback, found, mergeNotes, cellRequest }
 * Resolves { ok: true, results: [{ row, cells }], notes } or
 * { ok: false, code, message, incident? }. Codes: signed_out, read_failed,
 * missing, ambiguous, changed, sheet_changed, write_failed, unverified,
 * wrong_row.
 */
async function commitRows(entries, opts) {
  const o = opts || {};
  const silent = !!o.silent;
  const sid = o.sid || (entries[0] && entries[0].target && entries[0].target.sid) || sheetId();
  const valueInputOption = o.valueInputOption === "RAW" ? "RAW" : "USER_ENTERED";
  /* A save whose session ended while it waited on the Sheet shows nothing in the next one (ux-today-B1). */
  const fail = (code, message, toast) => {
    if (!silent && toast && !entries.some((e) => endedSession(e && e.target))) toast();
    return { ok: false, code, message };
  };
  if (!entries.length) return { ok: true, results: [], notes: [] };
  /* A save whose session ended (signed out, maybe in as someone else) sends
     no request of any kind (row check, write, 401 retry, rollback,
     read-back) and shows nothing; checked again after every await. */
  const ended = () => entries.some((e) => endedSession(e.target));
  if (ended()) return sessionGone();
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return { ok: false, code: "signed_out", message: "Sign in to update the Sheet." };
  }
  for (const entry of entries) {
    if (Object.keys(entry.set || {}).some((column) => columnIndexOf(column) < 0)) {
      return { ok: false, code: "write_failed", message: "That save names a column JobBored does not write." };
    }
  }

  // 1. Check: find each row again by identity, and refuse a missing or
  //    duplicated role (F1) before anything is written.
  let resolved = o.found;
  if (!resolved) {
    try {
      resolved = await resolveTargets(entries.map((e) => e.target), sid);
    } catch (err) {
      if (ended()) return sessionGone();
      if (err && err.status === 401) {
        sessionEnded();
        return { ok: false, code: "signed_out", message: "Your Google session ended." };
      }
      const message = err && err.status ? `Update failed: ${err.message}` : "Update failed — check your connection";
      return fail("read_failed", message, () => host().showToast(message, "error"));
    }
    if (ended()) return sessionGone();
  }
  const rowsBefore = resolved.rows || null;
  const refused = resolved.find((r) => r.status !== "found");
  if (refused) {
    console.warn("[JobBored] Sheet write refused: target row", refused.status);
    const message = SAVE_MESSAGES[refused.status] || SAVE_MESSAGES.missing;
    return fail(refused.status, message, () =>
      host().showToast(message, "error", true, { label: "Refresh", onClick: refreshFromSheet }));
  }
  // Each target keeps the row as the check read it (a rollback restores
  // that, not this tab's older copy).
  entries.forEach((e, i) => {
    e.target.found = resolved[i];
  });

  // 2. Compare: a caller that showed the owner a value can insist on it.
  for (const e of entries) {
    if (expectMismatch(e.target.found.cells, e.expect, !!o.exactExpect)) {
      return fail("changed", SAVE_MESSAGES.changed, () =>
        host().showToast(SAVE_MESSAGES.changed, "error", true, { label: "Refresh", onClick: refreshFromSheet }));
    }
  }
  if (!o.rollback && sheetId() !== sid) {
    // The person switched Sheets while the row was checked: the verified
    // row belongs to the old Sheet, so write nowhere. A rollback still
    // lands, on the spreadsheet its first half went to, while its session
    // is live; a rollback whose session ended does not go out (see above).
    console.warn("[JobBored] Sheet write dropped: the active Sheet changed");
    return { ok: false, code: "sheet_changed", message: SAVE_MESSAGES.sheetChanged };
  }

  // A9: notes merge, never overwrite from a stale copy.
  const notes = [];
  if (o.mergeNotes !== false) {
    for (const e of entries) {
      if (!Object.prototype.hasOwnProperty.call(e.set, NOTES_COLUMN)) continue;
      const intended = e.set[NOTES_COLUMN];
      e.set[NOTES_COLUMN] = mergeNotes(e.target.notesBase, intended, e.target.found.cells[IDENTITY_COL.notes]);
      notes.push({ target: e.target, value: e.set[NOTES_COLUMN], intended });
    }
  }

  // 3. Write, and read the row back in the same request.
  const single = o.cellRequest && entries.length === 1 && Object.keys(entries[0].set).length === 1;
  let landed = entries.map(() => null);
  let resp;
  try {
    if (single) {
      /* A one-cell save from the page's intents keeps its cell-addressed
         request (one request per cell, which Today's journey checks read).
         Its reply holds only that cell, so the row is read back below. */
      const column = Object.keys(entries[0].set)[0];
      resp = await putValuesCell(sid, `Pipeline!${column}${entries[0].target.found.row}`,
        entries[0].set[column] == null ? "" : entries[0].set[column], valueInputOption, false);
    } else {
      resp = await postValuesBatch(sid, {
        valueInputOption,
        includeValuesInResponse: true,
        responseValueRenderOption: "FORMATTED_VALUE",
        data: entries.map(rowWriteRequest),
      }, false);
    }
  } catch (err) {
    if (ended()) return sessionGone();
    const message = "Update failed — check your connection";
    return fail("write_failed", message, () => host().showToast(message, "error"));
  }
  // A 401 or a refusal for an ended session: no refresh, no sign-out, no toast.
  if (!resp.ok && ended()) return sessionGone();
  if (resp.status === 401) {
    sessionEnded();
    return { ok: false, code: "signed_out", message: "Your Google session ended." };
  }
  if (!resp.ok) {
    const errData = await resp.json().catch(() => ({}));
    if (ended()) return sessionGone();
    const message = "Update failed: " + (errData.error?.message || `HTTP ${resp.status}`);
    console.error("[JobBored] Sheet update failed:", message);
    return fail("write_failed", message, () => host().showToast(message, "error"));
  }
  const reply = await resp.json().catch(() => ({}));
  if (!single) {
    landed = entries.map((_, i) => {
      const data = reply && reply.responses && reply.responses[i] && reply.responses[i].updatedData;
      return data ? (data.values && data.values[0]) || [] : null;
    });
  }
  if (ended()) {
    /* The write went out while its session was live; the answer came after
       it ended. No read-back goes out and nothing is shown: a landing on
       another row that the reply already shows is logged to the console
       only (recordWriteIncident). */
    entries.forEach((e, i) => {
      if (landed[i] && !sameIdentity(landed[i], identityAfter(e.target.found.cells, e.set))) {
        recordWriteIncident(e, landed[i], sid, valueInputOption, undefined, rowsBefore);
      }
    });
    return sessionGone();
  }

  // 4. Verify. A reply that did not echo the row (a one-cell request, or a
  //    proxy that dropped it) is checked by reading the row right after.
  let rowsAfter = null;
  if (landed.some((cells) => cells === null)) {
    try {
      rowsAfter = (await sheetsValuesGet(PIPELINE_ALL, sid)).values || [];
      landed = landed.map((cells, i) => cells || rowsAfter[entries[i].target.found.row - 1] || []);
    } catch (_) {
      if (ended()) return sessionGone();
      return fail("unverified", SAVE_MESSAGES.unverified, () =>
        host().showToast(SAVE_MESSAGES.unverified, "warning", true, { label: "Refresh", onClick: refreshFromSheet }));
    }
    if (ended()) return sessionGone();
  }
  const wrong = [];
  entries.forEach((e, i) => {
    if (!sameIdentity(landed[i], identityAfter(e.target.found.cells, e.set))) wrong.push(i);
  });
  if (single && !wrong.length && rowsBefore && rowsAfter) {
    /* The read-back shows this role on its row, but a one-cell reply cannot
       say whose row it was when the write landed: rows that moved and moved
       back would hide a wrong-row write. So: if this role's cell does not
       show the value while another role's cell newly does, that is where it
       landed. */
    const elsewhere = landedElsewhere(entries[0], rowsBefore, rowsAfter);
    if (elsewhere.length === 1) {
      const incident = recordWriteIncident(entries[0], elsewhere[0].cells, sid, valueInputOption, elsewhere[0].row, rowsBefore);
      return { ok: false, code: "wrong_row", message: incidentMessage(incident), incident, incidents: [incident] };
    }
    if (elsewhere.length > 1) {
      return fail("unverified", SAVE_MESSAGES.unverified, () =>
        host().showToast(SAVE_MESSAGES.unverified, "warning", true, { label: "Refresh", onClick: refreshFromSheet }));
    }
  }
  if (wrong.length) {
    // 5. Never retried and never undone by itself (W1-6): say exactly what
    //    landed where, and offer "Put back" as the owner's tap.
    const incidents = wrong.map((i) => recordWriteIncident(entries[i], landed[i], sid, valueInputOption, undefined, rowsBefore));
    return {
      ok: false,
      code: "wrong_row",
      message: incidentMessage(incidents[0]),
      incident: incidents[0],
      incidents,
    };
  }
  return {
    ok: true,
    results: entries.map((e, i) => ({ row: e.target.found.row, cells: landed[i] })),
    notes,
  };
}

function rowIdentityKey(cells) {
  const row = cells || [];
  return [
    normalizeLeadUrlClient(row[IDENTITY_COL.link] || ""),
    identityText(row[IDENTITY_COL.title]),
    identityText(row[IDENTITY_COL.company]),
  ].join("::");
}

/** For a one-cell save whose own role does not show the value: the other
 *  rows (by identity) whose cell newly shows it, as [{ row, cells }]. */
function landedElsewhere(entry, rowsBefore, rowsAfter) {
  const column = Object.keys(entry.set)[0];
  const i = columnIndexOf(column);
  const wrote = cellText(entry.set[column]);
  const ownRow = entry.target.found.row;
  if (cellText((rowsAfter[ownRow - 1] || [])[i]) === wrote) return [];
  const before = new Map();
  for (let r = 1; r < rowsBefore.length; r++) before.set(rowIdentityKey(rowsBefore[r]), rowsBefore[r] || []);
  const hits = [];
  for (let r = 1; r < rowsAfter.length; r++) {
    if (r === ownRow - 1) continue;
    const cells = rowsAfter[r] || [];
    if (cellText(cells[i]) !== wrote) continue;
    const prior = before.get(rowIdentityKey(cells));
    if (prior && cellText(prior[i]) !== wrote) hits.push({ row: r + 1, cells });
  }
  return hits;
}

/** Group single-cell `updates` by the target whose row each names. */
function entriesForUpdates(updates, targets) {
  const byRow = new Map(targets.map((t) => [t.row, { target: t, set: {}, placed: [] }]));
  for (const u of updates) {
    const m = PIPELINE_ROW_RANGE.exec((u && u.range) || "");
    const hit = m && byRow.get(Number(m[2]));
    if (!hit) return null;
    hit.set[m[1]] = u.value;
    hit.placed.push({ update: u, column: m[1] });
  }
  return [...byRow.values()].filter((e) => e.placed.length);
}

/**
 * The guard paths of updateSheetCell / updateMultipleCells: re-point each
 * update at the row its job holds NOW, merge notes, write, and prove the row.
 * Rewrites update.range / update.value in place, so the caller's local copy
 * matches what the Sheet received. Resolves true, or false after telling
 * the person why nothing was saved.
 */
async function guardedWrite(updates, targets, opts) {
  const entries = entriesForUpdates(updates, targets);
  if (!entries) {
    console.warn("[JobBored] Sheet write refused: a guarded update names no checked row");
    return false;
  }
  const result = await commitRows(entries, opts);
  if (!result.ok) return false;
  for (const entry of entries) {
    for (const p of entry.placed) {
      p.update.range = `Pipeline!${p.column}${entry.target.found.row}`;
      p.update.value = entry.set[p.column];
    }
  }
  recordNotesWritten(result.notes);
  return true;
}

/** Copy saved cells onto the page's copy of the job (the Sheet is the truth). */
function applySavedCells(target, set, cells) {
  const job = liveJob(target);
  if (!job) return;
  for (const column of Object.keys(set)) {
    const field = JOB_FIELD_BY_COLUMN[column];
    if (!field) continue;
    const i = columnIndexOf(column);
    const raw = cells && cells[i] != null ? String(cells[i]) : cellText(set[column]);
    if (column === "V") job.favorite = raw === "★";
    else if (column === "O") {
      job.notes = raw || null;
      job._rawNotes = raw || null;
    } else if (column === "Y") job._editLock = raw.trim();
    else job[field] = raw.trim() ? raw.trim() : null;
  }
}

/**
 * Public verified save for one role.
 *   ref: a job reference from jobRefAt(index) (captured when the card was drawn)
 *   options: { set: { R: "2026-12-11", … }, expect?, valueInputOption?, silent? }
 * Resolves { ok, code?, message?, row?, cells?, incident? }.
 */
async function commitRow(ref, options) {
  const o = options || {};
  if (!ref || !ref.job || ref.row == null) {
    return { ok: false, code: "missing", message: SAVE_MESSAGES.missing };
  }
  const set = Object.assign({}, o.set || {});
  if (!Object.keys(set).length) return { ok: true, row: ref.row, cells: null };
  const result = await commitRows([{ target: ref, set, expect: o.expect || null }], {
    sid: ref.sid,
    valueInputOption: o.valueInputOption,
    silent: !!o.silent,
    mergeNotes: o.mergeNotes,
    cellRequest: true,
  });
  if (!result.ok) return result;
  applySavedCells(ref, set, result.results[0].cells);
  recordNotesWritten(result.notes);
  return { ok: true, row: result.results[0].row, cells: result.results[0].cells, set };
}

/** Read one role's row and compare it with `expect`; writes nothing. */
async function checkRow(ref, expect) {
  if (!ref || !ref.job || ref.row == null) return { ok: false, code: "missing", message: SAVE_MESSAGES.missing };
  if (!hasWriteAccess()) return { ok: false, code: "signed_out", message: "Sign in to check the Sheet." };
  let found;
  try {
    [found] = await resolveTargets([ref], ref.sid);
  } catch (err) {
    if (endedSession(ref)) return sessionGone();
    return { ok: false, code: "read_failed", message: err && err.status ? err.message : "Check your connection." };
  }
  if (endedSession(ref)) return sessionGone();
  if (found.status !== "found") {
    return { ok: false, code: found.status, message: SAVE_MESSAGES[found.status] || SAVE_MESSAGES.missing };
  }
  if (expectMismatch(found.cells, expect)) {
    return { ok: false, code: "changed", message: SAVE_MESSAGES.changed, row: found.row, cells: found.cells };
  }
  return { ok: true, row: found.row, cells: found.cells };
}

/* An incident names titles, companies and values: only a signed-in page for
   the same Sheet reads it (W1 B5). The record itself stays for the owner. */
/** Put back needs the exact earlier values. An incident kept before they were held exactly (its copy was
 *  trimmed), or one whose Put back the Sheet did not reproduce, offers the Sheet link instead. */
function exactPutBack(incident) {
  return !!(incident && incident.canPutBack && incident.before && incident.beforeExact === true &&
    (incident.cells || []).every((c) => typeof c.shown === "string"));
}

function listWriteIncidents() {
  if (!hasWriteAccess()) return [];
  const sid = sheetId();
  return readWriteIncidents()
    .filter((incident) => incident.status === "open" && incident.sheetId === sid)
    .map((incident) => Object.assign({}, incident, { canPutBack: exactPutBack(incident) }));
}

/** Leave the incident open but stop offering Put back: the owner fixes the row in the Sheet. */
function withdrawPutBack(id) {
  const list = readWriteIncidents();
  const incident = list.find((item) => item.id === id);
  if (!incident) return;
  incident.canPutBack = false;
  saveWriteIncidents(list);
  emitIncidents(incident);
}

function settleWriteIncident(id, status) {
  const list = readWriteIncidents();
  const incident = list.find((item) => item.id === id);
  if (!incident) return null;
  incident.status = status;
  incident.settledAt = new Date().toISOString();
  saveWriteIncidents(list);
  emitIncidents(incident);
  return incident;
}

function dismissWriteIncident(id) {
  return !!settleWriteIncident(id, "dismissed");
}

/** Sign-out (auth-session.js endSessionLocally): an incident names roles and
 *  the values written to them, so a signed-out browser keeps none (W1 B5). */
function clearWriteIncidents() {
  try {
    incidentStorage().removeItem(WRITE_INCIDENT_KEY);
  } catch (_) {}
}

/** The owner's "Put back": write the values the row held before the save
 *  onto the role the save landed on. A cell is restored only while it still
 *  holds what the save wrote; a cell changed since then keeps the newer value,
 *  and the answer names both (W1 B3). */
/* One Put back per incident at a time: a second tap while the first is writing would write twice. */
const putBacksInFlight = new Set();

async function putBackWriteIncident(id) {
  if (putBacksInFlight.has(id)) {
    return { ok: false, code: "busy", message: "Already putting that row back." };
  }
  putBacksInFlight.add(id);
  try {
    return await putBackOnce(id);
  } finally {
    putBacksInFlight.delete(id);
  }
}

async function putBackOnce(id) {
  const incident = readWriteIncidents().find((item) => item.id === id);
  if (!incident || incident.status !== "open") {
    return { ok: false, code: "gone", message: "That problem was already handled." };
  }
  if (!exactPutBack(incident)) {
    return { ok: false, code: "unknown_values", message: "JobBored does not know the earlier values exactly. Open the Sheet to fix the row." };
  }
  if (incident.sheetId !== sheetId()) {
    return { ok: false, code: "sheet_changed", message: "Open the Sheet this happened in, then try again." };
  }
  const job = loadedJobFor([, incident.landed.title, incident.landed.company, , incident.landed.link]);
  const ref = job && targetForJob(job);
  if (!ref) {
    const message = `That role is no longer in the list. Check ${describeLanded(incident.landed)} in your Sheet.`;
    host().showToast(message, "error", true, { label: "Refresh", onClick: refreshFromSheet });
    return { ok: false, code: "missing", message };
  }
  const now = await checkRow(ref, {});
  /* Put back started in a session that has ended since: it writes nothing
     and shows nothing, whatever the check found. */
  if (endedSession(ref)) return sessionGone();
  if (!now.ok) return now;
  /* Rows can move between the incident and the tap; name the row the role is on now, not the one it was on then. */
  const rowNow = (row) => describeLanded({ ...incident.landed, row: row || now.row || incident.landed.row });
  const set = {};
  const expect = {};
  const kept = [];
  for (const c of incident.cells) {
    const current = exactCell(now.cells[columnIndexOf(c.column)]);
    if (current === c.shown) {
      set[c.column] = incident.before[c.column];
      expect[c.column] = c.shown;
    } else {
      kept.push(`${COLUMN_NAMES[c.column] || "column " + c.column} “${cellText(current)}” (the save had written “${c.wrote}”)`);
    }
  }
  const keptText = kept.length ? ` Kept the newer ${kept.join(", ")}.` : "";
  if (!Object.keys(set).length) {
    const message = `Nothing was put back: ${rowNow()} changed again since the save.${keptText}`;
    host().showToast(message, "error", true, { label: "Refresh", onClick: refreshFromSheet });
    return { ok: false, code: "changed", message };
  }
  const result = await commitRows([{ target: ref, set, expect }], {
    sid: ref.sid,
    valueInputOption: incident.valueInputOption,
    mergeNotes: false,
    exactExpect: true,
  });
  if (endedSession(ref)) return sessionGone();
  if (!result.ok) return result;
  applySavedCells(ref, set, result.results[0].cells);
  /* Success means the Sheet now shows exactly the earlier values. Google re-reads typed text, so a value
     can come back different (spaces dropped, a date reformatted): then say so and send the owner to the
     Sheet rather than report a put back that did not happen. */
  const landedCells = result.results[0].cells || [];
  const differs = Object.keys(set).filter((column) => exactCell(landedCells[columnIndexOf(column)]) !== set[column]);
  if (differs.length) {
    withdrawPutBack(id);
    const which = differs.map((column) =>
      `${COLUMN_NAMES[column] || "column " + column} shows “${cellText(landedCells[columnIndexOf(column)])}”, not “${cellText(set[column])}”`).join(", ");
    const message = `Put back did not restore ${rowNow(result.results[0].row)} exactly: ${which}. Open the Sheet to fix that row.`;
    host().renderPipeline();
    host().showToast(message, "error", true, { label: "Refresh", onClick: refreshFromSheet });
    return { ok: false, code: "put_back_unverified", message };
  }
  settleWriteIncident(id, "put-back");
  host().renderPipeline();
  const message = `Put back ${rowNow(result.results[0].row)}.${keptText}`;
  host().showToast(message);
  return { ok: true, message, kept: kept.length };
}

/* After a guarded write lands, _rawNotes is the cell as the Sheet now holds
   it (expired-review.js reads it), and the next merge's base is what this
   tab meant to write. A line that came in by merge stays someone else's, so
   a planner Undo built from an older snapshot keeps it; the trade-off is that
   this tab can't delete that line until the next load replaces the job. */
function recordNotesWritten(notes) {
  for (const n of notes || []) {
    const job = liveJob(n.target);
    if (!job) continue;
    job._rawNotes = n.value;
    job._notesBase = n.intended == null ? "" : String(n.intended);
  }
}

async function updateSheetCell(range, value, isRetry, opts) {
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return false;
  }
  // Pinned before any await; the retry and the guarded write reuse it.
  const sid = (opts && opts.sid) || sheetId();

  if (opts && opts.guard && !isRetry) {
    const update = { range, value };
    return guardedWrite([update], targetsForUpdates([update]), { sid });
  }

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  /* An answer for a session that has ended since starts no refresh, sends no
     retry, ends no session and shows nothing. */
  const session = sessionEpoch;

  try {
    const resp = await fetchSheets(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${host().getAccessToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        range: range,
        majorDimension: "ROWS",
        values: [[value]],
      }),
    });

    if (session !== sessionEpoch) return false;
    if (resp.status === 401) {
      if (!isRetry) {
        const refreshed = await host().refreshAccessTokenSilently();
        if (session !== sessionEpoch) return false;
        if (refreshed) return updateSheetCell(range, value, true, { sid });
      }
      host().clearSessionAuthState();
      host().renderPipeline();
      host().showToast("Your Google session ended — sign in again", "error", true, {
        label: "Sign in",
        onClick: () => host().showSheetAccessGate("signin"),
      });
      return false;
    }

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      if (session !== sessionEpoch) return false;
      const errMsg = errData.error?.message || `HTTP ${resp.status}`;
      console.error("[JobBored] Sheet update failed:", errMsg);
      host().showToast("Update failed: " + errMsg, "error");
      return false;
    }

    return true;
  } catch (err) {
    console.error("[JobBored] Sheet update error:", err);
    if (session !== sessionEpoch) return false;
    host().showToast("Update failed — check your connection", "error");
    return false;
  }
}
async function updateMultipleCells(updates, isRetry, opts) {
  // opts.silent: the caller shows its own single message (UX01 SS-06), so
  // do not also toast here. Session-expired still toasts — it needs Sign in.
  const silent = !!(opts && opts.silent);
  // updates: Array of { range, value }
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return false;
  }

  // opts.sid pins the spreadsheet (a dismiss's halves and rollback share
  // one); otherwise it is pinned here, before any await, for the guard
  // reads, the write and its 401 retry.
  const sid = (opts && opts.sid) || sheetId();

  // opts.guard (A4): which job each row is for is read HERE, before any
  // await — a caller may edit the job optimistically right after this call.
  if (opts && opts.guard && !isRetry) {
    const targets = opts.targets || targetsForUpdates(updates);
    return guardedWrite(updates, targets, { sid, silent, rollback: !!opts.rollback });
  }

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate`;
  // As updateSheetCell: an answer for an ended session does nothing.
  const session = sessionEpoch;

  try {
    const resp = await fetchSheets(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${host().getAccessToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        valueInputOption: "USER_ENTERED",
        data: updates.map((u) => ({
          range: u.range,
          majorDimension: "ROWS",
          values: [[u.value]],
        })),
      }),
    });

    if (session !== sessionEpoch) return false;
    if (resp.status === 401) {
      if (!isRetry) {
        const refreshed = await host().refreshAccessTokenSilently();
        if (session !== sessionEpoch) return false;
        if (refreshed) return updateMultipleCells(updates, true, Object.assign({}, opts, { sid }));
      }
      host().clearSessionAuthState();
      host().renderPipeline();
      host().showToast("Your Google session ended — sign in again", "error", true, {
        label: "Sign in",
        onClick: () => host().showSheetAccessGate("signin"),
      });
      return false;
    }

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      if (session !== sessionEpoch) return false;
      const errMsg = errData.error?.message || `HTTP ${resp.status}`;
      if (!silent) host().showToast("Update failed: " + errMsg, "error");
      return false;
    }

    return true;
  } catch (err) {
    if (session !== sessionEpoch) return false;
    if (!silent) host().showToast("Update failed — check your connection", "error");
    return false;
  }
}

// ============================================
// Favorite / Dismiss + Blacklist (Layer 5)
// ============================================

// Mirror the backend's normalizeLeadUrl. Keep the two in lockstep —
// the Blacklist dedup breaks if frontend writes a differently-normalized
// URL than the backend reads.
const BLACKLIST_STRIP_PARAMS =
  /^(utm_.+|ref|source|src|gh_src|lever-source|fbclid|gclid|trk)$/i;

function normalizeLeadUrlClient(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return trimmed;
  }
  u.hash = "";
  u.username = "";
  u.password = "";
  if (
    (u.protocol === "http:" && u.port === "80") ||
    (u.protocol === "https:" && u.port === "443")
  ) {
    u.port = "";
  }
  const keep = [];
  for (const [k, v] of u.searchParams) {
    if (!BLACKLIST_STRIP_PARAMS.test(k)) keep.push([k, v]);
  }
  // Rebuild query in original order minus stripped keys
  const params = new URLSearchParams();
  for (const [k, v] of keep) params.append(k, v);
  u.search = params.toString() ? `?${params.toString()}` : "";
  // Strip trailing slashes from pathname, but keep root "/"
  if (u.pathname && u.pathname !== "/") {
    u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  }
  return u.toString();
}

/* R13: a block is keyed by its URL and, where the URL names one, the job
   board's own posting id, so a Link the worker later re-canonicalizes
   (boards.greenhouse.io → job-boards.greenhouse.io, a new tracking param)
   still finds its block. Same shape as the worker's provider keys
   (listing-fingerprint.ts): provider:<board>:<tenant>:<id>, for the boards
   whose URLs carry a stable posting id. */
const PROVIDER_KEY_RULES = [
  { provider: "greenhouse", host: /(^|\.)greenhouse\.io$/i, query: "gh_jid", path: /\/jobs\/([^/?#]+)/i },
  { provider: "lever", host: /(^|\.)lever\.co$/i, path: /^\/[^/]+\/([^/?#]+)/i },
  { provider: "ashby", host: /(^|\.)ashbyhq\.com$/i, path: /^\/[^/]+\/([^/?#]+)/i },
  { provider: "smartrecruiters", host: /(^|\.)smartrecruiters\.com$/i, path: /^\/[^/]+\/([^/?#]+)/i },
  { provider: "workable", host: /(^|\.)workable\.com$/i, path: /\/j\/([^/?#]+)/i },
];

function providerIdPart(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function providerKeyForUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    return "";
  }
  const rule = PROVIDER_KEY_RULES.find((r) => r.host.test(u.hostname));
  if (!rule) return "";
  const match = rule.path.exec(u.pathname);
  const id = providerIdPart((rule.query && u.searchParams.get(rule.query)) || (match && match[1]));
  const tenant = providerIdPart(u.pathname.split("/").filter(Boolean)[0]);
  if (!id || !tenant || id === tenant) return "";
  return `provider:${rule.provider}:${tenant}:${id}`;
}

async function sheetsBatchUpdate(body, sid = sheetId(), isRetry = false) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}:batchUpdate`;
  const resp = await fetchSheets(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${host().getAccessToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  // A 401 for a session that ended since: no refresh, no retry (postValuesBatch).
  if (resp.status === 401 && !isRetry && session === sessionEpoch) {
    const ok = await host().refreshAccessTokenSilently();
    if (ok && session === sessionEpoch) return sheetsBatchUpdate(body, sid, true);
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    const msg = err.error?.message || `HTTP ${resp.status}`;
    const error = new Error(msg);
    error.status = resp.status;
    throw error;
  }
  return resp.json();
}

async function sheetsValuesAppend(range, values, sid = sheetId(), isRetry = false) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encodeURIComponent(
    range,
  )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const resp = await fetchSheets(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${host().getAccessToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values }),
  });
  // A 401 for a session that ended since: no refresh, no retry (postValuesBatch).
  if (resp.status === 401 && !isRetry && session === sessionEpoch) {
    const ok = await host().refreshAccessTokenSilently();
    if (ok && session === sessionEpoch) return sheetsValuesAppend(range, values, sid, true);
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    const msg = err.error?.message || `HTTP ${resp.status}`;
    const e = new Error(msg);
    e.status = resp.status;
    throw e;
  }
  return resp.json();
}

async function sheetsValuesGet(range, sid = sheetId(), isRetry = false) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encodeURIComponent(
    range,
  )}`;
  const resp = await fetchSheets(url, {
    headers: { Authorization: `Bearer ${host().getAccessToken()}` },
  });
  // A 401 for a session that ended since: no refresh, no retry (postValuesBatch).
  if (resp.status === 401 && !isRetry && session === sessionEpoch) {
    const ok = await host().refreshAccessTokenSilently();
    if (ok && session === sessionEpoch) return sheetsValuesGet(range, sid, true);
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    const e = new Error(err.error?.message || `HTTP ${resp.status}`);
    e.status = resp.status;
    throw e;
  }
  return resp.json();
}

async function sheetsValuesUpdate(range, values, sid = sheetId(), isRetry = false) {
  const session = sessionEpoch;
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encodeURIComponent(
    range,
  )}?valueInputOption=RAW`;
  const resp = await fetchSheets(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${host().getAccessToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values }),
  });
  // A 401 for a session that ended since: no refresh, no retry (postValuesBatch).
  if (resp.status === 401 && !isRetry && session === sessionEpoch) {
    const ok = await host().refreshAccessTokenSilently();
    if (ok && session === sessionEpoch) return sheetsValuesUpdate(range, values, sid, true);
  }
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${resp.status}`);
  }
  return resp.json();
}

const WORKFLOW_ROLE_METADATA = "jobBored.workflow.role.v1";
const WORKFLOW_RECEIPT_METADATA = "jobBored.workflow.write.v1";
const workflowGrids = new Map();

function activeWorkflow() {
  return window.JBRoleWorkflow?.enabled() ? window.JBRoleWorkflow : null;
}

async function workflowSheetRequest(sid, suffix, body, retry = false) {
  if (!hasWriteAccess()) throw new Error("Sign in to verify the role in your Sheet.");
  const session = sessionEpoch;
  const headers = { Authorization: `Bearer ${host().getAccessToken()}` };
  const options = body
    ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { headers };
  const response = await fetchSheets(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}${suffix}`, options);
  // A 401 for a session that ended since: no refresh, no retry (postValuesBatch).
  if (response.status === 401 && !retry && session === sessionEpoch &&
      await host().refreshAccessTokenSilently() && session === sessionEpoch) {
    return workflowSheetRequest(sid, suffix, body, true);
  }
  if (!response.ok) throw new Error("Could not verify the Sheet (HTTP " + response.status + ").");
  return response.json();
}

async function workflowTabs(sid) {
  if (!workflowGrids.has(sid)) {
    const data = await workflowSheetRequest(sid, "?fields=sheets(properties(sheetId,title))");
    workflowGrids.set(sid, new Map((data.sheets || []).flatMap(({ properties }) =>
      properties?.title ? [[properties.title, properties.sheetId]] : [])));
  }
  return workflowGrids.get(sid);
}

async function workflowGridId(sid) {
  const gridId = (await workflowTabs(sid)).get("Pipeline");
  if (!Number.isInteger(gridId)) throw new Error("The Pipeline tab was not found.");
  return gridId;
}

async function workflowMetadata(sid, metadataKey, metadataValue) {
  const data = await workflowSheetRequest(sid, "/developerMetadata:search", {
    dataFilters: [{ developerMetadataLookup: { metadataKey, metadataValue } }],
  });
  return (data.matchedDeveloperMetadata || []).map((item) => item.developerMetadata).filter(Boolean);
}

async function hydrateWorkflowRoleIds(jobs, sid) {
  if (!activeWorkflow() || !sid || !jobs.length) return;
  jobs.forEach((job) => { job._workflowSheetId = sid; });
  if (!hasWriteAccess()) return;
  const [gridId, metadata] = await Promise.all([workflowGridId(sid), workflowMetadata(sid, WORKFLOW_ROLE_METADATA)]);
  const ids = new Map();
  for (const item of metadata) {
    const dimension = item.location?.dimensionRange;
    if (dimension?.sheetId !== gridId || !/^manual:[a-zA-Z0-9-]+$/.test(item.metadataValue)) continue;
    // A row with conflicting metadata is intentionally left unresolved.
    const key = dimension.startIndex;
    ids.set(key, ids.has(key) ? "" : item.metadataValue);
  }
  for (const job of jobs) {
    const id = ids.get(job._rawIndex + 1);
    if (id) job._workflowRoleId = id;
  }
}

/* F14: a receipt sits on the row the write changed (row metadata moves with
   the row), so recovering a lost response proves which role was changed,
   not only that some batch committed. The action is delivered only when
   that row still holds the role and shows the change; otherwise it stays
   unresolved until the owner reconciles it. A receipt written before
   receipts were bound to rows is spreadsheet-wide and is accepted as
   before, so an older pending action is not stranded. */
function receiptRowMatches(cells, action) {
  const role = (action && action.role) || {};
  const expected = [, role.title, role.company, , role.url || ""];
  if (!sameIdentity(cells, expected)) return false;
  if (action.type === "dismiss") return !!cellText(cells[W_INDEX]);
  const wf = activeWorkflow();
  if (action.type === "transition" && wf && action.to) {
    const want = wf.stageOf(action.to);
    // Applying is a workflow stage; the Sheet keeps such a row Researching.
    return effectiveStage(wf, plannerRowFromSheet({ row: 0, cells })) === (want === "Applying" ? "Researching" : want);
  }
  return true;
}

async function hasWorkflowReceipt(sid, actionId, action) {
  if (sid !== sheetId()) return false;
  const receipts = (await workflowMetadata(sid, WORKFLOW_RECEIPT_METADATA, actionId))
    .filter((item) => item.metadataValue === actionId);
  if (receipts.some((item) => item.location?.spreadsheet === true)) return true;
  const onRows = receipts.filter((item) => item.location?.dimensionRange);
  if (onRows.length !== 1 || !action) return false;
  const dimension = onRows[0].location.dimensionRange;
  if (dimension.sheetId !== await workflowGridId(sid)) return false;
  const row = dimension.startIndex + 1;
  const values = (await sheetsValuesGet(rowRange(row), sid)).values || [];
  return receiptRowMatches(values[0] || [], action);
}

function rowLocation(gridId, row) {
  return { dimensionRange: { sheetId: gridId, dimension: "ROWS", startIndex: row - 1, endIndex: row } };
}

function deleteMetadataRequest(metadataKey, metadataValue) {
  return { deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataKey, metadataValue } } } };
}

/** The Pipeline row a :batchUpdate reply carries (includeSpreadsheetInResponse
 *  with responseRanges), as formatted cells; null when it carries none. */
function rowFromSpreadsheetReply(reply, gridId) {
  const sheets = (reply && reply.updatedSpreadsheet && reply.updatedSpreadsheet.sheets) || [];
  const sheet = sheets.find((item) => item.properties && item.properties.sheetId === gridId);
  const data = sheet && sheet.data && sheet.data[0];
  if (!data || !Array.isArray(data.rowData)) return null;
  const values = (data.rowData[0] && data.rowData[0].values) || [];
  return values.map((cell) => (cell && cell.formattedValue != null ? String(cell.formattedValue) : ""));
}

/** A spreadsheets.batchUpdate that changes one Pipeline row and returns it. */
async function batchUpdateRow(requests, sid, row) {
  return sheetsBatchUpdate({
    requests,
    includeSpreadsheetInResponse: true,
    responseRanges: [rowRange(row)],
    responseIncludeGridData: true,
  }, sid);
}

/** A row batch answered after its session ended: no read-back, no cleanup,
 *  nothing shown. A wrong-row landing the reply already shows goes to the
 *  console only (recordWriteIncident). */
function endedBatchReply(reply, gridId, ctx, set) {
  const cells = rowFromSpreadsheetReply(reply, gridId);
  if (cells && !sameIdentity(cells, identityAfter(ctx.found.cells, {}))) {
    ctx.target.found = ctx.found;
    recordWriteIncident({ target: ctx.target, set }, cells, ctx.target.sid, "USER_ENTERED", undefined, ctx.rowsBefore);
  }
}

/** Which role a row batch landed on: from its reply, else a read right after.
 *  Callers check first that the batch's session is still live. */
async function landedRowAfterBatch(reply, gridId, row, sid) {
  const cells = rowFromSpreadsheetReply(reply, gridId);
  if (cells) return cells;
  try {
    const rows = (await sheetsValuesGet(PIPELINE_ALL, sid)).values || [];
    return rows[row - 1] || [];
  } catch (_) {
    return null;
  }
}

/** A stage move or dismissal landed on another role: tell the outbox it
 *  never happened, remove the markers the request created, report it. */
async function settleWrongRowBatch(wf, entry, ctx, ref, set, landed) {
  wf.settleSheetAction(entry, "rejected");
  const cleanup = [deleteMetadataRequest(WORKFLOW_RECEIPT_METADATA, entry.action.actionId)];
  if (ctx.needsRoleId) cleanup.push(deleteMetadataRequest(WORKFLOW_ROLE_METADATA, ctx.roleId));
  // The markers are removed only while the session the save was for is live.
  if (!endedSession(ref)) {
    try {
      await sheetsBatchUpdate({ requests: cleanup }, ref.sid);
    } catch (err) {
      console.error("[JobBored] could not remove the markers of a misplaced save", err);
    }
  }
  ctx.target.found = ctx.found;
  return recordWriteIncident({ target: ctx.target, set }, landed, ref.sid, "USER_ENTERED", undefined, ctx.rowsBefore);
}

async function removeWorkflowReceipt(sid, actionId) {
  if (sid !== sheetId() || !hasWriteAccess()) return;
  // Remove only after the API has durably accepted the action.
  await sheetsBatchUpdate({ requests: [{ deleteDeveloperMetadata: { dataFilter: {
    developerMetadataLookup: { metadataKey: WORKFLOW_RECEIPT_METADATA, metadataValue: actionId },
  } } }] }, sid);
}

function createMetadata(metadataKey, metadataValue, location) {
  return { createDeveloperMetadata: { developerMetadata: {
    metadataKey, metadataValue, location, visibility: "DOCUMENT",
  } } };
}

function createRoleMetadata(roleId, gridId, row) {
  return createMetadata(WORKFLOW_ROLE_METADATA, roleId, {
    dimensionRange: { sheetId: gridId, dimension: "ROWS", startIndex: row - 1, endIndex: row },
  });
}

// Before assigning a persistent ID to an older linkless row, prove the
// legacy locator identifies exactly one row. All subsequent reads use the ID.
async function workflowTarget(ref, wf) {
  const job = liveJob(ref);
  if (!job) return null;
  const target = targetForJob(job);
  if (!target) return null;
  const sid = target.sid;
  const resolved = await resolveTargets([target], sid);
  assertSession(target.session); // no metadata read for a session that ended meanwhile
  const found = resolved[0];
  if (found.status !== "found") return null;
  let roleId = wf.roleIdFor(job);
  let needsRoleId = false;
  if (!roleId) {
    // resolveTargets already proved no other row claims this key.
    const [gridId, metadata] = await Promise.all([workflowGridId(sid), workflowMetadata(sid, WORKFLOW_ROLE_METADATA)]);
    const ids = metadata.filter((item) => {
      const dimension = item.location?.dimensionRange;
      return dimension?.sheetId === gridId && dimension.startIndex === found.row - 1;
    });
    if (ids.length > 1) return null;
    roleId = ids.length === 1 ? ids[0].metadataValue : "manual:" + wf.id();
    if (!/^manual:[a-zA-Z0-9-]+$/.test(roleId)) return null;
    needsRoleId = !ids.length;
  }
  return { job, target, found, roleId, needsRoleId, rowsBefore: resolved.rows };
}

function saveRoleId(ctx, ref) {
  if (!ctx.roleId.startsWith("manual:")) return;
  const live = liveJob(ref);
  if (live) live._workflowRoleId = ctx.roleId;
  ctx.job._workflowRoleId = ctx.roleId;
  ref.roleId = ctx.roleId;
  ref.key = ctx.roleId;
}

async function ensureWorkflowRoleId(job) {
  const wf = activeWorkflow();
  const ref = wf && targetForJob(job);
  if (!ref || !hasWriteAccess()) return "";
  return wf.withLock(ref.sid + ":" + ref.key, async () => {
    const ctx = await workflowTarget(ref, wf);
    if (!ctx || sheetId() !== ref.sid) return "";
    if (ctx.needsRoleId) {
      const gridId = await workflowGridId(ref.sid);
      if (sheetId() !== ref.sid) return "";
      /* W1 B2: rows can move between the check and the marker. The reply
         shows the row the marker landed on; a marker on another role's row
         is removed, never adopted. */
      const reply = await batchUpdateRow([createRoleMetadata(ctx.roleId, gridId, ctx.found.row)], ref.sid, ctx.found.row);
      const landed = await landedRowAfterBatch(reply, gridId, ctx.found.row, ref.sid);
      if (!landed || !sameIdentity(landed, ctx.found.cells)) {
        try {
          await sheetsBatchUpdate({ requests: [deleteMetadataRequest(WORKFLOW_ROLE_METADATA, ctx.roleId)] }, ref.sid);
        } catch (err) {
          console.error("[JobBored] could not remove a role marker that landed on another row", err);
        }
        return "";
      }
    }
    saveRoleId(ctx, ref);
    return ctx.roleId;
  });
}

function plannerRowFromSheet(found) {
  const cells = found.cells;
  return {
    sheetRow: found.row,
    status: cells[12] || "",
    appliedDate: cells[13] || "",
    notes: cells[14] || "",
    followUpDate: cells[15] || "",
    lastContact: cells[17] || "",
    dismissedAt: cells[22] || "",
  };
}

function effectiveStage(wf, row) {
  return row.dismissedAt ? "Dismissed" : wf.stageOf(row.status);
}

function workflowPatchRequest(patch, gridId, row) {
  const columnIndex = patch.column.charCodeAt(0) - 65;
  const date = /^[NP]$/.test(patch.column) && /^\d{4}-\d{2}-\d{2}$/.test(patch.value)
    ? Date.parse(patch.value + "T00:00:00Z")
    : NaN;
  const dated = Number.isFinite(date);
  const value = patch.value === "" ? {} : {
    userEnteredValue: dated ? { numberValue: date / 86400000 + 25569 } : { stringValue: patch.value },
  };
  if (dated) value.userEnteredFormat = { numberFormat: { type: "DATE", pattern: "yyyy-mm-dd" } };
  return { updateCells: {
    start: { sheetId: gridId, rowIndex: row - 1, columnIndex },
    rows: [{ values: [value] }],
    fields: dated ? "userEnteredValue,userEnteredFormat.numberFormat" : "userEnteredValue",
  } };
}

function patchesAsSet(patches) {
  const set = {};
  for (const patch of patches) set[patch.column] = patch.value;
  return set;
}

function workflowFailure(code, message) {
  return { ok: false, code, message, patches: [] };
}

/** A workflow write whose session ended: signed_out, `ended`, shown nowhere. */
function workflowEnded() {
  return Object.assign(workflowFailure("signed_out", sessionGone().message), { ended: true });
}

async function verifyWorkflowResearching(ref) {
  const wf = activeWorkflow();
  const target = wf && liveJob(ref) && targetForJob(liveJob(ref));
  if (!target || !hasWriteAccess()) return false;
  const [found] = await resolveTargets([target], ref.sid);
  return found.status === "found" && ref.sid === sheetId() &&
    effectiveStage(wf, plannerRowFromSheet(found)) === "Researching";
}

async function applyWorkflowTransition(payload, ref, rollback) {
  const wf = activeWorkflow();
  const planner = window.JobBoredPipelineTransitions;
  if (!wf || !planner || !ref) return workflowFailure("stale_role", "The role is no longer available.");
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return workflowFailure("write_failed", "Sign in to update the Sheet.");
  }
  const key = wf.roleIdFor(ref.job) || ref.key;
  return wf.withLock(ref.sid + ":" + key, async () => {
    if (endedSession(ref)) return workflowEnded();
    if (ref.sid !== sheetId()) return workflowFailure("stale_role", "The active Sheet changed.");
    if (wf.statusFor(ref.job).uncertain) {
      return workflowFailure("write_uncertain", "JobBored is still checking the previous Sheet write for this role.");
    }
    let ctx;
    try {
      ctx = await workflowTarget(ref, wf);
    } catch (err) {
      if (endedSession(ref)) return workflowEnded();
      throw err;
    }
    if (endedSession(ref)) return workflowEnded();
    if (!ctx || ref.sid !== sheetId()) return workflowFailure("stale_role", "The role moved or appears more than once in the Sheet.");
    const row = plannerRowFromSheet(ctx.found);
    const from = effectiveStage(wf, row);
    const expected = payload.fromStage == null ? "" : wf.stageOf(payload.fromStage);
    const desired = payload.toStage == null ? "" : wf.stageOf(payload.toStage);
    if (!desired && !payload.action && !rollback) return workflowFailure("unknown_stage", "Choose a valid pipeline stage.");
    const expectedSheetStage = expected === "Applying" ? "Researching" : expected;
    if (!from || (expectedSheetStage && expectedSheetStage !== from && from !== desired)) {
      return workflowFailure("stale_stage", "The stage changed in the Sheet. Refresh the role and try again.");
    }
    const normalized = { ...payload, toStage: desired || payload.toStage, row };
    const planned = rollback
      ? { ok: true, action: "undo", rollback, patches: rollback.patches.map((patch) => ({
        ...patch, range: `Pipeline!${patch.column}${row.sheetRow}`,
      })) }
      : planner.planTransition(normalized);
    if (!planned.ok) return planned;
    const to = desired || from;
    const changed = from !== to;
    // Discovered → Applying: the saved move carries both halves.
    const startsApplying = payload.applying === true && !rollback && from === "New" && to === "Researching";
    planned.fromStage = from;
    planned.toStage = to;
    planned.roleId = ctx.roleId;
    if (!planned.patches.length) {
      // Repair a stale UI row after a genuine no-op without claiming a write.
      planned.currentStatus = row.status;
      return planned;
    }
    if (changed && (payload.receiptId || from === "Researching" || to === "Researching" ||
        wf.getRole(ctx.job) || wf.statusFor(ctx.job).queued)) {
      const gridId = await workflowGridId(ref.sid);
      if (endedSession(ref)) return workflowEnded();
      if (ref.sid !== sheetId()) return workflowFailure("stale_role", "The active Sheet changed.");
      const role = wf.snapshot({ ...ctx.job, title: ctx.found.cells[1], company: ctx.found.cells[2],
        location: ctx.found.cells[3], link: ctx.found.cells[4], source: ctx.found.cells[5], salary: ctx.found.cells[6] }, to);
      const entry = wf.prepareSheetAction(ref.sid, ctx.roleId, "transition", role, {
        from, to, input: { undo: Boolean(rollback), receiptId: payload.receiptId, ...(startsApplying ? { applying: true } : {}) },
      });
      if (!entry) return workflowFailure("outbox_unavailable", "Local storage could not save the workflow action.");
      if (startsApplying) planned.applying = true;
      const requests = planned.patches.map((patch) => workflowPatchRequest(patch, gridId, row.sheetRow));
      if (ctx.needsRoleId) requests.push(createRoleMetadata(ctx.roleId, gridId, row.sheetRow));
      requests.push(createMetadata(WORKFLOW_RECEIPT_METADATA, entry.action.actionId, rowLocation(gridId, row.sheetRow)));
      let reply;
      try {
        reply = await batchUpdateRow(requests, ref.sid, row.sheetRow);
      } catch (error) {
        // Signed out meanwhile: sign-out dropped the queued action; nothing to settle or show.
        if (endedSession(ref)) return workflowEnded();
        if (error.status >= 400 && error.status < 500 && error.status !== 408) {
          wf.settleSheetAction(entry, "rejected");
          return workflowFailure("write_failed", error.message);
        }
        // A lost response cannot prove a Sheet write. Replay verifies the
        // operation-specific marker before delivering it to the API.
        wf.settleSheetAction(entry, "uncertain");
        return workflowFailure("write_uncertain", "The Sheet response was interrupted. JobBored is checking the exact write before starting work.");
      }
      if (endedSession(ref)) {
        endedBatchReply(reply, gridId, ctx, patchesAsSet(planned.patches));
        return workflowEnded();
      }
      const landed = await landedRowAfterBatch(reply, gridId, row.sheetRow, ref.sid);
      if (endedSession(ref)) return workflowEnded();
      if (!landed) {
        // Committed, but which role it changed is not known yet: replay
        // checks the row-bound receipt before the workflow hears of it.
        wf.settleSheetAction(entry, "uncertain");
        return workflowFailure("write_uncertain", "JobBored is checking which row your Sheet changed before starting work.");
      }
      if (!sameIdentity(landed, identityAfter(ctx.found.cells, {}))) {
        const incident = await settleWrongRowBatch(wf, entry, ctx, ref, patchesAsSet(planned.patches), landed);
        if (endedSession(ref)) return workflowEnded();
        return workflowFailure("wrong_row", incidentMessage(incident));
      }
      saveRoleId(ctx, ref);
      wf.settleSheetAction(entry, "committed");
    } else {
      // Already checked by workflowTarget: write and prove that row.
      const result = ref.sid === sheetId() ? await commitRows([{ target: ctx.target, set: patchesAsSet(planned.patches) }], {
        sid: ref.sid, silent: true, found: [ctx.found], mergeNotes: false,
      }) : { ok: false };
      if (result.ended || endedSession(ref)) return workflowEnded();
      if (!result.ok) {
        return workflowFailure(result.code === "wrong_row" ? "wrong_row" : "write_failed",
          result.code === "wrong_row" ? result.message : "The Sheet did not accept the change.");
      }
    }
    const note = planned.patches.find((patch) => patch.column === NOTES_COLUMN);
    if (note) recordNotesWritten([{ target: ref, value: note.value, intended: note.value }]);
    return planned;
  });
}

async function ensureBlacklistTab(sid, session = sessionEpoch) {
  // Create the Blacklist tab + header row. Called only on the
  // "Unable to parse range" failure path, so we know the tab is missing.
  assertSession(session);
  await sheetsBatchUpdate({
    requests: [{ addSheet: { properties: { title: "Blacklist" } } }],
  }, sid);
  assertSession(session);
  await sheetsValuesUpdate("Blacklist!A1:F1", [
    ["URL", "Dismissed At", "Title", "Company", "Reason", "Provider ID"],
  ], sid);
}

async function appendBlacklistRow({ url, dismissedAt, title, company }, pinnedSid) {
  if (!hasWriteAccess()) throw new Error("Not signed in");
  const sid = pinnedSid || sheetId();
  const session = sessionEpoch; // each later request goes out only while this session is live
  const normalized = normalizeLeadUrlClient(url || "");
  const row = [
    normalized,
    dismissedAt || "",
    title || "",
    company || "",
    "",
    providerKeyForUrl(normalized),
  ];
  try {
    await sheetsValuesAppend("Blacklist!A:F", [row], sid);
    return;
  } catch (err) {
    const msg = String(err?.message || "");
    if (/Unable to parse range/i.test(msg)) {
      await ensureBlacklistTab(sid, session);
      assertSession(session);
      await sheetsValuesAppend("Blacklist!A:F", [row], sid);
      return;
    }
    throw err;
  }
}

/** The provider key a Blacklist row is for: column F, else its URL's. */
function blacklistRowProviderKey(cells) {
  return String((cells && cells[5]) || "").trim() || providerKeyForUrl((cells && cells[0]) || "");
}

/** Remove EVERY Blacklist row matching one of `urls` (normalized) or
 *  `providerKeys`: a dismiss → restore → dismiss cycle leaves duplicates, a
 *  re-canonicalized Link leaves its old URL behind, and one survivor keeps
 *  the role blocked. Resolves whether anything was removed. */
async function deleteBlacklistRows(urls, providerKeys, pinnedSid) {
  if (!hasWriteAccess()) throw new Error("Not signed in");
  const sid = pinnedSid || sheetId();
  const session = sessionEpoch; // each later request goes out only while this session is live
  const wantUrls = (urls || []).map((u) => normalizeLeadUrlClient(u || "")).filter(Boolean);
  const wantKeys = (providerKeys || []).filter(Boolean);
  if (!wantUrls.length && !wantKeys.length) return false;
  let data;
  try {
    data = await sheetsValuesGet("Blacklist!A:F", sid);
  } catch (err) {
    const msg = String(err?.message || "");
    if (/Unable to parse range/i.test(msg)) return false;
    throw err;
  }
  const values = data.values || [];
  const rows = []; // 0-based sheet rows; row 0 is the header
  for (let i = 1; i < values.length; i++) {
    const cells = values[i] || [];
    const url = normalizeLeadUrlClient(cells[0] || "");
    const key = blacklistRowProviderKey(cells);
    if ((url && wantUrls.includes(url)) || (key && wantKeys.includes(key))) rows.push(i);
  }
  if (!rows.length) return false;
  assertSession(session);
  // Look up the sheetId for "Blacklist"
  const metaResp = await fetchSheets(
    `https://sheets.googleapis.com/v4/spreadsheets/${sid}?fields=sheets.properties`,
    { headers: { Authorization: `Bearer ${host().getAccessToken()}` } },
  );
  if (!metaResp.ok) throw new Error(`Blacklist lookup failed (HTTP ${metaResp.status})`);
  const meta = await metaResp.json();
  const sheet = (meta.sheets || []).find(
    (s) => s.properties && s.properties.title === "Blacklist",
  );
  if (!sheet) return false;
  // Read again right before deleting: a row added or removed since the
  // first read shifts the indexes onto someone else's block, so refuse.
  assertSession(session);
  const again = (await sheetsValuesGet("Blacklist!A:F", sid)).values || [];
  const same = (i) =>
    normalizeLeadUrlClient((again[i] || [])[0] || "") === normalizeLeadUrlClient((values[i] || [])[0] || "") &&
    blacklistRowProviderKey(again[i]) === blacklistRowProviderKey(values[i]);
  if (again.length !== values.length || !rows.every(same)) {
    const e = new Error("The Blacklist changed while removing a block; nothing was removed");
    e.status = 409;
    throw e;
  }
  assertSession(session);
  // Bottom-up, so each delete leaves the earlier row indexes in place.
  await sheetsBatchUpdate({
    requests: rows.reverse().map((rowIndex) => ({
      deleteDimension: {
        range: {
          sheetId: sheet.properties.sheetId,
          dimension: "ROWS",
          startIndex: rowIndex,
          endIndex: rowIndex + 1,
        },
      },
    })),
  }, sid);
  return true;
}

async function deleteBlacklistRowByUrl(url) {
  const normalized = normalizeLeadUrlClient(url || "");
  if (!normalized) return false;
  return deleteBlacklistRows([normalized], [providerKeyForUrl(normalized)]);
}

/** R13: the Blacklist tab as one entry per role (by provider key, else
 *  URL), newest first. A Sheet without the tab has nothing blocked. */
async function listBlockedRoles() {
  let data;
  try {
    data = await sheetsValuesGet("Blacklist!A2:F");
  } catch (err) {
    if (/Unable to parse range/i.test(String(err?.message || ""))) return [];
    throw err;
  }
  const byKey = new Map();
  for (const cells of data.values || []) {
    const url = normalizeLeadUrlClient((cells && cells[0]) || "");
    const providerKey = blacklistRowProviderKey(cells);
    const key = providerKey || url;
    if (!key) continue;
    const dismissedAt = String(cells[1] || "");
    const entry = byKey.get(key);
    if (!entry) {
      byKey.set(key, {
        key,
        url,
        providerKey,
        title: String(cells[2] || ""),
        company: String(cells[3] || ""),
        dismissedAt,
        count: 1,
      });
    } else {
      entry.count += 1;
      if (dismissedAt > entry.dismissedAt) {
        entry.dismissedAt = dismissedAt;
        if (url) entry.url = url;
      }
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.dismissedAt < b.dismissedAt ? 1 : a.dismissedAt > b.dismissedAt ? -1 : 0,
  );
}

/** Write every pending favorite whose Sheet cell disagrees with the
 *  user's pick. Called on "online" and from the Retry action. Quiet on
 *  success per row; one summary toast at the end. */
async function flushPendingFavorites() {
  const read = sheetsRead();
  if (!read || !hasWriteAccess()) return 0;
  // session-B4: only this account's stars, kept for this Sheet.
  const sid = sheetId();
  const session = sessionEpoch;
  const map = read.loadPendingFavorites(sid);
  const keys = Object.keys(map);
  if (!keys.length) return 0;
  const data = host().getPipelineData() || [];
  const updates = [];
  const flushed = [];
  data.forEach((job, idx) => {
    const key = read.favoriteCacheKeyForJob(job);
    if (!key || !(key in map)) return;
    const row = getSheetRow(idx);
    if (!row) return;
    updates.push({ range: `Pipeline!V${row}`, value: map[key] ? "★" : "" });
    flushed.push(key);
  });
  if (!updates.length) return 0;
  const ok = await updateMultipleCells(updates, false, { silent: true, guard: true });
  if (!ok || session !== sessionEpoch) return 0;
  for (const key of flushed) read.clearPendingFavorite(key, sid);
  host().showToast(
    flushed.length === 1 ? "Star saved to your Sheet" : `${flushed.length} stars saved to your Sheet`,
    "success",
  );
  return flushed.length;
}

async function toggleFavorite(stableKey) {
  const job = host().getPipelineData()[stableKey];
  if (!job) return false;
  const next = !job.favorite;
  const read = sheetsRead();
  const cacheKey = read.favoriteCacheKeyForJob(job);
  const sid = sheetId();

  // Mutate the in-memory model + record the user's intent locally
  // BEFORE any network/auth check, so the chip stays correct across a
  // refresh even if the Sheet write never lands.
  job.favorite = next;
  if (cacheKey) read.setPendingFavorite(cacheKey, next, sid);
  host().renderPipeline();

  if (!hasWriteAccess()) {
    // Surface the sign-in gate for context, but keep the local intent.
    // On sign-in, applyFavoriteCache will reconcile against the Sheet.
    host().showSheetAccessGate("signin");
    return true;
  }
  const sheetRow = getSheetRow(stableKey);
  if (!sheetRow) {
    // No row mapping (e.g., locally added job not yet in Sheets). Local
    // intent persists in the cache; nothing to write.
    return true;
  }
  const session = sessionEpoch;
  const ok = await updateMultipleCells(
    [{ range: `Pipeline!V${sheetRow}`, value: next ? "★" : "" }],
    false,
    { silent: true, guard: true },
  );
  // Signed out since: the ended session's role is not named in a toast.
  if (session !== sessionEpoch) return true;
  if (ok) {
    // Sheet now matches local intent — drop the cache entry.
    if (cacheKey) read.clearPendingFavorite(cacheKey, sid);
    host().showToast(next ? "Favorited" : "Unfavorited", "success");
    return true;
  }
  // Sheet write failed but local intent stays in the cache so a refresh
  // still shows the user's pick. Surface a soft error. Return true so the
  // optimistic UI does NOT roll back — the favorite is durably captured
  // locally and the next successful CSV refresh will reconcile.
  // UX01 SS-06: ONE warning, with a Retry, instead of two red toasts. The
  // pending-favorites cache is flushed automatically when the browser
  // comes back online (sheets-read-load.js "online" hook).
  const offline =
    typeof navigator !== "undefined" && navigator && navigator.onLine === false;
  host().showToast(
    offline
      ? `Starred "${job.title || "this role"}" here — it will reach your Sheet when you’re back online`
      : `Couldn’t save the star on "${job.title || "this role"}" to your Sheet yet`,
    "warning",
    true,
    { label: "Retry", onClick: () => void flushPendingFavorites() },
  );
  return true;
}

/* A8 / R12: a dismiss is two writes — Pipeline!W and the Blacklist row that
   keeps discovery from re-adding the role. They land together or not at
   all: W goes first, and if the Blacklist half then fails, W is put back.
   Restore runs the same halves in reverse. Both resolve true or false. */
async function putBack(range, value, target) {
  // The row is checked again (A4): a row inserted since the first half
  // landed must not take the rollback meant for this role.
  const m = PIPELINE_ROW_RANGE.exec(range);
  const targets = m ? [Object.assign({}, target, { row: Number(m[2]) })] : undefined;
  const opts = { silent: true, guard: true, targets, sid: target && target.sid, rollback: true };
  if (await updateMultipleCells([{ range, value }], false, opts)) {
    return;
  }
  // Its session ended: the rollback did not go out, and the next session hears nothing of it.
  if (endedSession(target)) {
    console.warn("[JobBored] rollback not sent: the session it was for has ended", range);
    return;
  }
  console.error("[JobBored] rollback failed; the Sheet may hold half a change at", range);
  host().showToast(
    "Couldn’t undo the half that saved — refresh to check your Sheet",
    "error",
    true,
    { label: "Refresh", onClick: refreshFromSheet },
  );
}

/* A reload or navigation cancels this page's writes, and a cancelled
   Blacklist write fails like any other: the dismiss and restore below then
   write W back to the Sheet. page-leaving.js answers whether the page is
   staying; a leaving page sends no rollback on its way out (the row is left
   as a closed tab mid-write would leave it). */
function pageStillHere() {
  const leaving = window.JobBoredPageLeaving;
  return leaving && typeof leaving.stillHere === "function"
    ? leaving.stillHere()
    : Promise.resolve(true);
}

async function persistDismiss(target, at, prevW) {
  const w = { range: `Pipeline!W${target.row}`, value: at };
  // The guard checks this same target and keeps the row it read, so a
  // rollback restores the W the Sheet held, not this tab's older copy.
  const opts = { guard: true, sid: target.sid, targets: [target] };
  if (!(await updateMultipleCells([w], false, opts))) return false;
  if (endedSession(target)) return false; // the Blacklist half goes out only while the session is live
  const sheetW = target.found && target.found.cells ? target.found.cells[W_INDEX] : prevW;
  if (!target.link) return true; // nothing to key a block on
  try {
    await appendBlacklistRow({
      url: target.job.link || "",
      dismissedAt: at,
      title: target.job.title || "",
      company: target.job.company || "",
    }, target.sid);
    return true;
  } catch (err) {
    console.error("[JobBored] dismiss: Blacklist write failed; putting W back", err);
    if (endedSession(target)) return false;
    if (!(await pageStillHere())) return false;
    await putBack(w.range, String(sheetW || ""), target);
    return false;
  }
}

async function persistWorkflowDismiss(wf, ref, at) {
  return wf.withLock(ref.sid + ":" + (wf.roleIdFor(ref.job) || ref.key), async () => {
    /* No request and no toast once the session this dismiss started in has
       ended: checked before the role is read and after every await. */
    if (endedSession(ref)) return false;
    let ctx;
    try {
      ctx = await workflowTarget(ref, wf);
    } catch (err) {
      if (endedSession(ref)) return false;
      throw err;
    }
    if (endedSession(ref)) return false;
    if (!ctx || ref.sid !== sheetId()) return false;
    const row = plannerRowFromSheet(ctx.found);
    if (row.dismissedAt) return true;
    const from = effectiveStage(wf, row);
    const gridId = await workflowGridId(ref.sid);
    if (endedSession(ref)) return false;
    const requests = [workflowPatchRequest({ column: "W", value: at }, gridId, row.sheetRow)];
    if (ctx.target.link) {
      let blacklistId = (await workflowTabs(ref.sid)).get("Blacklist");
      if (endedSession(ref)) return false;
      if (!Number.isInteger(blacklistId)) {
        if (ref.sid !== sheetId()) return false;
        await ensureBlacklistTab(ref.sid, ref.session);
        workflowGrids.delete(ref.sid);
        if (endedSession(ref)) return false;
        blacklistId = (await workflowTabs(ref.sid)).get("Blacklist");
        if (endedSession(ref)) return false;
      }
      if (!Number.isInteger(blacklistId)) return false;
      const values = [ctx.target.link, at, ctx.found.cells[1], ctx.found.cells[2], "", providerKeyForUrl(ctx.target.link)];
      requests.push({ appendCells: { sheetId: blacklistId, rows: [{ values: values.map((value) => ({
        userEnteredValue: { stringValue: String(value || "") },
      })) }], fields: "userEnteredValue" } });
    }
    if (ref.sid !== sheetId() || endedSession(ref)) return false;
    const entry = wf.prepareSheetAction(ref.sid, ctx.roleId, "dismiss", wf.snapshot(ctx.job, "Dismissed"), {
      from, to: "Dismissed",
    });
    if (!entry) return false;
    if (ctx.needsRoleId) requests.push(createRoleMetadata(ctx.roleId, gridId, row.sheetRow));
    requests.push(createMetadata(WORKFLOW_RECEIPT_METADATA, entry.action.actionId, rowLocation(gridId, row.sheetRow)));
    try {
      const reply = await batchUpdateRow(requests, ref.sid, row.sheetRow);
      if (endedSession(ref)) {
        endedBatchReply(reply, gridId, ctx, { W: at });
        return false;
      }
      const landed = await landedRowAfterBatch(reply, gridId, row.sheetRow, ref.sid);
      if (endedSession(ref)) return false;
      if (!landed) {
        wf.settleSheetAction(entry, "uncertain");
        host().showToast("Checking whether your Sheet saved the dismissal.", "warning");
        return false;
      }
      if (!sameIdentity(landed, identityAfter(ctx.found.cells, {}))) {
        await settleWrongRowBatch(wf, entry, ctx, ref, { W: at }, landed);
        return false;
      }
      saveRoleId(ctx, ref);
      wf.settleSheetAction(entry, "committed");
      return true;
    } catch (error) {
      if (endedSession(ref)) return false; // sign-out dropped the action; nothing to settle or show
      const rejected = error.status >= 400 && error.status < 500 && error.status !== 408;
      wf.settleSheetAction(entry, rejected ? "rejected" : "uncertain");
      if (!rejected) host().showToast("Checking whether your Sheet saved the dismissal.", "warning");
      return false;
    }
  });
}

/** Clear W on every row in `targets` (one role, one spreadsheet), then lift
 *  its blocks; a failed lift puts back each row's W as the guard read it. */
async function persistRestore(targets, also) {
  const list = [].concat(targets);
  const sid = list[0].sid;
  const ws = list.map((t) => ({ range: `Pipeline!W${t.row}`, value: "" }));
  if (!(await updateMultipleCells(ws, false, { guard: true, sid, targets: list }))) return false;
  if (list.some(endedSession)) return false; // the Blacklist half goes out only while the session is live
  const prevWs = list.map((t) =>
    String((t.found && t.found.cells ? t.found.cells[W_INDEX] : t.job.dismissedAt) || ""),
  );
  const links = list.map((t) => normalizeLeadUrlClient(t.job.link || "")).filter(Boolean);
  try {
    await deleteBlacklistRows(
      links.concat((also && also.urls) || []),
      links.map(providerKeyForUrl).concat((also && also.providerKeys) || []),
      sid,
    );
    return true;
  } catch (err) {
    console.error("[JobBored] restore: Blacklist delete failed; putting W back", err);
    if (list.some(endedSession)) return false;
    if (!(await pageStillHere())) return false;
    for (let i = 0; i < list.length; i++) await putBack(ws[i].range, prevWs[i], list[i]);
    return false;
  }
}

/** Set dismissedAt on the job as it is now (a reload may have replaced it). */
function setDismissedAt(target, value) {
  const job = liveJob(target) || target.job;
  if ((job.dismissedAt || null) === (value || null)) return;
  job.dismissedAt = value;
  host().renderPipeline();
}

async function dismissJob(stableKey) {
  const job = host().getPipelineData()[stableKey];
  if (!job) return false;
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return false;
  }
  const target = writeTarget(stableKey);
  if (!target) return false;
  const prev = job.dismissedAt || null;
  const now = new Date().toISOString();
  job.dismissedAt = now;
  host().renderPipeline();

  // Written now, not after a 10 s window: Undo reverses what already landed.
  // Undo runs once: a second click would delete the Blacklist row index it
  // read before the first delete, i.e. another role's block.
  const wf = activeWorkflow();
  const persisted = (wf
    ? persistWorkflowDismiss(wf, target, now)
    : persistDismiss(target, now, prev)).catch(() => false);
  let undoing = null;
  const closeToast = host().showToast(
    `Dismissed "${job.title || "role"}"`,
    "info",
    true,
    {
      label: "Undo",
      onClick: () => {
        if (!undoing) undoing = persisted.then((ok) => (ok ? undoDismiss(target, now) : false));
        return undoing;
      },
    },
  );
  const saved = await persisted;
  /* Signed out meanwhile: no toast, and the page's copy is left alone (by now it
     may be the next session's copy of this role). */
  if (endedSession(target)) return false;
  if (saved) {
    setDismissedAt(target, now);
    return true;
  }
  if (typeof closeToast === "function") closeToast();
  setDismissedAt(target, prev);
  host().showToast("Couldn't save dismiss — reverted", "error");
  return false;
}

async function undoDismiss(target, dismissedAt) {
  setDismissedAt(target, null);
  const restored = await persistRestore([target]);
  if (endedSession(target)) return false; // signed out meanwhile: no toast, no change to any copy
  if (restored) {
    recordWorkflowRestore(target);
    host().showToast("Restored", "success");
    return true;
  }
  setDismissedAt(target, dismissedAt);
  host().showToast("Couldn't undo — the role is still dismissed", "error");
  return false;
}

async function restoreJob(stableKey) {
  const job = host().getPipelineData()[stableKey];
  if (!job) return false;
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return false;
  }
  const target = writeTarget(stableKey);
  if (!target) return false;
  const prev = job.dismissedAt;
  job.dismissedAt = null;
  host().renderPipeline();
  const restored = await persistRestore([target]);
  if (endedSession(target)) return false; // signed out meanwhile: no toast, no change to any copy
  if (restored) {
    setDismissedAt(target, null);
    recordWorkflowRestore(target);
    host().showToast("Restored", "success");
    return true;
  }
  setDismissedAt(target, prev);
  host().showToast("Couldn't restore — reverted", "error");
  return false;
}

function recordWorkflowRestore(target) {
  const wf = activeWorkflow();
  const cells = target.found?.cells;
  if (!wf || !cells?.[W_INDEX] || target.sid !== sheetId() || endedSession(target)) return;
  const job = liveJob(target) || target.job;
  const stage = wf.stageOf(cells[12]);
  const roleId = wf.roleIdFor(job);
  if (stage && roleId) {
    wf.captureCommittedAction(target.sid, roleId, "transition", wf.snapshot(job, stage), {
      from: "Dismissed", to: stage, input: { undo: true },
    });
  }
}

/** R13: lift a block from the Dismissed & blocked manager. When the role
 *  is still a dismissed Pipeline row, it is un-dismissed too, with the same
 *  two halves and rollback as restoreJob. Resolves true or false. */
async function restoreBlockedRole(entry) {
  if (!entry || !hasWriteAccess()) return false;
  const urls = entry.url ? [entry.url] : [];
  const providerKeys = entry.providerKey ? [entry.providerKey] : [];
  const sid = sheetId();
  const data = host().getPipelineData() || [];
  // Every Pipeline row for the role, dismissed here or not (this tab's copy
  // may predate the dismiss, and an active duplicate can sit above it).
  const targets = [];
  data.forEach((job, idx) => {
    if (!job) return;
    const link = normalizeLeadUrlClient(job.link || "");
    const key = providerKeyForUrl(link);
    if ((!!link && urls.includes(link)) || (!!key && providerKeys.includes(key))) {
      const target = writeTarget(idx);
      if (target) targets.push(target);
    }
  });
  if (!targets.length) {
    try {
      await deleteBlacklistRows(urls, providerKeys, sid);
      return true;
    } catch (err) {
      console.error("[JobBored] lifting a block failed", err);
      return false;
    }
  }
  const roles = new Set(targets.map((t) => `${identityText(t.job.company)}::${identityText(t.job.title)}`));
  if (roles.size > 1) {
    console.warn("[JobBored] restore refused: the block matches rows for different roles");
    return false;
  }
  const prevs = targets.map((t) => t.job.dismissedAt || null);
  targets.forEach((t) => setDismissedAt(t, null));
  const restored = await persistRestore(targets, { urls, providerKeys });
  if (targets.some(endedSession)) return false; // signed out meanwhile: no change to any copy
  if (restored) {
    targets.forEach(recordWorkflowRestore);
    return true;
  }
  targets.forEach((t, i) => setDismissedAt(t, prevs[i]));
  return false;
}

/**
 * Flip column M (Status) to "Expired" for a single pipeline row. Used by the
 * Daily Brief lead-story popover and the review modal's per-row Mark Expired
 * action. Optimistic — reverts the in-memory status if the writeback fails.
 */
async function markStatusExpired(stableKey) {
  if (activeWorkflow() && window.JobBoredPipelineTransitionAdapter) {
    return window.JobBoredPipelineTransitionAdapter.move({ jobKey: stableKey, toStage: "expired", source: "mark-expired" });
  }
  const job = host().getPipelineData()[stableKey];
  if (!job) return;
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return;
  }
  const target = writeTarget(stableKey);
  if (!target) return;
  const sheetRow = target.row;
  const prevStatus = job.status;
  if ((prevStatus || "").toLowerCase() === "expired") return;
  job.status = "Expired";
  host().renderPipeline();
  try {
    const ok = await updateMultipleCells(
      [{ range: `Pipeline!M${sheetRow}`, value: "Expired" }],
      false,
      { guard: true },
    );
    if (endedSession(target)) return; // signed out meanwhile: no toast, no change to any copy
    if (!ok) throw new Error(`Pipeline M${sheetRow} write failed`);
    const live = liveJob(target);
    if (live && live !== job) {
      live.status = "Expired";
      host().renderPipeline();
    }
    host().showToast("Marked Expired", "info");
  } catch (err) {
    console.error("[JobBored] markStatusExpired failed", err);
    if (endedSession(target)) return;
    (liveJob(target) || job).status = prevStatus;
    host().renderPipeline();
    host().showToast("Couldn't mark expired — reverted", "error");
  }
}

// Identity fields the user can edit in the v2 dossier masthead. The column
// letters are fixed by STARTER_PIPELINE_HEADERS order (line ~861): Title=B,
// Company=C, Location=D, Salary=G. Reads use the same indices in
// parsePipelineCSV, so writes must target these exact columns.
const EDIT_FIELD_COLUMN = { title: "B", company: "C", location: "D", salary: "G" };
const EDIT_LOCK_COLUMN = "Y"; // STARTER_PIPELINE_HEADERS -> "Edit Lock" (sheetIndex 24)

// Union a field id into the comma-separated, de-duplicated Edit Lock value so
// re-discovery (mergeExistingRow) leaves user-edited identity fields intact
// while still improving untouched ones.
function unionLock(existing, field) {
  const ids = String(existing || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.indexOf(field) === -1) ids.push(field);
  return ids.join(",");
}

// Persist a user edit to title/company/location/salary from the dossier
// masthead. Mirrors markStatusExpired (optimistic mutate + render before the
// await, revert + error toast on failure) but writes the field value AND the
// unioned Edit Lock in ONE atomic updateMultipleCells batch so there is no
// window where the value persists unlocked.
async function editJobField(stableKey, field, value) {
  const job = host().getPipelineData()[stableKey];
  if (!job) return;
  const col = EDIT_FIELD_COLUMN[field];
  if (!col) return;
  const next = String(value).trim(); // compare trimmed: a whitespace-only change is a no-op
  if ((job[field] || "") === next) return; // no-op on unchanged value
  if (!hasWriteAccess()) {
    host().showSheetAccessGate("signin");
    return;
  }
  const sheetRow = getSheetRow(stableKey);
  if (!sheetRow) return; // locally-added job, no row to write
  const prevValue = job[field];
  const prevLock = job._editLock || "";
  const nextLock = unionLock(prevLock, field);
  const target = writeTarget(stableKey);
  // The guard reads which job this row is for as the call starts (A4), so
  // the write starts before the optimistic edit renames a link-less job.
  const write = updateMultipleCells(
    [
      { range: `Pipeline!${col}${sheetRow}`, value: next },
      { range: `Pipeline!${EDIT_LOCK_COLUMN}${sheetRow}`, value: nextLock },
    ],
    false,
    { guard: true },
  );
  job[field] = next;
  job._editLock = nextLock;
  host().renderPipeline();
  try {
    const ok = await write;
    if (endedSession(target)) return; // signed out meanwhile: no toast, no change to any copy
    if (!ok) throw new Error(`Pipeline ${col}${sheetRow} write failed`);
    const live = liveJob(target);
    if (live && live !== job) {
      live[field] = next;
      live._editLock = nextLock;
      host().renderPipeline();
    }
    host().showToast("Saved", "info");
  } catch (err) {
    console.error("[JobBored] editJobField failed", err);
    if (endedSession(target)) return;
    const live = liveJob(target);
    for (const j of live && live !== job ? [job, live] : [job]) {
      j[field] = prevValue;
      j._editLock = prevLock;
    }
    host().renderPipeline();
    host().showToast("Couldn't save — reverted", "error");
  }
}

// Row index: the position in host().getPipelineData() maps to raw row index
// host().getPipelineData()[i] comes from pipelineRawRows[i], which is rows[i+1] (skip header)
// So sheet row = rawRowIndex + 2 (1-indexed, +1 for header)
function getSheetRow(dataIndex) {
  // dataIndex is the index into host().getPipelineData()
  // We need to map back to the original row in the raw CSV
  const job = host().getPipelineData()[dataIndex];
  if (!job || job._rawIndex == null) return null;
  return job._rawIndex + 2; // +1 for 0-based, +1 for header row
}

function todayStr() {
  return new Date().toISOString().split("T")[0];
}

function futureDateStr(daysFromNow) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  return d.toISOString().split("T")[0];
}

// Smart status transitions — each status change may auto-update related fields
function isIsoDateString(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim());
}

/* D11: the submission dialog's evidence in the same "Applied via …" shape the
   planner path writes (see submission-flow.js noteFor): newest entry first,
   exact-line dedupe. Returns "" when there is nothing new to write. */
function appliedEvidenceNote(evidence, existingNotes, today) {
  const source =
    evidence && evidence.source != null ? String(evidence.source).trim() : "";
  if (!source) return "";
  const parts = ["Applied via " + source];
  const receipt =
    evidence.receiptNote != null ? String(evidence.receiptNote).trim() : "";
  if (receipt) parts.push("receipt: " + receipt);
  if (Array.isArray(evidence.sent)) {
    const sent = evidence.sent
      .map((label) => String(label).trim())
      .filter(Boolean);
    if (sent.length) parts.push("sent: " + sent.join(", "));
  }
  const entry = "[" + today + "] " + parts.join(" · ");
  const current = existingNotes == null ? "" : String(existingNotes);
  if (!current) return entry;
  if (current.split("\n").some((line) => line.trim() === entry)) return "";
  return entry + "\n" + current;
}

function getStatusSideEffects(newStatus, job, sheetRow, evidence) {
  const updates = [{ range: `Pipeline!M${sheetRow}`, value: newStatus }];
  const localUpdates = { status: newStatus };
  const today = todayStr();

  switch (newStatus) {
    case "Applied": {
      // D11: the confirmed evidence wins over the row's own values (planner
      // parity — the dialog's date is what the person typed). Without
      // evidence, keep today's defaults.
      const evidenceDate =
        evidence && isIsoDateString(evidence.appliedDate)
          ? String(evidence.appliedDate).trim()
          : "";
      const evidenceFollowUp =
        evidence && isIsoDateString(evidence.followUpDate)
          ? String(evidence.followUpDate).trim()
          : "";
      if (evidenceDate) {
        if (job.appliedDate !== evidenceDate) {
          updates.push({ range: `Pipeline!N${sheetRow}`, value: evidenceDate });
          localUpdates.appliedDate = evidenceDate;
        }
      } else if (!job.appliedDate) {
        updates.push({ range: `Pipeline!N${sheetRow}`, value: today });
        localUpdates.appliedDate = today;
      }
      if (evidenceFollowUp) {
        if (job.followUpDate !== evidenceFollowUp) {
          updates.push({ range: `Pipeline!P${sheetRow}`, value: evidenceFollowUp });
          localUpdates.followUpDate = evidenceFollowUp;
        }
      } else if (!job.followUpDate) {
        // Set Follow-up Date to 5 business days out if not already set
        const followUp = futureDateStr(7);
        updates.push({ range: `Pipeline!P${sheetRow}`, value: followUp });
        localUpdates.followUpDate = followUp;
      }
      const note = appliedEvidenceNote(evidence, job.notes, today);
      if (note) {
        updates.push({ range: `Pipeline!O${sheetRow}`, value: note });
        localUpdates.notes = note;
        localUpdates._rawNotes = note;
      }
      break;
    }

    case "Phone Screen":
      // Set Applied Date if somehow skipped
      if (!job.appliedDate) {
        updates.push({ range: `Pipeline!N${sheetRow}`, value: today });
        localUpdates.appliedDate = today;
      }
      // Set Follow-up Date to 3 days out (tighter loop)
      const psFollowUp = futureDateStr(3);
      updates.push({ range: `Pipeline!P${sheetRow}`, value: psFollowUp });
      localUpdates.followUpDate = psFollowUp;
      break;

    case "Interviewing":
      // Set Applied Date if somehow skipped
      if (!job.appliedDate) {
        updates.push({ range: `Pipeline!N${sheetRow}`, value: today });
        localUpdates.appliedDate = today;
      }
      // Set Follow-up Date to 5 days out
      const intFollowUp = futureDateStr(5);
      updates.push({ range: `Pipeline!P${sheetRow}`, value: intFollowUp });
      localUpdates.followUpDate = intFollowUp;
      break;

    case "Offer":
      // Clear Follow-up Date (you got the offer)
      updates.push({ range: `Pipeline!P${sheetRow}`, value: "" });
      localUpdates.followUpDate = null;
      break;

    case "Rejected":
      // Clear Follow-up Date
      updates.push({ range: `Pipeline!P${sheetRow}`, value: "" });
      localUpdates.followUpDate = null;
      break;

    case "Passed":
      // Clear Follow-up Date
      updates.push({ range: `Pipeline!P${sheetRow}`, value: "" });
      localUpdates.followUpDate = null;
      break;

    case "Expired":
      // Clear Follow-up Date
      updates.push({ range: `Pipeline!P${sheetRow}`, value: "" });
      localUpdates.followUpDate = null;
      break;

    case "New":
      // Reverting — clear Applied Date and Follow-up Date
      updates.push({ range: `Pipeline!N${sheetRow}`, value: "" });
      updates.push({ range: `Pipeline!P${sheetRow}`, value: "" });
      localUpdates.appliedDate = null;
      localUpdates.followUpDate = null;
      break;

    case "Researching":
      // No side effects
      break;
  }

  return { updates, localUpdates };
}

function emitPipelineMoveSucceeded(jobKey, fromStage, toStage) {
  if (typeof document === "undefined" || typeof CustomEvent !== "function") {
    return;
  }
  try {
    // STEP A move contract: jobKey is the live index (liveIndex), whose Sheet
    // liveJob already checked against the target pinned before the write.
    // STEP F: the added fields are built on their own; a failure there never
    // suppresses the success event the app already relies on.
    let contract = {};
    try {
      const ref = writeTarget(jobKey);
      const roleKey = ref ? (ref.job ? historyKeyOf(ref.job) : ref.key) : "";
      const history = window.JobBoredHistory;
      contract = (history && typeof history.moveFields === "function"
        ? history.moveFields({ sheetId: ref ? ref.sid : "", roleKey, fromStage, toStage })
        : {}) || {};
    } catch (err) {
      contract = {};
      console.warn("[JobBored] move history fields failed", err);
    }
    document.dispatchEvent(new CustomEvent("jb:write:succeeded", {
      detail: {
        jobKey,
        kind: "pipeline:move",
        fromStage,
        toStage,
        status: toStage,
        ...contract,
      },
    }));
  } catch (err) {
    console.warn("[JobBored] status write event dispatch failed", err);
  }
}

/* D11: evidence is the submission dialog's { appliedDate, source,
   receiptNote, followUpDate } (submission-flow.js evidenceFrom). For Applied
   it overrides the default dates and appends the "Applied via …" note;
   other statuses ignore it. Optional — existing 3-arg callers are unchanged. */
async function updateJobStatus(dataIndex, newStatus, prevStatusOverride, evidence) {
  const target = writeTarget(dataIndex);
  if (!target) {
    return false;
  }
  const adapter = window.JobBoredPipelineTransitionAdapter;
  if (activeWorkflow() && adapter) {
    const confirmation = evidence && newStatus === "Applied" ? {
      submitted: true, date: evidence.appliedDate, source: evidence.source, followUpDate: evidence.followUpDate,
    } : undefined;
    const result = await adapter.move({
      jobKey: dataIndex, jobRef: target, fromStage: prevStatusOverride, toStage: newStatus,
      source: "sheets-writeback", confirmation,
    });
    return !!result?.ok;
  }
  const sheetRow = target.row;
  const job = target.job;
  // Callers that optimistically mutate job.status before invoking this
  // function (e.g. the Lattice board's drag/keyboard move) must pass the
  // real previous status through prevStatusOverride. Otherwise job.status
  // has already been clobbered to newStatus and the jb:write:succeeded event
  // would report fromStage === toStage, which breaks the Discovered ->
  // Researching auto-draft trigger in role-materials.js.
  const prevStatus =
    prevStatusOverride != null && prevStatusOverride !== undefined
      ? prevStatusOverride
      : job
        ? job.status
        : "";
  const { updates, localUpdates } = getStatusSideEffects(
    newStatus,
    job,
    sheetRow,
    newStatus === "Applied" ? evidence : undefined,
  );

  const success = await updateMultipleCells(updates, false, { guard: true });

  if (success) {
    // The Applied note may have been merged with newer Sheet text (A9).
    const notesCell = updates.find((u) => /^Pipeline!O\d+$/.test(u.range));
    if (notesCell && "notes" in localUpdates) {
      localUpdates.notes = notesCell.value;
      localUpdates._rawNotes = notesCell.value;
    }
    // Apply all local updates to the job as it is NOW: a reload during the
    // await replaced the array, so the old index may hold another job (A15).
    const live = liveJob(target);
    if (live) Object.assign(live, localUpdates);
    host().renderPipeline();
    host().renderStats();
    host().renderBrief();
    dataIndex = liveIndex(target); // where the job sits in the array now
    if (dataIndex >= 0) emitPipelineMoveSucceeded(dataIndex, prevStatus, newStatus);

    // Build a descriptive toast
    const extras = [];
    if (localUpdates.appliedDate) extras.push("applied date set");
    if (localUpdates.followUpDate)
      extras.push(`follow-up: ${localUpdates.followUpDate}`);
    if (localUpdates.followUpDate === null && newStatus !== "New")
      extras.push("follow-up cleared");
    const msg =
      extras.length > 0
        ? `${newStatus} — ${extras.join(", ")}`
        : `Updated to "${newStatus}"`;
    host().showToast(msg);
  }
  return success;
}

async function updateJobNotes(dataIndex, notes) {
  const target = writeTarget(dataIndex);
  if (!target) return false;

  // The guard re-reads the cell and merges, so text added in the Sheet since
  // the load survives this save (A9); update.value is what was written.
  const update = { range: `Pipeline!O${target.row}`, value: notes };
  const success = await updateMultipleCells([update], false, { guard: true });

  if (success) {
    const job = liveJob(target);
    if (job) {
      job.notes = update.value;
      job._rawNotes = update.value;
    }
    const idx = liveIndex(target);
    if (idx >= 0) host().refreshDrawerIfOpen(idx);
    host().renderExpiredReviewButton();
    host().renderBrief();
    host().showToast(
      update.value === notes ? "Notes saved" : "Notes saved, with newer lines from your Sheet",
    );
  }
  return success;
}

async function updateFollowUpDate(dataIndex, date) {
  const target = writeTarget(dataIndex);
  if (!target) return;

  const range = `Pipeline!P${target.row}`;
  const success = await updateSheetCell(range, date, false, { guard: true });

  if (success) {
    const job = liveJob(target);
    if (job) job.followUpDate = date || null;
    const idx = liveIndex(target);
    if (idx >= 0) host().refreshDrawerIfOpen(idx);
    host().renderPipeline();
    host().renderBrief();
    host().showToast(date ? `Follow-up set: ${date}` : "Follow-up cleared");
  }
}

async function updateLastHeardFrom(dataIndex, value) {
  const target = writeTarget(dataIndex);
  if (!target) return;

  const range = `Pipeline!R${target.row}`;
  const success = await updateSheetCell(range, value, false, { guard: true });

  if (success) {
    const job = liveJob(target);
    if (job) job.lastHeardFrom = value.trim() ? value.trim() : null;
    const idx = liveIndex(target);
    if (idx >= 0) host().refreshDrawerIfOpen(idx);
    host().renderBrief();
    host().showToast("Last contact saved");
  }
}

async function updateJobResponseFlag(dataIndex, value) {
  const target = writeTarget(dataIndex);
  if (!target) return;

  const range = `Pipeline!S${target.row}`;
  const success = await updateSheetCell(range, value, false, { guard: true });

  if (success) {
    const job = liveJob(target);
    if (job) job.responseFlag = value.trim() ? value.trim() : null;
    const idx = liveIndex(target);
    if (idx >= 0) host().refreshDrawerIfOpen(idx);
    host().renderBrief();
    host().renderStats();
    host().showToast("Reply status saved");
  }
}

  /** Apply F1-A transition patches as ONE Pipeline-tab batch.
   *  patches: [{ column:"M", sheetRow:7, value:"Interviewing" }, ...]
   *  or planner cells that already carry `range`.
   *  opts.jobRef (A15, from jobRefAt before an await, e.g. an Undo): the
   *  patches are for that job, wherever its row is now; their own row
   *  numbers may be stale. Refused when the job is gone. */
  async function applyCells(patches, opts) {
    if (!Array.isArray(patches) || patches.length === 0) return true;
    const updates = patches.map((p) => ({
      range: p.range || ("Pipeline!" + p.column + p.sheetRow),
      value: p.value,
    }));
    const ref = opts && opts.jobRef;
    const target = ref ? targetForJob(liveJob(ref)) : null;
    if (ref && !target) {
      host().showToast(
        "Couldn’t save — that role moved or was removed in your Sheet. Refresh, then try again.",
        "error",
        true,
        { label: "Refresh", onClick: refreshFromSheet },
      );
      return false;
    }
    if (target) {
      updates.forEach((u, i) => {
        const col = patches[i].column || (PIPELINE_ROW_RANGE.exec(u.range) || [])[1];
        u.range = `Pipeline!${col}${target.row}`;
      });
    }
    const ok = await updateMultipleCells(
      updates,
      false,
      target ? { guard: true, targets: [target], sid: ref.sid } : { guard: true },
    );
    // A merged Notes cell (A9) is what the Sheet now holds: hand it back so
    // the caller's local sync shows the same text.
    if (ok) updates.forEach((u, i) => { patches[i].value = u.value; });
    return ok;
  }

  Object.assign(sheetsWrite, {
    /** True when a job ref's (jobRefAt) Google session has ended: its answers are shown nowhere. */
    isSessionEnded: endedSession,
    updateSheetCell,
    updateMultipleCells,
    applyCells,
    sheetsBatchUpdate,
    sheetsValuesAppend,
    sheetsValuesGet,
    sheetsValuesUpdate,
    normalizeLeadUrlClient,
    ensureBlacklistTab,
    appendBlacklistRow,
    deleteBlacklistRowByUrl,
    providerKeyForUrl,
    listBlockedRoles,
    restoreBlockedRole,
    toggleFavorite,
    flushPendingFavorites,
    dismissJob,
    restoreJob,
    markStatusExpired,
    editJobField,
    getSheetRow,
    jobRefAt: writeTarget,
    indexOfJobRef: liveIndex,
    jobKeyOf, // STEP A: the Sheet row locator (read-only)
    historyKeyOf, // STEP F: the roleKey every move event carries and history readers use (read-only)
    // The workflow Sheet, or "" while signed out (W1 signed-out gate).
    getWorkflowSheetId: workflowSheetId,
    endWorkflowSession,
    applyWorkflowTransition,
    verifyWorkflowResearching,
    hydrateWorkflowRoleIds,
    ensureWorkflowRoleId,
    hasWorkflowReceipt,
    removeWorkflowReceipt,
    refreshWorkflowSheet: refreshFromSheet,
    commitRow,
    checkRow,
    listWriteIncidents,
    putBackWriteIncident,
    dismissWriteIncident,
    clearWriteIncidents,
    todayStr,
    futureDateStr,
    getStatusSideEffects,
    emitPipelineMoveSucceeded,
    updateJobStatus,
    updateJobNotes,
    updateFollowUpDate,
    updateLastHeardFrom,
    updateJobResponseFlag,
  });
})();
