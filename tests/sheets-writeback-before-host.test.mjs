// C6: the Mac build's packaged release check caught "Cannot read properties of
// undefined (reading 'host')" (sheets-writeback.js). The inbox redraws on an
// account event; when bridge-registry.js had not run yet (a slow script load),
// listWriteIncidents() asked a host that was not there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(join(import.meta.dirname, "..", "sheets-writeback.js"), "utf8");

function loadBeforeHost() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const document = { addEventListener() {}, dispatchEvent() {}, getElementById: () => null, querySelectorAll: () => [] };
  const window = { JobBoredApp: {}, document, localStorage: storage, sessionStorage: storage, addEventListener() {}, setTimeout, clearTimeout };
  window.window = window;
  vm.runInContext(source, vm.createContext({ window, document, console, URL, URLSearchParams, CustomEvent: class {}, setTimeout, clearTimeout, localStorage: storage, sessionStorage: storage }), { filename: "sheets-writeback.js" });
  return window.JobBoredApp;
}

test("before the app wires its host, the incident list is empty instead of throwing", () => {
  const app = loadBeforeHost();
  assert.equal(app.core, undefined, "the host is not wired yet");
  assert.equal(app.sheetsWrite.listWriteIncidents().length, 0);
});

test("once the host is wired, the same call asks it", () => {
  const app = loadBeforeHost();
  let asked = 0;
  app.core = { host: { getAccessToken: () => { asked += 1; return ""; } } };
  assert.equal(app.sheetsWrite.listWriteIncidents().length, 0, "signed out: still empty");
  assert.equal(asked, 1);
});
