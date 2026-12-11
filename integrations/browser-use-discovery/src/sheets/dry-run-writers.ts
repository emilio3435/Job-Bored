// Stage 2g (docs/DISCOVERY-STREAMLINE-PLAN.md): a dry-run mode for measuring
// discovery without touching any Google Sheet. When the worker starts with
// BROWSER_USE_DISCOVERY_DRY_RUN_OUTPUT=<file>, every Pipeline write and every
// DiscoveryRuns row goes to that local JSON-lines file instead. Searches still
// run (SerpApi, Gemini, company boards); nothing is written to a sheet.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { NormalizedLead, PipelineWriteResult } from "../contracts.ts";
import type { PipelineWriter } from "./pipeline-writer.ts";
import type { DiscoveryRunsLogger } from "./discovery-runs-writer.ts";

export const DRY_RUN_OUTPUT_ENV = "BROWSER_USE_DISCOVERY_DRY_RUN_OUTPUT";

export function dryRunOutputPath(env: Record<string, string | undefined> = process.env): string {
  return String(env[DRY_RUN_OUTPUT_ENV] || "").trim();
}

function append(outputPath: string, record: Record<string, unknown>): void {
  mkdirSync(dirname(outputPath), { recursive: true });
  appendFileSync(outputPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
}

/** Records the leads a run would write; reports them all as appended. */
export function createDryRunPipelineWriter(outputPath: string): PipelineWriter {
  return {
    async write(sheetId: string, leads: NormalizedLead[]): Promise<PipelineWriteResult> {
      append(outputPath, { kind: "pipeline_write", sheetId, at: new Date().toISOString(), leads });
      return {
        sheetId,
        appended: leads.length,
        updated: 0,
        skippedDuplicates: 0,
        skippedBlacklist: 0,
        warnings: ["Dry run: leads were recorded locally, not written to the sheet."],
      };
    },
  };
}

/** Records the DiscoveryRuns row a run would append. */
export function createDryRunDiscoveryRunsLogger(outputPath: string): DiscoveryRunsLogger {
  return {
    async append(sheetId, row) {
      append(outputPath, { kind: "discovery_runs_row", sheetId, at: new Date().toISOString(), row });
      return { ok: true, created: false };
    },
  };
}
