/**
 * C6 · a page that is leaving sends nothing on the strength of a failure.
 *
 * A reload or navigation cancels the page's own fetches; a cancelled fetch
 * rejects like an offline one. Code that answers a failed request with
 * another request (a fallback read, a retry, a host action) would send it on
 * the page's way out, where no route or fence of the page sees it (CI run
 * 49019775793: the Sheet read's public fallback reached docs.google.com).
 *
 * page-leaving.js is the one shared answer. These checks reproduce
 * Chromium's order (measured): a window's pagehide listeners run in the
 * order they were added, and a cancelled fetch's rejection runs in the
 * microtask checkpoint between two of them, so a listener another script
 * added first runs before the helper's mark is set.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";

const repoRoot = join(import.meta.dirname, "..");
const read = (name) => readFileSync(join(repoRoot, name), "utf8");

async function drainMicrotasks() {
  for (let i = 0; i < 200; i += 1) await Promise.resolve();
}

/**
 * Dispatch pagehide the way Chromium does: each window listener in the
 * order added, a microtask checkpoint after each. `cancel` rejects the
 * page's open fetches right after the first listener.
 */
async function leavePage(win, cancel) {
  const listeners = [...(win.listeners.pagehide || [])];
  for (let i = 0; i < listeners.length; i += 1) {
    listeners[i]({ type: "pagehide", persisted: false });
    if (i === 0 && cancel) cancel();
    await drainMicrotasks();
  }
}

function showPage(win, persisted = true) {
  for (const fn of win.listeners.pageshow || []) fn({ type: "pageshow", persisted });
}

/** Another script's pagehide listener, added before page-leaving.js's. */
function addEarlierListener(win) {
  (win.listeners.pagehide || (win.listeners.pagehide = [])).unshift(() => {});
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Page scripts that act on a failed request and ask the helper first. */
const HELPER_USERS = [
  "settings-profile-tab.js",
];

function loadHelper() {
  const listeners = {};
  const win = {
    listeners,
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
    setTimeout,
    clearTimeout,
  };
  win.window = win;
  vm.runInContext(read("page-leaving.js"), vm.createContext(win), { filename: "page-leaving.js" });
  return win;
}

describe("page-leaving.js", () => {
  it("answers staying on a page that stays, within one task", async () => {
    const win = loadHelper();
    assert.equal(win.JobBoredPageLeaving.isLeaving(), false);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), true);
  });

  for (const earlier of [false, true]) {
    it(`answers leaving to a failure handler that runs during pagehide${earlier ? ", after another script's earlier listener" : ""}`, async () => {
      const win = loadHelper();
      if (earlier) addEarlierListener(win);
      let answer = null;
      let marked = null;
      await leavePage(win, () => {
        // What a cancelled fetch's catch block sees, and asks.
        marked = win.JobBoredPageLeaving.isLeaving();
        win.JobBoredPageLeaving.stillHere().then((v) => { answer = v; });
      });
      await settle();
      // With an earlier listener the mark is not set yet when the failure
      // runs; the one-task wait is what makes the answer right.
      assert.equal(marked, !earlier);
      assert.equal(answer, false);
    });
  }

  it("clears when the page comes back from the back/forward cache", async () => {
    const win = loadHelper();
    await leavePage(win);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), false);
    showPage(win, true);
    assert.equal(win.JobBoredPageLeaving.isLeaving(), false);
    assert.equal(await win.JobBoredPageLeaving.stillHere(), true);
  });

  it("is loaded by index.html before every page script that asks it", () => {
    const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1].split("?")[0]);
    const local = scripts.filter((src) => !/^(?:https?:)?\/\//.test(src));
    assert.equal(local[0], "page-leaving.js", "page-leaving.js is the first page script");
    for (const file of HELPER_USERS) {
      assert.ok(read(file).includes("JobBoredPageLeaving"), `${file} asks page-leaving.js`);
      assert.ok(local.indexOf(file) > 0, `${file} loads after page-leaving.js`);
    }
  });
});
