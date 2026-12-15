/* ============================================================
   inbox-data.js: the one provider of window.JobBoredInbox
   (W1-PROV, autopilot-20261211, PLAN.md 4.1)
   ------------------------------------------------------------
   Three kinds of item, one list:
     application  a role the local helper prepared or the owner drafted,
                  from GET /api/workflow/inbox, joined to the loaded row;
     follow-up    a follow-up that slipped or falls in the next two days;
     let-go       an application gone cold.
   The two people kinds are built from the Sheet rows the page already
   holds and are saved through the verified save (sheetsWrite.commitRow
   with a jobRef captured when the item was built), so they work when the
   local helper is down. W2's morning page draws the cards; this file
   draws nothing.

   Nothing here sends anything to an employer or to anyone else. Every
   item says so with `sends: false`. Decision D-1 (confirmed by the owner,
   DECISIONS.md): on a checked form with no open questions, "Approve"
   records the permissions the form needs, under a fixed action id so a
   repeated tap is a duplicate, and moves the role forward. A helper the
   owner starts may then fill in the form; it stops before Submit. A form
   with open questions still reads "Review" and opens Application prep.
   Neither path opens the employer's page or submits anything (S-4).

   One lock owner (Sol F10): the Sheet writes this file starts
   (the stage move through JobBoredPipelineTransitionAdapter, the
   workflow outbox) take JBRoleWorkflow.withLock for the role themselves.
   This file never takes that lock around them, because a second request
   for the same lock inside the first one waits forever. It keeps its own
   per-role single flight instead, shared by every verb, so Approve and
   Edit on one role cannot both write, and a repeated tap joins the tap
   already running.
   ============================================================ */
(function (root) {
  "use strict";

  var EVENT = "jb:inbox:changed";
  var SKIP_PREFIX = "jobBored:inbox:skip:v1:";
  var NEXT_FOLLOW_UP_DAYS = 7;
  var SYNC_WAIT_MS = 10000;
  var ACTIVE_POLL_MS = 5000;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var HELPER_DOWN = "JobBored's local helper is not running, so prepared applications are not shown. Follow-ups and let-go still work.";
  var HELPER_OFF = "Prepared applications show in the JobBored app on this Mac. Follow-ups and let-go still work here.";
  var SIGNED_OUT = "Sign in to see what is ready.";
  var SHEET_FIRST = "Your Sheet has not loaded yet.";
  var NOTHING_SENT = "Nothing is sent to the employer.";
  var APPROVE_EFFECT = "Approve lets a helper you start fill in this form with your profile, answers and files. It stops before Submit.";
  var APPROVAL_PREFIX = "inbox-approve-";

  var state = { status: "loading", applications: "unavailable", items: [] };
  var signature = "";
  var server = null;          // last good GET /api/workflow/inbox answer
  var serverFor = "";         // the Sheet that answer is for
  var serverStatus = "unavailable";
  var serverReason = "";
  /* The Sheet this session has read itself (a jb:data:loaded naming it).
     A boolean opened the helper for whatever Sheet was configured next:
     Settings switches the Sheet before the page reloads (WAVE8 item 3). */
  var loadedSheet = "";
  var meta = new Map();       // item id -> private facts the contract has no field for
  var firstSeen = new Map();  // item id -> createdAt, stable across rebuilds
  var settled = new Map();    // item id + verb (+ attempt and handoff for an approval) -> result of a write that already succeeded
  var moved = new Set();      // sheetId:roleId the inbox already moved to Researching
  var flights = new Map();    // sheetId:roleId -> { itemId, verb, promise }
  var refreshing = null;
  var again = false;
  var pollTimer = null;
  var candidatesSent = "";
  /* W1 B5: bumped by a sign-out or a Sheet change; an answer started before
     it belongs to the earlier session and is dropped. */
  var session = 0;
  var lastSheet = "";
  /* Set by sign-out. The preview Sheet (role-workflow-fixture.js) needs no
     Google token, so without this flag a signed-out preview would read again. */
  var signedOut = false;

  /* ---------------- page modules, read at call time ---------------- */

  function workflow() {
    var wf = root.JBRoleWorkflow;
    return wf && typeof wf.enabled === "function" ? wf : null;
  }

  function sheetsWrite() {
    var app = root.JobBoredApp;
    return (app && app.sheetsWrite) || null;
  }

  function jobs() {
    var app = root.JobBored;
    try {
      var list = app && typeof app.getPipelineJobs === "function" ? app.getPipelineJobs() : null;
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  /** Signed in to Google (the page holds a token), or the preview Sheet that
   *  needs none and has not been signed out of. While signed out the inbox
   *  reads nothing, keeps nothing and shows nothing (W1 B5). */
  function rowsLoaded() {
    return loadedSheet !== "" && loadedSheet === currentSheetId().trim();
  }

  function signedIn() {
    var app = root.JobBoredApp;
    var host = app && app.core && app.core.host;
    try {
      if (host && typeof host.getAccessToken === "function" && host.getAccessToken()) return true;
    } catch (_) {}
    var fixture = root.JBRoleWorkflowFixture;
    var preview = false;
    try { preview = !!(fixture && typeof fixture.enabled === "function" && fixture.enabled()); } catch (_) {}
    return preview && !signedOut;
  }

  function signedOutState() {
    return { status: "unavailable", reason: SIGNED_OUT, applications: "unavailable", items: [] };
  }

  /* The configured Sheet id outlives a sign-out; it is not used for a read
     until someone is signed in again. */
  function currentSheetId() {
    if (!signedIn()) return "";
    var sw = sheetsWrite();
    try {
      if (sw && typeof sw.getWorkflowSheetId === "function") return String(sw.getWorkflowSheetId() || "");
    } catch (_) {}
    var app = root.JobBored;
    try {
      return app && typeof app.getSheetId === "function" ? String(app.getSheetId() || "") : "";
    } catch (_) {
      return "";
    }
  }

  function todayData() {
    return (root.JobBoredToday && root.JobBoredToday.data) || null;
  }

  function dawnData() {
    return (root.JobBoredDawn && root.JobBoredDawn.data) || null;
  }

  function stageKey(status) {
    var reg = root.JobBoredStages;
    var s = String(status == null ? "" : status);
    if (reg && typeof reg.toKey === "function") return reg.toKey(s) || "new";
    s = s.trim().toLowerCase().replace(/\s+/g, "-");
    if (s === "discovered" || s === "discovery") return "new";
    return s || "new";
  }

  /* ---------------- small helpers ---------------- */

  function localDay(ms) {
    var d = new Date(ms);
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function addDays(ms, days) {
    var d = new Date(ms);
    d.setDate(d.getDate() + days);
    return d.getTime();
  }

  function shortDay(ms) {
    var d = new Date(ms);
    return MONTHS[d.getMonth()] + " " + d.getDate();
  }

  function text(value, fallback) {
    var s = String(value == null ? "" : value).trim();
    return s || fallback;
  }

  function iso(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
    return isFinite(Date.parse(value)) ? value : undefined;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function fail(reason) {
    return { ok: false, reason: reason };
  }

  function emit(name, detail) {
    var doc = root.document;
    var CE = root.CustomEvent;
    if (!doc || typeof doc.dispatchEvent !== "function" || typeof CE !== "function") return;
    try {
      doc.dispatchEvent(new CE(name, { detail: detail }));
    } catch (_) {}
  }

  /* ---------------- the local helper's API ---------------- */

  function apiBase() {
    var wf = workflow();
    if (!wf || !wf.enabled() || typeof wf.apiBase !== "function") return null;
    return wf.apiBase();
  }

  /* The same transport the workflow outbox uses, so a configured API token
     reaches only the JobBored API's own origin. */
  function apiFetch(url, init) {
    var auth = root.JobBoredHostedApiAuth;
    if (auth && typeof auth.apiFetch === "function") return auth.apiFetch(url, init);
    return root.fetch(url, init);
  }

  function apiError(message, status, code) {
    var err = new Error(message);
    err.status = status;
    err.code = code || "";
    return err;
  }

  async function api(method, path, body) {
    var base = apiBase();
    if (base === null) throw apiError(HELPER_OFF, 0, "workflow_disabled");
    var init = { method: method, cache: "no-store" };
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    var response;
    try {
      response = await apiFetch(base + "/api/workflow" + path, init);
    } catch (_) {
      throw apiError(HELPER_DOWN, 0, "helper_down");
    }
    if (!response.ok) {
      var answer = await response.json().catch(function () { return {}; });
      /* An API without these routes is an older helper: same as down. */
      if (response.status === 404 && !answer.code) throw apiError(HELPER_DOWN, 404, "helper_down");
      throw apiError(answer.error || "The local helper answered HTTP " + response.status + ".", response.status, answer.code);
    }
    return response.json();
  }

  /* ---------------- rows ---------------- */

  /** Each loaded row once, with its index, workflow role id and identity. */
  function rowIndex() {
    var wf = workflow();
    var sw = sheetsWrite();
    var list = jobs();
    var byRole = new Map();
    var roleCount = Object.create(null);
    var identityCount = Object.create(null);
    var rows = list.map(function (job, index) {
      var ref = null;
      if (job && sw && typeof sw.jobRefAt === "function") {
        try { ref = sw.jobRefAt(index) || null; } catch (_) { ref = null; }
      }
      /* The posting id is the same with or without the local helper. The
         morning page matches an item to its row by it, so a person item
         must carry it even when the helper is off. */
      var postingId = "";
      if (job && wf && typeof wf.roleIdFor === "function") {
        try { postingId = wf.roleIdFor(job) || ""; } catch (_) { postingId = ""; }
      }
      var roleId = wf && wf.enabled() ? postingId : "";
      var identity = ref && ref.key ? ref.key : "";
      if (identity) identityCount[identity] = (identityCount[identity] || 0) + 1;
      if (roleId) roleCount[roleId] = (roleCount[roleId] || 0) + 1;
      return { job: job, index: index, ref: ref, roleId: roleId, postingId: postingId, identity: identity };
    });
    /* W1 B4: a role id comes from the posting link, so two rows that share a
       link share one id. Such an id names no single row: it is never paired
       with one, so no card can hold one row and act for another. */
    var ambiguous = new Map();
    rows.forEach(function (row) {
      if (row.roleId && roleCount[row.roleId] > 1) {
        if (!ambiguous.has(row.roleId)) ambiguous.set(row.roleId, []);
        ambiguous.get(row.roleId).push(row);
      } else if (row.roleId) {
        byRole.set(row.roleId, row);
      }
      row.duplicate = !!row.identity && identityCount[row.identity] > 1;
    });
    return { rows: rows, byRole: byRole, ambiguous: ambiguous };
  }

  function liveIndexOf(ref) {
    var sw = sheetsWrite();
    if (!ref || !sw || typeof sw.indexOfJobRef !== "function") return -1;
    try { return sw.indexOfJobRef(ref); } catch (_) { return -1; }
  }

  /* ---------------- skips for the people kinds (this device, today) ---------------- */

  function skipKey(sid) {
    return SKIP_PREFIX + sid;
  }

  /* A skip names its role, so it belongs to the Google account that made it
     (owner-records.js): read only while that account is signed in (WAVE8 section 2). */
  function readSkips(sid) {
    try {
      var records = root.JobBoredOwner;
      var kept = records ? records.read(skipKey(sid)) : null;
      var days = kept && kept.days;
      return days && typeof days === "object" && !Array.isArray(days) ? days : {};
    } catch (_) {
      return {};
    }
  }

  function writeSkips(sid, skips) {
    var today = localDay(Date.now());
    var kept = {};
    Object.keys(skips).forEach(function (id) { if (skips[id] === today) kept[id] = today; });
    try {
      if (!Object.keys(kept).length) {
        root.localStorage.removeItem(skipKey(sid));
        return true;
      }
      var records = root.JobBoredOwner;
      return !!(records && records.write(skipKey(sid), { days: kept }));
    } catch (_) {
      return false;
    }
  }

  /* ---------------- building items ---------------- */

  function stamp(id, fallback) {
    if (!firstSeen.has(id)) firstSeen.set(id, iso(fallback) || nowIso());
    return firstSeen.get(id);
  }

  function base(id, kind, row, sid, roleId) {
    var item = {
      id: id,
      kind: kind,
      state: "ready",
      sheetId: sid,
      roleId: roleId,
      title: text(row.job.title, "Untitled role"),
      company: text(row.job.company, "Unknown company"),
      summary: "",
      createdAt: "",
      verbs: [],
      approveEffect: "",
      sends: false,
    };
    if (row.ref) item.jobRef = row.ref;
    return item;
  }

  /** The helper's fit as data (UX Today take A, item.facts.requirements):
   *  whole numbers, backed + gaps equal to total (as server/dossier-fit.mjs
   *  requires), left out when there is no total or the counts do not add up. The same object fitLine turns into the detail sentence. */
  function requirementsOf(fit) {
    if (!fit) return undefined;
    var whole = function (n) { return typeof n === "number" && isFinite(n) && n >= 0 && Math.floor(n) === n; };
    var backed = fit.backed;
    var gaps = fit.gaps == null ? 0 : fit.gaps;
    var total = fit.total;
    if (!whole(backed) || !whole(gaps) || !whole(total) || total === 0 || backed + gaps !== total) return undefined;
    return { backed: backed, gaps: gaps, total: total };
  }

  /** Put facts on an item only when there is at least one. */
  function setFacts(item, facts) {
    var out = {};
    var any = false;
    for (var k in facts) {
      if (Object.prototype.hasOwnProperty.call(facts, k) && facts[k] !== undefined) {
        out[k] = facts[k];
        any = true;
      }
    }
    if (any) item.facts = out;
  }

  function fitLine(fit) {
    if (!fit || !fit.total) return undefined;
    return "Your résumé backs " + fit.backed + " of " + fit.total + " requirements" +
      (fit.gaps ? "; " + fit.gaps + (fit.gaps === 1 ? " gap" : " gaps") + " to address." : ".");
  }

  /** Title and Company as the Sheet shows them, ignoring case and edge spaces
   *  (the writer's identityText). */
  function identityText(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  /** The prepared role is this Sheet row: same link (the role id), same Title,
   *  same Company (W1 B4). A role id comes from the link alone, so a row that
   *  shares the link but names another role is not the role JobBored prepared. */
  function sameRole(s, row) {
    return identityText(s.title) === identityText(row.job.title) && identityText(s.company) === identityText(row.job.company);
  }

  /** The identity the card captured when it was drawn, sent with the approval
   *  so the helper can refuse it if the stored role is someone else's. */
  function capturedIdentity(s, row) {
    var url = String(s.roleId || "").indexOf("posting:") === 0 ? String(s.roleId).slice("posting:".length) : "";
    return { title: String(row.job.title || ""), company: String(row.job.company || ""), url: url };
  }

  function applicationItem(s, row, sid) {
    /* The card names the Sheet row it acts on (W1 B4): its title and company
       are that row's, so what the owner approves is what the request posts. */
    var item = base(s.itemId, "application", row, sid, s.roleId);
    item.state = s.state;
    var detail = fitLine(s.fit);
    if (detail) item.detail = detail;
    /* What the helper's answer holds as data: the fit, whether the form
       was read, and whether the documents exist (a packet). The form is
       known only once documents are written. A draft that failed has no
       packet; documents a later check failed are still there (ux-today-B5). */
    var form;
    if (s.readiness === "documents") form = "unreadable";
    else if (s.readiness === "application") form = "checked";
    else if (s.state === "ready") form = "not-checked";
    setFacts(item, { requirements: requirementsOf(s.fit), form: form, documents: !!s.packet });
    var mark = { kind: "application", server: s, index: row.index };
    if (s.state === "skipped") {
      item.summary = "Skipped. Its documents are kept.";
      item.verbs = ["restore"];
      item.approveEffect = "Nothing to approve while it is skipped. Restore brings it back.";
    } else if (s.state === "working") {
      item.summary = "JobBored is still working on this role.";
      item.verbs = ["skip"];
      item.approveEffect = "Nothing to approve until JobBored finishes this role.";
    } else if (s.state === "failed") {
      item.summary = "This role needs you before it can be approved.";
      item.failure = text(s.problem && s.problem.message, "The checks did not pass. Open the role to see why.");
      item.verbs = ["edit", "skip"];
      var step = s.problem && s.problem.step;
      if (step === "check") item.editTab = "application";
      else if (step && step !== "research") item.editTab = "drafts";
      item.approveEffect = "Nothing to approve until this is fixed. " + NOTHING_SENT;
    } else if (s.state === "approved") {
      mark.approval = approvalKey(s.handoff && s.handoff.attemptId, s.approval && s.approval.version);
      item.summary = "Approved. Submitting it stays with you in Application prep.";
      item.verbs = ["edit"];
      item.editTab = "application";
      item.approveEffect = "Already approved. " + NOTHING_SENT;
    } else if (s.readiness === "documents") {
      item.summary = "Résumé and cover letter are written and checked. JobBored could not read the application form.";
      item.verbs = ["approve", "edit", "skip"];
      item.approveLabel = "Use these documents";
      item.editTab = "drafts";
      item.approveEffect = "Moves this role to Researching in your Sheet if it is still New and marks these documents as the ones you will use. You fill in the employer's form yourself. " + NOTHING_SENT;
      mark.useDocuments = true;
    } else if (s.readiness === "application" && oneTapApproval(s)) {
      item.summary = "Résumé, cover letter and the application form are checked.";
      item.verbs = ["approve", "edit", "skip"];
      item.approveLabel = "Approve";
      item.editTab = "drafts";
      item.approveEffect = APPROVE_EFFECT + " It also moves this role to Researching in your Sheet if it is still New. " + NOTHING_SENT;
      mark.approve = {
        version: String(s.handoff.version), grants: s.handoff.requiredGrants.map(String),
        attemptId: typeof s.handoff.attemptId === "string" ? s.handoff.attemptId : "",
        identity: capturedIdentity(s, row),
      };
      mark.approval = approvalKey(mark.approve.attemptId, mark.approve.version);
      approvalStatus(item, row);
    } else if (s.readiness === "application") {
      /* The form has open questions (or no current handoff): only the
         owner can answer them, so Review opens Application prep and
         records no permission. */
      item.summary = "Résumé, cover letter and the application form are checked.";
      item.verbs = ["approve", "edit", "skip"];
      item.approveLabel = "Review";
      item.editTab = "drafts";
      item.approveEffect = "Opens Application prep, where you check the form and give permission yourself. Moves this role to Researching in your Sheet if it is still New. " + NOTHING_SENT;
      mark.reviewTab = "application";
    } else {
      item.summary = "The posting is read. No documents are written yet.";
      item.verbs = ["approve", "skip"];
      item.approveLabel = "Review";
      item.approveEffect = "Opens the role so you can write its résumé and cover letter. Moves it to Researching in your Sheet if it is still New. " + NOTHING_SENT;
      mark.reviewTab = "drafts";
    }
    item.createdAt = stamp(item.id, s.preparedAt);
    meta.set(item.id, mark);
    return item;
  }

  /** What happened to this role's last approval in this browser (W1 B8):
   *  still waiting for the helper reads "Saving"; a refusal is shown, and
   *  Approve stays so the owner can try again. */
  function approvalStatus(item, row) {
    var wf = workflow();
    if (!wf || typeof wf.statusFor !== "function") return;
    var status;
    try { status = wf.statusFor(row.job); } catch (_) { return; }
    if (!status) return;
    if (status.error && String(status.errorId || "").indexOf(APPROVAL_PREFIX) === 0) {
      item.failure = "The approval was not recorded: " + status.error;
    } else if (status.pendingType === "approval") {
      item.summary = "Saving your approval. It shows as approved once JobBored records it.";
    }
  }

  /** A prepared role whose posting link is on more than one row: JobBored
   *  cannot tell which row it is, so the card offers nothing that acts on a
   *  row and says how to fix it (W1 B4). */
  function ambiguousItem(s, rows, sid) {
    var item = base(s.itemId, "application", rows[0], sid, s.roleId);
    delete item.jobRef;
    item.title = text(s.title, item.title);
    item.company = text(s.company, item.company);
    item.state = "failed";
    item.summary = "This role needs you before it can be approved.";
    item.failure = rows.length + " rows in your Sheet share this posting link, so JobBored cannot tell which one this is. Remove or fix the extra row in your Sheet, then refresh.";
    item.verbs = s.state === "skipped" ? ["restore"] : ["skip"];
    item.approveEffect = "Nothing to approve until only one row has this link. " + NOTHING_SENT;
    item.createdAt = stamp(item.id, s.preparedAt);
    meta.set(item.id, { kind: "application", server: s, ambiguous: true });
    return item;
  }

  /** The only row on this link names another role than the one JobBored
   *  prepared (Sol round 2 on W1 B4): its handoff is that other role's, so the
   *  card holds no row and offers nothing that acts on one. */
  function mismatchItem(s, row, sid) {
    var item = base(s.itemId, "application", row, sid, s.roleId);
    delete item.jobRef;
    item.title = text(s.title, item.title);
    item.company = text(s.company, item.company);
    item.state = "failed";
    item.summary = "This role needs you before it can be approved.";
    item.failure = "Your Sheet row for this posting now reads " + text(row.job.title, "Untitled role") + " at " +
      text(row.job.company, "Unknown company") + ", but JobBored prepared " + text(s.title, "Untitled role") + " at " +
      text(s.company, "Unknown company") + ". Nothing can be approved until they match. Check the row in your Sheet, then refresh.";
    item.verbs = s.state === "skipped" ? ["restore"] : ["skip"];
    item.approveEffect = "Nothing to approve until the row matches the prepared role. " + NOTHING_SENT;
    item.createdAt = stamp(item.id, s.preparedAt);
    meta.set(item.id, { kind: "application", server: s, mismatch: true });
    return item;
  }

  /** Which approval a card shows: its Applying attempt and handoff version.
   *  A remembered "Approved" answers a repeated tap only for this same pair
   *  (W1 B8): after Applying is cancelled and restarted, the new attempt is a
   *  new approval even when its handoff version is the same. */
  function approvalKey(attemptId, version) {
    return String(attemptId || "") + "\n" + String(version || "");
  }

  function settledKey(item, verb) {
    var mark = meta.get(item.id);
    if (item.kind === "application" && verb === "approve" && mark && typeof mark.approval === "string") {
      return item.id + ":approve:" + mark.approval;
    }
    return item.id + ":" + verb;
  }

  /** One tap may record the permissions only with a current handoff and
   *  no question left for the owner (W1 3.8, decision D-1). */
  function oneTapApproval(s) {
    var h = s && s.handoff;
    return !!h && h.status === "ready-for-review" &&
      typeof h.version === "string" && h.version !== "" && Array.isArray(h.requiredGrants) &&
      !(Array.isArray(h.ownerDecisions) && h.ownerDecisions.length);
  }

  function followUpItem(row, sid, verdict, nowMs, skips) {
    var id = "follow-up:" + row.identity;
    var item = base(id, "follow-up", row, sid, row.postingId || row.identity);
    var nextMs = addDays(nowMs, NEXT_FOLLOW_UP_DAYS);
    var next = shortDay(nextMs);
    /* The day the approveEffect names, as a local YYYY-MM-DD. */
    item.facts = { nextFollowUp: localDay(nextMs) };
    item.summary = text(verdict.headline, "Follow up");
    if (verdict.detail) item.detail = String(verdict.detail);
    item.approveLabel = "Done";
    item.approveEffect = "Saves today as your last contact and sets the next follow-up for " + next + " in your Sheet. Nothing is sent.";
    item.verbs = ["approve", "skip"];
    if (skips[id] === localDay(nowMs)) {
      item.state = "skipped";
      item.verbs = ["restore"];
    }
    item.createdAt = stamp(id);
    meta.set(id, {
      kind: "follow-up",
      shownP: row.job.followUpDate == null ? "" : String(row.job.followUpDate),
      shownR: row.job.lastHeardFrom == null ? "" : String(row.job.lastHeardFrom),
      index: row.index,
    });
    return item;
  }

  function letGoItem(row, sid, nowMs, skips) {
    var id = "let-go:" + row.identity;
    var item = base(id, "let-go", row, sid, row.postingId || row.identity);
    var applied = Date.parse(String(row.job.appliedDate || ""));
    var days = isFinite(applied) ? Math.max(0, Math.round((nowMs - applied) / 86400000)) : null;
    item.summary = days == null ? "No reply since you applied." : "Applied " + days + " days ago. No reply.";
    if (days != null) item.facts = { daysSinceApplied: days };
    item.approveLabel = "Let it go";
    item.approveEffect = "Moves this role to Passed in your Sheet. You can undo it right after. Nothing is sent.";
    item.verbs = ["approve", "skip"];
    if (skips[id] === localDay(nowMs)) {
      item.state = "skipped";
      item.verbs = ["restore"];
    }
    item.createdAt = stamp(id);
    meta.set(id, { kind: "let-go", index: row.index });
    return item;
  }

  /* The same rules W2's ownership uses (today-data.js classify and
     dawn-data.js isColdApplication), read through their public functions,
     so a row is in the inbox exactly when the Sheet-only sections would
     have shown it as a follow-up or a let-go. */
  function peopleKind(job, nowMs) {
    var today = todayData();
    if (!job || job.dismissedAt || !today || typeof today.nextStepFor !== "function") return null;
    var step = today.nextStepFor(job, { now: nowMs });
    if (step) return step.reason === "follow-up" || step.reason === "due" ? { kind: "follow-up", verdict: step } : null;
    var dawn = dawnData();
    if (!dawn || typeof dawn.isColdApplication !== "function") return null;
    var reply = String(job.responseFlag || "").trim().toLowerCase();
    var cold = dawn.isColdApplication({
      stage: stageKey(job.status),
      appliedDate: job.appliedDate,
      followUpDate: job.followUpDate,
      lastContact: job.lastHeardFrom,
      responseFlag: reply === "yes" || reply === "y" ? "Yes" : "",
      dismissedAt: job.dismissedAt,
    }, new Date(nowMs));
    return cold ? { kind: "let-go" } : null;
  }

  function build() {
    if (!signedIn()) {
      publish(signedOutState());
      return;
    }
    var sid = currentSheetId();
    var nowMs = Date.now();
    var index = rowIndex();
    var items = [];
    var claimed = new Set();
    meta = new Map();

    if (server && serverFor === sid) {
      (server.items || []).forEach(function (s) {
        var shared = s && index.ambiguous.get(s.roleId);
        if (shared) {
          var open = shared.filter(function (r) {
            var key = stageKey(r.job && r.job.status);
            return r.job && !r.job.dismissedAt && (key === "new" || key === "researching");
          });
          if (open.length) items.push(ambiguousItem(s, shared, sid));
          return;
        }
        var row = s && index.byRole.get(s.roleId);
        if (!row || !row.job || row.job.dismissedAt) return;
        var stage = stageKey(row.job.status);
        if (stage !== "new" && stage !== "researching") return;
        if (claimed.has(row.index)) return;
        claimed.add(row.index);
        items.push(sameRole(s, row) ? applicationItem(s, row, sid) : mismatchItem(s, row, sid));
      });
    }

    var skips = sid ? readSkips(sid) : {};
    var people = [];
    index.rows.forEach(function (row) {
      /* A row listed twice cannot be told apart by any save, so it stays in
         its Sheet-only section, which already says so. */
      if (!row.job || !row.ref || !row.identity || row.duplicate || claimed.has(row.index)) return;
      /* With the workflow script loaded the morning page matches items to
         rows by posting id; a row without one would be drawn twice. */
      if (workflow() && !row.postingId) return;
      var found;
      try { found = peopleKind(row.job, nowMs); } catch (_) { found = null; }
      if (!found) return;
      people.push(found.kind === "follow-up"
        ? followUpItem(row, sid, found.verdict, nowMs, skips)
        : letGoItem(row, sid, nowMs, skips));
    });
    items = items.concat(people);

    /* A remembered approval stays only while the helper still shows that
       attempt and handoff for the card; a workflow refresh that shows another
       one forgets it (W1 B8). */
    var current = new Set();
    items.forEach(function (it) {
      var m = meta.get(it.id);
      if (m && typeof m.approval === "string") current.add(it.id + ":approve:" + m.approval);
    });
    Array.from(settled.keys()).forEach(function (key) {
      if (key.indexOf(":approve:") > 0 && !current.has(key)) settled.delete(key);
    });

    var next = { status: "ready", applications: serverStatus, items: items };
    if (!sid) {
      next.status = "unavailable";
      next.reason = "Connect your Sheet to see what is ready.";
      next.items = [];
    } else if (!rowsLoaded() && !jobs().length) {
      next.status = "loading";
    } else if (serverStatus !== "ok" && serverReason) {
      next.reason = serverReason;
    }
    var updated = server && serverFor === sid ? iso(server.generatedAt) : undefined;
    next.updatedAt = updated || nowIso();
    var run = server && serverFor === sid && server.run ? (server.run.active || server.run.last) : null;
    if (run) next.lastRun = lastRunOf(run);
    publish(next);
  }

  function lastRunOf(run) {
    var count = function (v) { return Number.isInteger(v) && v >= 0 ? v : 0; };
    var status = "ok";
    if (run.state === "running") status = "running";
    else if (run.state === "timed_out") status = "failed";
    else if (run.state === "stopped" || count(run.needsYou) || count(run.notReached) || count(run.failed)) {
      status = count(run.researched) || count(run.drafted) ? "partial" : "failed";
    }
    var out = {
      status: status,
      found: count(run.found),
      researched: count(run.researched),
      drafted: count(run.drafted),
    };
    if (iso(run.startedAt)) out.startedAt = run.startedAt;
    if (iso(run.finishedAt)) out.finishedAt = run.finishedAt;
    if (typeof run.message === "string" && run.message.trim()) out.message = run.message.trim();
    return out;
  }

  /* jobRef carries the live job object; the change test compares what a
     renderer would draw, not that object. */
  function signatureOf(value) {
    return JSON.stringify(value, function (key, v) {
      if (key === "jobRef" && v && typeof v === "object") return [v.sid, v.key, v.row];
      if (key === "updatedAt") return undefined;
      return v;
    });
  }

  function publish(next) {
    state = next;
    var sig = signatureOf(next);
    if (sig === signature) return;
    signature = sig;
    emit(EVENT, { status: next.status, count: next.items.length });
  }

  /* ---------------- refresh ---------------- */

  async function loadServer(sid) {
    var mine = session;
    if (!signedIn()) {
      server = null;
      serverFor = "";
      serverStatus = "unavailable";
      serverReason = SIGNED_OUT;
      return;
    }
    /* The helper keeps what it prepared per Sheet, not per Google account.
       It is read only once this session has read the Sheet itself, so a
       sign-in as someone without access to the configured Sheet sees none
       of it (W1 B5). */
    if (!rowsLoaded()) {
      server = null;
      serverFor = "";
      serverStatus = "unavailable";
      serverReason = "";
      return;
    }
    var wf = workflow();
    if (!sid || !wf || !wf.enabled() || typeof wf.apiBase !== "function") {
      server = null;
      serverFor = sid;
      serverStatus = "unavailable";
      serverReason = HELPER_OFF;
      return;
    }
    try {
      var answer = await api("GET", "/inbox?sheetId=" + encodeURIComponent(sid));
      if (mine !== session || !signedIn() || sid !== currentSheetId()) return;
      server = answer && Array.isArray(answer.items) ? answer : { items: [], run: null };
      serverFor = sid;
      serverStatus = "ok";
      serverReason = "";
    } catch (err) {
      if (mine !== session || !signedIn() || sid !== currentSheetId()) return;
      /* Keep nothing from another moment: a stale "ready" card is worse than none. */
      server = null;
      serverFor = sid;
      serverStatus = err.code === "helper_down" || err.code === "workflow_disabled" ? "unavailable" : "failed";
      serverReason = serverStatus === "failed"
        ? "Prepared applications did not load: " + err.message
        : err.message;
    }
  }

  function refresh() {
    if (refreshing) {
      again = true;
      return refreshing;
    }
    var mine = session;
    refreshing = (async function () {
      do {
        again = false;
        /* Every refresh path (a Sheet load, jb:workflow:changed, the poll,
           a tap) stops here while signed out (W1 B5). */
        if (!signedIn()) {
          publish(signedOutState());
          return;
        }
        var sid = currentSheetId();
        /* Another Sheet: nothing this page learned about the last one applies. */
        if (sid !== lastSheet) {
          forget();
          lastSheet = sid;
          mine = session;
        }
        await loadServer(sid);
        if (mine !== session || !signedIn()) return;
        build();
        await sendCandidates(sid);
      } while (again && mine === session);
    })().catch(function (err) {
      if (mine !== session) return;
      try { console.warn("[JobBoredInbox] refresh failed", err); } catch (_) {}
      publish({ status: "failed", reason: "Couldn't load what's ready. Try again.", applications: serverStatus, items: [] });
    }).finally(function () {
      refreshing = null;
      if (mine === session) schedulePoll();
    });
    return refreshing;
  }

  /** Drop everything held for the current Sheet and session. */
  function forget() {
    session += 1;
    server = null;
    serverFor = "";
    serverStatus = "unavailable";
    serverReason = "";
    meta = new Map();
    firstSeen.clear();
    settled.clear();
    moved.clear();
    flights.clear();
    candidatesSent = "";
    again = false;
    if (pollTimer !== null && typeof root.clearTimeout === "function") root.clearTimeout(pollTimer);
    pollTimer = null;
  }

  /** Sign-out (auth-session.js): the inbox keeps no card, run or log, and
   *  answers still on their way are dropped (W1 B5). */
  function clearPrivateState() {
    signedOut = true;
    forget();
    refreshing = null;
    loadedSheet = "";
    lastSheet = "";
    signature = "";
    serverReason = SIGNED_OUT;
    forgetSkips();
    var wf = root.JBRoleWorkflow;
    if (wf && typeof wf.forgetActions === "function") wf.forgetActions(APPROVAL_PREFIX);
    publish(signedOutState());
    emit("jb:inbox:reset", {});
  }

  /* Today's skips name roles (their link, or Title and Company); a signed-out
     browser keeps none. */
  function forgetSkips() {
    var store = root.localStorage;
    if (!store) return;
    try {
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        if (key && key.indexOf(SKIP_PREFIX) === 0) keys.push(key);
      }
      keys.forEach(function (key) { store.removeItem(key); });
    } catch (_) {}
  }

  function schedulePoll() {
    if (pollTimer || typeof root.setTimeout !== "function") return;
    var active = server && server.run && server.run.active && server.run.active.state === "running";
    if (!active) return;
    pollTimer = root.setTimeout(function () {
      pollTimer = null;
      if (root.document && root.document.hidden) { schedulePoll(); return; }
      void refresh();
    }, ACTIVE_POLL_MS);
  }

  /* The unattended run works only from rows the page sent (it never reads
     the Sheet itself), so the page sends them whenever they changed. */
  function candidateRows() {
    var wf = workflow();
    return rowIndex().rows.filter(function (row) { return row.job && row.roleId; }).map(function (row) {
      var job = row.job;
      return {
        roleId: row.roleId,
        title: String(job.title || ""),
        company: String(job.company || ""),
        url: String(job.link || job.url || ""),
        stage: wf && typeof wf.stageOf === "function" ? wf.stageOf(job.status) : String(job.status || ""),
        fitScore: typeof job.fitScore === "number" ? job.fitScore : null,
        favorite: !!job.favorite,
        dateFound: String(job.dateFoundRaw || ""),
        dismissed: !!job.dismissedAt,
        location: String(job.location || ""),
        source: String(job.source || ""),
      };
    }).slice(0, 2000);
  }

  async function sendCandidates(sid, force) {
    if (!signedIn() || !sid || serverStatus !== "ok" || (!rowsLoaded() && !jobs().length)) return { ok: false };
    var rows = candidateRows();
    var sig = sid + "\n" + JSON.stringify(rows);
    if (!force && sig === candidatesSent) return { ok: true };
    try {
      await api("PUT", "/autopilot/candidates", { sheetId: sid, rows: rows });
      candidatesSent = sig;
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  /* ---------------- acting ---------------- */

  function findItem(itemId) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === itemId) return state.items[i];
    }
    return null;
  }

  function act(itemId, verb, payload) {
    if (!signedIn()) return Promise.resolve(fail(SIGNED_OUT));
    var item = findItem(String(itemId || ""));
    if (!item) return Promise.resolve(fail("That is no longer in your list. Refresh, then try again."));
    /* A repeated tap on something already done gets the same answer, even
       after the card changed to show it done. */
    var done = settled.get(settledKey(item, verb));
    if (done) return Promise.resolve(done);
    if (item.verbs.indexOf(verb) === -1) return Promise.resolve(fail("That is not something you can do with this item."));
    var key = item.sheetId + ":" + item.roleId;
    var flight = flights.get(key);
    if (flight) {
      return flight.itemId === item.id && flight.verb === verb
        ? flight.promise
        : Promise.resolve(fail("Still saving the last change for this role."));
    }
    var mine = session;
    var promise = perform(item, verb, payload || {})
      .catch(function (err) {
        try { console.warn("[JobBoredInbox] " + verb + " failed", err); } catch (_) {}
        return fail("That did not save. Nothing changed.");
      })
      .then(function (result) {
        if (mine !== session) {
          /* Answered after a sign-out or a Sheet change: remember nothing of it. */
          Array.from(settled.keys()).forEach(function (k) { if (k.indexOf(item.id + ":") === 0) settled.delete(k); });
          return fail("You signed out or changed Sheets before this finished. Check the role in your Sheet.");
        }
        flights.delete(key);
        return result;
      });
    flights.set(key, { itemId: item.id, verb: verb, promise: promise });
    return promise;
  }

  function perform(item, verb, payload) {
    var mark = meta.get(item.id) || {};
    if (item.kind === "application") return actApplication(item, verb, mark, payload);
    if (verb === "skip" || verb === "restore") return Promise.resolve(skipPerson(item, verb === "skip"));
    if (item.kind === "follow-up") return markFollowUpDone(item, mark);
    return letGo(item);
  }

  function liveJobOf(item) {
    var index = liveIndexOf(item.jobRef);
    var job = index >= 0 ? jobs()[index] : null;
    return job ? { index: index, job: job } : null;
  }

  /** New to Researching through the one stage-move path, at most once per role. */
  async function moveToResearching(item) {
    var key = item.sheetId + ":" + item.roleId;
    var live = liveJobOf(item);
    if (!live) return fail("This role is not in your Pipeline right now. Refresh, then try again.");
    if (moved.has(key) || stageKey(live.job.status) !== "new") return { ok: true, index: live.index };
    var adapter = root.JobBoredPipelineTransitionAdapter;
    if (!adapter || typeof adapter.move !== "function") return fail("Couldn't move this role here. Use the Pipeline board.");
    var result = await adapter.move({
      jobKey: String(live.index),
      jobRef: item.jobRef,
      fromStage: "new",
      toStage: "researching",
      source: "inbox",
      announce: false,
      handOff: false,
    });
    if (!result || !result.ok) {
      return fail((result && result.message) || "Couldn't move this role to Researching. Nothing changed.");
    }
    moved.add(key);
    /* Hand the move to the workflow before opening the dossier, bounded so
       a slow helper never leaves the tap without an answer. */
    var wf = workflow();
    if (wf && typeof wf.sync === "function") {
      var timer = null;
      await Promise.race([
        Promise.resolve(wf.sync()).catch(function () {}),
        new Promise(function (resolve) { timer = root.setTimeout(resolve, SYNC_WAIT_MS); }),
      ]);
      if (timer !== null && typeof root.clearTimeout === "function") root.clearTimeout(timer);
    }
    var after = liveJobOf(item);
    return { ok: true, index: after ? after.index : live.index };
  }

  function openRole(index, tab) {
    var flowing = root.JobBoredFlowing;
    var open = flowing && flowing.openRole;
    if (!open || typeof open.set !== "function" || index < 0) return false;
    var jobKey = String(index);
    open.set(jobKey);
    if (tab) {
      /* role-case.js waits for that role's tabbed page for a short while. */
      root.setTimeout(function () {
        emit("jb:role:action", { action: "show-tab", tab: tab, jobKey: jobKey });
      }, 0);
    }
    return true;
  }

  async function actApplication(item, verb, mark, payload) {
    if (mark.ambiguous && verb !== "skip" && verb !== "restore") {
      return fail("Two rows in your Sheet share this posting link. Fix that in your Sheet, then refresh.");
    }
    if (mark.mismatch && verb !== "skip" && verb !== "restore") {
      return fail("Your Sheet row for this posting names another role. Check it in your Sheet, then refresh. Nothing was recorded.");
    }
    if (verb === "skip" || verb === "restore") {
      await api("POST", "/inbox/decisions", {
        sheetId: item.sheetId,
        itemId: item.id,
        decision: verb === "skip" ? "skipped" : "restored",
        basis: "",
      });
      await refresh();
      return { ok: true, message: verb === "skip" ? "Skipped. Its documents are kept." : "Restored." };
    }
    var stay = verb === "edit" && item.state !== "ready";
    var moveResult = stay ? (function () {
      var live = liveJobOf(item);
      return live ? { ok: true, index: live.index } : fail("This role is not in your Pipeline right now. Refresh, then try again.");
    })() : await moveToResearching(item);
    if (!moveResult.ok) return moveResult;
    if (verb === "approve" && mark.approve) return recordApproval(item, mark.approve, moveResult.index);
    if (verb === "approve" && mark.useDocuments) {
      var version = mark.server && mark.server.packet && mark.server.packet.version;
      if (!version) return fail("These documents are no longer current. Refresh, then try again.");
      await api("POST", "/inbox/decisions", {
        sheetId: item.sheetId, itemId: item.id, decision: "approved", basis: version,
      });
      await refresh();
      return { ok: true, message: "These are the documents you will use. Download them from the role. Nothing was sent." };
    }
    var tab = verb === "approve" ? mark.reviewTab : (payload.tab === "application" || payload.tab === "drafts" ? payload.tab : item.editTab);
    var opened = openRole(moveResult.index, tab);
    void refresh();
    if (!opened) return { ok: true, message: "Moved to Researching. Open it from Pipeline to review it. Nothing was sent." };
    return { ok: true, message: tab === "application" ? "Opened Application prep. Nothing was sent." : "Opened the role. Nothing was sent." };
  }

  /* The fixed id makes a repeated tap, or the same tap after a reload, a
     duplicate the outbox and the helper both refuse to count twice. */
  async function approvalActionId(sid, roleId, version, attemptId) {
    /* Bound to the Applying attempt too: after a cancel, a new attempt with
       an identical handoff is a new approval, not a duplicate (W1 B8). */
    var input = [sid, roleId, version].concat(attemptId ? [attemptId] : []).join("\n");
    var subtle = root.crypto && root.crypto.subtle;
    if (subtle && typeof subtle.digest === "function" && typeof root.TextEncoder === "function") {
      try {
        var bytes = new Uint8Array(await subtle.digest("SHA-256", new root.TextEncoder().encode(input)));
        var hex = "";
        for (var i = 0; i < 16; i++) hex += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
        return APPROVAL_PREFIX + hex;
      } catch (_) {}
    }
    /* No Web Crypto (an old or test page): four FNV-1a passes, still fixed. */
    var out = "";
    for (var seed = 0; seed < 4; seed++) {
      var h = (0x811c9dc5 ^ seed) >>> 0;
      for (var j = 0; j < input.length; j++) {
        h ^= input.charCodeAt(j);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      out += ("0000000" + h.toString(16)).slice(-8);
    }
    return APPROVAL_PREFIX + out;
  }

  var REQUEST_REASONS = {
    workflow_disabled: HELPER_OFF,
    missing_role: "This role is not in your Pipeline right now. Refresh, then try again.",
    write_uncertain: "The last save for this role is not confirmed yet. Refresh, then try again.",
    outbox_unavailable: "This browser could not hold the approval. Nothing was recorded.",
  };

  /** Decision D-1: the role is at Researching; record the form's permissions once. */
  async function recordApproval(item, approve, index) {
    var wf = workflow();
    if (!wf || !wf.enabled() || typeof wf.request !== "function") return fail(HELPER_OFF);
    /* The request posts the snapshot of the row at `index`: it must be the
       role this card showed, whose handoff it carries (W1 B4). The identity
       captured when the card was drawn and the attempt it showed go with it,
       so the helper refuses the approval if its stored role is another one. */
    var job = jobs()[index];
    var shown = approve.identity;
    if (!job || identityText(job.title) !== identityText(shown.title) || identityText(job.company) !== identityText(shown.company) ||
        (typeof wf.roleIdFor === "function" && wf.roleIdFor(job) !== item.roleId)) {
      return fail("This role changed in your Sheet. Refresh, then try again. Nothing was recorded.");
    }
    var actionId = await approvalActionId(item.sheetId, item.roleId, approve.version, approve.attemptId);
    var input = {
      version: approve.version, grants: approve.grants.slice(),
      identity: { title: shown.title, company: shown.company, url: shown.url },
    };
    if (approve.attemptId) input.attemptId = approve.attemptId;
    var result = await wf.request(index, "approval", input, { actionId: actionId });
    if (!result || !result.ok) {
      return fail(REQUEST_REASONS[result && result.code] || "The approval was not recorded. Open the role to see why.");
    }
    return confirmApproval(item, approve, actionId);
  }

  /** "Approved" only once the helper has recorded this approval (W1 B8). A
   *  request the outbox queued is still "Saving"; a refusal is the answer. */
  async function confirmApproval(item, approve, actionId) {
    var wf = workflow();
    if (wf && typeof wf.sync === "function") {
      var timer = null;
      await Promise.race([
        Promise.resolve(wf.sync(item.sheetId)).catch(function () {}),
        new Promise(function (resolve) { timer = root.setTimeout(resolve, SYNC_WAIT_MS); }),
      ]);
      if (timer !== null && typeof root.clearTimeout === "function") root.clearTimeout(timer);
    }
    var queued = wf && typeof wf.actionState === "function" ? wf.actionState(actionId) : null;
    if (queued && queued.status === "failed") {
      void refresh();
      return fail("The approval was not recorded: " + text(queued.error, "the helper refused it.") + " Nothing was sent.");
    }
    if (!queued) {
      await loadServer(item.sheetId);
      build();
      var items = (server && serverFor === item.sheetId && server.items) || [];
      var recorded = items.some(function (s) {
        return s && s.roleId === item.roleId && s.state === "approved" && s.approval && s.approval.version === approve.version &&
          (!approve.attemptId || (s.handoff && s.handoff.attemptId === approve.attemptId));
      });
      if (recorded) {
        var answer = { ok: true, message: "Approved. A helper you start can fill in the form; it stops before Submit. Nothing was sent." };
        settled.set(item.id + ":approve:" + approvalKey(approve.attemptId, approve.version), answer);
        return answer;
      }
    }
    void refresh();
    return { ok: true, pending: true, message: "Saving your approval. It shows as approved once JobBored records it. Nothing was sent." };
  }

  function skipPerson(item, skip) {
    var skips = readSkips(item.sheetId);
    if (skip) skips[item.id] = localDay(Date.now());
    else delete skips[item.id];
    if (!writeSkips(item.sheetId, skips)) return fail("This browser could not remember that. Nothing changed.");
    build();
    return { ok: true, message: skip ? "Hidden until tomorrow. Nothing was saved to your Sheet." : "Restored." };
  }

  async function markFollowUpDone(item, mark) {
    var sw = sheetsWrite();
    if (!sw || typeof sw.commitRow !== "function" || !item.jobRef) {
      return fail("Couldn't save to your Sheet from here. Use the Pipeline board.");
    }
    var nowMs = Date.now();
    var nextMs = addDays(nowMs, NEXT_FOLLOW_UP_DAYS);
    var result = await sw.commitRow(item.jobRef, {
      set: { R: localDay(nowMs), P: localDay(nextMs) },
      /* Every cell Done writes, as the card saw it: a change to either in
         the Sheet since refuses the save, so newer contact history stays (W1 B9). */
      expect: { P: mark.shownP || "", R: mark.shownR || "" },
      // RAW keeps stored values in the form the page shows, as Today's Done does.
      valueInputOption: "RAW",
    });
    if (!result || !result.ok) return fail((result && result.message) || "That did not save. Nothing changed.");
    var answer = { ok: true, message: "Saved. Next follow-up " + shortDay(nextMs) + "." };
    settled.set(item.id + ":approve", answer);
    var index = liveIndexOf(item.jobRef);
    emit("jb:write:succeeded", { jobKey: index >= 0 ? index : null, kind: "heardBack", source: "inbox" });
    emit("jb:write:succeeded", { jobKey: index >= 0 ? index : null, kind: "followupAt", source: "inbox" });
    build();
    return answer;
  }

  async function letGo(item) {
    var sw = sheetsWrite();
    var adapter = root.JobBoredPipelineTransitionAdapter;
    if (!sw || typeof sw.checkRow !== "function" || !adapter || typeof adapter.move !== "function" || !item.jobRef) {
      return fail("Couldn't move this role here. Use the Pipeline board.");
    }
    /* The Sheet, not the page's copy, decides: still Applied, still no
       follow-up date. */
    var check = await sw.checkRow(item.jobRef, { P: "" });
    if (!check || !check.ok) {
      return fail(check && check.code === "changed"
        ? "It has a follow-up date in your Sheet now, so nothing changed."
        : (check && check.message) || "Couldn't read your Sheet. Nothing changed.");
    }
    var stage = stageKey(check.cells && check.cells[12]);
    if (stage !== "applied") return fail("It is no longer Applied in your Sheet, so nothing changed.");
    var index = liveIndexOf(item.jobRef);
    if (index < 0) return fail("This role is not in your Pipeline right now. Refresh, then try again.");
    var result = await adapter.move({
      jobKey: String(index),
      jobRef: item.jobRef,
      fromStage: "applied",
      toStage: "passed",
      source: "inbox",
      announce: false,
      handOff: false,
    });
    if (!result || !result.ok) return fail((result && result.message) || "Couldn't move it to Passed. Nothing changed.");
    var answer = { ok: true, message: "Moved to Passed. Nothing was sent." };
    if (typeof result.undo === "function") answer.undo = undoLetGo(item, result.undo);
    settled.set(item.id + ":approve", answer);
    build();
    return answer;
  }

  /** Undo puts the role back only while the Sheet still shows it as Passed. */
  function undoLetGo(item, undo) {
    var used = null;
    return function () {
      if (used) return used;
      used = (async function () {
        var check = await sheetsWrite().checkRow(item.jobRef, {});
        if (!check || !check.ok || stageKey(check.cells && check.cells[12]) !== "passed") {
          used = null;
          return fail("It changed in your Sheet since, so nothing was undone.");
        }
        var res = await undo();
        if (!res || !res.ok) {
          used = null;
          return fail("Couldn't undo. The Sheet did not accept the change.");
        }
        settled.delete(item.id + ":approve");
        build();
        return { ok: true };
      })();
      return used;
    };
  }

  /* ---------------- run controls (drawn by inbox-controls.js) ---------------- */

  async function prepareNow() {
    if (!signedIn()) return fail(SIGNED_OUT);
    if (!rowsLoaded()) return fail(SHEET_FIRST);
    var sid = currentSheetId();
    if (!sid) return fail("Connect your Sheet first.");
    try {
      if (serverStatus !== "ok") await loadServer(sid);
      var sent = await sendCandidates(sid, true);
      if (!sent.ok) return fail(sent.reason || serverReason || HELPER_DOWN);
      var answer = await api("POST", "/autopilot/runs", { trigger: "manual", sheetId: sid });
      await refresh();
      if (answer && answer.skipped) return { ok: false, reason: text(answer.reason, "Nothing needed preparing.") };
      return { ok: true, message: (answer && answer.run && answer.run.message) || "Started." };
    } catch (err) {
      return fail(err.message);
    }
  }

  async function getRunLog(runId) {
    /* Only this Sheet's log, and only for this session (W1 B5). */
    var mine = session;
    if (!signedIn()) return fail(SIGNED_OUT);
    if (!rowsLoaded()) return fail(SHEET_FIRST);
    var sid = currentSheetId();
    if (!sid) return fail("Connect your Sheet first.");
    var scope = "sheetId=" + encodeURIComponent(sid);
    try {
      var path = runId ? "/autopilot/runs/" + encodeURIComponent(runId) + "?" + scope : "/autopilot/runs?limit=1&" + scope;
      var answer = await api("GET", path);
      if (!runId) {
        var last = answer && answer.runs && answer.runs[0];
        if (!last) return mine === session ? { ok: true, run: null, events: [] } : fail("Signed out.");
        answer = await api("GET", "/autopilot/runs/" + encodeURIComponent(last.id) + "?" + scope);
      }
      if (mine !== session || !signedIn() || sid !== currentSheetId()) return fail("The Sheet or sign-in changed. Open the log again.");
      return { ok: true, run: answer.run, roles: answer.roles || [], events: answer.events || [] };
    } catch (err) {
      return fail(err.message);
    }
  }

  async function getSettings() {
    if (!signedIn()) return fail(SIGNED_OUT);
    try {
      var answer = await api("GET", "/autopilot/settings");
      return { ok: true, settings: answer.settings };
    } catch (err) {
      return fail(err.message);
    }
  }

  async function setNightly(on) {
    if (!signedIn()) return fail(SIGNED_OUT);
    try {
      var answer = await api("PUT", "/autopilot/settings", { nightly: !!on });
      emit(EVENT, { status: state.status, count: state.items.length, settings: true });
      return { ok: true, settings: answer.settings };
    } catch (err) {
      return fail(err.message);
    }
  }

  /* ---------------- wiring ---------------- */

  function onRowsLoaded(event) {
    /* A load announced while signed out is not this session's read of the
       Sheet, and must not open the helper to the next sign-in (W1 B5). */
    if (!signedIn()) return;
    /* Only the Sheet the load read, while it is still the one configured:
       a late read of the old Sheet must not open the new one (WAVE8 item 3). */
    var read = event && event.detail && event.detail.sheetId;
    var sid = currentSheetId().trim();
    if (typeof read === "string" && sid && read.trim() === sid) loadedSheet = sid;
    moved.clear();
    settled.clear();
    void refresh();
  }

  var doc = root.document;
  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("jb:data:loaded", onRowsLoaded);
    /* A move, a save or an undo anywhere can add or close a follow-up or a
       let-go; rebuilding from the held answer costs no request. */
    doc.addEventListener("jb:write:succeeded", function () { build(); });
    doc.addEventListener("jb:workflow:changed", function () { void refresh(); });
    /* Today's skips became readable (the account was learned) or were deleted. */
    doc.addEventListener("jb:owner:changed", function () { build(); });
  }

  root.JobBoredInbox = {
    version: 1,
    getState: function () { return state; },
    refresh: refresh,
    act: act,
    clearPrivateState: clearPrivateState,
    /* Not part of the card contract: what inbox-controls.js needs. */
    runs: {
      available: function () { return signedIn() && serverStatus === "ok"; },
      unavailableReason: function () {
        if (!signedIn()) return SIGNED_OUT;
        return serverStatus === "ok" ? "" : serverReason || HELPER_DOWN;
      },
      prepareNow: prepareNow,
      getRunLog: getRunLog,
      getSettings: getSettings,
      setNightly: setNightly,
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
