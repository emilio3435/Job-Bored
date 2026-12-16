#!/usr/bin/env node
/**
 * CI maintenance helper for Job-Bored:
 *   1. Validates docs/ci/flake-quarantine.json (time-boxed <=30d expiry, forbids
 *      quarantining contract, security, or image/runtime governance tests).
 *   2. Measures Playwright shard-weight drift from recent live CI logs for
 *      tests/e2e-journey and tests/e2e-visual and can refresh
 *      scripts/pw-shard-weights.json when drift exceeds 15%.
 *   3. Emits a Markdown flaky-job and quarantine report across recent CI runs.
 *
 * Usage:
 *   node scripts/ci-maintenance.mjs --check-quarantine
 *   node scripts/ci-maintenance.mjs --report [--repo emilio3435/Job-Bored] [--write-weights]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_QUARANTINE_PATH = path.join(DEFAULT_REPO_ROOT, "docs/ci/flake-quarantine.json");
export const DEFAULT_WEIGHTS_PATH = path.join(SCRIPT_DIR, "pw-shard-weights.json");

const MAX_DAYS_AHEAD = 30;
const MAX_ENTRIES = 40;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN_PATTERNS = [
  /contract/i,
  /security/i,
  /holes-host-image-assets/i,
  /dependency-governance/i,
  /node-version-alignment/i,
];

export function validateQuarantine(raw, todayUtc = new Date().toISOString().slice(0, 10)) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("flake-quarantine.json must be a JSON object");
  }
  const keys = Object.keys(raw).sort();
  if (JSON.stringify(keys) !== JSON.stringify(["expires", "tests", "version"])) {
    throw new Error(`flake-quarantine.json must have exact keys version, expires, tests (got ${keys.join(", ")})`);
  }
  if (raw.version !== 1) {
    throw new Error(`flake-quarantine.json version must be 1 (got ${String(raw.version)})`);
  }
  if (!Array.isArray(raw.tests)) {
    throw new Error("flake-quarantine.json tests must be an array");
  }
  if (raw.tests.length > MAX_ENTRIES) {
    throw new Error(`flake-quarantine.json exceeds max ${MAX_ENTRIES} entries`);
  }

  if (raw.tests.length === 0) {
    if (raw.expires !== null) {
      throw new Error("Empty flake-quarantine.json must set expires to null");
    }
    return { version: 1, expires: null, tests: [] };
  }

  if (typeof raw.expires !== "string" || !DATE_RE.test(raw.expires)) {
    throw new Error("Non-empty flake-quarantine.json must set expires to YYYY-MM-DD");
  }
  const todayMs = Date.parse(`${todayUtc}T00:00:00Z`);
  const expMs = Date.parse(`${raw.expires}T00:00:00Z`);
  if (!Number.isFinite(expMs)) {
    throw new Error(`Invalid expires date: ${raw.expires}`);
  }
  const deltaDays = Math.floor((expMs - todayMs) / 86_400_000);
  if (deltaDays < 0) {
    throw new Error(`flake-quarantine.json expired on ${raw.expires} (today ${todayUtc})`);
  }
  if (deltaDays > MAX_DAYS_AHEAD) {
    throw new Error(`flake-quarantine.json expires ${deltaDays}d ahead (max ${MAX_DAYS_AHEAD}d)`);
  }

  const seen = new Set();
  const validated = [];
  for (const item of raw.tests) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Each quarantine entry must be an object");
    }
    const { id, reason, issue } = item;
    if (typeof id !== "string" || id.trim().length < 3) {
      throw new Error("Quarantine entry requires non-empty string id");
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate quarantine entry: ${id}`);
    }
    seen.add(id);
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(id)) {
        throw new Error(`Forbidden quarantine target (${pat}): ${id}`);
      }
    }
    if (typeof reason !== "string" || reason.trim().length < 5 || reason.length > 200) {
      throw new Error(`Quarantine entry ${id} requires reason (5..200 chars)`);
    }
    if (typeof issue !== "number" || !Number.isInteger(issue) || issue <= 0) {
      throw new Error(`Quarantine entry ${id} requires positive integer issue number`);
    }
    validated.push({ id: id.trim(), reason: reason.trim(), issue });
  }
  return { version: 1, expires: raw.expires, tests: validated };
}

export function parsePlaywrightLogWeights(logText) {
  const clean = logText.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const totals = {};
  let flakyTests = 0;
  for (const line of clean.split(/\r?\n/)) {
    if (/\b\d+\s+flaky\b/i.test(line)) {
      const fm = /(\d+)\s+flaky/i.exec(line);
      if (fm) flakyTests += Number(fm[1]);
    }
    const m = /([A-Za-z0-9_./-]+\.spec\.mjs):\d+:\d+.*?\((\d+(?:\.\d+)?)(ms|s)\)/.exec(line);
    if (!m) continue;
    const spec = m[1];
    const sec = m[3] === "ms" ? Number(m[2]) / 1000 : Number(m[2]);
    if (Number.isFinite(sec) && sec >= 0) {
      totals[spec] = Math.round(((totals[spec] ?? 0) + sec) * 10) / 10;
    }
  }
  const sorted = Object.fromEntries(Object.entries(totals).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { weights: sorted, flakyTests };
}

export function computeWeightDrift(current, measured) {
  const added = [];
  let maxRelativeDrift = 0;
  for (const [spec, nextVal] of Object.entries(measured)) {
    const prevVal = current[spec];
    if (prevVal === undefined) {
      added.push(spec);
      continue;
    }
    const base = Math.max(prevVal, 5);
    const rel = Math.abs(nextVal - prevVal) / base;
    if (rel > maxRelativeDrift) maxRelativeDrift = rel;
  }
  return {
    added,
    maxRelativeDrift: Math.round(maxRelativeDrift * 1000) / 1000,
    needsRefresh: added.length > 0 || maxRelativeDrift >= 0.15,
  };
}

export function summarizeFlakyJobs(runs) {
  const byJob = new Map();
  for (const run of runs) {
    for (const j of run.jobs) {
      if (!j.conclusion || j.conclusion === "skipped" || j.conclusion === "cancelled") continue;
      let rec = byJob.get(j.name);
      if (!rec) {
        rec = { failures: 0, total: 0, outcomesBySha: new Map() };
        byJob.set(j.name, rec);
      }
      rec.total += 1;
      if (j.conclusion === "failure") rec.failures += 1;
      let shaSet = rec.outcomesBySha.get(run.head_sha);
      if (!shaSet) {
        shaSet = new Set();
        rec.outcomesBySha.set(run.head_sha, shaSet);
      }
      shaSet.add(j.conclusion);
    }
  }
  const rows = [];
  for (const [job, rec] of byJob.entries()) {
    let flakyCommits = 0;
    for (const set of rec.outcomesBySha.values()) {
      if (set.has("success") && set.has("failure")) flakyCommits += 1;
    }
    if (rec.failures > 0 || flakyCommits > 0) {
      rows.push({ job, failures: rec.failures, total: rec.total, flakyCommits });
    }
  }
  return rows.sort((a, b) => b.flakyCommits - a.flakyCommits || b.failures - a.failures || a.job.localeCompare(b.job));
}

function ghJson(endpoint) {
  const out = execFileSync("gh", ["api", endpoint], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(out);
}

function ghLog(endpoint) {
  const attempts = [
    ["api", "--allow-escape-sequences", endpoint],
    ["api", "--allow-escape-sequences", endpoint],
    ["api", endpoint],
  ];
  let lastErr;
  for (const args of attempts) {
    try {
      return execFileSync("gh", args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function main(argv) {
  let checkOnly = false;
  let reportMode = false;
  let writeWeights = false;
  let repo = process.env.GITHUB_REPOSITORY || "emilio3435/Job-Bored";

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--check-quarantine") checkOnly = true;
    else if (a === "--report") reportMode = true;
    else if (a === "--write-weights") writeWeights = true;
    else if (a === "--repo") repo = argv[++i] ?? repo;
    else throw new Error(`Unknown option: ${a}`);
  }

  const rawQ = JSON.parse(fs.readFileSync(DEFAULT_QUARANTINE_PATH, "utf8"));
  const q = validateQuarantine(rawQ);
  if (checkOnly && !reportMode) {
    console.log(`[ci-maintenance] flake-quarantine.json valid (${q.tests.length} quarantined test(s))`);
    return 0;
  }

  const lines = [
    "## Job-Bored CI Maintenance Report",
    "",
    `- Quarantine status: valid (${q.tests.length} active entries, expires: ${q.expires ?? "n/a"})`,
  ];

  const mainRuns = ghJson(`repos/${repo}/actions/runs?branch=main&status=completed&per_page=10`).workflow_runs;
  const latestGreen = mainRuns.find((r) => r.name === "CI" && r.conclusion === "success");
  if (latestGreen) {
    const jobs = ghJson(`repos/${repo}/actions/runs/${latestGreen.id}/jobs?per_page=50`).jobs;
    const currentAll = fs.existsSync(DEFAULT_WEIGHTS_PATH)
      ? JSON.parse(fs.readFileSync(DEFAULT_WEIGHTS_PATH, "utf8"))
      : {};
    let totalFlakyRetries = 0;
    const updatedAll = { ...currentAll };
    let anyRefresh = false;

    for (const [suitePrefix, suiteDir] of [
      ["e2e-journey", "tests/e2e-journey"],
      ["e2e-visual", "tests/e2e-visual"],
    ]) {
      const measured = {};
      for (const j of jobs) {
        if (!j.name.startsWith(suitePrefix)) continue;
        try {
          const log = ghLog(`repos/${repo}/actions/jobs/${j.id}/logs`);
          const parsed = parsePlaywrightLogWeights(log);
          Object.assign(measured, parsed.weights);
          totalFlakyRetries += parsed.flakyTests;
        } catch {
          // Ignore expired logs
        }
      }
      const drift = computeWeightDrift(currentAll[suiteDir] ?? {}, measured);
      lines.push(
        `- ${suiteDir}: ${Object.keys(measured).length} specs timed, max drift ${(drift.maxRelativeDrift * 100).toFixed(1)}%, new specs: ${drift.added.length}, refresh recommended: ${drift.needsRefresh ? "yes" : "no"}`,
      );
      if (drift.needsRefresh && Object.keys(measured).length >= 6) {
        anyRefresh = true;
        updatedAll[suiteDir] = Object.fromEntries(
          Object.entries({ ...(currentAll[suiteDir] ?? {}), ...measured }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        );
      }
    }
    lines.push(`- Playwright flaky-retry tests observed on latest green main run ${latestGreen.id}: ${totalFlakyRetries}`);
    if (writeWeights && anyRefresh) {
      fs.writeFileSync(DEFAULT_WEIGHTS_PATH, `${JSON.stringify(updatedAll, null, 2)}\n`, "utf8");
      lines.push("- Updated scripts/pw-shard-weights.json");
    }
  }

  const recent = ghJson(`repos/${repo}/actions/runs?status=completed&per_page=15`).workflow_runs.filter(
    (r) => r.name === "CI",
  );
  const enriched = [];
  for (const r of recent) {
    const rJobs = ghJson(`repos/${repo}/actions/runs/${r.id}/jobs?per_page=30`).jobs;
    enriched.push({ ...r, jobs: rJobs });
  }
  const flakes = summarizeFlakyJobs(enriched);
  lines.push("", "### Recent Failure and Flake Summary", "");
  if (flakes.length === 0) {
    lines.push(`No job failures or flaky commits observed across the last ${enriched.length} CI runs.`);
  } else {
    lines.push("| Job | Failures / Runs | Flaky Commits |", "|---|---:|---:|");
    for (const f of flakes) {
      lines.push(`| ${f.job} | ${f.failures} / ${f.total} | ${f.flakyCommits} |`);
    }
  }

  const report = `${lines.join("\n")}\n`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report, "utf8");
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
