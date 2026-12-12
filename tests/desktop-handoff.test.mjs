// W3-S4 (spec 3.8, defect W3-3, Sol F13): copying the owner's setup from the
// browser into the JobBored app.
//
// - every localStorage key the dashboard uses is classified in
//   desktop-handoff-keys.js (a new key fails this file until it is);
// - the export and import round-trip strings, objects, Dates, binary data
//   and files; an unencodable record is skipped and counted;
// - the sign-in keys never travel;
// - the browser page sends nothing before the owner's click, and only to the
//   receiver the app announced through its own dashboard. An unbound
//   receiver that knows the code receives zero payload bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowedHandoffOrigins, helloProof, startHandoffReceiver, writePendingHandoff } from "../desktop/handoff.mjs";
import { HANDOFF_PENDING_PATH, handlePendingHandoffRoute } from "../scripts/lib/desktop-handoff-pending.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const KEYS = require("../desktop-handoff-keys.js");
const H = require("../desktop-handoff.js");
const PAGE_ORIGIN = "http://localhost:8080";

// ---------------------------------------------------------------- key scan

const CALL = /\blocalStorage\s*\.\s*(getItem|setItem|removeItem)\s*\(\s*/g;
const LITERAL = /^(?:"([^"\\]*)"|'([^'\\]*)'|`([^`$\\]*)(\$\{)?)/;

/**
 * Call sites whose key is computed. Each is read by hand and its keys listed
 * here; `wrappers` means: resolve that function's call sites in the file the
 * same way. A new computed call site fails the scan until it is added.
 * @type {Record<string, Record<string, { keys?: string[], wrappers?: string[] }>>}
 */
const DYNAMIC_SITES = {
  "auth-session.js": { k: { keys: ["__command_center_ls_test__"] } },
  "dawn.js": { key: { wrappers: ["storageGet", "storageSet"] } },
  "discovery-readiness.js": { storageKey: { wrappers: ["readDiscoveryScheduleStateForPayload"] } },
  "discovery-run-tracker.js": { "this._key": { keys: ["command_center_discovery_run_state"] } },
  "discovery-wizard-probes.js": { key: { wrappers: ["readJsonLocalStorage"] } },
  // W1-INT's per-Sheet skip list (WAVE3 contract 4), merged into train 4.
  "inbox-data.js": { skipKey: { keys: ["jobBored:inbox:skip:v1:"] } },
  "jb-milestones.js": { key: { keys: ["jb-toy-milestones:", "jb-toy-milestones", "jb-toy-moves"] } },
  "jb-momentum.js": { key: { keys: ["jb-toy-momentum:", "jb-toy-momentum"] } },
  "jb-history.js": { storeKey: { keys: ["jb-history:"] } },
  "oneflow-beat-fit.js": { key: { keys: ["jobbored.oneflow.commitId:"] } },
  "pipeline.js": { key: { wrappers: ["readStorage", "writeStorage"] } },
  "role-workflow-fixture.js": { key: { keys: ["jobBored:fixtureSheet:"] } },
  "settings-modal.js": {
    "host()": {
      keys: [
        "command_center_config_overrides",
        "command_center_discovery_transport_setup",
        "command_center_discovery_run_tracker",
        "command_center_force_consent_prompt",
      ],
    },
  },
  "settings-profile-tab.js": { storageKey: { wrappers: ["readScheduleState", "writeScheduleState"] } },
  // This program's own files: the page writes only carry-listed keys.
  "desktop-handoff.js": { key: { keys: ["command_center_config_overrides"] } },
};

/** Comments out, strings kept (a URL's // inside a string survives). */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** @param {string} src @param {string} ident */
function constantValue(src, ident) {
  const m = src.match(new RegExp(`\\b(?:const|let|var)\\s+${ident.replace(/\$/g, "\\$")}\\s*=\\s*`));
  if (!m) return null;
  const lit = src.slice(m.index + m[0].length).match(LITERAL);
  if (!lit) return null;
  const value = lit[1] ?? lit[2] ?? lit[3];
  return { value, prefix: Boolean(lit[4]) };
}

/**
 * Resolves one argument expression to keys, or null when it is computed.
 * @param {string} src
 * @param {string} rest text right after the "("
 */
function resolveArg(src, rest) {
  const lit = rest.match(LITERAL);
  if (lit) return [{ key: lit[1] ?? lit[2] ?? lit[3], prefix: Boolean(lit[4]) || /^[^,)]*\+/.test(rest) }];
  const id = rest.match(/^([A-Z][A-Z0-9_]*)\b(\s*\+)?/);
  if (id) {
    const c = constantValue(src, id[1]);
    if (c) return [{ key: c.value, prefix: c.prefix || Boolean(id[2]) }];
  }
  return null;
}

/** The expression a computed call site passes, as DYNAMIC_SITES names it. */
function argName(rest) {
  const m = rest.match(/^(this\._key|host\(\)|[A-Za-z_$][\w$]*)/);
  return m ? m[1] : rest.slice(0, 20);
}

/**
 * Every storage key the given sources use.
 * @param {Record<string, string>} files name -> source
 * @returns {{ keys: { file: string, key: string, prefix: boolean }[], unresolved: string[] }}
 */
function scanStorageKeys(files) {
  const keys = [];
  const unresolved = [];
  for (const [file, raw] of Object.entries(files)) {
    const src = stripComments(raw);
    for (const m of src.matchAll(CALL)) {
      const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 200);
      const direct = resolveArg(src, rest);
      if (direct) {
        for (const k of direct) keys.push({ file, ...k });
        continue;
      }
      const name = argName(rest);
      const site = DYNAMIC_SITES[file] && DYNAMIC_SITES[file][name];
      if (!site) {
        unresolved.push(`${file}: localStorage.${m[1]}(${name}…)`);
        continue;
      }
      for (const key of site.keys || []) keys.push({ file, key, prefix: key.endsWith(":") });
      for (const fn of site.wrappers || []) {
        const callRe = new RegExp(`\\b${fn}\\s*\\(\\s*`, "g");
        for (const c of src.matchAll(callRe)) {
          const arg = src.slice(c.index + c[0].length, c.index + c[0].length + 200);
          // Skip the wrapper's own definition (its parameter list).
          if (/function\s+$/.test(src.slice(Math.max(0, c.index - 9), c.index))) continue;
          const got = resolveArg(src, arg);
          if (got) for (const k of got) keys.push({ file, ...k });
          else if (!/^(key|storageKey)\b/.test(arg)) unresolved.push(`${file}: ${fn}(${argName(arg)}…)`);
        }
      }
    }
  }
  return { keys, unresolved };
}

function rootScripts() {
  /** @type {Record<string, string>} */
  const files = {};
  for (const name of readdirSync(ROOT).filter((n) => n.endsWith(".js")).sort()) files[name] = readFileSync(join(ROOT, name), "utf8");
  return files;
}

test("every localStorage key in the root scripts is classified as carry, skip or never (spec 3.8.3)", () => {
  const { keys, unresolved } = scanStorageKeys(rootScripts());
  assert.deepEqual(unresolved, [], "a computed key: read it and add it to DYNAMIC_SITES and desktop-handoff-keys.js");
  assert.ok(keys.length > 40, `the scan found ${keys.length} keys; it should find every call site`);
  const unclassified = keys.filter((k) => KEYS.classifyKey(k.key) === null).map((k) => `${k.file}: ${k.key}${k.prefix ? "*" : ""}`);
  assert.deepEqual(unclassified, [], "classify these in desktop-handoff-keys.js");
  // A prefix key must be classified as a prefix, not only by one exact spelling.
  for (const k of keys.filter((x) => x.prefix)) assert.notEqual(KEYS.classifyKey(`${k.key}some-sheet-id`), null, `${k.key}*`);
});

test("keys from other trains and the repaint are classified (C-18, WAVE3 section 4)", () => {
  for (const key of ["jb-brief-seen", "jb-brief-goals", "jobBored:writeIncident:v1", "jobBored:inbox:skip:v1:1AbCdEf", "jb_pipelineColumns.v2", "jb_pipelineView", "jb-theme", "jb-board-density", "jb-toy-momentum:sheet", "jb-toy-milestones:sheet"]) {
    assert.equal(KEYS.classifyKey(key), "carry", key);
  }
  for (const key of ["command_center_oauth_session", "command_center_oauth_runtime", "command_center_force_consent_prompt"]) {
    assert.equal(KEYS.classifyKey(key), "never", key);
  }
});

test("the scan fails on a new key nobody classified (proof by adding one)", () => {
  const files = {
    "new-feature.js": [
      'const FRESH_KEY = "jb-brand-new-key";',
      "localStorage.setItem(FRESH_KEY, '1');",
      'localStorage.getItem("command_center_config_overrides");',
      "localStorage.getItem(someComputedKey);",
    ].join("\n"),
  };
  const { keys, unresolved } = scanStorageKeys(files);
  assert.deepEqual(unresolved, ["new-feature.js: localStorage.getItem(someComputedKey…)"]);
  const unclassified = keys.filter((k) => KEYS.classifyKey(k.key) === null).map((k) => k.key);
  assert.deepEqual(unclassified, ["jb-brand-new-key"]);
});

// ---------------------------------------------------------------- codec

function fakeStorage(entries) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test("round trip: strings, nested objects, a Date, an ArrayBuffer, a typed array and a File survive; an unencodable record is skipped and counted", async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  const resume = {
    id: "__primary__",
    title: "Résumé — senior engineer",
    nested: { list: [1, "two", { three: true }], empty: null, missing: undefined },
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    raw: bytes.buffer.slice(0),
    floats: new Float32Array([1.5, -2.25]),
    file: new File([bytes], "resume.pdf", { type: "application/pdf", lastModified: 1_700_000_000_000 }),
    $jbType: "a stored field that uses the tag name",
  };
  const records = { resumeVersions: [resume], writingSamples: [{ id: "s1", text: "Hello" }, { id: "bad", m: new Map([[1, 2]]) }], settings: [], generatedDrafts: [] };
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"s"}' }), records });
  assert.equal(payload.skipped, 1, "the record holding a Map is skipped and counted");
  const wire = JSON.parse(JSON.stringify(payload));
  const back = H.importSetup(wire);
  assert.equal(back.skipped, 1);
  assert.deepEqual(back.localStorage, { command_center_config_overrides: '{"sheetId":"s"}' });
  const r = back.records.resumeVersions[0];
  assert.equal(r.id, resume.id);
  assert.equal(r.title, resume.title);
  assert.deepEqual(r.nested, resume.nested);
  assert.ok("missing" in r.nested && r.nested.missing === undefined);
  assert.ok(r.updatedAt instanceof Date);
  assert.equal(r.updatedAt.toISOString(), "2026-12-01T10:00:00.000Z");
  assert.ok(r.raw instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(r.raw)], [...bytes]);
  assert.ok(r.floats instanceof Float32Array);
  assert.deepEqual([...r.floats], [1.5, -2.25]);
  assert.ok(r.file instanceof File);
  assert.equal(r.file.name, "resume.pdf");
  assert.equal(r.file.type, "application/pdf");
  assert.equal(r.file.lastModified, 1_700_000_000_000);
  assert.deepEqual([...new Uint8Array(await r.file.arrayBuffer())], [...bytes]);
  assert.equal(r.$jbType, resume.$jbType);
  assert.deepEqual(back.records.writingSamples, [{ id: "s1", text: "Hello" }]);
  assert.deepEqual(H.countSetup(wire), { settings: 1, resumes: 1, samples: 1, drafts: 0, skipped: 1 });
});

test("the sign-in keys and unclassified keys are never in an export", async () => {
  const storage = fakeStorage({
    command_center_oauth_session: "identity",
    command_center_oauth_runtime: "token",
    command_center_force_consent_prompt: "1",
    "jb-unknown-key": "x",
    jb_enrichment_v1: "{}",
    "jb-brief-goals": "{}",
  });
  const payload = await H.exportSetup({ storage, records: {} });
  assert.deepEqual(Object.keys(payload.localStorage), ["jb-brief-goals"]);
  for (const key of KEYS.NEVER) assert.equal(KEYS.shouldCarry(key), false);
  // The import side refuses them too, whatever arrives.
  const back = H.importSetup({ localStorage: { command_center_oauth_session: "x", "jb-theme": "night" }, indexedDB: {} });
  assert.deepEqual(back.localStorage, { "jb-theme": "night" });
});

// ---------------------------------------------------------------- F13 binding

/** A server that answers like the app's receiver would, knows the code, and counts every byte it receives. */
async function unboundReceiver(code) {
  const seen = { requests: 0, bodyBytes: 0 };
  const server = createServer((req, res) => {
    seen.requests += 1;
    req.on("data", (c) => (seen.bodyBytes += c.length));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
      res.end(JSON.stringify(req.headers["x-jobbored-handoff-code"] === code || req.method === "OPTIONS" ? { ok: true, app: "jobbored", state: "waiting" } : { ok: false }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

/** The app's dashboard: only the pending route matters here. */
async function dashboard(configPath, env = { JOBBORED_DESKTOP: "1" }) {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (!handlePendingHandoffRoute(req, res, { pathname, dashboardConfigPath: configPath, env, port: 8080 })) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

/** fetch as the browser page sends it: from the dashboard origin. */
const pageFetch = (url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers || {}), origin: PAGE_ORIGIN } });

test("Sol F13: an unbound receiver that knows the code receives zero payload bytes; the bound one gets the payload", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-f13-"));
  const configPath = join(dir, "desktop", "config.js");
  const code = "Zx9_bound-handoff-code0";
  const real = await startHandoffReceiver({ code, origins: allowedHandoffOrigins(8080) });
  const stranger = await unboundReceiver(code);
  const dash = await dashboard(configPath);
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"secret-sheet"}' }), records: { resumeVersions: [{ id: "__primary__", text: "resume text" }] } });
  const pendingUrl = dash.url + HANDOFF_PENDING_PATH;
  try {
    // No pending handoff yet: whatever the link says, nothing is sent anywhere.
    let bound = await H.bindDestination({ fragment: { port: stranger.port, code }, pendingUrl, fetch: pageFetch });
    assert.deepEqual(bound, { ok: false, reason: "no-pending" });

    writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: real.port, code, expiresAt: Date.now() + 60_000 });

    // A link that names the stranger's port with the right code is refused.
    bound = await H.bindDestination({ fragment: { port: stranger.port, code }, pendingUrl, fetch: pageFetch });
    assert.deepEqual(bound, { ok: false, reason: "not-this-app" });
    // The right port with a code the app did not issue is refused too.
    bound = await H.bindDestination({ fragment: { port: real.port, code: "Wrong-code-0123456789" }, pendingUrl, fetch: pageFetch });
    assert.deepEqual(bound, { ok: false, reason: "not-this-app" });

    // The link the app opened binds to the app's receiver, and only there.
    bound = await H.bindDestination({ fragment: { port: real.port, code }, pendingUrl, fetch: pageFetch });
    assert.deepEqual(bound, { ok: true, url: `http://127.0.0.1:${real.port}`, code, port: real.port, expiresAt: bound.expiresAt, pendingUrl });
    assert.ok(bound.expiresAt > Date.now());
    const sent = await H.sendToApp({ destination: bound, payload, fetch: pageFetch });
    assert.deepEqual(sent, { ok: true });
    assert.deepEqual(real.take()?.localStorage, { command_center_config_overrides: '{"sheetId":"secret-sheet"}' });

    assert.equal(stranger.seen.bodyBytes, 0, "the unbound receiver received zero payload bytes");
    assert.equal(stranger.seen.requests, 0, "it was not even greeted");
  } finally {
    real.close();
    await stranger.close();
    await dash.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the pending route: GET only, same-origin only, desktop mode only, never the code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-route-"));
  const configPath = join(dir, "desktop", "config.js");
  writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: 50999, code: "route-test-code-0123456", expiresAt: Date.now() + 60_000 });
  const dash = await dashboard(configPath);
  const plain = await dashboard(configPath, {});
  try {
    const url = dash.url + HANDOFF_PENDING_PATH;
    const ok = await fetch(url, { headers: { "sec-fetch-site": "same-origin" } });
    const body = await ok.json();
    assert.equal(body.pending, true);
    assert.equal(body.port, 50999);
    assert.match(body.codeHash, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(body).includes("route-test-code"), false);
    assert.equal((await fetch(url, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await fetch(url, { headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(url, { method: "POST" })).status, 405);
    assert.deepEqual(await (await fetch(plain.url + HANDOFF_PENDING_PATH)).json(), { ok: true, pending: false }, "a source checkout has no app to hand off to");
  } finally {
    await dash.close();
    await plain.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dev-server.mjs serves the pending route before any static file", () => {
  const src = readFileSync(join(ROOT, "dev-server.mjs"), "utf8");
  assert.match(src, /import \{ handlePendingHandoffRoute \} from "\.\/scripts\/lib\/desktop-handoff-pending\.mjs";/);
  const handler = src.slice(src.indexOf("function createRequestHandler("));
  assert.ok(handler.indexOf("handlePendingHandoffRoute(req, res") > 0);
  assert.ok(handler.indexOf("handlePendingHandoffRoute(req, res") < handler.indexOf("serveStatic(pathname"));
});

// ---------------------------------------------------------------- W3-3 page

/** A tiny stand-in for desktop-handoff.html: enough for boot(). */
function fakePage({ hash, search = "", storage, fetchImpl }) {
  const nodes = {};
  const el = (sel) => {
    if (!nodes[sel]) {
      const listeners = {};
      nodes[sel] = {
        textContent: "",
        hidden: true,
        disabled: false,
        children: [],
        attrs: {},
        ownerDocument: { createElement: () => ({ textContent: "" }) },
        appendChild(c) {
          this.children.push(c);
        },
        setAttribute(k, v) {
          this.attrs[k] = v;
        },
        addEventListener(type, fn) {
          listeners[type] = fn;
        },
        click() {
          return listeners.click && listeners.click();
        },
      };
    }
    return nodes[sel];
  };
  const host = el("host");
  host.querySelector = (sel) => el(sel);
  const win = {
    location: { hash, search, pathname: "/desktop-handoff.html" },
    history: { replaceState() {} },
    localStorage: storage,
    fetch: fetchImpl,
    CommandCenterUserContent: null,
    document: { querySelector: (sel) => (sel === "[data-jb-handoff]" ? host : null) },
  };
  return { win, host, send: el('[data-jb-handoff-action="send"]'), status: el('[data-jb-handoff-slot="status"]') };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test("W3-3: the browser page shows what it found and sends only after the owner clicks Send", async () => {
  const code = "Page-click-code-0123456";
  const hash = await (async () => {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  })();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", body: init.body ? String(init.body) : "" });
    if (url === "/__desktop/handoff/pending") return new Response(JSON.stringify({ ok: true, pending: true, port: 50001, codeHash: hash, expiresAt: Date.now() + 60_000 }));
    if (url.endsWith("/hello")) {
      // What the app's receiver answers: proof that it holds the code (Sol B4).
      const proof = helloProof(code, init.headers["x-jobbored-handoff-nonce"]);
      return new Response(JSON.stringify({ ok: true, app: "jobbored", state: "waiting", proof }));
    }
    return new Response(JSON.stringify({ ok: true }));
  };
  const page = fakePage({ hash: `#port=50001&code=${code}`, storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"s"}' }), fetchImpl });
  H.boot(page.win);
  await settle();
  assert.equal(page.host.attrs["data-jb-handoff-state"], "found");
  assert.equal(page.status.textContent, H.TEXT.found);
  assert.equal(page.send.hidden, false, "the Send button is shown");
  assert.deepEqual(calls.map((c) => c.url), ["/__desktop/handoff/pending"], "before the click only the page's own server is asked");
  assert.ok(calls.every((c) => c.method === "GET" && !c.body));
  await page.send.click();
  await settle();
  // At the click the page asks its own server again before greeting the receiver (Sol B4).
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
    "GET /__desktop/handoff/pending",
    "GET /__desktop/handoff/pending",
    "GET http://127.0.0.1:50001/hello",
    "POST http://127.0.0.1:50001/handoff",
  ]);
  assert.match(calls[3].body, /"command_center_config_overrides"/);
  assert.equal(page.status.textContent, "Sent to the JobBored app. You can close this tab.");
});

test("W3-3: with nothing saved, or a link the app did not make, the page says so and sends nothing", async () => {
  const code = "Page-empty-code-0123456";
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const hash = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(`${init.method || "GET"} ${url}`);
    return new Response(JSON.stringify({ ok: true, pending: true, port: 50002, codeHash: hash, expiresAt: Date.now() + 60_000 }));
  };
  const empty = fakePage({ hash: `#port=50002&code=${code}`, storage: fakeStorage({ "jb-theme": "night" }), fetchImpl });
  H.boot(empty.win);
  await settle();
  assert.equal(empty.status.textContent, "Nothing is saved in this browser. If you used JobBored in a different browser, open this link there.");
  assert.equal(empty.send.hidden, true);
  const forged = fakePage({ hash: `#port=40000&code=${code}`, storage: fakeStorage({ command_center_config_overrides: "{}" }), fetchImpl });
  H.boot(forged.win);
  await settle();
  assert.equal(forged.status.textContent, H.TEXT.notThisApp);
  assert.equal(forged.send.hidden, true);
  assert.deepEqual(calls, ["GET /__desktop/handoff/pending", "GET /__desktop/handoff/pending"], "only the page's own server was asked");
});

test("the page and its scripts ship as root files the dashboard serves and the app stages", () => {
  const html = readFileSync(join(ROOT, "desktop-handoff.html"), "utf8");
  assert.match(html, /<script src="desktop-handoff-keys\.js"><\/script>\s*<script src="desktop-handoff\.js"><\/script>/);
  assert.match(html, /data-jb-handoff-action="send"[^>]*>Send to the JobBored app</);
  assert.equal((html.match(/jb-btn--primary/g) || []).length, 1, "one solid primary button");
  assert.doesNotMatch(html, /<script>(?!<)/, "no inline script");
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  // main's typecheck:repo passes the root scripts to check-syntax-parallel.mjs as one list.
  const checked = pkg.scripts["typecheck:repo"].split(/\s+/);
  assert.ok(checked.includes("desktop-handoff.js") && checked.includes("desktop-handoff-keys.js"));
});

// ---------------------------------------------------------------- Sol autopilot-w3-train-B4

/**
 * A listener that is not the app's receiver: it answers any hello as the
 * app would (it can echo the code the page sends) and records every byte it
 * gets. Bound to `port` when given, as a program that takes the port after
 * the receiver closed would be.
 */
async function impostor({ port = 0, redirectTo = "" } = {}) {
  const seen = { requests: [], bodyBytes: 0 };
  const server = createServer((req, res) => {
    seen.requests.push(`${req.method} ${req.url}`);
    req.on("data", (c) => (seen.bodyBytes += c.length));
    req.on("end", () => {
      if (redirectTo) {
        res.writeHead(307, { location: redirectTo + req.url, "access-control-allow-origin": "*" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
      res.end(JSON.stringify({ ok: true, app: "jobbored", state: "waiting" }));
    });
  });
  await new Promise((r, j) => {
    server.once("error", j);
    server.listen(port, "127.0.0.1", r);
  });
  return { seen, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test("Sol B4: a setup page left open past expiry sends nothing to whatever took the receiver's port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-b4-expiry-"));
  const configPath = join(dir, "desktop", "config.js");
  const code = "Stale-page-code-0123456";
  const real = await startHandoffReceiver({ code, origins: allowedHandoffOrigins(8080), ttlMs: 50 });
  writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: real.port, code, expiresAt: real.expiresAt });
  const dash = await dashboard(configPath);
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"secret-sheet"}' }), records: {} });
  let stranger = null;
  try {
    const bound = await H.bindDestination({ fragment: { port: real.port, code }, pendingUrl: dash.url + HANDOFF_PENDING_PATH, fetch: pageFetch });
    assert.equal(bound.ok, true);
    // The owner leaves the page open; the receiver expires and closes, and another program takes its port.
    await new Promise((r) => setTimeout(r, 120));
    real.close();
    stranger = await impostor({ port: real.port });
    const sent = await H.sendToApp({ destination: bound, payload, fetch: pageFetch, pendingUrl: dash.url + HANDOFF_PENDING_PATH });
    assert.equal(sent.ok, false);
    assert.equal(stranger.seen.bodyBytes, 0, "the replacement listener received no payload bytes");
    assert.ok(!stranger.seen.requests.some((r) => r.startsWith("POST")), "nothing was posted to it");
  } finally {
    real.close();
    await stranger?.close();
    await dash.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sol B4: a listener that answers the hello without proving it holds the code gets nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-b4-proof-"));
  const configPath = join(dir, "desktop", "config.js");
  const code = "Proof-page-code-0123456";
  const stranger = await impostor();
  // The pending record names the stranger's port with the app's code: the receiver it named was replaced.
  writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: stranger.port, code, expiresAt: Date.now() + 60_000 });
  const dash = await dashboard(configPath);
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"secret-sheet"}' }), records: {} });
  try {
    const pendingUrl = dash.url + HANDOFF_PENDING_PATH;
    const bound = await H.bindDestination({ fragment: { port: stranger.port, code }, pendingUrl, fetch: pageFetch });
    assert.equal(bound.ok, true);
    const sent = await H.sendToApp({ destination: bound, payload, fetch: pageFetch, pendingUrl });
    assert.deepEqual(sent, { ok: false, reason: "no-answer" });
    assert.equal(stranger.seen.bodyBytes, 0);
    assert.ok(!stranger.seen.requests.some((r) => r.startsWith("POST")));
  } finally {
    await stranger.close();
    await dash.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sol B4: the page never follows a redirect from the receiver's port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-b4-redirect-"));
  const configPath = join(dir, "desktop", "config.js");
  const code = "Redirect-code-012345678";
  const sink = await impostor();
  const bouncer = await impostor({ redirectTo: `http://127.0.0.1:${sink.port}` });
  writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: bouncer.port, code, expiresAt: Date.now() + 60_000 });
  const dash = await dashboard(configPath);
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"secret-sheet"}' }), records: {} });
  try {
    const pendingUrl = dash.url + HANDOFF_PENDING_PATH;
    const bound = await H.bindDestination({ fragment: { port: bouncer.port, code }, pendingUrl, fetch: pageFetch });
    const sent = await H.sendToApp({ destination: bound, payload, fetch: pageFetch, pendingUrl });
    assert.equal(sent.ok, false);
    assert.deepEqual(sink.seen.requests, [], "the redirect target was never contacted");
  } finally {
    await sink.close();
    await bouncer.close();
    await dash.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sol B4: the app's real receiver proves it holds the code, and the page sends only after that proof", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-handoff-b4-real-"));
  const configPath = join(dir, "desktop", "config.js");
  const code = "Real-receiver-code-0123";
  const real = await startHandoffReceiver({ code, origins: allowedHandoffOrigins(8080) });
  writePendingHandoff(join(dir, "desktop", "handoff-pending.json"), { port: real.port, code, expiresAt: real.expiresAt });
  const dash = await dashboard(configPath);
  const payload = await H.exportSetup({ storage: fakeStorage({ command_center_config_overrides: '{"sheetId":"s"}' }), records: {} });
  /** @type {Array<{ url: string, init: any }>} */
  const calls = [];
  const recordingFetch = (url, init = {}) => {
    calls.push({ url: String(url), init });
    return pageFetch(url, init);
  };
  try {
    const pendingUrl = dash.url + HANDOFF_PENDING_PATH;
    const bound = await H.bindDestination({ fragment: { port: real.port, code }, pendingUrl, fetch: recordingFetch });
    assert.deepEqual(await H.sendToApp({ destination: bound, payload, fetch: recordingFetch, pendingUrl }), { ok: true });
    assert.deepEqual(real.take()?.localStorage, { command_center_config_overrides: '{"sheetId":"s"}' });
    const hello = calls.find((c) => c.url.endsWith("/hello"));
    assert.ok(hello, "a hello was sent");
    assert.equal(hello.init.headers["x-jobbored-handoff-code"], undefined, "the hello does not carry the code");
    for (const c of calls) assert.equal(c.init.redirect, "error", `${c.url} refuses redirects`);
  } finally {
    real.close();
    await dash.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- Sol autopilot-w3-train-B6

/**
 * An in-memory IndexedDB with real transaction semantics: writes are staged
 * and become visible only when the transaction completes; a failed put
 * aborts its whole transaction. `failAfterPuts` makes the Nth put fail with
 * a quota error, as a full disk would.
 */
function fakeIdb({ seed = {}, failAfterPuts = Infinity } = {}) {
  const data = Object.fromEntries(["resumeVersions", "writingSamples", "settings", "generatedDrafts"].map((s) => [s, new Map((seed[s] || []).map((r) => [r.id, r]))]));
  let puts = 0;
  const db = {
    objectStoreNames: { contains: (n) => Object.hasOwn(data, n) },
    transaction(names, mode) {
      assert.equal(mode, "readwrite");
      const list = Array.isArray(names) ? names : [names];
      const staged = [];
      let failed = null;
      const tx = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore(name) {
          assert.ok(list.includes(name), `store ${name} is in the transaction`);
          return {
            put(record) {
              puts += 1;
              if (puts > failAfterPuts && !failed) failed = Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError" });
              staged.push([name, record]);
              return {};
            },
          };
        },
        abort() {
          failed = failed || new Error("AbortError");
        },
      };
      setTimeout(() => {
        if (failed) {
          tx.error = failed;
          tx.onerror?.({ target: tx });
          tx.onabort?.({ target: tx });
          return;
        }
        for (const [name, record] of staged) data[name].set(record.id, record);
        tx.oncomplete?.({ target: tx });
      }, 1);
      return tx;
    },
  };
  return { openDb: async () => db, data };
}

function snapshot(storage) {
  return Object.fromEntries(storage.map);
}

test("Sol B6: an import that fails in IndexedDB leaves the app's settings exactly as they were (reviewer's reproduction)", async () => {
  const storage = fakeStorage({ command_center_config_overrides: '{"title":"Original"}' });
  storage.removeItem = (k) => storage.map.delete(k);
  const idb = fakeIdb({ failAfterPuts: 1 });
  const payload = await H.exportSetup({
    storage: fakeStorage({ command_center_config_overrides: '{"title":"Imported"}' }),
    records: { resumeVersions: [{ id: "__primary__", text: "new resume" }], writingSamples: [{ id: "s1", text: "sample" }] },
  });
  await assert.rejects(H.applySetup({ storage, openDb: idb.openDb, payload }));
  assert.equal(storage.getItem("command_center_config_overrides"), '{"title":"Original"}', "storedAfterFailure is the original");
  assert.equal(idb.data.resumeVersions.size, 0, "no store kept a partial write");
  assert.equal(idb.data.writingSamples.size, 0);
});

test("Sol B6: a settings write that runs out of room midway is rolled back and IndexedDB is never touched", async () => {
  const storage = fakeStorage({ command_center_config_overrides: '{"title":"Original"}' });
  storage.removeItem = (k) => storage.map.delete(k);
  let writes = 0;
  const realSet = storage.setItem;
  storage.setItem = (k, v) => {
    writes += 1;
    if (writes === 2) throw Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError" });
    return realSet(k, v);
  };
  const before = snapshot(storage);
  const idb = fakeIdb();
  const payload = {
    localStorage: { command_center_config_overrides: '{"title":"Imported"}', "jb-theme": "night" },
    indexedDB: { resumeVersions: [{ id: "__primary__", text: "new" }] },
    skipped: 0,
  };
  assert.equal(KEYS.shouldCarry("jb-theme"), true, "both settings travel");
  await assert.rejects(H.applySetup({ storage, openDb: idb.openDb, payload }));
  storage.setItem = realSet;
  assert.deepEqual(snapshot(storage), before, "every setting is back to what it was");
  assert.equal(idb.data.resumeVersions.size, 0);
});

test("Sol B6: a successful import writes every store in one transaction and every setting, and reports the counts", async () => {
  const storage = fakeStorage({});
  storage.removeItem = (k) => storage.map.delete(k);
  const idb = fakeIdb();
  const payload = await H.exportSetup({
    storage: fakeStorage({ command_center_config_overrides: '{"title":"Imported"}' }),
    records: { resumeVersions: [{ id: "__primary__", text: "r" }], generatedDrafts: [{ id: "d1" }] },
  });
  const counts = await H.applySetup({ storage, openDb: idb.openDb, payload });
  assert.equal(storage.getItem("command_center_config_overrides"), '{"title":"Imported"}');
  assert.equal(idb.data.resumeVersions.size, 1);
  assert.equal(idb.data.generatedDrafts.size, 1);
  assert.deepEqual(counts, { settings: 1, resumes: 1, samples: 0, drafts: 1, skipped: 0 });
});

test("Sol B6: the app window's wait page reports a failed copy and the original setting survives (page path)", async () => {
  const storage = fakeStorage({ command_center_config_overrides: '{"title":"Original"}' });
  storage.removeItem = (k) => storage.map.delete(k);
  const idb = fakeIdb({ failAfterPuts: 0 });
  const payload = await H.exportSetup({
    storage: fakeStorage({ command_center_config_overrides: '{"title":"Imported"}' }),
    records: { resumeVersions: [{ id: "__primary__", text: "new resume" }] },
  });
  /** @type {any[]} */
  const done = [];
  const page = fakePage({ hash: "", search: "?mode=wait", storage, fetchImpl: async () => new Response("{}") });
  page.win.CommandCenterUserContent = { openDb: idb.openDb };
  page.win.jobboredDesktop = {
    handoff: {
      status: async () => ({ state: "ready" }),
      take: async () => ({ state: "ready", payload }),
      confirmReplace: async () => true,
      done: async (counts) => void done.push(counts),
      cancel: async () => {},
    },
  };
  H.boot(page.win);
  await settle();
  await settle();
  assert.deepEqual(done, [{ failed: true }], "main is told the copy failed");
  assert.equal(storage.getItem("command_center_config_overrides"), '{"title":"Original"}', "storedAfterFailure is the original");
});
