#!/usr/bin/env node
/**
 * Deploy the repo's Cloudflare Worker relay with as little manual work as possible.
 *
 * Usage:
 *   npm run cloudflare-relay:deploy -- --target-url "https://script.google.com/macros/s/.../exec"
 *   npm run cloudflare-relay:deploy -- --target-url "..." --cors-origin "https://your-site.example" --worker-name "jobbored-discovery-relay-abc123"
 *
 * Auth:
 *   - `npx wrangler login`, or
 *   - `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`
 */
import { spawnSync } from "child_process";
import { randomBytes } from "crypto";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { createInterface } from "readline/promises";
import { fileURLToPath } from "url";
import {
  bootstrapStatePath,
  relayCredentialPath as resolveRelayCredentialPath,
} from "./lib/paths.mjs";

import { resolveNpmInvocation } from "./lib/spawn-npm.mjs";

// npx is a .cmd batch file on native Windows; resolve the shimmed invocation
// once so every wrangler call below works there too.
const NPX = resolveNpmInvocation("npx");

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");
const templateDir = join(repoRoot, "templates", "cloudflare-worker");
const workerTemplatePath = join(templateDir, "worker.js");
const wranglerTemplatePath = join(templateDir, "wrangler.toml");
const cloudflareApiBase = "https://api.cloudflare.com/client/v4";

function printUsage(code = 0) {
  const out = code === 0 ? console.log : console.error;
  out(`deploy-cloudflare-relay

Usage:
  # Run from the Job-Bored repo root
  npm run cloudflare-relay:deploy -- --target-url "https://script.google.com/macros/s/.../exec"
  npm run cloudflare-relay:deploy -- --target-url "..." --cors-origin "https://your-site.example"
  npm run cloudflare-relay:deploy -- --target-url "..." --worker-name "jobbored-discovery-relay-abc123"
  npm run cloudflare-relay:deploy -- --target-url "..." --workers-subdomain "your-account-subdomain"

Options:
  --target-url     Required. Public HTTPS downstream webhook URL.
  --cors-origin    Optional. Exact browser origin for CORS. Defaults to "*" if omitted.
  --worker-name    Optional. Cloudflare Worker name. Defaults to a stable JobBored relay name.
  --account-id     Optional. Cloudflare account id. Otherwise uses CLOUDFLARE_ACCOUNT_ID or wrangler whoami.
  --workers-subdomain Optional. Override the account-level workers.dev subdomain to create when using API-token auth.
  --sheet-id       Optional for relay-only use, required for Cloudflare Cron. Uploaded as the Worker's
                   REFRESH_SHEET_ID secret so the scheduled Cloudflare Cron can discover into that sheet.
                   Included in the final printed verify command either way.
  --cron           Optional. Cron expression for the daily discovery trigger. Defaults to "0 8 * * *"
                   (08:00 UTC daily). The Worker's scheduled() handler POSTs command-center.discovery
                   to <TARGET_URL origin>/webhook at each fire.
  --discovery-secret Optional. Uploaded as the Worker's DISCOVERY_SECRET. The relay
                   then injects it as x-discovery-secret on the upstream POST.
                   Falls back to DISCOVERY_WEBHOOK_SECRET / BROWSER_USE_DISCOVERY_WEBHOOK_SECRET env.
  --no-auto-login  Do not launch \`wrangler login\` automatically when auth is missing.
  --no-verify      Do not run the webhook verification step automatically after deploy.
  --rotate-token   Mint a new RELAY_TOKEN even when this Worker already has one in
                   .jobbored-relay/credential.json. By default a redeploy keeps the
                   existing token so the dashboard's cached bearer stays valid.
  --json           Print machine-readable JSON on success.
  --help           Show this message.

Auth:
  - Run: npx wrangler login
  - Or set both: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
  - For fully non-interactive first-time setup, add CLOUDFLARE_API_TOKEN. The helper will reuse your existing workers.dev subdomain or create one automatically.
  - Optional override: set CLOUDFLARE_WORKERS_SUBDOMAIN or pass --workers-subdomain
  - For the dashboard/browser path, use the open workers.dev URL and keep Cloudflare Access disabled on it
`);
  process.exit(code);
}

function fail(message, code = 1) {
  console.error(`cloudflare-relay: ${message}`);
  process.exit(code);
}

const DEFAULT_CRON = "0 8 * * *";
// Five space-separated fields, each either a literal or a glob/range/step.
// Keeps the worker from being handed a malformed crontab that silently
// disables the scheduled() handler.
const CRON_FIELD_RE = /^(\*|\?|[0-9A-Za-z*/,\-]+)$/;

function validateCronExpression(raw) {
  const value = String(raw || "").trim();
  if (!value) return DEFAULT_CRON;
  const fields = value.split(/\s+/);
  if (fields.length !== 5) {
    fail(
      `--cron must be a 5-field cron expression (minute hour day-of-month month day-of-week). Got ${fields.length} fields.`,
    );
  }
  for (const field of fields) {
    if (!CRON_FIELD_RE.test(field)) {
      fail(`--cron field "${field}" contains unsupported characters.`);
    }
  }
  return value;
}

function parseArgs(argv) {
  const out = {
    targetUrl: "",
    corsOrigin: "",
    workerName: "",
    accountId: "",
    workersSubdomain: "",
    sheetId: "",
    discoverySecret: "",
    cron: DEFAULT_CRON,
    autoLogin: true,
    autoVerify: true,
    rotateToken: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") printUsage(0);
    if (arg === "--no-auto-login") {
      out.autoLogin = false;
      continue;
    }
    if (arg === "--no-verify") {
      out.autoVerify = false;
      continue;
    }
    if (arg === "--rotate-token") {
      out.rotateToken = true;
      continue;
    }
    if (arg === "--json") {
      out.json = true;
      continue;
    }
    const next = argv[i + 1];
    if (
      arg === "--target-url" ||
      arg === "--cors-origin" ||
      arg === "--worker-name" ||
      arg === "--account-id" ||
      arg === "--workers-subdomain" ||
      arg === "--sheet-id" ||
      arg === "--discovery-secret" ||
      arg === "--cron"
    ) {
      if (!next || next.startsWith("--")) {
        fail(`missing value for ${arg}`);
      }
      if (arg === "--target-url") out.targetUrl = next;
      else if (arg === "--cors-origin") out.corsOrigin = next;
      else if (arg === "--worker-name") out.workerName = next;
      else if (arg === "--account-id") out.accountId = next;
      else if (arg === "--workers-subdomain") out.workersSubdomain = next;
      else if (arg === "--sheet-id") out.sheetId = next;
      else if (arg === "--discovery-secret") out.discoverySecret = next;
      else if (arg === "--cron") out.cron = next;
      i += 1;
      continue;
    }
    fail(`unknown argument: ${arg}`);
  }
  if (!out.discoverySecret) {
    out.discoverySecret =
      process.env.DISCOVERY_WEBHOOK_SECRET ||
      process.env.BROWSER_USE_DISCOVERY_WEBHOOK_SECRET ||
      "";
  }
  out.cron = validateCronExpression(out.cron);
  return out;
}

function sanitizeWorkerName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/^-+|-+$/g, "");
}

function inferWorkerSuffixFromTarget(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    const scriptId = parsed.pathname.match(/\/macros\/s\/([^/]+)/i);
    if (scriptId && scriptId[1]) {
      return scriptId[1].slice(-6).toLowerCase();
    }
    return parsed.hostname.replace(/[^a-z0-9]+/gi, "-").slice(0, 10);
  } catch (_) {
    return "";
  }
}

function normalizeTargetUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch (_) {
    fail("--target-url must be a valid https:// URL");
  }
  if (url.protocol !== "https:") {
    fail("--target-url must start with https://");
  }
  return url.toString();
}

function isLocalOnlyHost(hostname) {
  const host = String(hostname || "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1")
    return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

function classifyTargetUrl(raw) {
  const url = String(raw || "").trim();
  if (!url) {
    return {
      kind: "missing",
      ok: false,
      detail: "No downstream TARGET_URL was provided.",
    };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return {
      kind: "invalid",
      ok: false,
      detail: "--target-url must be a valid URL.",
    };
  }
  if (parsed.protocol !== "https:") {
    return {
      kind: "invalid",
      ok: false,
      detail: "--target-url must start with https://",
    };
  }
  if (isLocalOnlyHost(parsed.hostname)) {
    return {
      kind: "local_only",
      ok: false,
      detail:
        "TARGET_URL must be public. A localhost or private-network URL cannot be reached from Cloudflare.",
    };
  }
  if (
    /\.workers\.dev$/i.test(parsed.hostname) ||
    /(^|\.)cloudflareworkers\.com$/i.test(parsed.hostname)
  ) {
    const pathname = parsed.pathname.replace(/\/+$/, "");
    if (/\/forward$/i.test(pathname)) {
      return {
        kind: "worker_forward",
        ok: false,
        detail:
          "TARGET_URL must be the downstream webhook. Use the open workers.dev URL in the dashboard, not /forward.",
      };
    }
    return {
      kind: "worker_open",
      ok: false,
      detail:
        "TARGET_URL should be the downstream webhook, not a browser-facing workers.dev URL. Save the open Worker URL in Command Center instead.",
    };
  }
  if (
    /(^|\.)script\.google\.com$/i.test(parsed.hostname) &&
    /\/macros\/s\/[^/]+\/(?:exec|dev)\/?$/i.test(parsed.pathname)
  ) {
    return {
      kind: "apps_script_exec",
      ok: true,
      detail: "",
    };
  }
  return {
    kind: "generic_https",
    ok: true,
    detail: "",
  };
}

function describeTargetUrlProblem(targetUrl) {
  const classification = classifyTargetUrl(targetUrl);
  if (classification.ok) return null;
  switch (classification.kind) {
    case "local_only":
      return "The target URL is local-only. Use a public HTTPS downstream webhook instead.";
    case "worker_forward":
      return "The target URL is a workers.dev /forward URL. Use the downstream webhook as TARGET_URL and keep the open Worker URL for the dashboard.";
    case "worker_open":
      return "The target URL is a workers.dev URL. TARGET_URL should be the downstream webhook, not the browser-facing Worker URL.";
    case "invalid":
      return classification.detail;
    default:
      return classification.detail || "The target URL is invalid.";
  }
}

function normalizeCorsOrigin(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    fail("--cors-origin must be a valid origin like https://your-site.example");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    fail("--cors-origin must use http:// or https://");
  }
  return url.origin;
}

function buildAuthGuidanceMessage({ autoLogin, accountId, apiToken }) {
  if (apiToken && accountId) {
    return {
      mode: "api-token",
      detail: "Cloudflare API token and account id are present.",
      steps: [],
    };
  }

  if (autoLogin) {
    return {
      mode: "browser-login",
      detail:
        "Using the browser-login path. The helper will try `wrangler login` in an interactive terminal if Wrangler still needs to finish sign-in.",
      steps: [
        "Finish the browser login prompt if Wrangler opens one.",
        "If that does not work, rerun with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.",
      ],
    };
  }

  return {
    mode: "manual-login",
    detail:
      "Cloudflare auth is missing. Run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.",
    steps: [
      "Run `npx wrangler login` in an interactive terminal.",
      "Or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for a non-interactive path.",
    ],
  };
}

function buildSubdomainGuidanceMessage({ workersSubdomain, apiToken }) {
  if (workersSubdomain) {
    return {
      detail: `Using workers.dev subdomain "${workersSubdomain}".`,
      steps: [],
      kind: "ready",
    };
  }
  return {
    detail: apiToken
      ? "The helper can reuse or create a workers.dev subdomain automatically."
      : "Wrangler may ask you to choose a workers.dev subdomain once in the terminal.",
    steps: apiToken
      ? ["Let the helper reuse or create the account subdomain automatically."]
      : ["If prompted, choose a workers.dev subdomain once in the terminal."],
    kind: apiToken ? "needs_creation" : "needs_prompt",
  };
}

function normalizeWorkersSubdomain(raw) {
  const value = sanitizeWorkerName(raw);
  if (!value) return "";
  if (value.length < 3) {
    fail("--workers-subdomain must be at least 3 characters after sanitizing");
  }
  return value;
}

function getCompatibilityDate() {
  if (!existsSync(wranglerTemplatePath)) return "2024-01-01";
  const text = readFileSync(wranglerTemplatePath, "utf8");
  const match = text.match(/compatibility_date\s*=\s*"([^"]+)"/);
  return match && match[1] ? match[1] : "2024-01-01";
}

/**
 * Extract a JSON value from wrangler `--json` stdout robustly.
 *
 * Recent wrangler versions print non-JSON notices (e.g. "Cloudflare agent
 * skills are available…") to STDOUT alongside the JSON payload, which breaks a
 * naive JSON.parse(stdout.trim()). This helper first tries the last non-empty
 * line that JSON-parses, then falls back to slicing from the first "{" to the
 * last "}". Returns null when no JSON object can be recovered.
 */
function extractWranglerJson(stdout) {
  const text = String(stdout || "");
  if (!text.trim()) return null;

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{") && !line.startsWith("[")) continue;
    try {
      return JSON.parse(line);
    } catch (_) {
      // keep scanning earlier lines
    }
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {
      return null;
    }
  }
  return null;
}

/** True when spawning npx failed because npx itself is not installed. */
function isNpxMissing(result) {
  if (!result) return false;
  if (result.error && result.error.code === "ENOENT") return true;
  const stderr = String(result.stderr || "");
  return result.status === 127 || /npx: (command )?not found|command not found: npx/i.test(stderr);
}

function parseWranglerWhoAmI() {
  const result = spawnSync(
    NPX.command,
    ["--yes", "wrangler", "whoami", "--json"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      shell: NPX.shell,
      env: {
        ...process.env,
        CI: "1",
        FORCE_COLOR: "0",
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  if (isNpxMissing(result)) {
    // Without npx there is no wrangler at all; saying "sign in" would send the
    // user after the wrong fix.
    fail(
      "cloudflare-relay: could not run npx, so Cloudflare's wrangler tool is unavailable. Install Node.js from nodejs.org (it includes npx), then run this again.",
    );
  }
  if (result.status !== 0) {
    return null;
  }
  return extractWranglerJson(result.stdout);
}

function tryAutoLogin() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }
  console.log(
    "cloudflare-relay: Cloudflare auth missing. Opening `wrangler login` in your browser...",
  );
  const result = spawnSync(NPX.command, ["--yes", "wrangler", "login"], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: NPX.shell,
    env: {
      ...process.env,
      FORCE_COLOR: "0",
      WRANGLER_SEND_METRICS: "false",
    },
  });
  return result.status === 0;
}

/** Numbered "1. Name (id)" lines for a multi-account pick. PURE. */
function formatAccountChoices(accounts) {
  return (Array.isArray(accounts) ? accounts : []).map(
    (account, index) =>
      `  ${index + 1}. ${(account && account.name) || "Unnamed"} (${(account && account.id) || "no-id"})`,
  );
}

/**
 * How to rerun with a chosen account. It never repeats the command line the
 * user ran (that can hold a target URL or a secret): it says to run the same
 * command again with `--account-id <id>` added, one line per account. PURE.
 */
function buildAccountIdRerunCommands(accounts) {
  const ids = (Array.isArray(accounts) ? accounts : []).filter(
    (account) => account && account.id,
  );
  if (!ids.length) return [];
  return [
    "Run the same command again with --account-id added at the end, for example:",
    ...ids.map(
      (account) => `  ${account.name || "Unnamed"}: --account-id ${account.id}`,
    ),
    "Or set CLOUDFLARE_ACCOUNT_ID to one of these ids first.",
  ];
}

/**
 * True for values that are obviously a placeholder someone pasted instead of
 * the real webhook secret: <...>, YOUR_..., "same secret as before". PURE.
 */
function isPlaceholderSecret(raw) {
  const text = String(raw || "").trim();
  if (!text) return false;
  if (/^<.*>$/.test(text)) return true;
  if (/^(your[_-]|replace[_-]?me|changeme|placeholder)/i.test(text)) return true;
  if (/same secret as before/i.test(text)) return true;
  return false;
}

/**
 * The account a typed answer picks: a list number (1-based) or an exact
 * account id. Anything else, including an empty answer, picks nothing; there
 * is no default and no guessing. PURE.
 */
function parseAccountChoice(answer, accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const text = String(answer || "").trim();
  if (!text) return "";
  if (/^\d+$/.test(text)) {
    const picked = list[Number.parseInt(text, 10) - 1];
    return picked && picked.id ? String(picked.id) : "";
  }
  const exact = list.find((account) => account && String(account.id) === text);
  return exact ? String(exact.id) : "";
}

async function promptForAccountId(accounts) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("cloudflare-relay: this Cloudflare login can see more than one account:");
    for (const line of formatAccountChoices(accounts)) console.log(line);
    const answer = await rl.question(
      "Type the number of the account to deploy the relay to (Enter to cancel): ",
    );
    return parseAccountChoice(answer, accounts);
  } finally {
    rl.close();
  }
}

async function resolveAccountId(explicitAccountId, autoLogin, options = {}) {
  const envAccountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  if (explicitAccountId) return explicitAccountId;
  if (envAccountId) return envAccountId;

  let whoami = parseWranglerWhoAmI();
  if (!whoami && autoLogin) {
    const loggedIn = tryAutoLogin();
    if (loggedIn) {
      whoami = parseWranglerWhoAmI();
    }
  }
  if (!whoami) {
    fail(
      autoLogin
        ? "not authenticated. Automatic `wrangler login` was unavailable or did not finish successfully. Run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`."
        : "not authenticated. Run `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.",
    );
  }

  const accounts = Array.isArray(whoami.accounts) ? whoami.accounts : [];
  if (accounts.length === 1 && accounts[0] && accounts[0].id) {
    return String(accounts[0].id);
  }
  if (accounts.length > 1) {
    const interactive =
      !options.json && !!process.stdin.isTTY && !!process.stdout.isTTY;
    if (interactive) {
      const picked = await promptForAccountId(accounts);
      if (picked) return picked;
    }
    fail(
      [
        `multiple Cloudflare accounts detected${interactive ? " and none was picked" : ""}. Accounts:`,
        ...formatAccountChoices(accounts),
        ...buildAccountIdRerunCommands(accounts),
      ].join("\n"),
    );
  }
  fail(
    "could not determine Cloudflare account id. Set CLOUDFLARE_ACCOUNT_ID or re-run with --account-id.",
  );
}

function getCloudflareApiToken() {
  return String(process.env.CLOUDFLARE_API_TOKEN || "").trim();
}

function isWorkersSubdomainConflict(status, message) {
  if (status === 409) return true;
  const lowered = String(message || "").toLowerCase();
  return (
    lowered.includes("already exists") ||
    lowered.includes("already taken") ||
    lowered.includes("has already been taken") ||
    lowered.includes("not available") ||
    lowered.includes("unavailable") ||
    lowered.includes("conflict")
  );
}

function buildWorkersSubdomainCandidates(
  explicitSubdomain,
  workerName,
  accountId,
) {
  const found = new Set();
  const push = (value) => {
    const normalized = normalizeWorkersSubdomain(value);
    if (normalized) found.add(normalized);
  };
  push(explicitSubdomain);
  push(workerName);
  const shortAccountId = String(accountId || "")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase()
    .slice(-6);
  if (shortAccountId) {
    push(`${workerName}-${shortAccountId}`);
    push(`jobbored-${shortAccountId}`);
  }
  push("jobbored-relay");
  return [...found];
}

async function callCloudflareApi(accountId, apiToken, method, path, body) {
  const response = await fetch(
    `${cloudflareApiBase}/accounts/${accountId}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );

  const rawText = await response.text();
  let payload = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch (_) {
    payload = null;
  }

  const errors = Array.isArray(payload?.errors) ? payload.errors : [];
  const errorMessage =
    errors
      .map((error) =>
        String(error && error.message ? error.message : "").trim(),
      )
      .filter(Boolean)
      .join("; ") ||
    rawText.trim() ||
    `HTTP ${response.status}`;

  return {
    ok: response.ok && (!payload || payload.success !== false),
    status: response.status,
    payload,
    errorMessage,
  };
}

async function getWorkersSubdomain(accountId, apiToken) {
  const result = await callCloudflareApi(
    accountId,
    apiToken,
    "GET",
    "/workers/subdomain",
  );
  if (result.ok) {
    return String(result.payload?.result?.subdomain || "")
      .trim()
      .toLowerCase();
  }
  if (result.status === 404) {
    return "";
  }
  fail(
    `Cloudflare API could not read your workers.dev subdomain: ${result.errorMessage}`,
  );
}

async function createWorkersSubdomain(accountId, apiToken, subdomain) {
  const result = await callCloudflareApi(
    accountId,
    apiToken,
    "PUT",
    "/workers/subdomain",
    { subdomain },
  );
  if (result.ok) {
    return {
      ok: true,
      subdomain: String(result.payload?.result?.subdomain || subdomain)
        .trim()
        .toLowerCase(),
      errorMessage: "",
    };
  }
  return {
    ok: false,
    subdomain: "",
    conflict: isWorkersSubdomainConflict(result.status, result.errorMessage),
    errorMessage: result.errorMessage,
  };
}

async function ensureWorkersSubdomain(
  accountId,
  apiToken,
  explicitSubdomain,
  workerName,
) {
  if (!apiToken) return "";

  const existing = await getWorkersSubdomain(accountId, apiToken);
  if (existing) {
    console.log(
      `cloudflare-relay: using existing workers.dev subdomain "${existing}"...`,
    );
    return existing;
  }

  const candidates = buildWorkersSubdomainCandidates(
    explicitSubdomain,
    workerName,
    accountId,
  );
  for (const candidate of candidates) {
    console.log(
      `cloudflare-relay: creating workers.dev subdomain "${candidate}"...`,
    );
    const created = await createWorkersSubdomain(
      accountId,
      apiToken,
      candidate,
    );
    if (created.ok) {
      return created.subdomain;
    }
    if (created.conflict) {
      continue;
    }
    fail(
      `Cloudflare could not create a workers.dev subdomain automatically: ${created.errorMessage}`,
    );
  }

  fail(
    explicitSubdomain
      ? `workers.dev subdomain "${explicitSubdomain}" was unavailable. Pick another one with --workers-subdomain and retry.`
      : "Cloudflare could not auto-pick an available workers.dev subdomain. Re-run with --workers-subdomain to choose one explicitly.",
  );
}

function collectWorkersDevUrls(value, found) {
  if (value == null) return;
  if (typeof value === "string") {
    const matches = value.match(/https:\/\/[^\s"']+\.workers\.dev\/?/gi);
    if (matches) {
      for (const match of matches) found.add(match.trim());
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectWorkersDevUrls(item, found);
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value)) {
      collectWorkersDevUrls(item, found);
    }
  }
}

function parseUrlsFromJsonLines(filePath) {
  const found = new Set();
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      collectWorkersDevUrls(JSON.parse(trimmed), found);
    } catch (_) {
      collectWorkersDevUrls(trimmed, found);
    }
  }
  return [...found];
}

function runWrangler(args, options = {}) {
  const env = {
    ...process.env,
    FORCE_COLOR: "0",
    WRANGLER_SEND_METRICS: "false",
  };
  if (options.outputFile) {
    env.WRANGLER_OUTPUT_FILE_PATH = options.outputFile;
  }
  const result = spawnSync(NPX.command, ["--yes", "wrangler", ...args], {
    cwd: options.cwd || repoRoot,
    encoding: "utf8",
    shell: NPX.shell,
    env,
    input: options.input,
    stdio:
      options.stdio ||
      (options.input != null ? ["pipe", "inherit", "inherit"] : "inherit"),
  });
  if (typeof result.status === "number" && result.status === 0) {
    return result;
  }
  if (typeof options.onFailure === "function") options.onFailure();
  fail(options.failureMessage || `wrangler ${args.join(" ")} failed`);
}

/** Per-dashboard relay bearer token (BEAUDIT G1): 32 random bytes, base64url. */
function mintRelayToken() {
  return randomBytes(32).toString("base64url");
}


/**
 * Where the deployed relay's credential lives. It is its own file because
 * scripts/bootstrap-local-discovery.mjs rewrites discovery-local-bootstrap.json
 * without the `relay` block on every refresh, and Fix setup skips the relay
 * redeploy when the tunnel is unchanged; a token kept only in that block
 * would vanish and the dashboard would get 401 from the locked relay. The
 * dot-directory is denied by static-path-guard (dot segments are never
 * served) and ignores itself through its own .gitignore.
 */
function relayCredentialPath(root = repoRoot, env = process.env) {
  // Desktop mode: under ~/.jobbored, because the app bundle is read-only.
  return resolveRelayCredentialPath({ env, repoRoot: root });
}

/**
 * Fails before any Cloudflare change when the credential folder cannot be
 * written, so a deploy never goes live with a token it cannot save.
 */
function ensureRelayCredentialWritable(root = repoRoot, env = process.env) {
  const dir = dirname(relayCredentialPath(root, env));
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    accessSync(dir, fsConstants.W_OK);
  } catch (err) {
    fail(
      `could not save the relay token to ${dir} (${err && err.message ? err.message : String(err)}). Nothing was changed in Cloudflare; fix the folder permissions and re-run the deploy.`,
    );
  }
  return dir;
}

function pickRelayBlock(value) {
  if (!value || typeof value !== "object") return null;
  const token = typeof value.relayToken === "string" ? value.relayToken.trim() : "";
  return token ? value : null;
}

function readRelayCredential(root = repoRoot) {
  const file = relayCredentialPath(root);
  if (!existsSync(file)) return null;
  try {
    return pickRelayBlock(JSON.parse(readFileSync(file, "utf8")));
  } catch (_) {
    return null;
  }
}

function writeRelayCredential(relay, root = repoRoot) {
  const file = relayCredentialPath(root);
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Create the ignore file only when absent: never replace one someone kept.
  const ignoreFile = join(dir, ".gitignore");
  if (!existsSync(ignoreFile)) writeFileSync(ignoreFile, "*\n");
  writeFileSync(file, JSON.stringify(relay, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/**
 * Puts back the credential file as it was before a deploy that could not make
 * its new token live: the prior content, or no file when there was none.
 */
function restoreRelayCredential(file, previousContent) {
  try {
    if (previousContent == null) {
      rmSync(file, { force: true });
    } else {
      writeFileSync(file, previousContent, { mode: 0o600 });
      chmodSync(file, 0o600);
    }
  } catch (err) {
    console.error(
      `cloudflare-relay: could not restore ${file} (${err && err.message ? err.message : String(err)}). Re-run the deploy to resync the relay token.`,
    );
  }
}

/**
 * Merges the deployed relay's public details into discovery-local-bootstrap.json
 * so the dashboard auto-fills the Worker URL. It spreads the existing bootstrap
 * content (JSON.parse(readFileSync(...)) then ...existing) so other fields survive.
 *
 * The relay bearer is never written here. This file is created with the
 * process umask (0644 under umask 022) and keeps any loose mode it already
 * had, so other local users could read it. The token lives only in the
 * owner-only credential file (writeRelayCredential), which the dashboard's
 * token route reads first. A relayToken left by an earlier deploy is dropped.
 */
function writeRelayBootstrap(relayRecord, root = repoRoot) {
  const bootstrapPath = bootstrapStatePath({ repoRoot: root });
  let existing = {};
  if (existsSync(bootstrapPath)) {
    try {
      existing = JSON.parse(readFileSync(bootstrapPath, "utf8")) || {};
      if (typeof existing !== "object") existing = {};
    } catch (_) {
      existing = {};
    }
  }
  const { relayToken: _omitToken, ...publicRelay } =
    relayRecord && typeof relayRecord === "object" ? relayRecord : {};
  const merged = {
    ...existing,
    relay: {
      ...publicRelay,
      relayLocked: true,
    },
  };
  mkdirSync(dirname(bootstrapPath), { recursive: true });
  writeFileSync(bootstrapPath, JSON.stringify(merged, null, 2) + "\n");
  return bootstrapPath;
}

/**
 * The token a deploy uploads. A redeploy of the same Worker keeps the token
 * already in the relay credential file (or, for a relay deployed before that
 * file existed, the bootstrap relay block), so a dashboard that cached it
 * keeps working (fix-setup redeploys the relay every time the tunnel URL
 * rotates). A different Worker, no stored token, or --rotate-token mints a
 * new one.
 */
function resolveRelayToken({
  existingCredential,
  existingBootstrap,
  workerName,
  rotate = false,
} = {}) {
  const relay =
    pickRelayBlock(existingCredential) ||
    (existingBootstrap && typeof existingBootstrap === "object"
      ? pickRelayBlock(existingBootstrap.relay)
      : null);
  const kept =
    relay && typeof relay.relayToken === "string" ? relay.relayToken.trim() : "";
  if (
    !rotate &&
    kept.length >= 32 &&
    relay.workerName &&
    workerName &&
    String(relay.workerName) === String(workerName)
  ) {
    return kept;
  }
  return mintRelayToken();
}

/**
 * The deploy summary's lock line (G24). It names the lock state and never
 * prints the token.
 */
function formatRelayLockSummary(locked) {
  return locked
    ? "Relay: locked. Only this dashboard holds the relay token; requests without it get 401."
    : "Relay: NOT locked. Redeploy with this script so the relay requires a token.";
}

/**
 * The body of the dashboard's protected relay-token route. It hands out only
 * the relay's Worker URL, token and lock flag, never the rest of the
 * bootstrap file (webhook secret, ports), which static-path-guard keeps denied.
 * The credential file wins over the bootstrap relay block, which a bootstrap
 * refresh drops. The route itself must be loopback-origin guarded like
 * /__proxy/discovery-webhook-secret.
 */
function buildDashboardRelayTokenResponse(bootstrap, credential = null) {
  const relay =
    pickRelayBlock(credential) ||
    (bootstrap && typeof bootstrap === "object" && bootstrap.relay &&
    typeof bootstrap.relay === "object"
      ? bootstrap.relay
      : null);
  const relayToken =
    relay && typeof relay.relayToken === "string" ? relay.relayToken.trim() : "";
  const workerUrl =
    relay && typeof relay.workerUrl === "string" ? relay.workerUrl.trim() : "";
  if (!relayToken || !/^https?:\/\//i.test(workerUrl)) {
    return { ok: false, reason: "relay_not_deployed" };
  }
  return {
    ok: true,
    relay: { workerUrl, relayToken, relayLocked: relay.relayLocked !== false },
  };
}

function readBootstrapFile(bootstrapPath) {
  if (!existsSync(bootstrapPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(bootstrapPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

/**
 * Classifies a verification response the way scripts/verify-discovery-webhook.mjs
 * (summarizeResult) does: a 2xx only counts when its body is JSON ok:true or
 * an accepted async discovery response. HTML (a login or Cloudflare Access
 * page), JSON ok:false and an empty body are failures. Returns "ok", "retry"
 * (5xx or 429, which may be propagation) or "fail".
 */
function classifyRelayVerifyResponse(status, responseText) {
  const code = Number(status) || 0;
  if (code >= 500 || code === 429) return "retry";
  if (code < 200 || code >= 300) return "fail";
  let data = null;
  try {
    data = responseText ? JSON.parse(responseText) : null;
  } catch (_) {
    data = null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return "fail";
  if (data.ok === true) return "ok";
  if (data.ok === false) return "fail";
  const accepted =
    (code === 200 || code === 202) &&
    (String(data.status || "").toLowerCase() === "accepted" ||
      data.accepted === true ||
      String(data.event || "").toLowerCase() === "command-center.discovery" ||
      Object.prototype.hasOwnProperty.call(data, "delivery_id"));
  return accepted ? "ok" : "fail";
}

/**
 * Verifies the deployed relay with its own bearer. This replaced a spawn of
 * scripts/verify-discovery-webhook.mjs, which at the time never read
 * RELAY_TOKEN, so every verification of a locked relay was a 401. That script
 * now sends RELAY_TOKEN (or --relay-token) as a bearer for manual checks.
 * Each attempt keeps that verifier's 15s deadline, covering the fetch and the
 * body read, so a stalled upstream cannot hang the deploy before the token is
 * persisted.
 */
async function verifyRelayDeployment({
  workerUrl,
  sheetId,
  relayToken,
  retries = 6,
  retryDelayMs = 5000,
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  if (!workerUrl || !sheetId || !relayToken) return null;
  let body;
  try {
    body = JSON.parse(
      readFileSync(
        join(repoRoot, "examples", "discovery-webhook-request.v1.json"),
        "utf8",
      ),
    );
  } catch (_) {
    body = { event: "command-center.discovery", schemaVersion: 1 };
  }
  body.sheetId = String(sheetId).trim();
  body.variationKey = `verify-${Date.now().toString(36)}`;
  body.requestedAt = new Date().toISOString();
  const deadlineMs = Math.max(1, Number(timeoutMs) || 15000);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    let timer = null;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`timed out after ${deadlineMs}ms`));
      }, deadlineMs);
    });
    try {
      const { status, responseText } = await Promise.race([
        (async () => {
          const res = await fetchImpl(workerUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${relayToken}`,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          return { status: res.status, responseText: await res.text() };
        })(),
        deadline,
      ]);
      log(`cloudflare-relay: verify HTTP ${status}`);
      const verdict = classifyRelayVerifyResponse(status, responseText);
      if (verdict === "ok") return true;
      // 401/403/404 and invalid 2xx bodies will not change on retry.
      if (verdict === "fail") return false;
    } catch (err) {
      log(
        `cloudflare-relay: verify attempt ${attempt + 1} failed: ${
          err && err.message ? err.message : String(err)
        }`,
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
    }
  }
  return false;
}

function tryReadStatusUrl(configPath) {
  const result = spawnSync(
    "npx",
    [
      "--yes",
      "wrangler",
      "deployments",
      "status",
      "--json",
      "--config",
      configPath,
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        CI: "1",
        FORCE_COLOR: "0",
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  if (result.status !== 0) return "";
  const found = new Set();
  const parsed = extractWranglerJson(result.stdout);
  if (parsed !== null) {
    collectWorkersDevUrls(parsed, found);
  } else {
    collectWorkersDevUrls(String(result.stdout || ""), found);
  }
  return [...found][0] || "";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(workerTemplatePath)) {
    fail("templates/cloudflare-worker/worker.js not found.");
  }

  const targetUrl = normalizeTargetUrl(args.targetUrl);
  const targetClassification = classifyTargetUrl(targetUrl);
  if (!targetClassification.ok) {
    fail(describeTargetUrlProblem(targetUrl));
  }
  if (isPlaceholderSecret(args.discoverySecret)) {
    fail(
      "--discovery-secret looks like a placeholder, not your real webhook secret. Pass the real value, or leave it out: the deploy then uses DISCOVERY_WEBHOOK_SECRET or BROWSER_USE_DISCOVERY_WEBHOOK_SECRET from the environment if set, and otherwise keeps the secret already on the relay.",
    );
  }
  // The credential must be writable before anything changes in Cloudflare.
  ensureRelayCredentialWritable();
  const corsOrigin = normalizeCorsOrigin(args.corsOrigin);
  const accountId = await resolveAccountId(
    String(args.accountId || "").trim(),
    args.autoLogin,
    { json: !!args.json },
  );
  const workerName =
    sanitizeWorkerName(args.workerName) ||
    sanitizeWorkerName(
      `jobbored-discovery-relay-${inferWorkerSuffixFromTarget(targetUrl) || "main"}`,
    ) ||
    "jobbored-discovery-relay";
  const apiToken = getCloudflareApiToken();
  const requestedWorkersSubdomain = normalizeWorkersSubdomain(
    args.workersSubdomain || process.env.CLOUDFLARE_WORKERS_SUBDOMAIN || "",
  );
  let accountWorkersSubdomain = "";

  const authGuidance = buildAuthGuidanceMessage({
    autoLogin: args.autoLogin,
    accountId,
    apiToken,
  });

  if (!apiToken && requestedWorkersSubdomain) {
    console.log(
      "cloudflare-relay: --workers-subdomain was provided, but automatic subdomain creation requires CLOUDFLARE_API_TOKEN. The helper will continue, and Wrangler may still prompt you once in the terminal.",
    );
  }

  if (apiToken) {
    accountWorkersSubdomain = await ensureWorkersSubdomain(
      accountId,
      apiToken,
      requestedWorkersSubdomain,
      workerName,
    );
  }

  const tempDir = mkdtempSync(join(tmpdir(), "jobbored-cloudflare-relay-"));

  try {
    const workerPath = join(tempDir, "worker.js");
    const configPath = join(tempDir, "wrangler.json");
    const deployOutputPath = join(tempDir, "wrangler-deploy.ndjson");
    const secretOutputPath = join(tempDir, "wrangler-secret.ndjson");

    copyFileSync(workerTemplatePath, workerPath);
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          name: workerName,
          main: "./worker.js",
          compatibility_date: getCompatibilityDate(),
          account_id: accountId,
          workers_dev: true,
          // Daily discovery cron — fires the worker's scheduled() handler
          // which POSTs command-center.discovery to <TARGET_URL origin>/webhook.
          // Default 08:00 UTC. Override with --cron.
          triggers: { crons: [args.cron] },
          ...(corsOrigin ? { vars: { CORS_ORIGIN: corsOrigin } } : {}),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );

    console.log(`cloudflare-relay: deploying worker "${workerName}"...`);
    runWrangler(["deploy", "--config", configPath], {
      cwd: tempDir,
      outputFile: deployOutputPath,
      failureMessage:
        "wrangler deploy failed. If this is your first Worker and you are using browser login, finish the one-time workers.dev subdomain prompt in the terminal. For fully non-interactive setup, use CLOUDFLARE_API_TOKEN and let the helper create the subdomain automatically.",
    });

    console.log("cloudflare-relay: setting TARGET_URL secret...");
    runWrangler(["secret", "put", "TARGET_URL", "--config", configPath], {
      cwd: tempDir,
      input: `${targetUrl}\n`,
      outputFile: secretOutputPath,
      failureMessage:
        "wrangler secret put TARGET_URL failed. Check your Cloudflare auth and account permissions.",
    });

    // BEAUDIT G1 / spec §0.7: a per-dashboard bearer token. The relay
    // answers 401 without it, so an anonymous caller can no longer reach the
    // worker with DISCOVERY_SECRET injected. The token is written to the
    // relay credential file below, before the RELAY_TOKEN secret goes live, so
    // the dashboard can fetch it. A redeploy of the same Worker keeps the
    // existing token (resolveRelayToken).
    const relayToken = resolveRelayToken({
      existingCredential: readRelayCredential(),
      existingBootstrap: readBootstrapFile(bootstrapStatePath({ repoRoot })),
      workerName,
      rotate: args.rotateToken,
    });
    if (args.discoverySecret) {
      console.log("cloudflare-relay: setting DISCOVERY_SECRET secret...");
      runWrangler(
        ["secret", "put", "DISCOVERY_SECRET", "--config", configPath],
        {
          cwd: tempDir,
          input: `${args.discoverySecret}\n`,
          outputFile: secretOutputPath,
          failureMessage:
            "wrangler secret put DISCOVERY_SECRET failed. Check your Cloudflare auth and account permissions.",
        },
      );
    }

    if (args.sheetId) {
      console.log("cloudflare-relay: setting REFRESH_SHEET_ID secret...");
      runWrangler(
        ["secret", "put", "REFRESH_SHEET_ID", "--config", configPath],
        {
          cwd: tempDir,
          input: `${args.sheetId}\n`,
          outputFile: secretOutputPath,
          failureMessage:
            "wrangler secret put REFRESH_SHEET_ID failed. Check your Cloudflare auth and account permissions.",
        },
      );
    }

    const workerUrl =
      parseUrlsFromJsonLines(secretOutputPath)[0] ||
      parseUrlsFromJsonLines(deployOutputPath)[0] ||
      tryReadStatusUrl(configPath) ||
      (accountWorkersSubdomain
        ? `https://${workerName}.${accountWorkersSubdomain}.workers.dev/`
        : "");

    if (!workerUrl) {
      fail(
        "deploy succeeded, but the workers.dev URL could not be detected from Wrangler output. Open the Worker in Cloudflare and copy the workers.dev URL manually.",
      );
    }

    const payload = {
      ok: true,
      workerName,
      workerUrl,
      targetUrl,
      targetClassification: targetClassification.kind,
      corsOrigin: corsOrigin || "*",
      cron: args.cron,
      refreshSheetIdUploaded: !!args.sheetId,
      relayLocked: true,
      auth: {
        mode: authGuidance.mode,
        accountId,
        workersSubdomain: accountWorkersSubdomain || "",
        hasApiToken: !!apiToken,
      },
      verified: null,
      subdomain: buildSubdomainGuidanceMessage({
        workersSubdomain: accountWorkersSubdomain,
        apiToken,
      }),
    };

    // ====== [discovery-autodetect lane: persist relay info for dashboard auto-fill] ======
    // The dashboard polls discovery-local-bootstrap.json on every load and
    // already auto-fills localWebhookUrl, tunnelPublicUrl, and the webhook
    // secret. Until now it had no way to know the deployed Cloudflare
    // Worker URL — the user had to copy it out of this terminal output and
    // paste it into Settings by hand. That's the worst step in onboarding.
    //
    // Now: after a successful deploy, merge a `relay` block into the
    // bootstrap file. The dashboard reads `data.relay.workerUrl` and writes
    // it into the discovery webhook URL setting on next poll. No copy-paste.
    //
    // Failure here MUST NOT fail the deploy — the user still has the URL on
    // stdout, and the next poll cycle is a no-op for them.
    const relayRecord = {
      workerName,
      workerUrl,
      targetUrl,
      corsOrigin: corsOrigin || "*",
      relayToken,
      relayLocked: true,
      deployedAt: new Date().toISOString(),
    };
    // The durable home of the token: a bootstrap refresh never touches it.
    // It is saved BEFORE the RELAY_TOKEN secret goes live, and a failed save
    // is fatal: a relay locked with a token the dashboard never received
    // answers 401 to every Run discovery (first deploy) or strands a stale
    // token (rotation). If the upload then fails, the previous credential is
    // put back so it keeps matching the token the live relay still holds.
    const credentialFile = relayCredentialPath();
    const previousCredential = existsSync(credentialFile)
      ? readFileSync(credentialFile, "utf8")
      : null;
    try {
      writeRelayCredential(relayRecord);
    } catch (err) {
      fail(
        `could not save the relay token to ${credentialFile} (${err && err.message ? err.message : String(err)}). RELAY_TOKEN was not uploaded; fix the file permissions and re-run the deploy.`,
      );
    }
    console.log(`cloudflare-relay: stored the relay token in ${credentialFile}.`);
    console.log("cloudflare-relay: setting RELAY_TOKEN secret...");
    runWrangler(["secret", "put", "RELAY_TOKEN", "--config", configPath], {
      cwd: tempDir,
      input: `${relayToken}\n`,
      outputFile: secretOutputPath,
      onFailure: () => restoreRelayCredential(credentialFile, previousCredential),
      failureMessage:
        "wrangler secret put RELAY_TOKEN failed. Check your Cloudflare auth and account permissions. The previous relay credential was kept.",
    });
    try {
      const bootstrapPath = writeRelayBootstrap(relayRecord);
      console.log(
        `cloudflare-relay: wrote relay info to ${bootstrapPath} so the dashboard auto-fills the Worker URL.`,
      );
    } catch (err) {
      console.warn(
        `cloudflare-relay: could not persist relay info (${err && err.message ? err.message : String(err)}). The Worker URL is still printed above.`,
      );
    }
    // ====== [/discovery-autodetect lane] ======

    // Verify only now, after RELAY_TOKEN is live: on a first deploy or a
    // --rotate-token run the relay does not hold relayToken until the upload
    // above, so an earlier verify was always a 401 (verified:false).
    if (args.sheetId && args.autoVerify) {
      console.log("");
      console.log("cloudflare-relay: verifying deployed Worker with its relay token...");
      payload.verified = await verifyRelayDeployment({
        workerUrl,
        sheetId: args.sheetId,
        relayToken,
        log: (line) => console.log(line),
      });
      if (payload.verified === false) {
        console.log("");
        console.log(
          "cloudflare-relay: verify step failed. The Worker may still need a moment to propagate; rerun the verify command below after a short wait.",
        );
      }
    }

    if (args.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log("");
      console.log("cloudflare-relay: OK");
      console.log(`Worker name: ${workerName}`);
      console.log(`Worker URL: ${workerUrl}`);
      console.log(`Target URL: ${targetUrl}`);
      console.log(`Target classification: ${targetClassification.kind}`);
      console.log(`CORS origin: ${corsOrigin || "*"}`);
      console.log(formatRelayLockSummary(payload.relayLocked === true));
      console.log(`Daily discovery cron: ${args.cron}`);
      if (args.sheetId) {
        console.log(`REFRESH_SHEET_ID secret: uploaded (${args.sheetId})`);
      } else {
        console.log(
          "REFRESH_SHEET_ID secret: not set — relay forwarding will work, but Cloudflare Cron will skip discovery until you re-run with --sheet-id.",
        );
      }
      console.log(authGuidance.detail);
      for (const step of authGuidance.steps) {
        console.log(`- ${step}`);
      }
      const subdomainGuidance = buildSubdomainGuidanceMessage({
        workersSubdomain: accountWorkersSubdomain,
        apiToken,
      });
      if (subdomainGuidance.detail) {
        console.log(subdomainGuidance.detail);
      }
      console.log(
        "Note: use the open workers.dev URL in Command Center and keep Cloudflare Access disabled on it.",
      );
      if (args.sheetId) {
        console.log("");
        console.log(
          "Verify: re-run this deploy, or run npm run test:discovery-webhook with RELAY_TOKEN set (or --relay-token); without the token a locked relay answers 401.",
        );
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

// Only run the CLI entry point when invoked directly
// (`node scripts/deploy-cloudflare-relay.mjs`). When imported from a test, the
// exported helpers below stay testable without running the deploy pipeline.
const __invokedAsCli =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (__invokedAsCli) {
  await main();
}

// Test-only exports. Keep the surface narrow — these are not a stable public
// API; they exist so tests can exercise wrangler stdout parsing without
// running the full deploy pipeline.
export {
  buildAccountIdRerunCommands,
  ensureRelayCredentialWritable,
  isPlaceholderSecret,
  isNpxMissing,
  formatAccountChoices,
  parseAccountChoice,
  buildDashboardRelayTokenResponse,
  classifyRelayVerifyResponse,
  readRelayCredential,
  relayCredentialPath,
  writeRelayCredential,
  writeRelayBootstrap,
  extractWranglerJson,
  formatRelayLockSummary,
  mintRelayToken,
  resolveRelayToken,
  verifyRelayDeployment,
};
