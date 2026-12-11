#!/usr/bin/env node
/**
 * Offline title replay (Stage 2d/2g, docs/DISCOVERY-STREAMLINE-PLAN.md).
 *
 * Reads the titles one past discovery run saw from the worker's candidate
 * catalog (read-only, no network, no sheet), scores each title with the
 * structured job matcher against the user's current target roles, and
 * prints how many pass and how many are on-target (a marketing/growth title
 * at director level or above). Rejected catalog rows keep no location or
 * description, so this measures the title gate only.
 *
 * Usage:
 *   node scripts/replay-title-matcher.mjs [--run-id RUN] [--db PATH]
 *     [--profile PATH] [--matcher PATH] [--json]
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const ON_TARGET_FUNCTION = /\b(marketing|growth|acquisition|demand gen|paid (search|social|media)|performance|lifecycle|media buying)\b/i;
const ON_TARGET_LEVEL = /\b(director|head|vp|vice president|chief|cmo|lead)\b/i;

export function isOnTargetTitle(title) {
  return ON_TARGET_FUNCTION.test(title) && ON_TARGET_LEVEL.test(title);
}

function parseArgs(argv) {
  const out = {
    db: join(homedir(), ".jobbored", "browser-use-discovery", "worker-state.sqlite"),
    profile: process.env.JOBBORED_PROFILE_PATH || join(homedir(), ".jobbored", "profile.json"),
    matcher: resolve("integrations/browser-use-discovery/src/match/job-matcher.ts"),
    runId: "",
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") out.json = true;
    else if (["--db", "--profile", "--matcher", "--run-id"].includes(arg)) {
      const value = argv[i + 1];
      if (!value) throw new Error(`missing value for ${arg}`);
      if (arg === "--run-id") out.runId = value;
      else out[arg.slice(2)] = resolve(value);
      i += 1;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

export async function replay({ db, profile, matcher, runId }) {
  if (!existsSync(db)) throw new Error(`no worker database at ${db}`);
  const { scoreListingMatch } = await import(pathToFileURL(matcher).href);
  const prof = existsSync(profile) ? JSON.parse(readFileSync(profile, "utf8")) : {};
  const targetRoles = Array.isArray(prof?.identity?.targetRoles) ? prof.identity.targetRoles : [];
  const sqlite = new DatabaseSync(db, { readOnly: true });
  try {
    const run =
      runId ||
      sqlite.prepare("SELECT last_run_id FROM candidate_catalog ORDER BY last_seen_at DESC LIMIT 1").get()?.last_run_id ||
      "";
    const rows = sqlite
      .prepare("SELECT title, company_key, source_id, status FROM candidate_catalog WHERE last_run_id = ?")
      .all(run);
    const config = {
      targetRoles,
      includeKeywords: [],
      excludeKeywords: [],
      locations: [],
      remotePolicy: "",
      seniority: "",
      companies: [],
    };
    let passed = 0;
    let onTarget = 0;
    let onTargetPassed = 0;
    const onTargetRejected = [];
    for (const row of rows) {
      const decision = scoreListingMatch(
        { title: row.title, company: row.company_key, location: "", url: "", sourceId: row.source_id, tags: [] },
        { config },
      );
      const ok = decision.decision !== "reject";
      const target = isOnTargetTitle(row.title);
      if (ok) passed += 1;
      if (target) {
        onTarget += 1;
        if (ok) onTargetPassed += 1;
        else onTargetRejected.push(row.title);
      }
    }
    return { runId: run, listings: rows.length, targetRoles, passed, onTarget, onTargetPassed, onTargetRejected };
  } finally {
    sqlite.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = await replay(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`run ${result.runId}: ${result.listings} listings`);
    console.log(`title gate passed: ${result.passed}`);
    console.log(`on-target titles: ${result.onTarget}; passed: ${result.onTargetPassed}`);
    for (const title of result.onTargetRejected) console.log(`  still rejected: ${title}`);
  }
}
