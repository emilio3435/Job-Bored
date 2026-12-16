#!/usr/bin/env node
/**
 * Duration-balanced Playwright spec sharder for Job-Bored.
 *
 * Replaces Playwright's file-count shard split with greedy longest-processing-
 * time-first (LPT) assignment using recorded spec durations from
 * scripts/pw-shard-weights.json. Every shard computes the exact same plan from
 * the discovered *.spec.mjs files so no spec is dropped or executed twice.
 *
 * Usage:
 *   node scripts/pw-shards.mjs --list --dir tests/e2e-journey --shard 1/3
 *   node scripts/pw-shards.mjs --run  --dir tests/e2e-journey --shard 1/3 [-- <pw args>]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_WEIGHTS_PATH = path.join(SCRIPT_DIR, "pw-shard-weights.json");
const SPEC_FILE_RE = /\.spec\.mjs$/;

export function readSuiteWeights(relDir, weightsPath = DEFAULT_WEIGHTS_PATH) {
  if (!fs.existsSync(weightsPath)) return {};
  const all = JSON.parse(fs.readFileSync(weightsPath, "utf8"));
  const norm = relDir.replace(/\\/g, "/").replace(/\/$/, "");
  return all[norm] && typeof all[norm] === "object" ? all[norm] : {};
}

export function discoverSpecs(repoRoot, relDir) {
  const startDir = path.join(repoRoot, relDir);
  if (!fs.existsSync(startDir)) return [];
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && SPEC_FILE_RE.test(entry.name)) {
        found.push(path.relative(repoRoot, full).split(path.sep).join("/"));
      }
    }
  };
  walk(startDir);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function median(values) {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function planShards(files, count, weights) {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Shard count must be a positive integer, got ${count}`);
  }
  const unique = [...new Set(files)];
  const known = unique
    .map((file) => weights[file])
    .filter((w) => typeof w === "number" && Number.isFinite(w) && w > 0);
  const fallback = median(known);
  const weigh = (file) => {
    const w = weights[file];
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : fallback;
  };
  const ordered = unique.sort((a, b) => weigh(b) - weigh(a) || (a < b ? -1 : a > b ? 1 : 0));
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }));
  for (const file of ordered) {
    let lightest = shards[0];
    for (const shard of shards) {
      if (shard.total < lightest.total) lightest = shard;
    }
    lightest.files.push(file);
    lightest.total += weigh(file);
  }
  return shards.map((shard) => shard.files);
}

export function parseShardSpec(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec ?? "").trim());
  if (!m) {
    throw new Error(`Invalid --shard value "${spec}"; expected <index>/<count> (e.g. 1/3)`);
  }
  const index = Number(m[1]);
  const count = Number(m[2]);
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 1 || index > count) {
    throw new Error(`Invalid --shard bounds "${spec}"; expected 1 <= index <= count`);
  }
  return { index, count };
}

function main(argv) {
  let mode = null;
  let relDir = "";
  let shardSpec = "";
  let configPath = "";
  const extra = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      extra.push(...argv.slice(i + 1));
      break;
    } else if (arg === "--list") {
      mode = "list";
    } else if (arg === "--run") {
      mode = "run";
    } else if (arg === "--dir") {
      relDir = argv[++i] ?? "";
    } else if (arg.startsWith("--dir=")) {
      relDir = arg.slice("--dir=".length);
    } else if (arg === "--shard") {
      shardSpec = argv[++i] ?? "";
    } else if (arg.startsWith("--shard=")) {
      shardSpec = arg.slice("--shard=".length);
    } else if (arg === "--config") {
      configPath = argv[++i] ?? "";
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!mode || !relDir || !shardSpec) {
    throw new Error("Usage: pw-shards.mjs (--list|--run) --dir <suiteDir> --shard <i/n> [-- <playwright args>]");
  }

  const normDir = relDir.replace(/\\/g, "/").replace(/\/$/, "");
  const { index, count } = parseShardSpec(shardSpec);
  const specs = discoverSpecs(DEFAULT_REPO_ROOT, normDir);
  if (specs.length === 0) {
    throw new Error(`No spec files discovered under ${normDir}`);
  }
  const weights = readSuiteWeights(normDir);
  const plan = planShards(specs, count, weights);
  const selected = plan[index - 1] ?? [];
  if (selected.length === 0) {
    throw new Error(`Shard ${index}/${count} for ${normDir} resolved to 0 specs`);
  }

  if (mode === "list") {
    console.log(selected.join("\n"));
    return 0;
  }

  const cfg = configPath || `${normDir}/playwright.config.mjs`;
  const estSec = selected.reduce((sum, f) => sum + (weights[f] ?? 10), 0);
  console.log(`[pw-shards] ${normDir} shard ${index}/${count}: ${selected.length} spec(s) (est. ${estSec.toFixed(1)}s)`);
  try {
    execFileSync("npx", ["playwright", "test", "--config", cfg, ...selected, ...extra], {
      cwd: DEFAULT_REPO_ROOT,
      stdio: "inherit",
    });
    return 0;
  } catch (err) {
    return typeof err?.status === "number" && err.status > 0 ? err.status : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
