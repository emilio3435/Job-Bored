#!/usr/bin/env node
/**
 * JobBored daily refresh — cross-platform scheduler installer/status.
 */
import { spawnSync } from "child_process";
import { platform } from "os";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { pathToFileURL } from "url";
import { readScheduleBreadcrumb, repoRoot, workerConfigPath } from "./lib/schedule.mjs";

const FAIL_PREFIX = "schedule:install";

function fail(message, code = 1) {
  console.error(`${FAIL_PREFIX}: ${message}`);
  process.exit(code);
}

function printUsage(code = 0) {
  const out = code === 0 ? console.log : console.error;
  out(`schedule:install

Installs a daily local JobBored discovery refresh for this OS.

Usage:
  npm run schedule:install -- --hour 8 --minute 0
  npm run schedule:install -- --hour 7 --minute 30 --sheet-id YOUR_SHEET_ID --force
  npm run schedule:status

Options:
  --hour N      Hour of day to fire (0-23, local time). Default: 8.
  --minute N    Minute of hour to fire (0-59). Default: 0.
  --port N      Worker port. Default: BROWSER_USE_DISCOVERY_PORT in .env or 8644.
  --sheet-id ID Sheet ID to pin into the scheduled refresh request.
  --force       Overwrite an existing artifact without prompting.
  --status      Print installed status and exit 0.
  --help, -h    Show this message.
`);
  process.exit(code);
}

function parseArgs(argv) {
  const out = {
    hour: 8,
    minute: 0,
    port: null,
    sheetId: "",
    force: false,
    status: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") printUsage(0);
    if (arg === "--force") {
      out.force = true;
      continue;
    }
    if (arg === "--status") {
      out.status = true;
      continue;
    }
    const next = argv[i + 1];
    if (arg === "--hour" || arg === "--minute" || arg === "--port" || arg === "--sheet-id") {
      if (next === undefined || next.startsWith("--")) {
        fail(`missing value for ${arg}`);
      }
      if (arg === "--sheet-id") {
        out.sheetId = String(next).trim();
        i += 1;
        continue;
      }
      const n = Number(next);
      if (!Number.isInteger(n)) fail(`${arg} must be an integer`);
      if (arg === "--hour") {
        if (n < 0 || n > 23) fail("--hour must be 0-23");
        out.hour = n;
      } else if (arg === "--minute") {
        if (n < 0 || n > 59) fail("--minute must be 0-59");
        out.minute = n;
      } else {
        if (n < 1 || n > 65535) fail("--port must be 1-65535");
        out.port = n;
      }
      i += 1;
      continue;
    }
    fail(`unknown argument: ${arg}`);
  }
  return out;
}

/** Same freshness rule as the worker's schedule-status. */
export const DESKTOP_TIMER_HEARTBEAT_MAX_AGE_MS = 3 * 60_000;

/**
 * macOS status: the desktop app's timer heartbeat (desktop-timer.json beside
 * the worker config), not the retired launchd breadcrumb.
 * @param {{ heartbeatPath?: string, nowMs?: number }} [options]
 */
export function desktopTimerStatus({
  heartbeatPath = join(dirname(workerConfigPath), "desktop-timer.json"),
  nowMs = Date.now(),
} = {}) {
  let beat = null;
  try {
    beat = JSON.parse(readFileSync(heartbeatPath, "utf8"));
  } catch {
    return { installed: false, reason: "the desktop app's daily timer is not running" };
  }
  const updatedAt = Date.parse(String(beat && beat.updatedAt));
  const age = nowMs - updatedAt;
  if (!Number.isFinite(updatedAt) || age < -60_000 || age > DESKTOP_TIMER_HEARTBEAT_MAX_AGE_MS) {
    return { installed: false, reason: "the desktop app's daily timer is not running" };
  }
  // Same rule as the worker's schedule-status: a heartbeat naming no sheet
  // certifies nothing.
  if (!String(beat.sheetId || "").trim()) {
    return { installed: false, reason: "the desktop app's daily timer is not serving a sheet" };
  }
  return {
    installed: true,
    sheetId: String(beat.sheetId || ""),
    hour: beat.hour,
    minute: beat.minute,
    updatedAt: String(beat.updatedAt),
  };
}

function printStatus() {
  if (platform() === "darwin") {
    const status = desktopTimerStatus();
    console.log(`installed: ${status.installed}`);
    console.log("platform: desktop");
    if (status.installed) {
      console.log(`hour: ${String(status.hour ?? "")}`);
      console.log(`minute: ${String(status.minute ?? "")}`);
      console.log(`sheetId: ${status.sheetId}`);
      console.log(`heartbeatAt: ${status.updatedAt}`);
    } else {
      console.log(`reason: ${status.reason}`);
    }
    return;
  }
  const breadcrumb = readScheduleBreadcrumb();
  if (!breadcrumb) {
    console.log("installed: false");
    return;
  }
  console.log("installed: true");
  console.log(`platform: ${String(breadcrumb.platform || "")}`);
  console.log(`artifactPath: ${String(breadcrumb.artifactPath || "")}`);
  console.log(`hour: ${String(breadcrumb.hour ?? "")}`);
  console.log(`minute: ${String(breadcrumb.minute ?? "")}`);
  console.log(`port: ${String(breadcrumb.port ?? "")}`);
  console.log(`sheetId: ${String(breadcrumb.sheetId ?? "")}`);
  console.log(`installedAt: ${String(breadcrumb.installedAt || "")}`);
}

/**
 * On macOS the JobBored desktop app's daily timer is the only local
 * scheduler (the launchd refresh job is retired), so there is nothing to
 * install: the dashboard's schedule setting turns it on.
 */
export const MACOS_DESKTOP_SCHEDULE_MESSAGE =
  "On macOS the JobBored desktop app runs the daily schedule while it is open. Turn the schedule on in the dashboard (Settings → Schedule); nothing to install. To remove an old launchd job, run: npm run schedule:uninstall";

export function scriptForPlatform(osPlatform) {
  if (osPlatform === "darwin") return null;
  if (osPlatform === "linux") return join(repoRoot, "scripts", "install-cron-refresh.mjs");
  if (osPlatform === "win32") {
    return join(repoRoot, "scripts", "install-taskscheduler-refresh.mjs");
  }
  return null;
}

function toChildArgs(args) {
  const out = [
    "--hour",
    String(args.hour),
    "--minute",
    String(args.minute),
  ];
  if (args.port !== null) out.push("--port", String(args.port));
  if (args.sheetId) out.push("--sheet-id", args.sheetId);
  if (args.force) out.push("--force");
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.status) {
    printStatus();
    return;
  }
  const osPlatform = platform();
  if (osPlatform === "darwin") {
    console.log(`${FAIL_PREFIX}: ${MACOS_DESKTOP_SCHEDULE_MESSAGE}`);
    return;
  }
  const script = scriptForPlatform(osPlatform);
  if (!script) {
    fail(
      "unsupported OS for local scheduling. Use the Tier 3 GitHub Actions wizard instead.",
    );
  }
  const result = spawnSync(process.execPath, [script, ...toChildArgs(args)], {
    stdio: "inherit",
  });
  process.exit(result.status === null ? 1 : result.status);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
