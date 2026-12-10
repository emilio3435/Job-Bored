/**
 * The record of today's local scheduled discovery run, shared by
 * scripts/run-scheduled-discovery.mjs (which writes it) and the desktop
 * app's daily timer (which reads it to decide whether today is done).
 *
 * One file per local day under <worker home>/scheduled-dispatch/:
 *   <YYYY-MM-DD>.claim  { day, pid, state: "pending" | "sent", at }
 *
 * - claim() creates today's file exclusively, so two runners can never both
 *   send. The file is written whole in one call; if that write fails, the
 *   partial file is removed before the error surfaces (no stuck day).
 * - markSent() flips it to "sent" BEFORE any request leaves. If that write
 *   fails, the caller sends nothing and releases the day.
 * - release() removes it, giving the day back, on every path that provably
 *   sent nothing (worker down, connection refused, worker busy).
 * - A "pending" file whose process is gone is stale and is taken over.
 * - A "sent" file for a later day than today (the clock moved back) counts
 *   as today being done, so a day never repeats. Only older days are pruned.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveJobBoredPaths } from "./paths.mjs";

const CLAIM_RE = /^(\d{4}-\d{2}-\d{2})\.claim$/;
/** Claims older than this many days are pruned. */
export const CLAIM_KEEP_DAYS = 14;

/** @param {Date} date */
export function localDay(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Where the records live: the worker home, by the same rule as
 * scripts/lib/paths.mjs resolveJobBoredPaths (so the runner and the timer,
 * given the same env, agree).
 * @param {{ env?: Record<string, string | undefined>, cwd?: string }} [options]
 */
export function scheduledDispatchDir({ env = process.env, cwd = process.cwd() } = {}) {
  return join(resolveJobBoredPaths({ env, cwd }).workerHome, "scheduled-dispatch");
}

/** @param {number} pid */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function readClaim(pathname) {
  try {
    const parsed = JSON.parse(readFileSync(pathname, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function listClaims(dir) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const m = CLAIM_RE.exec(name);
      return m ? { day: m[1], path: join(dir, name) } : null;
    })
    .filter(Boolean);
}

/**
 * Today's status without changing anything.
 * @param {string} dir
 * @param {Date} now
 * @param {{ isAlive?: (pid: number) => boolean }} [options]
 * @returns {"sent" | "busy" | "open"}
 */
export function scheduledDayState(dir, now, { isAlive = processAlive } = {}) {
  const today = localDay(now);
  let state = "open";
  for (const claim of listClaims(dir)) {
    if (claim.day < today) continue;
    const body = readClaim(claim.path);
    if (claim.day > today) {
      if (body && body.state === "sent") return "sent";
      continue;
    }
    if (!body) continue;
    if (body.state === "sent") return "sent";
    if (body.state === "pending" && isAlive(Number(body.pid))) state = "busy";
  }
  return state;
}

/**
 * Claim today's scheduled run.
 * @param {string} dir
 * @param {Date} now
 * @param {{ pid?: number, isAlive?: (pid: number) => boolean, write?: (pathname: string, text: string, flag: string) => void }} [options]
 * @returns {{ status: "claimed", handle: { day: string, markSent: () => void, release: () => void } } | { status: "sent" | "busy" }}
 */
export function claimScheduledDay(dir, now, { pid = process.pid, isAlive = processAlive, write } = {}) {
  const writeFile =
    write ||
    ((pathname, text, flag) => writeFileSync(pathname, text, { encoding: "utf8", mode: 0o600, flag }));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const today = localDay(now);
  const current = scheduledDayState(dir, now, { isAlive });
  if (current !== "open") return { status: current };
  const pathname = join(dir, `${today}.claim`);
  const body = (state) => `${JSON.stringify({ day: today, pid, state, at: now.toISOString() })}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFile(pathname, body("pending"), "wx");
    } catch (error) {
      if (error && error.code === "EEXIST") {
        const existing = readClaim(pathname);
        if (existing && existing.state === "sent") return { status: "sent" };
        if (existing && existing.state === "pending" && isAlive(Number(existing.pid))) return { status: "busy" };
        // Stale (owner gone) or unreadable: take it over once.
        rmSync(pathname, { force: true });
        continue;
      }
      // Partial write (disk full, etc.): never leave a claim nobody owns.
      rmSync(pathname, { force: true });
      throw error;
    }
    for (const claim of listClaims(dir)) {
      const cutoff = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - CLAIM_KEEP_DAYS));
      if (claim.day < cutoff) rmSync(claim.path, { force: true });
    }
    return {
      status: "claimed",
      handle: {
        day: today,
        markSent() {
          const tmp = `${pathname}.${pid}.tmp`;
          writeFile(tmp, body("sent"), "w");
          renameSync(tmp, pathname);
        },
        release() {
          rmSync(pathname, { force: true });
        },
      },
    };
  }
  return { status: "busy" };
}
