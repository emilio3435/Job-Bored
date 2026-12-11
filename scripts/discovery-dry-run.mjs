#!/usr/bin/env node
/**
 * Discovery dry run (Stage 2g, docs/DISCOVERY-STREAMLINE-PLAN.md).
 *
 * Runs one real discovery search — SerpApi, Gemini and company boards are
 * called — and writes NOTHING to any Google Sheet: the worker starts with
 * BROWSER_USE_DISCOVERY_DRY_RUN_OUTPUT, so leads and run rows go to a local
 * file. The worker uses a throwaway copy of its state database and config;
 * the real ~/.jobbored files are only read (the .env for keys, the profile).
 *
 * Prints a measurement summary: listings seen, leads kept, on-target share,
 * "Remote not stated" count, sources, top rejection reasons, sample titles.
 *
 * Usage:
 *   node scripts/discovery-dry-run.mjs [--max-leads 30] [--port 8655]
 *     [--timeout-min 40] [--out summary.json]
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseDotEnv } from "./lib/env.mjs";
import { isOnTargetTitle } from "./replay-title-matcher.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_HOME = process.env.BROWSER_USE_DISCOVERY_WORKER_HOME || join(homedir(), ".jobbored", "browser-use-discovery");
const REMOTE_NOT_STATED_TAG = "Remote not stated";

function parseArgs(argv) {
  const out = { maxLeads: 30, port: 8655, timeoutMin: 40, out: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const [arg, next] = [argv[i], argv[i + 1]];
    if (arg === "--max-leads") out.maxLeads = Number(next);
    else if (arg === "--port") out.port = Number(next);
    else if (arg === "--timeout-min") out.timeoutMin = Number(next);
    else if (arg === "--out") out.out = resolve(next);
    else throw new Error(`unknown argument: ${arg}`);
    i += 1;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealthy(port, deadlineMs) {
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      // not yet
    }
    await sleep(500);
  }
  return false;
}

function runNode(args, env) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, args, { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

export function summarize(leads, runStatus) {
  const lifecycle = (runStatus && runStatus.lifecycle) || {};
  const byReason = (lifecycle.filterStats && lifecycle.filterStats.byReason) || {};
  const sources = {};
  for (const lead of leads) sources[lead.sourceId] = (sources[lead.sourceId] || 0) + 1;
  const onTarget = leads.filter((lead) => isOnTargetTitle(lead.title || "")).length;
  return {
    status: runStatus && runStatus.status,
    reasonCode: lifecycle.reasonCode || "",
    listingsSeen: lifecycle.listingCount ?? null,
    leadsKept: leads.length,
    onTarget,
    onTargetShare: leads.length ? Math.round((onTarget / leads.length) * 100) : 0,
    remoteNotStated: leads.filter((lead) => (lead.tags || []).includes(REMOTE_NOT_STATED_TAG)).length,
    sources,
    topRejections: Object.entries(byReason)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6),
    sampleTitles: leads.slice(0, 30).map((lead) => `${lead.title} — ${lead.company}`),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const envFile = join(WORKER_HOME, ".env");
  const configFile = join(WORKER_HOME, "worker-config.json");
  if (!existsSync(envFile) || !existsSync(configFile)) {
    throw new Error(`worker home ${WORKER_HOME} has no .env or worker-config.json`);
  }
  const secret = String(parseDotEnv(envFile).BROWSER_USE_DISCOVERY_WEBHOOK_SECRET || "").trim();
  if (!secret) throw new Error("BROWSER_USE_DISCOVERY_WEBHOOK_SECRET is not set");

  const scratch = mkdtempSync(join(tmpdir(), "jb-dry-run-"));
  const output = join(scratch, "dry-run.jsonl");
  let worker = null;
  try {
    // Throwaway copies: the run may update memory, hunts and caches.
    const config = JSON.parse(readFileSync(configFile, "utf8"));
    if (Number.isInteger(args.maxLeads) && args.maxLeads > 0) config.maxLeadsPerRun = args.maxLeads;
    writeFileSync(join(scratch, "worker-config.json"), JSON.stringify(config, null, 2));
    for (const name of ["worker-state.sqlite", "worker-state.sqlite-wal", "worker-state.sqlite-shm"]) {
      const from = join(WORKER_HOME, name);
      if (existsSync(from)) copyFileSync(from, join(scratch, name));
    }
    const env = {
      ...process.env,
      BROWSER_USE_DISCOVERY_RUN_MODE: "local",
      BROWSER_USE_DISCOVERY_HOST: "127.0.0.1",
      BROWSER_USE_DISCOVERY_PORT: String(args.port),
      BROWSER_USE_DISCOVERY_WORKER_HOME: scratch,
      BROWSER_USE_DISCOVERY_WORKER_CONFIG: join(scratch, "worker-config.json"),
      BROWSER_USE_DISCOVERY_CONFIG_PATH: join(scratch, "worker-config.json"),
      BROWSER_USE_DISCOVERY_STATE_DB_PATH: join(scratch, "worker-state.sqlite"),
      BROWSER_USE_DISCOVERY_RUN_STATE_DIR: join(scratch, "run-state"),
      BROWSER_USE_DISCOVERY_WORKER_ENV: envFile,
      BROWSER_USE_DISCOVERY_ENV_FILE: envFile,
      BROWSER_USE_DISCOVERY_ASYNC_ACK: "true",
      BROWSER_USE_DISCOVERY_DRY_RUN_OUTPUT: output,
    };
    const workerLog = join(scratch, "worker.log");
    worker = spawn(
      process.execPath,
      ["--experimental-strip-types", join(REPO_ROOT, "integrations/browser-use-discovery/src/server.ts")],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let logText = "";
    worker.stdout.on("data", (c) => (logText += c));
    worker.stderr.on("data", (c) => (logText += c));
    if (!(await waitHealthy(args.port, Date.now() + 60_000))) {
      writeFileSync(workerLog, logText);
      throw new Error(`dry-run worker did not become healthy on port ${args.port}; log: ${workerLog}`);
    }
    if (!/DRY RUN: no sheet writes/.test(logText)) {
      throw new Error("worker did not confirm dry-run mode; refusing to run");
    }
    console.log(`dry run: worker up on 127.0.0.1:${args.port}; leads go to ${output} (no sheet writes)`);

    const dispatch = await runNode(
      // The dry-run worker is already healthy, so the runner never starts one.
      [join(REPO_ROOT, "scripts/run-scheduled-discovery.mjs"), "--trigger", "cli", "--port", String(args.port)],
      env,
    );
    const ack = dispatch.stdout.slice(dispatch.stdout.indexOf("{"));
    let runId = "";
    try {
      runId = JSON.parse(ack).runId || "";
    } catch {
      // handled below
    }
    if (dispatch.code !== 0 || !runId) {
      throw new Error(`dispatch failed (exit ${dispatch.code}): ${dispatch.stderr || dispatch.stdout}`);
    }
    console.log(`dry run: run ${runId} accepted; waiting (up to ${args.timeoutMin} min)`);

    const deadline = Date.now() + args.timeoutMin * 60_000;
    let status = null;
    while (Date.now() < deadline) {
      await sleep(15_000);
      try {
        const res = await fetch(`http://127.0.0.1:${args.port}/runs/${runId}`, {
          headers: { "x-discovery-secret": secret },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) status = await res.json();
      } catch {
        // keep polling
      }
      if (status && status.terminal) break;
    }
    if (!status || !status.terminal) throw new Error("run did not finish before the timeout");

    const leads = existsSync(output)
      ? readFileSync(output, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .filter((record) => record.kind === "pipeline_write")
          .flatMap((record) => record.leads)
      : [];
    const summary = { runId, maxLeadsPerRun: config.maxLeadsPerRun, ...summarize(leads, status) };
    if (args.out) writeFileSync(args.out, `${JSON.stringify({ summary, leads }, null, 2)}\n`);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (worker) worker.kill("SIGTERM");
    await sleep(500);
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`discovery-dry-run: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
