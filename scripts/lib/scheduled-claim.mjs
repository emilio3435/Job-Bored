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
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
export function claimScheduledDay(dir, now, { pid = process.pid, isAlive = processAlive, write, lockWaitMs = 1_000 } = {}) {
  const writeFile =
    write ||
    ((pathname, text, flag) => writeFileSync(pathname, text, { encoding: "utf8", mode: 0o600, flag }));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const today = localDay(now);
  const pathname = join(dir, `${today}.claim`);
  const body = (state) => `${JSON.stringify({ day: today, pid, state, at: now.toISOString() })}\n`;
  const lock = (fn) => withDayLock(dir, today, lockWaitMs, fn);

  // Every read-decide-write on today's record happens under one short
  // exclusive lock, so two runners can never both take over a stale claim
  // or delete each other's.
  const outcome = lock(() => {
    const current = scheduledDayState(dir, now, { isAlive });
    if (current !== "open") return { status: current };
    const existing = readClaim(pathname);
    // Open with a file present means its owner is gone (or it is unreadable).
    if (existing) rmSync(pathname, { force: true });
    try {
      writeFile(pathname, body("pending"), "wx");
    } catch (error) {
      // Partial write (disk full, etc.): never leave a claim nobody owns.
      rmSync(pathname, { force: true });
      throw error;
    }
    return { status: "claimed" };
  });
  if (outcome === LOCK_BUSY) return { status: "busy" };
  if (outcome.status !== "claimed") return outcome;

  const cutoff = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - CLAIM_KEEP_DAYS));
  for (const claim of listClaims(dir)) {
    if (claim.day < cutoff) rmSync(claim.path, { force: true });
  }
  const ownsIt = () => {
    const current = readClaim(pathname);
    return Boolean(current && Number(current.pid) === pid && current.day === today);
  };
  return {
    status: "claimed",
    handle: {
      day: today,
      /** Throws when the record cannot be written or is no longer ours: send nothing then. */
      markSent() {
        const result = lock(() => {
          if (!ownsIt()) throw new Error("today's scheduled-run record is no longer held by this run");
          const tmp = `${pathname}.${pid}.tmp`;
          writeFile(tmp, body("sent"), "w");
          renameSync(tmp, pathname);
          return true;
        });
        if (result === LOCK_BUSY) throw new Error("today's scheduled-run record is locked");
      },
      /** Gives the day back, but only if the record is still this run's. */
      release() {
        lock(() => {
          if (ownsIt()) rmSync(pathname, { force: true });
          return true;
        });
      },
    },
  };
}

const LOCK_BUSY = Symbol("lock-busy");
/** A lock older than this was left by a crashed process and is cleared. */
export const STALE_LOCK_MS = 30_000;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Runs fn while holding `<day>.lock` (an exclusive mkdir). Waits up to
 * waitMs for another holder; returns LOCK_BUSY if it never frees.
 */
function withDayLock(dir, day, waitMs, fn) {
  const lockPath = join(dir, `${day}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lockPath, { mode: 0o700 });
      break;
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) {
          rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) return LOCK_BUSY;
      sleepSync(10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}
