/* ============================================================
   owner-records.js — whose private records these are.

   Private records kept in browser storage belong to the Google account
   that made them (autopilot WAVE8 section 2). A tab closed, a reload or
   the app quitting keeps them, so work queued while the helper was down
   is not lost; but they are drawn and posted only for the account that
   wrote them:

     - every owned record is a JSON object whose `owner` names the
       account (OWNED below lists them);
     - at boot, records with no tag (an older build's) are deleted;
     - at every sign-in, once auth-session.js has learned the account
       from Google's userinfo, records tagged for another account are
       deleted; if the account cannot be learned, every record from an
       earlier session is;
     - while nobody is signed in, read() answers nothing, so nothing is
       drawn or posted;
     - Sign out, expiry and a 401 drop them all (end()).

   Between a sign-in and Google's answer the session writes under a tag
   of its own ("s:..."), so a tap is never refused; the answer adopts
   those records for the account. A record from an earlier session stays
   unreadable until then.

   Public surface: window.JobBoredOwner = { current, known, ticket, read,
   write, begin, learn, failed, end, sweep, owns }. Fires jb:owner:changed
   on document (no detail that names the account) when records became
   readable or were deleted, so the outbox posts and the page redraws.
   Classic script, no dependencies; loaded before every module that keeps
   an owned record.
   ============================================================ */
(function (root) {
  "use strict";

  /* Every key this program or the workflow dossier writes that holds role
     text or a queued action. */
  var OWNED = [
    { prefix: "jobBored:workflowAction:v1:" }, // role-workflow.js: queued actions, with the role's snapshot
    { key: "jobBored:writeIncident:v1" },       // sheets-writeback.js: a save that landed on another row
    { key: "jb-v2-flowing-recents" },           // flowing-store.js: recently opened roles
    { prefix: "jobBored:inbox:skip:v1:" },      // inbox-data.js: today's skips, by posting link
  ];
  var EVENT = "jb:owner:changed";
  /* The preview Sheet has no Google account; its records are the preview's. */
  var PREVIEW = "p:preview";

  var account = "";  // "a:..." once Google named the signed-in account
  var session = "";  // "s:..." this sign-in's own tag until then
  var epoch = 0;     // bumped by every begin and end: a late answer names the session it was asked in
  var previewEnded = false;

  function owns(key) {
    if (!key) return false;
    for (var i = 0; i < OWNED.length; i++) {
      var rule = OWNED[i];
      if (rule.key ? key === rule.key : key.indexOf(rule.prefix) === 0) return true;
    }
    return false;
  }

  function stores() {
    var out = [];
    try { if (root.localStorage) out.push(root.localStorage); } catch (_) {}
    try { if (root.sessionStorage && root.sessionStorage !== root.localStorage) out.push(root.sessionStorage); } catch (_) {}
    return out;
  }

  function parse(raw) {
    if (raw == null) return null;
    try {
      var value = JSON.parse(raw);
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch (_) {
      return null;
    }
  }

  function tagOf(raw) {
    var value = parse(raw);
    return value && typeof value.owner === "string" ? value.owner : "";
  }

  function preview() {
    var cfg = root.COMMAND_CENTER_CONFIG;
    return !previewEnded && !!(cfg && cfg.roleWorkflowFixture === true);
  }

  /** The tag records are read and written under now; "" while nobody is signed in. */
  function current() {
    return account || session || (preview() ? PREVIEW : "");
  }

  /** True once Google has named the signed-in account. */
  function known() {
    return !!account;
  }

  /** The session a question to Google was asked in; learn() and failed() drop a stale answer. */
  function ticket() {
    return epoch;
  }

  /** The record at `key`, only when it belongs to whoever is signed in now. */
  function read(key, storage) {
    var who = current();
    if (!who || !owns(key)) return null;
    var store = storage || root.localStorage;
    var value = null;
    try { value = parse(store.getItem(key)); } catch (_) { return null; }
    return value && value.owner === who ? value : null;
  }

  /** Keeps `value` for whoever is signed in now. False while nobody is (nothing is kept);
   *  a storage error is thrown, as setItem throws it. */
  function write(key, value, storage) {
    var who = current();
    if (!who || !owns(key)) return false;
    var record = {};
    Object.keys(value || {}).forEach(function (name) { record[name] = value[name]; });
    record.owner = who;
    (storage || root.localStorage).setItem(key, JSON.stringify(record));
    return true;
  }

  /* Deletes every owned record not tagged `keep`; one tagged `adopt` is
     tagged `keep` instead. Answers how many were deleted. */
  function sweep(keep, adopt) {
    var dropped = 0;
    stores().forEach(function (storage) {
      var keys = [];
      try {
        for (var i = 0; i < storage.length; i++) {
          var key = storage.key(i);
          if (owns(key)) keys.push(key);
        }
      } catch (_) {
        return;
      }
      keys.forEach(function (key) {
        try {
          var raw = storage.getItem(key);
          var tag = tagOf(raw);
          if (keep && tag === keep) return;
          if (keep && adopt && tag === adopt) {
            var value = parse(raw);
            value.owner = keep;
            storage.setItem(key, JSON.stringify(value));
            return;
          }
          storage.removeItem(key);
          dropped += 1;
        } catch (_) {}
      });
    });
    return dropped;
  }

  function announce() {
    var doc = root.document;
    if (!doc || typeof doc.dispatchEvent !== "function" || typeof root.CustomEvent !== "function") return;
    try { doc.dispatchEvent(new root.CustomEvent(EVENT, { detail: { known: !!account } })); } catch (_) {}
  }

  function sessionTag() {
    var c = root.crypto;
    var id = c && typeof c.randomUUID === "function"
      ? c.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2);
    return "s:" + id;
  }

  /**
   * A sign-in: a new token, from the Sign in button, a silent restore or the
   * app. `tag` is what a reload in this tab kept with its token (the
   * account's tag, or the session's own); a new token passes nothing, and
   * the account stays unknown until learn(). Answers the ticket for that.
   */
  function begin(tag) {
    epoch += 1;
    previewEnded = true;
    var kept = typeof tag === "string" ? tag : "";
    if (/^a:./.test(kept)) {
      // The token and this tag were kept together, so they name one account.
      account = kept;
      session = "";
      sweep(account);
      announce();
    } else {
      account = "";
      session = /^s:./.test(kept) ? kept : sessionTag();
    }
    return epoch;
  }

  /** Google named the account of the session `asked` began. */
  function learn(tag, asked) {
    if (asked !== epoch || (!account && !session)) return false;
    if (!/^a:./.test(String(tag || ""))) return failed(asked);
    if (account === tag) return true;
    var adopt = account ? "" : session;
    account = tag;
    session = "";
    sweep(account, adopt);
    announce();
    return true;
  }

  /** Google could not say who is signed in: no record of an earlier session is this one's. */
  function failed(asked) {
    if (asked !== epoch || account || !session) return false;
    sweep(session);
    announce();
    return true;
  }

  /** Sign out, expiry or a 401: everything is dropped, and nothing is read until the next sign-in. */
  function end() {
    epoch += 1;
    account = "";
    session = "";
    previewEnded = true;
    var dropped = sweep("");
    announce();
    return dropped;
  }

  // Boot: a record with no tag was written by an older build and is nobody's.
  (function dropUntagged() {
    stores().forEach(function (storage) {
      var keys = [];
      try {
        for (var i = 0; i < storage.length; i++) {
          var key = storage.key(i);
          if (owns(key)) keys.push(key);
        }
      } catch (_) {
        return;
      }
      keys.forEach(function (key) {
        try { if (!tagOf(storage.getItem(key))) storage.removeItem(key); } catch (_) {}
      });
    });
  })();

  root.JobBoredOwner = {
    current: current,
    known: known,
    ticket: ticket,
    read: read,
    write: write,
    begin: begin,
    learn: learn,
    failed: failed,
    end: end,
    owns: owns,
    sweep: function () { return account ? sweep(account) : 0; },
    EVENT: EVENT,
  };
})(typeof window !== "undefined" ? window : this);
