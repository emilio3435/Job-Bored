/* global module, require */
/* ============================================
   desktop-handoff.js — copy the owner's setup from the browser into the
   JobBored app (W3-S4, spec 3.8)

   One page, two places:
   - In the owner's browser (desktop-handoff.html#port=…&code=…) it finds the
     setup saved there, shows what it found, and sends it only after the
     owner clicks "Send to the JobBored app" (defect W3-3).
   - In the app window (desktop-handoff.html?mode=wait) it waits for the
     app to receive that copy, then writes it into the window's own storage.

   Where it sends (Sol F13): never simply to the port in the link. Any web
   page can open this page with a link of its own. The page asks the server
   it was loaded from (/__desktop/handoff/pending) which receiver the app is
   waiting on, requires the link's code to match that receiver's code hash
   and the link's port to match its port, and checks the receiver answers a
   hello with the code before it sends anything.
   ============================================ */
(function (root, factory) {
  const keys =
    (root && root.JobBoredHandoffKeys) ||
    (typeof require === "function" ? require("./desktop-handoff-keys.js") : null);
  const api = factory(keys);
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) {
    root.JobBoredHandoff = api;
    if (root.document) api.boot(root);
  }
})(typeof window !== "undefined" ? window : null, function (handoffKeys) {
  "use strict";

  /** The four stores of user-content-store.js (database command-center-user-content). */
  const STORES = Object.freeze(["resumeVersions", "writingSamples", "settings", "generatedDrafts"]);
  const TAG = "$jbType";
  const TYPED_ARRAYS = [
    "Int8Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "Float32Array",
    "Float64Array",
  ];

  // ---------------------------------------------------------------- codec

  function bytesToBase64(bytes) {
    let bin = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, Array.prototype.slice.call(bytes.subarray(i, i + CHUNK)));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(String(b64 || ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function Unencodable(what) {
    this.message = "cannot copy a " + what;
  }

  /**
   * JSON-safe copy of a stored value. Dates, binary data and files are
   * tagged so they come back as the same kind of value. Anything else that
   * JSON cannot hold (a Map, a function) throws Unencodable.
   */
  async function encodeValue(value) {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Unencodable("non-finite number");
      return value;
    }
    if (value === undefined) return { [TAG]: "undefined" };
    if (typeof value !== "object") throw new Unencodable(typeof value);
    if (value instanceof Date) return { [TAG]: "Date", v: value.toISOString() };
    if (typeof Blob !== "undefined" && value instanceof Blob) {
      const bytes = new Uint8Array(await value.arrayBuffer());
      const isFile = typeof File !== "undefined" && value instanceof File;
      return {
        [TAG]: isFile ? "File" : "Blob",
        type: value.type || "",
        ...(isFile ? { name: value.name, lastModified: value.lastModified } : {}),
        b64: bytesToBase64(bytes),
      };
    }
    if (value instanceof ArrayBuffer) return { [TAG]: "ArrayBuffer", b64: bytesToBase64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) {
      const name = value.constructor && value.constructor.name;
      if (TYPED_ARRAYS.indexOf(name) === -1) throw new Unencodable(String(name));
      return { [TAG]: "TypedArray", name, b64: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    }
    if (Array.isArray(value)) {
      const out = [];
      for (const item of value) out.push(await encodeValue(item));
      return out;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Unencodable((value.constructor && value.constructor.name) || "object");
    const out = {};
    for (const k of Object.keys(value)) out[k] = await encodeValue(value[k]);
    // A stored object that happens to use the tag key is wrapped, not misread.
    return Object.prototype.hasOwnProperty.call(value, TAG) ? { [TAG]: "Object", v: out } : out;
  }

  function decodeValue(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(decodeValue);
    const tag = value[TAG];
    if (tag === undefined) {
      const out = {};
      for (const k of Object.keys(value)) out[k] = decodeValue(value[k]);
      return out;
    }
    if (tag === "undefined") return undefined;
    if (tag === "Date") return new Date(value.v);
    if (tag === "ArrayBuffer") return base64ToBytes(value.b64).buffer;
    if (tag === "TypedArray") {
      const Ctor = TYPED_ARRAYS.indexOf(value.name) !== -1 ? globalThis[value.name] : null;
      if (!Ctor) throw new Error("unknown typed array");
      const bytes = base64ToBytes(value.b64);
      return new Ctor(bytes.buffer, 0, bytes.byteLength / Ctor.BYTES_PER_ELEMENT);
    }
    if (tag === "Blob") return new Blob([base64ToBytes(value.b64)], { type: value.type || "" });
    if (tag === "File") {
      return new File([base64ToBytes(value.b64)], String(value.name || "file"), {
        type: value.type || "",
        lastModified: Number(value.lastModified) || 0,
      });
    }
    if (tag === "Object") {
      const out = {};
      for (const k of Object.keys(value.v || {})) out[k] = decodeValue(value.v[k]);
      return out;
    }
    throw new Error("unknown tag");
  }

  /**
   * The export: carry-listed localStorage keys (never sign-in) and every
   * record of the four stores. A record that cannot be encoded is skipped
   * and counted.
   * @param {{ storage: { length: number, key(i: number): string | null, getItem(k: string): string | null }, records: Record<string, unknown[]> }} source
   */
  async function exportSetup({ storage, records }) {
    const localStorage = {};
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key == null || !handoffKeys.shouldCarry(key)) continue;
      const value = storage.getItem(key);
      if (typeof value === "string") localStorage[key] = value;
    }
    const indexedDB = {};
    let skipped = 0;
    for (const store of STORES) {
      const list = [];
      for (const record of (records && records[store]) || []) {
        try {
          list.push(await encodeValue(record));
        } catch (err) {
          if (!(err instanceof Unencodable)) throw err;
          skipped += 1;
        }
      }
      if (list.length) indexedDB[store] = list;
    }
    return { localStorage, indexedDB, skipped };
  }

  /** The reverse, for the app window: decoded records per store. */
  function importSetup(payload) {
    const localStorage = {};
    for (const [key, value] of Object.entries((payload && payload.localStorage) || {})) {
      if (typeof value === "string" && handoffKeys.shouldCarry(key)) localStorage[key] = value;
    }
    const records = {};
    let skipped = Number(payload && payload.skipped) || 0;
    for (const store of STORES) {
      const list = (payload && payload.indexedDB && payload.indexedDB[store]) || [];
      records[store] = [];
      for (const item of list) {
        try {
          records[store].push(decodeValue(item));
        } catch (_) {
          skipped += 1;
        }
      }
    }
    return { localStorage, records, skipped };
  }

  /** What the owner is shown and what main reports. */
  function countSetup(payload) {
    const db = (payload && payload.indexedDB) || {};
    const ls = (payload && payload.localStorage) || {};
    return {
      settings: Object.keys(ls).length + ((db.settings && db.settings.length) || 0),
      resumes: (db.resumeVersions && db.resumeVersions.length) || 0,
      samples: (db.writingSamples && db.writingSamples.length) || 0,
      drafts: (db.generatedDrafts && db.generatedDrafts.length) || 0,
      skipped: Number(payload && payload.skipped) || 0,
    };
  }

  function isEmptySetup(payload) {
    const c = countSetup(payload);
    return !Object.prototype.hasOwnProperty.call(payload.localStorage || {}, "command_center_config_overrides") &&
      c.resumes + c.samples + c.drafts + ((payload.indexedDB && payload.indexedDB.settings && payload.indexedDB.settings.length) || 0) === 0;
  }

  // ---------------------------------------------------------------- send

  /** #port=…&code=… from the link. */
  function parseFragment(hash) {
    const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
    const port = Number(params.get("port"));
    const code = params.get("code") || "";
    return { port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 0, code: /^[A-Za-z0-9_-]{16,64}$/.test(code) ? code : "" };
  }

  async function sha256Hex(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Which receiver may get the setup. Null with a reason unless the app's
   * own server reports a pending handoff whose code hash and port match the
   * link. The link alone never chooses the destination (Sol F13).
   * @param {{ fragment: { port: number, code: string }, pendingUrl: string, fetch: typeof fetch }} input
   */
  async function bindDestination({ fragment, pendingUrl, fetch: fetchFn }) {
    if (!fragment.code) return { ok: false, reason: "bad-link" };
    let pending = null;
    try {
      const res = await fetchFn(pendingUrl, { cache: "no-store", credentials: "omit" });
      pending = res.ok ? await res.json() : null;
    } catch (_) {
      pending = null;
    }
    if (!pending || pending.pending !== true || !Number.isInteger(pending.port)) return { ok: false, reason: "no-pending" };
    if ((await sha256Hex(fragment.code)) !== pending.codeHash) return { ok: false, reason: "not-this-app" };
    if (fragment.port !== pending.port) return { ok: false, reason: "not-this-app" };
    return { ok: true, url: "http://127.0.0.1:" + pending.port, code: fragment.code };
  }

  /**
   * After the owner's click: hello, then the one POST. Nothing is sent to a
   * receiver that did not answer the hello with this code.
   * @param {{ destination: { url: string, code: string }, payload: object, fetch: typeof fetch }} input
   */
  async function sendToApp({ destination, payload, fetch: fetchFn }) {
    const headers = { "x-jobbored-handoff-code": destination.code };
    try {
      const hello = await fetchFn(destination.url + "/hello", { headers, cache: "no-store", credentials: "omit" });
      const body = hello.ok ? await hello.json() : null;
      if (!body || body.ok !== true || body.app !== "jobbored") return { ok: false, reason: "no-answer" };
      if (body.state !== "waiting") return { ok: false, reason: "used" };
      const res = await fetchFn(destination.url + "/handoff", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ code: destination.code, ...payload }),
        credentials: "omit",
      });
      return res.ok ? { ok: true } : { ok: false, reason: res.status === 413 ? "too-large" : "refused" };
    } catch (_) {
      return { ok: false, reason: "no-answer" };
    }
  }

  // ---------------------------------------------------------------- storage

  function readAllRecords(openDb) {
    return openDb().then(
      (db) =>
        Promise.all(
          STORES.map(
            (store) =>
              new Promise((resolve) => {
                if (!db.objectStoreNames.contains(store)) return resolve([store, []]);
                const req = db.transaction(store, "readonly").objectStore(store).getAll();
                req.onsuccess = () => resolve([store, req.result || []]);
                req.onerror = () => resolve([store, []]);
              }),
          ),
        ).then((pairs) => Object.fromEntries(pairs)),
    );
  }

  function writeAllRecords(openDb, records) {
    return openDb().then((db) =>
      Promise.all(
        STORES.filter((s) => (records[s] || []).length && db.objectStoreNames.contains(s)).map(
          (store) =>
            new Promise((resolve, reject) => {
              const tx = db.transaction(store, "readwrite");
              const os = tx.objectStore(store);
              for (const record of records[store]) os.put(record);
              tx.oncomplete = () => resolve(undefined);
              tx.onerror = () => reject(tx.error);
            }),
        ),
      ),
    );
  }

  // ---------------------------------------------------------------- page

  const TEXT = Object.freeze({
    checking: "Looking for your JobBored setup in this browser…",
    noPending:
      "The JobBored app is not waiting for your setup right now. In the app, choose File › Copy Setup from My Browser…, then use the link it opens.",
    notThisApp: "This link was not made by the JobBored app on this Mac, so nothing was sent.",
    badLink: "This link is missing its code. In the app, choose File › Copy Setup from My Browser… to get a new one.",
    nothing: "Nothing is saved in this browser. If you used JobBored in a different browser, open this link there.",
    found: "This browser has your JobBored setup. Send it to the app to pick up where you left off. Nothing leaves this Mac, and your browser copy stays as it is.",
    sending: "Sending to the JobBored app…",
    sent: "Sent to the JobBored app. You can close this tab.",
    noAnswer: "The JobBored app did not answer. Check that it is still open and waiting, then try again.",
    used: "The app already has a copy from this link. To copy again, choose File › Copy Setup from My Browser… in the app.",
    tooLarge: "Your setup is too large to send in one go. Nothing was sent.",
    waiting: "Waiting for your browser…",
    waitHint: "Nothing yet? Open this link in the browser you used JobBored in:",
    expired: "The link has expired. Choose File › Copy Setup from My Browser… to try again.",
    applying: "Copying your setup into the app…",
    failed: "The copy could not be saved in the app. Your browser copy is unchanged.",
  });

  function foundLines(counts) {
    const lines = [];
    if (counts.settings) lines.push("Your settings and sheet connection");
    if (counts.resumes) lines.push(counts.resumes === 1 ? "1 resume" : counts.resumes + " resumes");
    if (counts.samples) lines.push(counts.samples === 1 ? "1 writing sample" : counts.samples + " writing samples");
    if (counts.drafts) lines.push(counts.drafts === 1 ? "1 draft" : counts.drafts + " drafts");
    if (counts.skipped) lines.push(counts.skipped === 1 ? "1 item that cannot be copied" : counts.skipped + " items that cannot be copied");
    return lines;
  }

  function boot(win) {
    const doc = win.document;
    const host = doc.querySelector("[data-jb-handoff]");
    if (!host) return;
    const params = new URLSearchParams(win.location.search);
    if (params.get("mode") === "wait") void runWait(win, host);
    else void runBrowser(win, host);
  }

  function setText(host, slot, text) {
    const el = host.querySelector('[data-jb-handoff-slot="' + slot + '"]');
    if (el) el.textContent = text || "";
  }

  function setList(host, lines) {
    const list = host.querySelector('[data-jb-handoff-slot="found"]');
    if (!list) return;
    list.textContent = "";
    for (const line of lines) {
      const li = list.ownerDocument.createElement("li");
      li.textContent = line;
      list.appendChild(li);
    }
    list.hidden = lines.length === 0;
  }

  function show(host, name, on) {
    const el = host.querySelector('[data-jb-handoff-action="' + name + '"]');
    if (el) el.hidden = !on;
    return el;
  }

  async function runBrowser(win, host) {
    host.setAttribute("data-jb-handoff-state", "checking");
    setText(host, "status", TEXT.checking);
    const fragment = parseFragment(win.location.hash);
    // Drop the code from the address bar and history once read.
    try {
      win.history.replaceState(null, "", win.location.pathname);
    } catch (_) {
      /* not fatal */
    }
    const destination = await bindDestination({ fragment, pendingUrl: "/__desktop/handoff/pending", fetch: win.fetch.bind(win) });
    if (!destination.ok) {
      host.setAttribute("data-jb-handoff-state", destination.reason);
      setText(host, "status", destination.reason === "no-pending" ? TEXT.noPending : destination.reason === "bad-link" ? TEXT.badLink : TEXT.notThisApp);
      return;
    }
    const userContent = win.CommandCenterUserContent;
    let records = {};
    try {
      records = userContent && typeof userContent.openDb === "function" ? await readAllRecords(userContent.openDb) : {};
    } catch (_) {
      records = {};
    }
    const payload = await exportSetup({ storage: win.localStorage, records });
    if (isEmptySetup(payload)) {
      host.setAttribute("data-jb-handoff-state", "nothing");
      setText(host, "status", TEXT.nothing);
      return;
    }
    host.setAttribute("data-jb-handoff-state", "found");
    setText(host, "status", TEXT.found);
    setList(host, foundLines(countSetup(payload)));
    const button = show(host, "send", true);
    if (!button) return;
    button.addEventListener("click", async () => {
      button.disabled = true;
      host.setAttribute("data-jb-handoff-state", "sending");
      setText(host, "status", TEXT.sending);
      const sent = await sendToApp({ destination, payload, fetch: win.fetch.bind(win) });
      if (sent.ok) {
        host.setAttribute("data-jb-handoff-state", "sent");
        setText(host, "status", TEXT.sent);
        show(host, "send", false);
        setList(host, []);
        return;
      }
      host.setAttribute("data-jb-handoff-state", "send-" + sent.reason);
      setText(host, "status", sent.reason === "used" ? TEXT.used : sent.reason === "too-large" ? TEXT.tooLarge : TEXT.noAnswer);
      button.disabled = sent.reason === "used" || sent.reason === "too-large";
    });
  }

  async function runWait(win, host) {
    const bridge = win.jobboredDesktop && win.jobboredDesktop.handoff;
    host.setAttribute("data-jb-handoff-state", "waiting");
    setText(host, "status", TEXT.waiting);
    if (!bridge) {
      setText(host, "status", TEXT.expired);
      return;
    }
    const cancel = show(host, "cancel", true);
    if (cancel) cancel.addEventListener("click", () => void bridge.cancel());
    const status = await bridge.status();
    const started = Date.now();
    let hinted = false;
    for (;;) {
      if (!hinted && Date.now() - started >= 20000 && status && status.link) {
        hinted = true;
        setText(host, "hint", TEXT.waitHint);
        setText(host, "link", status.link);
        setText(host, "alt-link", status.altLink || "");
      }
      const got = await bridge.take();
      if (got && got.state === "ready" && got.payload) {
        await applyInWindow(win, host, bridge, got.payload);
        return;
      }
      if (!got || got.state === "expired" || got.state === "closed") {
        host.setAttribute("data-jb-handoff-state", "expired");
        setText(host, "status", TEXT.expired);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  async function applyInWindow(win, host, bridge, payload) {
    if (win.localStorage.getItem("command_center_config_overrides") != null) {
      const replace = await bridge.confirmReplace();
      if (!replace) {
        await bridge.cancel();
        return;
      }
    }
    host.setAttribute("data-jb-handoff-state", "applying");
    setText(host, "status", TEXT.applying);
    try {
      const { localStorage, records, skipped } = importSetup(payload);
      for (const [key, value] of Object.entries(localStorage)) win.localStorage.setItem(key, value);
      const userContent = win.CommandCenterUserContent;
      if (userContent && typeof userContent.openDb === "function") await writeAllRecords(userContent.openDb, records);
      await bridge.done({ ...countSetup(payload), skipped });
    } catch (_) {
      host.setAttribute("data-jb-handoff-state", "failed");
      setText(host, "status", TEXT.failed);
      await bridge.done({ failed: true });
    }
  }

  return Object.freeze({
    STORES,
    TEXT,
    encodeValue,
    decodeValue,
    exportSetup,
    importSetup,
    countSetup,
    isEmptySetup,
    parseFragment,
    bindDestination,
    sendToApp,
    boot,
  });
});
