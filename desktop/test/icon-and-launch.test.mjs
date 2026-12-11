/* JobBored for Mac: the app ships the mascot icon, and opening the app shows
   something. It is a menu-bar app with no window, so a launch with nothing
   on screen read as "the app doesn't open". */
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

describe("opening the app", () => {
  const main = read("main.mjs").toString();

  it("should open exactly one target at startup: a queued deep link, else the dashboard unless it was a login launch", () => {
    assert.match(main, /const target = pendingTarget \|\| \(openedAtLogin\(\) \? null : DASHBOARD_URL\);\s*pendingTarget = null;\s*startupSettled = true;/);
    assert.match(main, /app\.getLoginItemSettings\(\)\.wasOpenedAtLogin/);
  });

  it("should queue deep links and second launches until startup has opened its target", () => {
    assert.match(main, /if \(!ready \|\| !startupSettled\) \{\s*pendingTarget = parsed\.target;/);
    assert.match(main, /if \(!startupSettled\) \{\s*pendingTarget = pendingTarget \|\| DASHBOARD_URL;/);
  });

  it("should open the dashboard when the running app is opened again, and only after startup", () => {
    assert.match(main, /app\.on\("activate", \(\) => \{\s*if \(startupSettled\) void openTarget\(DASHBOARD_URL\)/);
  });

  it("should show one conflict warning at a time", () => {
    assert.match(main, /if \(!conflictWarning\) \{/);
  });
});
