/* The browser outbox between guarded Sheet writes and the local workflow API. */
(function (root) {
  "use strict";

  const OUTBOX = "jobBored:workflowAction:v1:";
  const EVENT = "jb:workflow:changed";
  const bySheet = new Map();
  const runs = new Map();
  const locks = new Map();
  let started = false;
  /* Bumped by sign-out: an answer that started in an ended session is dropped
     (W1 B5), even when the same Sheet is open again by the time it lands. */
  let session = 0;
  /* The session a Sheet-bound action was prepared in. A symbol, so it is
     never stored with the action. */
  const BORN = Symbol("session");
  /* The Sheets this session has read itself (WAVE8 item 3), keyed with the
     session and the sign-in they were read in. The helper keeps roles per
     Sheet, not per Google account, so its roles are read only for a Sheet
     the signed-in account could read: the gate the inbox keeps as rowsLoaded. */
  const readSheets = new Set();

  function readKey(sid) {
    const records = root.JobBoredOwner;
    return session + ":" + (records && typeof records.ticket === "function" ? records.ticket() : 0) + ":" + sid;
  }

  function sameSheet(read, sid) {
    return typeof read === "string" && read.trim() !== "" && read.trim() === String(sid || "").trim();
  }

  function sheetRead(sid) {
    if (!sid) return false;
    // The local preview Sheet is synthetic and belongs to no Google account.
    const preview = root.JBRoleWorkflowFixture;
    try {
      if (preview && typeof preview.enabled === "function" && preview.enabled() && sid === preview.sheetId) return true;
    } catch (_) {}
    return readSheets.has(readKey(sid));
  }

  function localHost(hostname) {
    return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  }

  function apiBase() {
    const cfg = root.COMMAND_CENTER_CONFIG || {};
    if (cfg.roleWorkflowEnabled !== true || !root.location || !localHost(root.location.hostname)) {
      return null;
    }
    if (cfg.roleWorkflowApiBaseUrl === "") return "";
    const base = cfg.roleWorkflowApiBaseUrl || cfg.jobBoredApiUrl || "http://127.0.0.1:3847";
    try {
      const url = new URL(base);
      if (localHost(url.hostname) && /^https?:$/.test(url.protocol) && !url.username && !url.password) {
        return url.origin;
      }
    } catch (_) {}
    return null;
  }

  function enabled() {
    return apiBase() !== null;
  }

  /* E4: API calls go through the one hosted-auth transport, which attaches
     the configured token only to the JobBored API's own origin. */
  /* A reload or navigation cancels this page's reads; a cancelled receipt
     check reads as "not found", and the outbox would go on to the next
     queued action. page-leaving.js answers whether the page is staying: a
     leaving page delivers nothing more. */
  function pageStillHere() {
    const leaving = root.JobBoredPageLeaving;
    return leaving && typeof leaving.stillHere === "function"
      ? leaving.stillHere()
      : Promise.resolve(true);
  }

  function apiFetch(url, init) {
    const auth = root.JobBoredHostedApiAuth;
    if (auth && typeof auth.apiFetch === "function") return auth.apiFetch(url, init);
    return root.fetch(url, init);
  }

  function sheets() {
    return root.JobBoredApp && root.JobBoredApp.sheetsWrite;
  }

  function sheetId() {
    const writer = sheets();
    if (writer && typeof writer.getWorkflowSheetId === "function") return writer.getWorkflowSheetId();
    const app = root.JobBored;
    return app && typeof app.getSheetId === "function" ? app.getSheetId() : "";
  }

  function jobOf(value) {
    if (value && typeof value === "object") return value;
    const app = root.JobBored;
    if (value == null || value === "" || !app || typeof app.getPipelineJobs !== "function") return null;
    return (app.getPipelineJobs() || [])[Number(value)] || null;
  }

  function stageOf(value) {
    const key = String(value || "").trim().toLowerCase().replace(/-/g, " ");
    if (!key || ["new", "discovery", "discovered"].includes(key)) return "New";
    const registry = root.JobBoredPipelineTransitions;
    return (root.JobBoredStages && root.JobBoredStages.toLabel(key)) || (registry && registry.statusFor(key)) ||
      (key === "dismissed" ? "Dismissed" : key === "applying" ? "Applying" : "");
  }

  function postingUrl(value) {
    const writer = sheets();
    const normalized = writer && writer.normalizeLeadUrlClient
      ? writer.normalizeLeadUrlClient(value)
      : String(value || "").trim();
    try {
      const url = new URL(normalized);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
      return normalized;
    } catch (_) {
      return "";
    }
  }

  function roleIdFor(value) {
    const job = jobOf(value);
    if (!job) return "";
    if (/^manual:[a-zA-Z0-9-]+$/.test(job._workflowRoleId || "")) return job._workflowRoleId;
    const url = postingUrl(job.link || job.url);
    return url ? "posting:" + url : "";
  }

  function snapshot(job, stage) {
    return {
      title: String(job.title || "").slice(0, 300),
      company: String(job.company || "").slice(0, 300),
      url: postingUrl(job.link || job.url),
      stage,
      location: String(job.location || "").slice(0, 300),
      salary: String(job.salary || "").slice(0, 300),
      workMode: String(job.workMode || "").slice(0, 50),
      source: String(job.source || "").slice(0, 300),
    };
  }

  function id() {
    return root.crypto.randomUUID();
  }

  function emit(sid, roleId) {
    // While signed out there is no workflow Sheet, and nothing is announced (W1 B5).
    if (!sheetId()) return;
    if (root.document && typeof root.CustomEvent === "function") {
      root.document.dispatchEvent(new root.CustomEvent(EVENT, { detail: { sheetId: sid, roleId } }));
    }
  }

  function action(sid, roleId, type, role, fields, actionId) {
    if (!sid || !roleId) return null;
    return { ...fields, actionId: actionId || id(), sheetId: sid, roleId, type, role };
  }

  /* A caller-chosen action id (the inbox's fixed approval id) makes a
     repeated tap the same action, which the outbox and the server both
     answer as a duplicate instead of a second approval. */
  const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

  /* A queued action belongs to the Google account that queued it (owner-records.js): it is kept across
     a reload, and read, drawn and posted only while that account is signed in (WAVE8 section 2). */
  function owner() {
    return root.JobBoredOwner || null;
  }

  function write(entry) {
    const records = owner();
    if (!records || !records.write(OUTBOX + entry.action.actionId, entry)) throw new Error("Nobody is signed in.");
  }

  function readEntries(sid) {
    const entries = [];
    const records = owner();
    if (!records || !records.current()) return entries;
    try {
      const storage = root.localStorage;
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(OUTBOX)) keys.push(key);
      }
      for (const key of keys) {
        const entry = records.read(key);
        if (entry && entry.action && entry.action.sheetId === sid &&
            key === OUTBOX + entry.action.actionId) entries.push(entry);
      }
    } catch (_) {}
    return entries.sort((a, b) => a.createdAt - b.createdAt || a.action.actionId.localeCompare(b.action.actionId));
  }

  function remove(entry) {
    try { root.localStorage.removeItem(OUTBOX + entry.action.actionId); } catch (_) {}
  }

  function stillQueued(actionId) {
    const records = owner();
    return !!(records && records.read(OUTBOX + actionId));
  }

  /* Drops every queued action whose id starts with the prefix, on every Sheet, and says how many.
     A queued action holds the role's Title and Company, and one from an ended session must never be sent
     in the next; sign-out drops them all (endSession), the inbox its Approve taps. */
  function forgetActions(prefix) {
    return prefix ? dropQueued(prefix) : 0;
  }

  function dropQueued(prefix) {
    let dropped = 0;
    try {
      const storage = root.localStorage;
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(OUTBOX + (prefix || ""))) keys.push(key);
      }
      keys.forEach((key) => { storage.removeItem(key); dropped += 1; });
    } catch (_) {}
    return dropped;
  }

  function nextActionTime(sid) {
    const last = readEntries(sid).at(-1);
    return Math.max(Date.now(), last ? last.createdAt + 1 : 0);
  }

  function prepareSheetAction(sid, roleId, type, role, fields) {
    if (!enabled() || sid !== sheetId()) return null;
    try {
      const item = action(sid, roleId, type, role, fields);
      if (!item) return null;
      item.input = { ...item.input, sourceSnapshotRef: "sheet-transition:" + item.actionId };
      const entry = { action: item, status: "verifying", createdAt: nextActionTime(sid), receipt: true };
      write(entry);
      entry[BORN] = session;
      return entry;
    } catch (_) {
      return null;
    }
  }

  function settleSheetAction(entry, result) {
    if (!entry) return;
    /* The Sheet answered after sign-out: sign-out already dropped the action,
       and writing it back would post it in the next session (W1 B5). */
    if (BORN in entry && entry[BORN] !== session) return;
    if (result === "rejected") {
      remove(entry);
    } else if (result === "committed") {
      // If saving the updated flag fails, the entry can still verify the Sheet receipt.
      try { write({ ...entry, status: "ready" }); } catch (_) {}
    }
    emit(entry.action.sheetId, entry.action.roleId);
    if (result !== "rejected") void sync(entry.action.sheetId);
  }

  function captureCommittedAction(sid, roleId, type, role, fields) {
    if (!enabled() || sid !== sheetId()) return false;
    try {
      const item = action(sid, roleId, type, role, fields);
      if (!item) return false;
      item.input = { ...item.input, sourceSnapshotRef: "sheet-transition:" + item.actionId };
      write({ action: item, status: "ready", createdAt: nextActionTime(sid) });
      emit(sid, roleId);
      void sync(sid);
      return true;
    } catch (_) {
      return false;
    }
  }

  function cache(sid) {
    if (!bySheet.has(sid)) bySheet.set(sid, { roles: new Map(), offline: false });
    return bySheet.get(sid);
  }

  function replaceRoles(sid, roles) {
    const value = cache(sid);
    const next = new Map(roles.filter((role) => role && role.roleId).map((role) => [role.roleId, role]));
    if (value.roles.size === next.size && [...next].every(([key, role]) =>
      JSON.stringify(value.roles.get(key)) === JSON.stringify(role))) return;
    value.roles = next;
    emit(sid);
  }

  function setOffline(sid, offline) {
    const value = cache(sid);
    if (value.offline === offline) return;
    value.offline = offline;
    emit(sid);
  }

  async function api(path, item, method = "POST") {
    const base = apiBase();
    if (base === null) throw new Error("Workflow is disabled.");
    const response = await apiFetch(base + "/api/workflow" + path, item ? {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(item),
    } : { cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const error = new Error(body.error || "The workflow API returned HTTP " + response.status + ".");
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  /* The helper prints in the owner's saved template when a draft names none
     (one a move started, the board card's, the overnight run's). Sent before
     the queued actions, once per change, with the time it was chosen: the
     helper keeps the newest choice, so a browser holding an older one can't
     undo it. A save that fails holds the actions back for the next sync. */
  let sharedTemplate = "";
  async function shareTemplate(sid, mine) {
    const content = root.CommandCenterUserContent;
    if (!content || typeof content.getChosenMaterialsTemplate !== "function") return;
    let chosen = null;
    try { chosen = await content.getChosenMaterialsTemplate(); } catch (_) {}
    const key = chosen ? chosen.template + "@" + chosen.chosenAt : "";
    if (!key || key === sharedTemplate || sheetId() !== sid || mine !== session) return;
    try {
      await api("/preferences", chosen, "PUT");
    } catch (error) {
      // An older helper has no such route, and a refused name stays refused: neither is asked again.
      if (![400, 404].includes(error.status)) throw error;
    }
    if (mine === session) sharedTemplate = key;
  }

  async function deliver(sid, mine) {
    const writer = sheets();
    const behind = new Set();
    for (const stored of readEntries(sid)) {
      if (sheetId() !== sid || mine !== session) return;
      const item = stored.action;
      if (stored.status === "failed" || behind.has(item.roleId)) continue;
      let entry = stored;
      if (entry.status === "verifying") {
        let found = false;
        // The action rides along so the receipt's row can be checked (F14).
        try {
          found = await writer.hasWorkflowReceipt(sid, item.actionId, item);
        } catch (_) {
          // A failed check moves on to the next queued action: never from a page that is leaving.
          if (!(await pageStillHere())) return;
        }
        if (!found) {
          behind.add(item.roleId);
          continue;
        }
        // Signed out while the receipt was checked: the action was dropped, and stays dropped.
        if (mine !== session || !stillQueued(item.actionId)) return;
        entry = { ...entry, status: "ready" };
        try { write(entry); } catch (_) {}
        if (typeof writer.refreshWorkflowSheet === "function") writer.refreshWorkflowSheet();
      }
      if (sheetId() !== sid) return;
      /* The list was read before earlier deliveries awaited; an entry forgotten since (sign-out drops a
         queued Approve) is not sent. */
      if (!stillQueued(item.actionId)) continue;
      try {
        const result = await api("/actions", item);
        if (result.role && mine === session) cache(sid).roles.set(item.roleId, result.role);
        remove(entry);
        /* A later action of the same slot that went through supersedes an
           earlier failure, so its recovery advice stops showing; a failure
           elsewhere (the other document, another retried job) stays. */
        for (const older of readEntries(sid)) {
          if (older.status === "failed" && older.action.roleId === item.roleId && slotOf(older) === slotOf(entry) && older.createdAt < entry.createdAt) {
            try { remove(older); } catch (_) {}
          }
        }
        if (mine === session) emit(sid, item.roleId);
        if (entry.receipt && writer && typeof writer.removeWorkflowReceipt === "function") {
          void writer.removeWorkflowReceipt(sid, item.actionId).catch(() => {});
        }
      } catch (error) {
        if (![400, 409, 422].includes(error.status)) throw error;
        // A refusal that lands after sign-out stores nothing: the action was dropped with the session.
        if (mine !== session || !stillQueued(item.actionId)) return;
        try { write({ ...entry, status: "failed", error: error.message }); } catch (_) {}
        if (mine === session) emit(sid, item.roleId);
      }
    }
  }

  function sync(sid = sheetId()) {
    if (!enabled() || !sid || sid !== sheetId()) return Promise.resolve();
    if (runs.has(sid)) return runs.get(sid);
    const mine = session;
    const run = Promise.resolve().then(async () => {
      try {
        await shareTemplate(sid, mine);
        if (sheetId() !== sid || mine !== session) return;
        await deliver(sid, mine);
        if (sheetId() !== sid || mine !== session || !sheetRead(sid)) return;
        const result = await api("/roles?sheetId=" + encodeURIComponent(sid));
        if (mine !== session) return;
        if (Array.isArray(result.roles)) replaceRoles(sid, result.roles);
        setOffline(sid, false);
      } catch (_) {
        if (mine === session) setOffline(sid, true);
      }
    }).finally(() => { if (runs.get(sid) === run) runs.delete(sid); });
    runs.set(sid, run);
    return run;
  }

  function getRole(value) {
    if (!enabled()) return null;
    const job = jobOf(value);
    const sid = sheetId();
    if (job?._workflowSheetId && job._workflowSheetId !== sid) return null;
    return cache(sid).roles.get(roleIdFor(job)) || null;
  }

  async function refresh(value) {
    await sync();
    return getRole(value);
  }

  function statusFor(value) {
    const sid = sheetId();
    const roleId = roleIdFor(value);
    const role = getRole(value);
    const recent = enabled() && roleId ? readEntries(sid).filter((e) => e.action.roleId === roleId) : [];
    const applying = recent.filter((e) => ["applying", "cancelApplying", "transition", "dismiss"].includes(e.action.type) && e.status === "ready").at(-1);
    const failed = recent.find((e) => e.status === "failed");
    const preparing = applying
      ? applying.action.type === "applying" || (applying.action.type === "transition" && applying.action.to === "Researching" &&
        ((applying.action.input && applying.action.input.applying === true) || !!(role && role.applying && role.applying.status !== "superseded")))
      : !!(role && role.applying && role.applying.status !== "superseded");
    return {
      offline: enabled() && cache(sid).offline,
      queued: recent.some((e) => e.status === "ready"),
      uncertain: recent.some((e) => e.status === "verifying"),
      preparing,
      error: failed ? failed.error : "",
      errorId: failed ? failed.action.actionId : "",
      errorHasEdit: Boolean(failed && failed.action.input && failed.action.input.revision),
      pendingType: recent.find((e) => e.status === "ready")?.action.type || "",
    };
  }

  function projectStage(job, sheetStage) {
    return stageOf(sheetStage) === "Researching" && statusFor(job).preparing ? "applying" : sheetStage;
  }

  function withLock(key, work) {
    if (root.navigator && root.navigator.locks) return root.navigator.locks.request("jb-workflow:" + key, work);
    const next = (locks.get(key) || Promise.resolve()).catch(() => {}).then(work);
    locks.set(key, next);
    return next.finally(() => { if (locks.get(key) === next) locks.delete(key); });
  }

  /* What an action changes: a later success clears only an earlier failure
     of the same slot (the same retried job, the same edited document). */
  function slotOf(entry) {
    if (entry.slot) return String(entry.slot);
    /* A draft saved before slots existed can't be matched to any later
       action, so it gets a slot of its own and stays until dismissed. */
    if (entry.action.type === "draft") return "draft:unknown:" + entry.action.actionId;
    const input = entry.action.input || {};
    return entry.action.type + (input.job ? ":" + input.job : "");
  }

  /* The owner's way to clear a failure this page can't attribute to a
     later action, such as a draft failure saved before outbox slots
     existed. It removes only the one failed entry that was shown; other
     failures and queued work are untouched. */
  function clearFailures(value, actionId) {
    const sid = sheetId();
    const roleId = roleIdFor(value);
    if (!enabled() || !roleId || !actionId) return { ok: false, code: "missing_role" };
    let cleared = 0;
    for (const entry of readEntries(sid)) {
      if (entry.action.roleId === roleId && entry.status === "failed" && entry.action.actionId === actionId) { remove(entry); cleared++; }
    }
    emit(sid, roleId);
    return { ok: true, cleared };
  }

  async function request(value, type, input, options = {}) {
    if (!enabled()) return { ok: false, code: "workflow_disabled" };
    const fixedId = options.actionId == null ? "" : String(options.actionId);
    if (fixedId && !ACTION_ID.test(fixedId)) return { ok: false, code: "bad_action_id" };
    const job = jobOf(value);
    const sid = sheetId();
    const mine = session;
    const jobs = root.JobBored?.getPipelineJobs() || [];
    const index = jobs.indexOf(job);
    if (!job || !sid || index < 0 || (job._workflowSheetId && job._workflowSheetId !== sid)) {
      return { ok: false, code: "missing_role" };
    }
    const writer = sheets();
    const ref = writer?.jobRefAt(index);
    let roleId = roleIdFor(job);
    if (!roleId && writer && typeof writer.ensureWorkflowRoleId === "function") {
      try { roleId = await writer.ensureWorkflowRoleId(job); } catch (_) {}
    }
    if (!roleId || sid !== sheetId()) return { ok: false, code: "missing_role" };
    return withLock(sid + ":" + roleId, async () => {
      if (sid !== sheetId()) return { ok: false, code: "different_sheet" };
      const key = ref ? writer.indexOfJobRef(ref) : index;
      const live = jobOf(key);
      if (!live || roleIdFor(live) !== roleId || live.dismissedAt) return { ok: false, code: "missing_role" };
      const role = snapshot(live, stageOf(live.status));
      /* A row added at Applied or later has no dossier: its posting may be
         read there once. The server holds the same rule. */
      const saved = getRole(live);
      const backfill = type === "research" && ["Applied", "Phone Screen", "Interviewing", "Offer"].includes(role.stage) &&
        !(saved && (saved.packet || (saved.dossier && saved.dossier.status === "ready")));
      if (["applying", "draft", "cancelApplying", "research", "retry"].includes(type) &&
          role.stage !== "Researching" && !backfill) return { ok: false, code: "not_researching" };
      if (type === "applying" && writer?.verifyWorkflowResearching && !await writer.verifyWorkflowResearching(ref)) {
        return { ok: false, code: "not_researching" };
      }
      if (statusFor(live).uncertain) return { ok: false, code: "write_uncertain" };
      const current = getRole(job);
      const same = fixedId ? readEntries(sid).find((e) => e.action.actionId === fixedId) : null;
      /* A refused action under this id was never recorded by the API, so the
         owner's new tap is a new try, not a duplicate of the refusal (W1 B8). */
      if (same && same.status === "failed") remove(same);
      else if (same) return { ok: true, queued: true, duplicate: true, role: current };
      const existing = readEntries(sid).find((e) =>
        e.action.roleId === roleId && e.action.type === type && e.status === "ready" &&
        JSON.stringify(e.action.input || {}) === JSON.stringify(input || {}));
      if (existing) return { ok: true, queued: true, role: current };
      if ((type === "applying" && statusFor(live).preparing) ||
          (type === "cancelApplying" && !statusFor(live).preparing) ||
          (type === "draft" && current && ["queued", "running"].includes(current.jobs?.draft?.status))) {
        return { ok: true, queued: false, role: current };
      }
      // A tap from a session that ended while this waited is not queued for the next one (W1 B5).
      if (mine !== session || sid !== sheetId()) return { ok: false, code: "different_sheet" };
      try {
        const slot = options.slot || (type === "draft" ? "draft:new" : "");
        write({ action: action(sid, roleId, type, role, { input }, fixedId), status: "ready", createdAt: nextActionTime(sid), ...(slot ? { slot: String(slot) } : {}) });
      } catch (_) {
        return { ok: false, code: "outbox_unavailable" };
      }
      emit(sid, roleId);
      void sync(sid);
      return { ok: true, queued: true, role: current };
    });
  }

  /** Where one action stands in this browser's outbox: "ready" (waiting to
   *  be sent), "verifying", "failed" with the API's reason, or null once the
   *  API took it (or it was never queued). */
  function actionState(actionId) {
    const sid = sheetId();
    if (!sid || !actionId) return null;
    const entry = readEntries(sid).find((e) => e.action.actionId === actionId);
    return entry ? { status: entry.status, error: entry.error || "" } : null;
  }

  async function recordReceipt(value, receiptId) {
    const job = jobOf(value);
    const role = job && getRole(job);
    const receipt = role?.receipt || role?.applying?.receipt;
    if (!receipt || receipt.id !== receiptId) return { ok: false, code: "workflow_unknown_receipt" };
    if (receipt.status === "recorded") return { ok: true, queued: false, role };
    const submission = root.JobBoredSubmission;
    const writer = sheets();
    const jobs = root.JobBored?.getPipelineJobs() || [];
    const index = jobs.indexOf(job);
    const ref = index < 0 ? null : writer?.jobRefAt(index);
    if (!ref || !submission?.confirmApplied) return { ok: false, code: "missing_role" };
    let source = "Employer application form";
    try { source = new URL(receipt.destination).hostname || source; } catch (_) {}
    const result = await submission.confirmApplied({
      dataIndex: index,
      jobRef: ref,
      workflowReceiptId: receipt.id,
      prefill: {
        source,
        date: String(receipt.confirmedAt || "").slice(0, 10),
        receiptNote: receipt.confirmationId || "",
        materials: (receipt.files || []).map((file) => ({ id: file.id, label: file.filename, checked: true })),
      },
    });
    if (!result.confirmed) return { ok: false, code: result.cancelled ? "cancelled" : result.code };
    const currentIndex = writer.indexOfJobRef(ref);
    return currentIndex >= 0 ? request(currentIndex, "recorded", { receiptId }) : { ok: true, queued: true };
  }

  /** Sign-out (auth-session.js endSessionLocally): the roles read for the
   *  ended session are forgotten, and its answers still on the way are dropped. */
  function endSession() {
    session += 1;
    bySheet.clear();
    runs.clear();
    readSheets.clear();
    return dropQueued("");
  }

  function start() {
    if (started || !enabled()) return;
    started = true;
    const tick = () => void sync();
    root.addEventListener("online", tick);
    root.addEventListener("storage", (event) => {
      if (event.key && event.key.startsWith(OUTBOX)) tick();
    });
    root.document.addEventListener("jb:data:loaded", (event) => {
      // Mark the Sheet the load read, and only while it is still the one configured: Settings
      // switches the Sheet before the page reloads, and a read of the old Sheet can land in
      // between. A load announced while signed out is no read of this session's (sheetId() is "").
      const sid = sheetId();
      if (sid && sameSheet(event && event.detail && event.detail.sheetId, sid)) readSheets.add(readKey(sid));
      tick();
    });
    // The signed-in account was learned: its own queued actions, kept across a reload, are posted now.
    root.document.addEventListener("jb:owner:changed", tick);
    root.document.addEventListener("visibilitychange", () => {
      if (!root.document.hidden) tick();
    });
    root.setInterval(() => { if (!root.document.hidden) tick(); }, 4000);
    tick();
  }

  root.JBRoleWorkflow = {
    enabled, apiBase, start, getRole, refresh, sync, request, recordReceipt, statusFor, actionState, clearFailures, roleIdFor, projectStage,
    stageOf, snapshot, withLock, prepareSheetAction, settleSheetAction, captureCommittedAction, id, forgetActions,
    endSession,
  };
})(window);
