// Stage 2g: dry-run mode records leads and run rows locally; no sheet write.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DRY_RUN_OUTPUT_ENV,
  createDryRunDiscoveryRunsLogger,
  createDryRunPipelineWriter,
  dryRunOutputPath,
} from "../../src/sheets/dry-run-writers.ts";

test("2g: the dry-run writer records leads and reports them appended; the runs logger records rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-dry-"));
  try {
    const out = join(dir, "nested", "dry.jsonl");
    const result = await createDryRunPipelineWriter(out).write("sheet_1", [{ title: "Head of Growth" } as any]);
    assert.equal(result.appended, 1);
    assert.equal(result.updated, 0);
    assert.match(result.warnings[0], /Dry run/);
    const logged = await createDryRunDiscoveryRunsLogger(out).append("sheet_1", { runId: "run_1" } as any);
    assert.deepEqual(logged, { ok: true, created: false });
    const lines = readFileSync(out, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(lines.map((l) => l.kind), ["pipeline_write", "discovery_runs_row"]);
    assert.equal(lines[0].leads[0].title, "Head of Growth");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("2g: dry-run mode is off unless the env var names a file", () => {
  assert.equal(dryRunOutputPath({}), "");
  assert.equal(dryRunOutputPath({ [DRY_RUN_OUTPUT_ENV]: " /tmp/x.jsonl " }), "/tmp/x.jsonl");
});
