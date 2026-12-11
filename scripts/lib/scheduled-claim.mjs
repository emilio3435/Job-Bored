/**
 * The record of each day's local scheduled discovery run, shared by
 * scripts/run-scheduled-discovery.mjs (which writes it) and the desktop
 * app's daily timer (which reads it to decide whether a day is done).
 *
 * Files live under <worker home>/scheduled-dispatch/, one per attempt:
 *   <YYYY-MM-DD>.<generation>.claim  { day, generation, pid, state, at, note? }
 * state is "pending" (claimed, nothing sent yet) or "sent".
 *
 * Every write that decides ownership is an exclusive create of a new file
 * name, so it is atomic without any lock: two runners that both find
 * generation N stale both try to create N+1, and only one succeeds. A file is
 * only ever rewritten or removed by the process that created it.
 *
 * - claimScheduledDay() creates the next generation for the day when no
 *   attempt is sent or still running. The body is written in the same call;
 *   if that write fails, the partial file is removed before the error
 *   surfaces (no stuck day).
 * - markSent() flips the caller's own file to "sent" BEFORE any request
 *   leaves; if that fails, the caller sends nothing and releases.
 * - release() removes the caller's own file, giving the day back, on paths
 *   that provably sent nothing (worker down, refused, 4xx refusal).
 * - recordSentDay() marks a day done without a run (the launchd handoff).
 * - A "pending" attempt whose process is gone is stale; a newer generation
 *   supersedes it.
 * - A "sent" record for a later day than the one asked about (the clock moved
 *   back) counts as done, so a day never repeats. Only days older than
 *   CLAIM_KEEP_DAYS are pruned.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { resolveJobBoredPaths } from "./paths.mjs";

const CLAIM_RE = /^(\d{4}-\d{2}-\d{2})\.(\d+)\.claim$/;
/** Claims older than this many days are pruned. */
export const CLAIM_KEEP_DAYS = 14;
/** An unreadable (half-written) claim younger than this still counts as busy. */
export const FRESH_UNREADABLE_MS = 30_000;

/** @param {Date} date */
export function localDay(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** @param {string} value */
export function isDayString(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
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
      return m ? { day: m[1], generation: Number(m[2]), path: join(dir, name) } : null;
    })
    .filter(Boolean);
}

/**
 * The status of one day without changing anything, plus the highest
 * generation seen for it.
 * @param {string} dir
 * @param {string} day YYYY-MM-DD
 * @param {{ isAlive?: (pid: number) => boolean, nowMs?: number }} [options]
 * @returns {{ state: "sent" | "busy" | "open", generation: number }}
 */
export function dayStatus(dir, day, { isAlive = processAlive, nowMs = Date.now() } = {}) {
  let state = "open";
  let generation = 0;
  for (const claim of listClaims(dir)) {
    if (claim.day < day) continue;
    const body = readClaim(claim.path);
    if (claim.day > day) {
      if (body && body.state === "sent") return { state: "sent", generation };
      continue;
    }
    generation = Math.max(generation, claim.generation);
    if (body && body.state === "sent") state = "sent";
    if (state === "sent") continue;
    if (body && body.state === "pending" && isAlive(Number(body.pid))) state = "busy";
    if (!body) {
      // Half-written by a live creator, or torn by a crash: busy while fresh.
      try {
        if (nowMs - statSync(claim.path).mtimeMs < FRESH_UNREADABLE_MS) state = "busy";
      } catch {
        // gone
      }
    }
  }
  return { state, generation };
}

/**
 * Today's status (the timer's question).
 * @param {string} dir
 * @param {Date} now
 * @param {{ isAlive?: (pid: number) => boolean }} [options]
 * @returns {"sent" | "busy" | "open"}
 */
export function scheduledDayState(dir, now, options = {}) {
  return dayStatus(dir, localDay(now), { ...options, nowMs: now.getTime() }).state;
}

function defaultWrite(pathname, text, flag) {
  writeFileSync(pathname, text, { encoding: "utf8", mode: 0o600, flag });
}

/**
 * Claim a day's scheduled run.
 * @param {string} dir
 * @param {Date} now
 * @param {{ day?: string, pid?: number, isAlive?: (pid: number) => boolean, write?: (pathname: string, text: string, flag: string) => void }} [options]
 *   day: the day to claim (the timer passes the day it decided on, so a run
 *   started just before midnight never claims tomorrow); defaults to now's.
 * @returns {{ status: "claimed", handle: { day: string, markSent: () => void, release: () => void } } | { status: "sent" | "busy" }}
 */
export function claimScheduledDay(dir, now, { day, pid = process.pid, isAlive = processAlive, write = defaultWrite } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = isDayString(day) ? String(day) : localDay(now);
  const nowMs = now.getTime();

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const status = dayStatus(dir, target, { isAlive, nowMs });
    if (status.state !== "open") return { status: status.state };
    const generation = status.generation + 1;
    const pathname = join(dir, `${target}.${generation}.claim`);
    const body = (state) => `${JSON.stringify({ day: target, generation, pid, state, at: now.toISOString() })}\n`;
    try {
      write(pathname, body("pending"), "wx");
    } catch (error) {
      if (error && error.code === "EEXIST") continue; // another runner won this generation; look again
      rmSync(pathname, { force: true }); // our own partial create
      throw error;
    }
    const cutoff = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - CLAIM_KEEP_DAYS));
    for (const claim of listClaims(dir)) {
      if (claim.day < cutoff) rmSync(claim.path, { force: true });
    }
    let released = false;
    return {
      status: "claimed",
      handle: {
        day: target,
        /** Throws when the record cannot be written: send nothing then. */
        markSent() {
          if (released) throw new Error("today's scheduled-run record was released");
          const tmp = `${pathname}.${pid}.tmp`;
          write(tmp, body("sent"), "w");
          renameSync(tmp, pathname);
        },
        /** Gives the day back by removing this run's own record. */
        release() {
          released = true;
          rmSync(pathname, { force: true });
        },
      },
    };
  }
  return { status: "busy" };
}

/**
 * Record a day as done without a run, e.g. the day the old launchd refresh
 * (which kept no record) is retired, so the desktop timer does not run a
 * second time that day.
 * @param {string} dir
 * @param {string} day YYYY-MM-DD
 * @param {string} note
 */
export function recordSentDay(dir, day, note, now = new Date()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const status = dayStatus(dir, day, { nowMs: now.getTime() });
  if (status.state === "sent") return false;
  for (let generation = status.generation + 1; generation < status.generation + 6; generation += 1) {
    try {
      defaultWrite(
        join(dir, `${day}.${generation}.claim`),
        `${JSON.stringify({ day, generation, pid: 0, state: "sent", at: now.toISOString(), note })}\n`,
        "wx",
      );
      return true;
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
    }
  }
  return false;
}
