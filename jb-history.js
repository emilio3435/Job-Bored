/* jb-history.js — a dated, Sheet-scoped log of stage moves, kept in this
   browser (STEP lane A, spec §A, §0.3).

   What it records: every confirmed stage move, from the jb:write:succeeded
   event (kind "pipeline:move") its emitters send: pipeline-transition-adapter.js
   (settleSuccess, undo), flowing-writes.js (moveStage fallback) and
   sheets-writeback.js (emitPipelineMoveSucceeded); and a Passed written as a
   Status cell (kind "passed", flowing-writes.js writeColumn) when it carries a
   moveId and a toStageKey. Never jb:write:incident.
   The emitters add, through moveFields() below:
     sheetId       the Sheet the write went to, pinned at write time
     roleKey       sheets-writeback.js historyKeyOf(job): "link::<url>",
                   "synthetic::<company>::<title>::<date found>" or a
                   workflow role id
     rekeyFrom     optional: the role's previous roleKey when this write
                   gave it a Workflow ID; its entries move to roleKey
     fromStageKey, toStageKey   canonical stage-registry keys
     moveId        newMoveId(), unique per confirmed move
     undoOf        on an Undo, the moveId it reverses
   A move without sheetId, roleKey or moveId is not recorded.

   Stored: localStorage["jb-history:<sheetId>"] =
     { v: 1, startedAt, droppedThrough, latest,
       log: [{ k, f, t, at, id }],          newest 2,000 kept
       firsts: { "phone-screen"|"interviewing"|"offer": { k, at, id } } }
   A firsts entry { unknown: true } means an Undo removed a first that had
   aged out of the log: no first is claimed for that kind again.
   k is a hash of roleKey: no titles or company names are stored. firsts is
   never dropped by the cap; droppedThrough is the newest dropped instant.

   It records what happens from now on and cannot know what happened before
   startedAt. Nothing records or reads without a live session (body.jb-authed
   and a token, the toys' rule); readers get the open Sheet's log only.
   Classic script, throws nothing outward, no network, no Sheet write. */
(function (root) {
  "use strict";
  if (!root) return;
  var doc = root.document;
  var STORE = "jb-history";
  var CAP = 2000;
  var FIRST_KINDS = ["phone-screen", "interviewing", "offer"];
  /* Forward order for "moved into": a move is forward when it lands later in
     this list than where it came from. Closed stages are not on it. */
  var FORWARD = { "new": 0, researching: 1, applying: 2, applied: 3, "phone-screen": 4, interviewing: 5, offer: 6 };

  function warn(err) {
    try { root.console && root.console.warn("[jb-history]", err); } catch (_) { /* */ }
  }
  function safe(fn, fallback) {
    return function () {
      try { return fn.apply(this, arguments); } catch (err) { warn(err); return typeof fallback === "function" ? fallback() : fallback; }
    };
  }

  /** One small function for every emitter (this lane's and the Daily Brief
   *  session's): a unique id for one confirmed move. */
  function newMoveId() {
    var rand = "";
    try {
      var c = root.crypto;
      if (c && typeof c.getRandomValues === "function") {
        var a = new Uint32Array(2);
        c.getRandomValues(a);
        rand = a[0].toString(36) + a[1].toString(36);
      }
    } catch (_) { rand = ""; }
    if (!rand) rand = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return "mv-" + Date.now().toString(36) + "-" + rand;
  }

  /** Canonical stage key ("Phone Screen" -> "phone-screen"), or "". */
  function stageKey(value) {
    if (value == null) return "";
    var reg = root.JobBoredStages;
    if (reg && typeof reg.toKey === "function") {
      var k = reg.toKey(value);
      if (k) return k;
    }
    var s = String(value).trim().toLowerCase().replace(/[\s_]+/g, "-");
    if (s === "phone" || s === "phonescreen") return "phone-screen";
    if (s === "interview") return "interviewing";
    if (s === "discovered") return "new";
    return s;
  }

  /** The fields every emitter adds to a confirmed move's event detail. */
  function moveFields(input) {
    var i = input || {};
    var out = { moveId: newMoveId() };
    var sid = typeof i.sheetId === "string" ? i.sheetId.trim() : "";
    var rk = typeof i.roleKey === "string" ? i.roleKey : "";
    if (sid) out.sheetId = sid;
    if (rk) out.roleKey = rk;
    var rf = typeof i.rekeyFrom === "string" ? i.rekeyFrom : "";
    if (rf && rk && rf !== rk) out.rekeyFrom = rf;
    var f = stageKey(i.fromStage);
    var t = stageKey(i.toStage);
    if (f) out.fromStageKey = f;
    if (t) out.toStageKey = t;
    if (i.undoOf) out.undoOf = String(i.undoOf);
    return out;
  }

  /* cyrb53: a stable, opaque key for a roleKey (no titles or companies stored). */
  function hashKey(str) {
    var s = String(str);
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return "r" + (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
  }

  function localDate(ms) {
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function authed() {
    var b = doc && doc.body;
    if (!(b && b.classList && typeof b.classList.contains === "function" && b.classList.contains("jb-authed"))) return false;
    try {
      var api = root.JobBored;
      return !!(api && typeof api.getAccessToken === "function" && api.getAccessToken());
    } catch (_) { return false; }
  }
  function openSheetId() {
    try {
      var api = root.JobBored;
      var id = api && typeof api.getSheetId === "function" ? api.getSheetId() : "";
      return typeof id === "string" ? id.trim() : "";
    } catch (_) { return ""; }
  }
  function storeKey(id) { return STORE + ":" + id; }
  function read(id) {
    try {
      var raw = root.localStorage && root.localStorage.getItem(storeKey(id));
      var s = raw ? JSON.parse(raw) : null;
      if (!s || s.v !== 1 || !Array.isArray(s.log) || typeof s.startedAt !== "number") return null;
      if (!s.firsts || typeof s.firsts !== "object") s.firsts = {};
      return s;
    } catch (_) { return null; }
  }
  function write(id, s) {
    try { root.localStorage.setItem(storeKey(id), JSON.stringify(s)); return true; } catch (_) { return false; }
  }
  function fresh(now) {
    return { v: 1, startedAt: now, droppedThrough: null, latest: null, log: [], firsts: {} };
  }
  /** Begin this Sheet's log now if it has none (only with a live session). */
  function ensure(id, now) {
    var s = read(id);
    if (s) return s;
    s = fresh(now);
    write(id, s);
    return s;
  }

  /* STEP F: the role's identity changed (a Workflow ID was assigned):
     its earlier entries move from the old key to the new one. */
  function rekey(s, fromKey, toKey) {
    var a = hashKey(fromKey), b = hashKey(toKey);
    s.log.forEach(function (e) { if (e.k === a) e.k = b; });
    Object.keys(s.firsts).forEach(function (kind) { if (s.firsts[kind] && s.firsts[kind].k === a) s.firsts[kind].k = b; });
  }

  function recomputeFirst(s, kind) {
    var best = null;
    s.log.forEach(function (e) { if (e.t === kind && (!best || e.at < best.at)) best = e; });
    if (best) s.firsts[kind] = { k: best.k, at: best.at, id: best.id };
    else delete s.firsts[kind];
  }

  /** A confirmed stage move: kind "pipeline:move", or a Passed written as a
   *  Status cell (kind "passed", flowing-writes.js writeColumn) when it carries
   *  the move contract. Other "passed" events (no moveId, no stage) are not moves. */
  function isMove(detail) {
    if (!detail) return false;
    if (detail.kind === "pipeline:move") return true;
    return detail.kind === "passed" && !!detail.moveId && !!detail.toStageKey;
  }

  /** Pure: apply one event detail to a stored state; returns the new state. */
  function apply(state, detail, now) {
    var s = state;
    if (!isMove(detail)) return s;
    if (detail.rekeyFrom && detail.roleKey && detail.rekeyFrom !== detail.roleKey) rekey(s, detail.rekeyFrom, detail.roleKey);
    if (detail.undo) {
      if (!detail.undoOf) return s;
      var gone = null;
      s.log = s.log.filter(function (e) { if (e.id === detail.undoOf) { gone = e; return false; } return true; });
      if (gone && s.firsts[gone.t] && s.firsts[gone.t].id === gone.id) recomputeFirst(s, gone.t);
      /* STEP F: the undone move was a first that aged out of the capped log.
         An earlier entry into that stage may have been dropped too, so the
         next earliest cannot be established: no first is claimed again. */
      if (!gone) {
        FIRST_KINDS.forEach(function (kind) {
          var f = s.firsts[kind];
          if (f && f.id === detail.undoOf) {
            if (s.droppedThrough == null) recomputeFirst(s, kind);
            else s.firsts[kind] = { k: null, at: null, id: null, unknown: true };
          }
        });
      }
      return s;
    }
    if (!detail.roleKey || !detail.moveId) return s;
    var to = stageKey(detail.toStageKey || detail.toStage);
    var from = stageKey(detail.fromStageKey || detail.fromStage);
    if (!to || to === from) return s;
    for (var i = 0; i < s.log.length; i++) if (s.log[i].id === detail.moveId) return s;
    var entry = { k: hashKey(detail.roleKey), f: from, t: to, at: now, id: String(detail.moveId) };
    s.log.push(entry);
    s.latest = now;
    if (FIRST_KINDS.indexOf(to) !== -1 && (!s.firsts[to] || now < s.firsts[to].at)) {
      s.firsts[to] = { k: entry.k, at: entry.at, id: entry.id };
    }
    if (s.log.length > CAP) {
      var dropped = s.log.splice(0, s.log.length - CAP);
      dropped.forEach(function (e) {
        if (s.droppedThrough == null || e.at > s.droppedThrough) s.droppedThrough = e.at;
      });
    }
    return s;
  }

  var onWrite = safe(function (e) {
    var d = e && e.detail;
    if (!isMove(d)) return;
    if (!authed()) return;
    var id = typeof d.sheetId === "string" ? d.sheetId.trim() : "";
    if (!id) return;
    var now = Date.now();
    var s = ensure(id, now);
    write(id, apply(s, d, now));
  });

  /** The open Sheet's state, or null (no session, no Sheet, no log). */
  function current() {
    if (!authed()) return null;
    var id = openSheetId();
    return id ? read(id) : null;
  }

  var startedAt = safe(function () { var s = current(); return s ? s.startedAt : null; }, null);
  var coversSince = safe(function (ms) {
    var s = current();
    if (!s || typeof ms !== "number" || !isFinite(ms)) return false;
    if (s.startedAt > ms) return false;
    return s.droppedThrough == null || s.droppedThrough < ms;
  }, false);
  var forRole = safe(function (roleKey) {
    var s = current();
    if (!s || !roleKey) return [];
    var k = hashKey(roleKey);
    return s.log.filter(function (e) { return e.k === k; })
      .sort(function (a, b) { return a.at - b.at; })
      .map(function (e) { return { from: e.f, to: e.t, at: e.at, day: localDate(e.at), moveId: e.id }; });
  }, function () { return []; });
  var firstInto = safe(function (kind) {
    var s = current();
    var k = stageKey(kind);
    if (!s || FIRST_KINDS.indexOf(k) === -1 || !s.firsts[k] || s.firsts[k].unknown) return null;
    var f = s.firsts[k];
    return { at: f.at, day: localDate(f.at), moveId: f.id, roleKey: f.k };
  }, null);
  /** Distinct (hashed) role keys moved forward into one of stageKinds within
   *  [fromMs, toMs). A move back (offer to interviewing) or out of a closed
   *  stage is not a move into. */
  var movedInto = safe(function (stageKinds, fromMs, toMs) {
    var s = current();
    if (!s) return [];
    var kinds = (Array.isArray(stageKinds) ? stageKinds : [stageKinds]).map(stageKey);
    var seen = {};
    var out = [];
    s.log.forEach(function (e) {
      if (kinds.indexOf(e.t) === -1 || e.at < fromMs || e.at >= toMs) return;
      var fr = Object.prototype.hasOwnProperty.call(FORWARD, e.f) ? FORWARD[e.f] : null;
      if (fr == null || !(FORWARD[e.t] > fr)) return;
      if (!seen[e.k]) { seen[e.k] = true; out.push(e.k); }
    });
    return out;
  }, function () { return []; });

  /* Begin the open Sheet's log once a live session is seen. */
  var touch = safe(function () {
    if (!authed()) return;
    var id = openSheetId();
    if (id) ensure(id, Date.now());
  });

  var start = safe(function () {
    if (!doc || typeof doc.addEventListener !== "function") return;
    doc.addEventListener("jb:write:succeeded", onWrite);
    ["jb:data:loaded", "jb:pipeline:rendered"].forEach(function (n) { doc.addEventListener(n, touch); });
    touch();
  });

  var api = root.JobBoredHistory || {};
  api.ready = true;
  api.newMoveId = newMoveId;
  api.moveFields = moveFields;
  api.stageKey = stageKey;
  api.startedAt = startedAt;
  api.coversSince = coversSince;
  api.forRole = forRole;
  api.firstInto = firstInto;
  api.movedInto = movedInto;
  api.roleHash = hashKey;
  api._apply = apply;
  api._onWrite = onWrite;
  api.CAP = CAP;
  root.JobBoredHistory = api;

  start();
})(typeof window !== "undefined" ? window : null);
