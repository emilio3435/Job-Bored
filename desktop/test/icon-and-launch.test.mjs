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

  it("should open the dashboard after a manual launch, but not after a login-item launch", () => {
    assert.match(main, /else if \(!openedAtLogin\(\)\) \{[\s\S]*?await openTarget\(DASHBOARD_URL\);/);
    assert.match(main, /app\.getLoginItemSettings\(\)\.wasOpenedAtLogin/);
  });

  it("should open the dashboard when the running app is opened again", () => {
    assert.match(main, /app\.on\("activate", \(\) => void openTarget\(DASHBOARD_URL\)\);/);
  });
});
