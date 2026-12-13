/**
 * Rule 5 of W4 3.7: the release check's main pass sets no product switch, so
 * it can only see the dossier the app really ships. This reads the driver and
 * every file in tests/release-check/ and fails when one of them:
 *   - names the workflow state folder or preview-mode variables,
 *   - turns the dossier's page switch on or off anywhere except the fence's
 *     switch-off canary branch,
 *   - sets the workflow fixture switch at all (W4-S6's sample pass will be
 *     the one allowed place),
 *   - sets the API's workflow variable anywhere except the driver's
 *     api-unmounted canary branch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const SELF = "no-switch.test.mjs";

function files() {
  const out = [join(ROOT, "scripts", "desktop-release-check.mjs")];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (name === "test-results" || name === "node_modules") continue;
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(mjs|js|cjs|json)$/.test(name) && name !== SELF) out.push(full);
    }
  };
  walk(join(ROOT, "tests", "release-check"));
  return out;
}

/** 1-based line numbers of every match. */
function hits(text, pattern) {
  const lines = [];
  for (const m of text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`))) {
    lines.push(text.slice(0, m.index).split("\n").length);
  }
  return lines;
}

const ENABLED_SET = /roleWorkflowEnabled\s*(?:=(?!=)|:\s*(?:true|false|!|1|0|["'`]))/;
const FIXTURE_SET = /roleWorkflowFixture\s*(?:=(?!=)|:\s*(?:true|false|!|1|0|["'`]))/;
const WORKFLOW_SET = /JOBBORED_WORKFLOW\b(?!_DIR)\s*(?:=(?!=)|:)|\[\s*["'`]JOBBORED_WORKFLOW["'`]\s*\]\s*=(?!=)/;

test("the scan covers the driver and the journey files", () => {
  const names = files().map((f) => relative(ROOT, f));
  for (const expected of [
    "scripts/desktop-release-check.mjs",
    "tests/release-check/fence.mjs",
    "tests/release-check/fixtures.mjs",
    "tests/release-check/release-check.spec.mjs",
    "tests/release-check/canary.mjs",
  ]) {
    assert.ok(names.includes(expected), `${expected} is not scanned`);
  }
});

test("no release-check file names the workflow state folder or preview mode", () => {
  for (const file of files()) {
    const text = readFileSync(file, "utf8");
    assert.deepEqual(hits(text, /JOBBORED_WORKFLOW_DIR/), [], `${relative(ROOT, file)} names JOBBORED_WORKFLOW_DIR`);
    assert.deepEqual(hits(text, /JOBBORED_PREVIEW/), [], `${relative(ROOT, file)} names JOBBORED_PREVIEW`);
  }
});

test("roleWorkflowEnabled is set only in the fence's switch-off canary branch", () => {
  for (const file of files()) {
    const text = readFileSync(file, "utf8");
    const lines = hits(text, ENABLED_SET);
    if (!file.endsWith(join("release-check", "fence.mjs"))) {
      assert.deepEqual(lines, [], `${relative(ROOT, file)} sets roleWorkflowEnabled`);
      continue;
    }
    assert.equal(lines.length, 1, "fence.mjs sets roleWorkflowEnabled in exactly one place");
    const before = text.split("\n").slice(Math.max(0, lines[0] - 4), lines[0]).join("\n");
    assert.match(before, /breakName === "switch-off"/, "the one place is inside the switch-off canary branch");
  }
});

test("roleWorkflowFixture is never set", () => {
  for (const file of files()) {
    assert.deepEqual(hits(readFileSync(file, "utf8"), FIXTURE_SET), [], `${relative(ROOT, file)} sets roleWorkflowFixture`);
  }
});

test("JOBBORED_WORKFLOW is set only in the driver's api-unmounted canary wrapper", () => {
  for (const file of files()) {
    const text = readFileSync(file, "utf8");
    const lines = hits(text, WORKFLOW_SET);
    if (!file.endsWith("desktop-release-check.mjs")) {
      assert.deepEqual(lines, [], `${relative(ROOT, file)} sets JOBBORED_WORKFLOW`);
      continue;
    }
    assert.equal(lines.length, 1, "the driver sets JOBBORED_WORKFLOW in exactly one place");
    // C-9: that one place is inside sourceRuntimeEnv, after its api-unmounted guard.
    const all = text.split("\n");
    const start = all.findIndex((l) => l.startsWith("export function sourceRuntimeEnv("));
    const guard = all.findIndex((l, i) => i > start && /if \(breakName !== "api-unmounted"\) return runtimeEnv;/.test(l));
    const end = all.findIndex((l, i) => i > start && l === "}");
    assert.ok(start >= 0 && start < guard && guard < lines[0] - 1 && lines[0] - 1 < end, "JOBBORED_WORKFLOW is set only in sourceRuntimeEnv's api-unmounted branch");
  }
});

test("the patterns catch what they guard (so this test cannot pass by matching nothing)", () => {
  assert.ok(ENABLED_SET.test("cfg.roleWorkflowEnabled = true;"));
  assert.ok(ENABLED_SET.test("{ roleWorkflowEnabled: true }"));
  assert.ok(!ENABLED_SET.test("cfg.roleWorkflowEnabled === true"));
  assert.ok(!ENABLED_SET.test("roleWorkflowEnabled: cfg.roleWorkflowEnabled"));
  assert.ok(FIXTURE_SET.test("window.COMMAND_CENTER_CONFIG.roleWorkflowFixture = true"));
  assert.ok(WORKFLOW_SET.test('env.JOBBORED_WORKFLOW = "1"'));
  assert.ok(WORKFLOW_SET.test('{ JOBBORED_WORKFLOW: "1" }'));
  assert.ok(WORKFLOW_SET.test("JOBBORED_WORKFLOW=0"));
  assert.ok(!WORKFLOW_SET.test("JOBBORED_WORKFLOW_DIR=/tmp"));
});
