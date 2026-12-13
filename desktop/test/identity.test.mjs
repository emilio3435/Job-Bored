// W3-S1: the build fingerprint and who holds a port. The app attaches only to
// a server that echoes this build's fingerprint (and, for the API, has the
// dossier service); every other healthy JobBored is someone else's copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyHolder, isHealthyBody, readBuildFingerprint, reportedVersion } from "../identity.mjs";

const OURS = "0.2.0+abcdef012345-lq2k3";

test("readBuildFingerprint: staged bundle, unstaged checkout, unreadable or bad file", () => {
  const root = mkdtempSync(join(tmpdir(), "jb-identity-"));
  const src = (/** @type {string} */ v) => `${v}+src:${createHash("sha256").update(root, "utf8").digest("hex").slice(0, 16)}`;
  try {
    assert.equal(readBuildFingerprint(root, "0.2.0"), src("0.2.0"), "no build-id.json: the source form names the folder by its hash");
    writeFileSync(join(root, "build-id.json"), JSON.stringify({ buildId: "abcdef012345-lq2k3" }));
    assert.equal(readBuildFingerprint(root, "0.2.0"), OURS);
    writeFileSync(join(root, "build-id.json"), "{not json");
    assert.equal(readBuildFingerprint(root, "0.2.0"), src("0.2.0"));
    writeFileSync(join(root, "build-id.json"), JSON.stringify({ buildId: "../../etc $(id)" }));
    assert.equal(readBuildFingerprint(root, "0.2.0"), src("0.2.0"), "a malformed id is ignored, not echoed");
    assert.equal(readBuildFingerprint(root, undefined), src("0.0.0"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(readBuildFingerprint("/a", "1.0.0", { readFile: () => JSON.stringify({ buildId: "x1" }) }), "1.0.0+x1");
  assert.notEqual(readBuildFingerprint("/a/one", "1.0.0"), readBuildFingerprint("/a/two", "1.0.0"), "two checkouts never share one");
});

test("isHealthyBody is shape only (moved from the supervisor, still exported there)", async () => {
  const { isHealthyBody: fromSupervisor } = await import("../supervisor.mjs");
  assert.equal(fromSupervisor, isHealthyBody);
  assert.equal(isHealthyBody("dashboard", 200, { ok: true, routes: ["ping"] }), true);
  assert.equal(isHealthyBody("dashboard", 500, { ok: true, routes: ["ping"] }), false);
  assert.equal(isHealthyBody("api", 200, { service: "command-center-job-scraper" }), true);
  assert.equal(isHealthyBody("worker", 200, { service: "browser-use-discovery-worker" }), true);
  assert.equal(isHealthyBody("worker", 200, { service: "other" }), false);
});

test("classifyHolder: every row of the own-servers table", () => {
  const dash = { ok: true, routes: ["ping"], runtime: "desktop", desktopBuild: OURS };
  const api = { service: "command-center-job-scraper", desktopBuild: OURS, workflow: true };
  const worker = { service: "browser-use-discovery-worker", desktopBuild: OURS };
  // own
  assert.equal(classifyHolder("dashboard", 200, dash, OURS), "own");
  assert.equal(classifyHolder("api", 200, api, OURS), "own");
  assert.equal(classifyHolder("worker", 200, worker, OURS), "own");
  // other-jobbored: a different or missing fingerprint
  assert.equal(classifyHolder("dashboard", 200, { ...dash, desktopBuild: "0.1.0+111111111111-a" }, OURS), "other-jobbored");
  assert.equal(classifyHolder("dashboard", 200, { ok: true, routes: ["ping"], runtime: "source" }, OURS), "other-jobbored");
  assert.equal(classifyHolder("worker", 200, { service: "browser-use-discovery-worker" }, OURS), "other-jobbored");
  assert.equal(classifyHolder("api", 200, { ...api, desktopBuild: "0.2.0+src:/Users/x/Job-Bored" }, OURS), "other-jobbored");
  // own-broken: our API without the dossier service
  assert.equal(classifyHolder("api", 200, { ...api, workflow: false }, OURS), "own-broken");
  assert.equal(classifyHolder("api", 200, { service: "command-center-job-scraper", desktopBuild: OURS }, OURS), "own-broken");
  // none
  assert.equal(classifyHolder("dashboard", 200, { gateway: true }, OURS), "none");
  assert.equal(classifyHolder("api", 503, api, OURS), "none");
  assert.equal(classifyHolder("worker", 200, null, OURS), "none");
});

test("classifyHolder never calls a fingerprint-less server ours, even when we have none", () => {
  const bare = { ok: true, routes: ["ping"] };
  assert.equal(classifyHolder("dashboard", 200, bare, ""), "other-jobbored");
  assert.equal(classifyHolder("dashboard", 200, bare, /** @type {any} */ (undefined)), "other-jobbored");
});

test("reportedVersion prefers the app version and ignores junk", () => {
  assert.equal(reportedVersion({ desktopVersion: "0.1.0", version: "1.9.0" }), "0.1.0");
  assert.equal(reportedVersion({ version: "1.9.0" }), "1.9.0");
  assert.equal(reportedVersion({ version: "<script>" }), "");
  assert.equal(reportedVersion(null), "");
});

test("Sol S5: an unstaged checkout under a folder with non-ASCII characters still gets a fingerprint the children accept", async () => {
  const runtimeEnv = await import("../../scripts/lib/runtime-env.mjs");
  const repo = join(tmpdir(), "..");
  for (const root of ["/Users/Émilio/Job-Bored", "/Users/me/Búsqueda de empleo/Job-Bored", "/Users/me/求职/Job-Bored", "/Users/a b/Job-Bored/desktop/.."]) {
    const build = readBuildFingerprint(root, "0.2.0");
    assert.match(build, /^0\.2\.0\+src:[0-9a-f]{16}$/, `${root}: a hash of the folder, printable and bounded`);
    assert.doesNotThrow(
      () => runtimeEnv.resolveDevServerEnv({ appRoot: repo, home: "/Users/tester", execPath: "/bin/echo", desktop: true, desktopVersion: "0.2.0", desktopBuild: build, baseEnv: { PATH: "/usr/bin" } }),
      `${root}: runtime-env takes it`,
    );
  }
  // The same folder however it is written; two folders never share one.
  assert.equal(readBuildFingerprint("/Users/a b/Job-Bored/desktop/..", "0.2.0"), readBuildFingerprint("/Users/a b/Job-Bored", "0.2.0"));
  assert.notEqual(readBuildFingerprint("/Users/Émilio/Job-Bored", "0.2.0"), readBuildFingerprint("/Users/Emilio/Job-Bored", "0.2.0"));
});
