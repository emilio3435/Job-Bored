/* JobBored for Mac: the app ships the mascot icon and is a windowed Mac
   app. As a menu-bar app with no window, a launch with nothing on screen
   read as "the app doesn't open". The lifecycle rules themselves are
   behavior tests in launch-policy.test.mjs; these pin the wiring. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(desktop, name));

describe("app icon", () => {
  it("should ship a real .icns with a 1024 px (512@2x) image in the build resources", () => {
    const icns = read("build/icon.icns");
    assert.equal(icns.subarray(0, 4).toString("latin1"), "icns");
    assert.ok(icns.includes(Buffer.from("ic10")), "512@2x (1024 px) slot present");
    assert.ok(icns.includes(Buffer.from("ic07")), "128 px slot present");
  });

  it("should point electron-builder at that folder, where it picks up icon.icns", () => {
    assert.match(read("electron-builder.yml").toString(), /^\s*buildResources: build\s*$/m);
  });
});

describe("a windowed Mac app (W3-S2)", () => {
  const main = read("main.mjs").toString();

  it("should not be menu-bar-only: no LSUIElement, so the Dock icon and Cmd-Tab entry exist", () => {
    assert.equal(/LSUIElement/.test(read("electron-builder.yml").toString()), false);
  });

  it("should hide the Dock icon only in a smoke run", () => {
    const hides = main.split("\n").filter((line) => line.includes("dock?.hide"));
    assert.equal(hides.length, 1);
    assert.match(hides[0], /dockDecision\(\{ smoke: true \}\)/);
  });

  it("should never hand the dashboard to the browser except through the Open in My Browser helper", () => {
    assert.equal(main.includes("shell.openExternal(DASHBOARD_URL"), false);
    assert.equal(main.includes("shell.openExternal(BROWSER_DASHBOARD_URL"), false);
    assert.equal(main.split("openExternal(DASHBOARD_URL)").length - 1, 0, "the window's address is never opened in the browser");
    // The browser gets the name its own JobBored data lives under (Sol B1 moved the window to 127.0.0.1).
    assert.equal(main.split("openExternal(BROWSER_DASHBOARD_URL)").length - 1, 1, "one helper");
    assert.match(main, /function openInBrowser\(\) \{\s*openExternal\(BROWSER_DASHBOARD_URL\);/);
  });

  it("should load every target into the window through openTarget, after the fingerprint check", () => {
    const loads = main.match(/\.loadURL\(/g) || [];
    assert.equal(loads.length, 2, "openTarget and the smoke window only");
    const body = main.slice(main.indexOf("async function openTarget"), main.indexOf("const STATE_TEXT"));
    assert.ok(body.indexOf("dashboardIsOurs()") < body.indexOf(".loadURL("), "fingerprint before loadURL");
  });

  it("should tell the servers the app has a window and give the API its timer secret", () => {
    assert.match(main, /desktopWindow: true,\s*autopilotToken,\s*launchKey,\s*ports: DEFAULT_PORTS/);
  });

  it("should show one conflict warning at a time", () => {
    assert.match(main, /if \(!conflictWarning\) \{/);
  });
});
