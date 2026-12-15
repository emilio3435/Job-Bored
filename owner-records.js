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

   A silent refresh (refresh()) may bring another account's token: the
   owner can switch Google accounts in the browser. The account becomes
   unconfirmed: its tag is remembered, but the session writes under its
   own tag again and nothing stored under the remembered one is read,
   drawn or posted until Google names the same account for that refresh
   (learn adopts the session's records, and the remembered ones are
   readable again). Another account's answer deletes them, as at a
   sign-in. If Google cannot say, they stay hidden and are NOT deleted (a
   network blip must not lose queued work); the next refresh asks again.

   A refresh can also come before Google named the account at all (its
   userinfo answer, or the SHA-256 of an address-only answer, is still on
   its way). The records the earlier token wrote under the session's tag
   are then set aside, unread: the refreshed token writes under a new
   session tag. The earlier token's own answer names them (they stay for
   that account, readable once the refreshed token is named the same, and
   deleted if it is another's); if that answer cannot name it, they are
   deleted. They are never adopted by the refreshed token's account.

   When Google cannot name a token at all (userinfo down or 401, the
   address hash rejected) after it had named an account in this sign-in,
   that token's records stay with the account named before (remembered()):
   kept, unread, and theirs again when Google names the same account for
   a later token, deleted when it names another. So a network blip on an
   hourly refresh does not lose the hour's queued work, and that work is
   never handed to an account other than the one this sign-in was named.
   A token never named, with no account named before it, has nobody's
   records: they are deleted at the next naming.

   Public surface: window.JobBoredOwner = { current, known, ticket,
   question, remembered, asideTags, read, write, begin, refresh, learn, failed, end,
   sweep, owns }. Fires jb:owner:changed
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
    { key: "jobbored.favorites.pending" },     // sheets-read-load.js: stars not yet in the Sheet, by link and Sheet
  ];
  var EVENT = "jb:owner:changed";
  /* The preview Sheet has no Google account; its records are the preview's. */
  var PREVIEW = "p:preview";

  var account = "";  // "a:..." once Google named the signed-in account
  var session = "";  // "s:..." this sign-in's own tag until then
  var held = "";     // "a:..." the account before a silent refresh, until Google names the refreshed token's
  var epoch = 0;     // bumped by every begin and end: the sign-in a Sheet was read in
  var asks = 0;      // bumped by every refresh: a late answer names the token it was asked for
  var pending = "";  // the question no answer has settled yet
  /* [{ tag: "s:...", ask, anchor }] tokens refreshed away before Google named them; their records unread.
     `ask` is the question whose answer names the token ("" once none can); `anchor` is the account
     Google had named in this sign-in before that token (held then), which may claim them if nothing else can. */
  var priors = [];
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

  /** The sign-in this is (begin and end change it; a refresh does not). */
  function ticket() {
    return epoch;
  }

  /** The token a question to Google is asked for; learn() and failed() drop an answer to an older one. */
  function question() {
    return epoch + "." + asks;
  }

  /** The account a silent refresh left unconfirmed; "" otherwise. Its records stay unreadable. */
  function remembered() {
    return held;
  }

  /** The session tags of earlier tokens set aside for the account named before them (held, or the
   *  account now): a reload in this tab keeps them, unread, with its token. Only a token whose own
   *  question to Google is closed (prior.ask is "") is kept: while its answer is still on its way it
   *  may name another account, and a reload ends the page that would have heard it, so its records
   *  are left behind and deleted at the next naming. That can cost the same account a move queued
   *  in that window; the other choice posts another account's move (C6, ATK1r). */
  function asideTags() {
    var named = held || account;
    return priors.filter(function (prior) { return named && !prior.ask && prior.anchor === named; })
      .map(function (prior) { return prior.tag; });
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

  /* Calls visit(storage, key, raw, tag) for every owned record in every store. */
  function each(visit) {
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
          visit(storage, key, raw, tagOf(raw));
        } catch (_) {}
      });
    });
  }

  function retag(storage, key, raw, owner) {
    var value = parse(raw);
    value.owner = owner;
    storage.setItem(key, JSON.stringify(value));
  }

  /* The tags of earlier tokens whose own answer may still name them. */
  function waiting() {
    return priors.filter(function (prior) { return prior.ask; }).map(function (prior) { return prior.tag; });
  }

  /* Earlier tokens Google cannot name any more: the account `named` claims those it was named before them. */
  function claimed(named) {
    return priors.filter(function (prior) { return !prior.ask && prior.anchor && prior.anchor === named; })
      .map(function (prior) { return prior.tag; });
  }

  /* Deletes every owned record not tagged `keep`; one whose tag is in
     `adopt` is tagged `keep` instead. A record whose tag is in `spare` (an
     earlier token's, its answer still on its way) is left as it is, unread.
     Answers how many were deleted. */
  function sweep(keep, adopt, spare) {
    var dropped = 0;
    each(function (storage, key, raw, tag) {
      if (keep && tag === keep) return;
      if (spare && tag && spare.indexOf(tag) !== -1) return;
      if (keep && adopt && tag && adopt.indexOf(tag) !== -1) return retag(storage, key, raw, keep);
      storage.removeItem(key);
      dropped += 1;
    });
    return dropped;
  }

  function priorFor(asked) {
    for (var i = 0; i < priors.length; i++) if (priors[i].ask === asked) return priors[i];
    return null;
  }

  /* An earlier token's answer, after a refresh replaced it: `tag` names the
     account its records belong to ("" when Google could not say). */
  function settlePrior(prior, tag) {
    var said = /^a:./.test(String(tag || ""));
    if (!said && prior.anchor && !account) {
      // Google cannot name this token: its records wait, unread, for the account named before it.
      prior.ask = "";
      announce();
      return false;
    }
    priors.splice(priors.indexOf(prior), 1);
    var named = said ? (!account || tag === account ? tag : "") : (prior.anchor === account ? account : "");
    each(function (storage, key, raw, owner) {
      if (owner !== prior.tag) return;
      if (named) retag(storage, key, raw, named);
      else storage.removeItem(key);
    });
    // Unread until the refreshed token is named the same account (learn keeps them) or another (learn deletes them).
    if (named && !account && !held) held = named;
    announce();
    return !!named;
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
   * the account stays unknown until learn(). `unconfirmed` is the account a
   * reload kept as unconfirmed (remembered()): its records are kept, unread,
   * until Google answers. `aside` is what the reload kept of asideTags(): those
   * records wait for that account too (the account the tag names, or the
   * unconfirmed one). Answers the question for that.
   */
  function begin(tag, unconfirmed, aside) {
    epoch += 1;
    previewEnded = true;
    held = "";
    priors = [];
    pending = question();
    var kept = typeof tag === "string" ? tag : "";
    var tags = (Array.isArray(aside) ? aside : []).filter(function (t) {
      return typeof t === "string" && /^s:./.test(t) && t !== kept;
    });
    if (/^a:./.test(kept)) {
      // The token and this tag were kept together, so they name one account.
      account = kept;
      session = "";
      sweep(account, tags);
      announce();
    } else {
      account = "";
      session = /^s:./.test(kept) ? kept : sessionTag();
      if (/^s:./.test(kept) && typeof unconfirmed === "string" && /^a:./.test(unconfirmed)) {
        held = unconfirmed;
        tags.forEach(function (t) { priors.push({ tag: t, ask: "", anchor: held }); });
      }
    }
    return question();
  }

  /**
   * A silent refresh: the new token may be another account's. Until Google
   * names it, the account is unconfirmed: nothing kept under it is read,
   * and the session writes under a tag of its own. Answers the question for that.
   */
  function refresh() {
    var before = question();
    var unanswered = pending === before;
    asks += 1;
    pending = question();
    if (account) {
      held = account;
      account = "";
      session = sessionTag();
      announce();
    } else if (session) {
      // Google has not named the token this session wrote with: its records are not the refreshed token's to adopt.
      // Its own answer may still name it; if not, the account named before it (held) may claim them.
      priors.push({ tag: session, ask: unanswered ? before : "", anchor: held });
      session = sessionTag();
      announce();
    }
    return question();
  }

  /** Google named the account of the token `asked` was asked for. */
  function learn(tag, asked) {
    var prior = priorFor(asked);
    if (prior) return settlePrior(prior, tag);
    if (asked !== question() || (!account && !session)) return false;
    if (!/^a:./.test(String(tag || ""))) return failed(asked);
    pending = "";
    if (account === tag) return true;
    var adopt = (account ? [] : [session]).concat(claimed(tag));
    account = tag;
    session = "";
    held = "";
    // The same account as before a refresh keeps its records, and those of tokens Google could not
    // name since; another's are deleted. Earlier tokens whose own answer is on its way stay aside.
    sweep(account, adopt, waiting());
    priors = priors.filter(function (prior) { return prior.ask; });
    announce();
    return true;
  }

  /** Google could not say who is signed in: no record of an earlier session is this one's.
   *  After a refresh they stay kept and unread until Google answers for a later token. */
  function failed(asked) {
    var prior = priorFor(asked);
    if (prior) return settlePrior(prior, "");
    if (asked !== question()) return false;
    pending = "";
    if (account || !session) return false;
    if (held) return false;
    sweep(session, [], waiting());
    announce();
    return true;
  }

  /** Sign out, expiry or a 401: everything is dropped, and nothing is read until the next sign-in. */
  function end() {
    epoch += 1;
    account = "";
    session = "";
    held = "";
    pending = "";
    priors = [];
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
    question: question,
    remembered: remembered,
    asideTags: asideTags,
    read: read,
    write: write,
    begin: begin,
    refresh: refresh,
    learn: learn,
    failed: failed,
    end: end,
    owns: owns,
    sweep: function () { return account ? sweep(account, [], waiting()) : 0; },
    EVENT: EVENT,
  };
})(typeof window !== "undefined" ? window : this);
