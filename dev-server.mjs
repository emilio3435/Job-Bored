import "./server/net-defaults.mjs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFile } from "node:fs/promises";
import { dirname, join, extname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import childProcess, { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { gzipSync } from "node:zlib";
import {
  bootstrapStatePath,
  dashboardConfigPath as resolveDashboardConfigFile,
  isDesktopRuntime,
  resolveJobBoredPaths,
  tlsCacheDir,
} from "./scripts/lib/paths.mjs";
import { expandIndexIncludes, listIncludeTargets } from "./scripts/lib/expand-index-includes.mjs";
import {
  decodeRequestPathname,
  parseRequestUrl,
  resolveListenHost,
  resolvePublicFile,
} from "./scripts/lib/static-path-guard.mjs";
import { applyDiscoveryWorkerLlmAliases } from "./scripts/lib/llm-env.mjs";
import {
  mergeEnvFileValues,
  parseEnvFileText,
  resolveLayeredEnvSources,
} from "./scripts/lib/env-file-merge.mjs";
import {
  detectTailscale,
  deriveTailnetDashboardUrl,
  runTailscaleServe,
} from "./scripts/lib/tailscale.mjs";
import {
  resolveWebhookSecret,
  upsertBrowserUseDiscoveryEnvValue,
} from "./scripts/bootstrap-local-discovery.mjs";
import {
  authorizeLocalControlRequest,
  bindTailnetStatusResolver,
  buildLocalControlCorsHeaders,
  isLoopbackPeer,
  localControlPreflightHeaders,
} from "./scripts/lib/local-control-auth.mjs";
import {
  buildContentSecurityPolicy,
  extractConfigConnectOrigins,
} from "./scripts/lib/browser-csp-policy.mjs";
import { checkLoopbackRequestHost } from "./server/security-boundaries.mjs";
import { handlePendingHandoffRoute } from "./scripts/lib/desktop-handoff-pending.mjs";
import { LAUNCH_CHALLENGE_HEADER, launchProof } from "./scripts/lib/launch-proof.mjs";
import {
  buildDashboardRelayTokenResponse,
  readRelayCredential,
} from "./scripts/deploy-cloudflare-relay.mjs";

export const DEFAULT_PORT = 8080;
const ROOT = fileURLToPath(new URL(".", import.meta.url));

/**
 * The self-signed localhost cert cache: node_modules/.cache in a checkout,
 * ~/.jobbored/tls in the desktop app, whose bundle is read-only (GFX R23).
 */
export function resolveTlsPaths(env = process.env) {
  const dir = tlsCacheDir({ env, repoRoot: ROOT });
  return {
    dir,
    cert: join(dir, "localhost-cert.pem"),
    key: join(dir, "localhost-key.pem"),
  };
}
const TLS_CERT_SUBJECT = "/CN=localhost";
const TLS_CERT_SAN = "subjectAltName=DNS:localhost,IP:127.0.0.1";
const DEFAULT_DISCOVERY_WORKER_PORT = 8644;
// The local API (server/index.mjs) that owns /profile. On a fresh install
// `jobBoredApiUrl` is empty, so the browser resolves /profile same-origin
// against THIS static host — the dashboard proxies those calls onward so a
// stranger never has to configure a URL (SIXBEATS claim C3).
const DEFAULT_PROFILE_API_PORT = 3847;
const PROFILE_PROXY_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
// /profile/from-resume is LLM-backed and can think for tens of seconds; the
// 3s cap the /__proxy status probes use would abort a live save.
const PROFILE_PROXY_TIMEOUT_MS = 120000;
// Everything else about the browser's request is either hop-by-hop or a
// credential we refuse to relay. Origin in particular must NOT go upstream:
// the API allowlists http://localhost:8080, so a dashboard on any other port
// would be 403'd by its own origin check.
const PROFILE_FORWARDED_REQUEST_HEADERS = ["content-type", "content-length", "accept"];
const TAILSCALE_SERVE_PORTS = new Set([DEFAULT_PORT, DEFAULT_DISCOVERY_WORKER_PORT]);
const EXPECTED_DISCOVERY_WORKER_SERVICE = "browser-use-discovery-worker";
const DISCOVERY_WORKER_SCRIPT = join(
  ROOT,
  "integrations",
  "browser-use-discovery",
  "src",
  "server.ts",
);
const PACKAGED_PATHS = resolveJobBoredPaths({ repoRoot: ROOT });
const DISCOVERY_WORKER_CONFIG_PATH = PACKAGED_PATHS.workerConfig;
const DISCOVERY_WORKER_STATE_DB_PATH = PACKAGED_PATHS.workerStateDb;
const DISCOVERY_WORKER_BROWSER_COMMAND = join(
  ROOT,
  "integrations",
  "browser-use-discovery",
  "bin",
  "browser-use-agent-browser.mjs",
);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  // text/plain, not text/markdown: some browsers still download text/markdown
  // as a blob instead of rendering it, and the wizard links to docs/*.md.
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
};

const PROXY_ROUTES = {
  "/__proxy/ngrok-tunnels": {
    host: "127.0.0.1",
    port: 4040,
    path: "/api/tunnels",
    // ngrok being down is a normal state (fresh boot, Tailscale transport),
    // and readiness snapshots probe this route all session long. A 502 paints
    // an unsuppressable red fetch error in the browser console each time, so
    // soft-fail to 200 with an empty tunnel list — every consumer already
    // treats "no tunnels" identically to a failed probe. /__proxy/local-health
    // must keep hard-failing: its status code carries meaning.
    unreachableBody: { tunnels: [] },
  },
};

function parseLocalProxyRoute(pathname, searchParams) {
  const match = PROXY_ROUTES[pathname];
  if (match) return match;
  if (pathname === "/__proxy/local-health") {
    return {
      host: "127.0.0.1",
      port: resolveDiscoveryWorkerPort(searchParams.get("port")),
      path: "/health",
    };
  }
  return null;
}

function jsonCorsHeaders(req, extra = {}) {
  return buildLocalControlCorsHeaders(req, {
    "content-type": "application/json",
    ...extra,
  });
}

function proxyRequest(target, req, res) {
  const opts = {
    hostname: target.host,
    port: target.port,
    path: target.path,
    method: "GET",
    timeout: 3000,
  };
  const upstream = httpRequest(opts, (upRes) => {
    const headers = { ...upRes.headers };
    const cors = jsonCorsHeaders(req);
    if (cors["access-control-allow-origin"]) {
      headers["access-control-allow-origin"] = cors["access-control-allow-origin"];
    } else {
      delete headers["access-control-allow-origin"];
    }
    headers.vary = "Origin";
    delete headers["transfer-encoding"];
    res.writeHead(upRes.statusCode || 502, headers);
    upRes.pipe(res);
  });
  upstream.on("error", () => {
    // If the upstream response already began piping, headers are sent; writing
    // them again throws ERR_HTTP_HEADERS_SENT and crashes the dev stack
    // (concurrently -k then kills web/scrape/discovery). Just end the response.
    if (res.headersSent) {
      res.end();
      return;
    }
    if (target.unreachableBody) {
      res.writeHead(200, jsonCorsHeaders(req));
      res.end(JSON.stringify(target.unreachableBody));
      return;
    }
    res.writeHead(502, jsonCorsHeaders(req));
    res.end(JSON.stringify({ error: "upstream_unreachable" }));
  });
  upstream.on("timeout", () => {
    upstream.destroy();
    if (res.headersSent) {
      res.end();
      return;
    }
    if (target.unreachableBody) {
      res.writeHead(200, jsonCorsHeaders(req));
      res.end(JSON.stringify(target.unreachableBody));
      return;
    }
    res.writeHead(504, jsonCorsHeaders(req));
    res.end(JSON.stringify({ error: "upstream_timeout" }));
  });
  upstream.end();
}

/**
 * Port of the local API that serves /profile. `JOBBORED_API_PORT` mirrors the
 * `PORT` server/index.mjs itself reads (this process already owns `PORT` for
 * its own listen port), and anything unparseable falls back to the default
 * rather than failing the dashboard's boot.
 */
export function resolveProfileApiPort() {
  const raw = String(process.env.JOBBORED_API_PORT || "").trim();
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : DEFAULT_PROFILE_API_PORT;
}

function isProfileApiPath(pathname) {
  return pathname === "/api/leads/chat" || pathname === "/profile" || pathname.startsWith("/profile/");
}

/**
 * Authorization for the profile proxy: the /__proxy/* posture, plus the one
 * case that posture cannot see.
 *
 * Every static response from this server carries `Referrer-Policy:
 * no-referrer`, so Beat 6's same-origin `fetch("/profile")` arrives with
 * neither Origin (browsers omit it on same-origin GETs) nor the Referer the
 * shared guard falls back to — it would be 403'd by our own hardening.
 * `Sec-Fetch-Site: same-origin` is what is left, and it is enough: it is a
 * forbidden header name, so no page script can forge it, and a tab at
 * https://evil.example gets `cross-site` from its own browser. A bare client
 * that sends none of the three (curl) stays unauthorized.
 */
function isSameOriginProfileRequest(req) {
  if (isLocalOrigin(req)) return true;
  // The legacy no-Origin profile fallback predates Serve. It must not let a
  // second tailnet user bypass the owner check with Sec-Fetch-Site alone.
  const host = String(req?.headers?.host || "")
    .toLowerCase()
    .replace(/:\d+$/, "");
  if (host.endsWith(".ts.net")) {
    return false;
  }
  if (!isLoopbackPeer(req && req.socket ? req.socket.remoteAddress : "")) {
    return false;
  }
  const headers = (req && req.headers) || {};
  return (
    String(headers["sec-fetch-site"] || "")
      .trim()
      .toLowerCase() === "same-origin"
  );
}

function profilePreflightHeaders(req) {
  return buildLocalControlCorsHeaders(req, {
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
  });
}

function profileUpstreamHeaders(req) {
  const source = (req && req.headers) || {};
  const headers = {};
  for (const name of PROFILE_FORWARDED_REQUEST_HEADERS) {
    const value = source[name];
    if (typeof value === "string" && value) headers[name] = value;
  }
  return headers;
}

/**
 * Stream /profile and /profile/* to the local API, body and status unchanged.
 * Only the CORS headers are rewritten — the browser must see this dashboard's
 * own origin echoed back, never `*` and never the API's idea of an origin.
 */
function proxyProfileRequest(req, res, path) {
  const upstream = httpRequest(
    {
      hostname: "127.0.0.1",
      port: resolveProfileApiPort(),
      path,
      method: req.method,
      headers: profileUpstreamHeaders(req),
      timeout: PROFILE_PROXY_TIMEOUT_MS,
    },
    (upRes) => {
      const headers = { ...upRes.headers };
      delete headers["transfer-encoding"];
      delete headers["access-control-allow-origin"];
      delete headers["access-control-allow-credentials"];
      Object.assign(headers, buildLocalControlCorsHeaders(req));
      res.writeHead(upRes.statusCode || 502, headers);
      upRes.pipe(res);
    },
  );
  const failClosed = (status, error) => {
    // Once piping began the headers are already sent; writing them again
    // throws ERR_HTTP_HEADERS_SENT and takes the whole dev stack down.
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(status, jsonCorsHeaders(req));
    res.end(JSON.stringify({ ok: false, error }));
  };
  upstream.on("error", () => failClosed(502, "profile_api_unreachable"));
  upstream.on("timeout", () => {
    upstream.destroy();
    failClosed(504, "profile_api_timeout");
  });
  // A client that walks away mid-upload must not leave the upstream socket
  // open, and an unhandled 'error' on `req` would crash the server.
  req.on("error", () => upstream.destroy());
  req.pipe(upstream);
}

function requestLocalJson(target, { method = "GET", body = null, timeout = 3000 } = {}) {
  return new Promise((resolve) => {
    const opts = {
      hostname: target.host,
      port: target.port,
      path: target.path,
      method,
      timeout,
      headers: body
        ? {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          }
        : undefined,
    };
    const upstream = httpRequest(opts, (upRes) => {
      let text = "";
      upRes.setEncoding("utf8");
      upRes.on("data", (chunk) => {
        text += chunk;
      });
      upRes.on("end", () => {
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({
          ok: !!upRes.statusCode && upRes.statusCode >= 200 && upRes.statusCode < 300,
          status: upRes.statusCode || 0,
          json,
          text,
        });
      });
    });
    upstream.on("error", (error) => {
      resolve({
        ok: false,
        status: 0,
        json: null,
        text: "",
        error: error && error.message ? error.message : String(error || "error"),
      });
    });
    upstream.on("timeout", () => {
      upstream.destroy();
      resolve({ ok: false, status: 0, json: null, text: "", error: "timeout" });
    });
    if (body) upstream.write(body);
    upstream.end();
  });
}

function normalizeDiscoveryWorkerPort(raw) {
  const port = Number.parseInt(String(raw || DEFAULT_DISCOVERY_WORKER_PORT), 10);
  return Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : DEFAULT_DISCOVERY_WORKER_PORT;
}

function extractPortFromUrl(raw) {
  try {
    const url = new URL(String(raw || "").trim());
    const port = Number.parseInt(
      url.port || (url.protocol === "https:" ? "443" : "80"),
      10,
    );
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

function resolveDiscoveryWorkerPort(raw) {
  const explicit = String(raw || "").trim();
  if (explicit) return normalizeDiscoveryWorkerPort(explicit);

  const envPort = String(process.env.BROWSER_USE_DISCOVERY_PORT || "").trim();
  if (envPort) return normalizeDiscoveryWorkerPort(envPort);

  const bootstrap = readBootstrapJson();
  const bootstrapPort = Number.parseInt(String(bootstrap && bootstrap.localPort), 10);
  if (Number.isInteger(bootstrapPort) && bootstrapPort > 0 && bootstrapPort < 65536) {
    return bootstrapPort;
  }
  const urlPort = extractPortFromUrl(bootstrap && bootstrap.localWebhookUrl);
  return urlPort || DEFAULT_DISCOVERY_WORKER_PORT;
}

function isExpectedDiscoveryWorkerPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  return (
    String(payload.service || "").toLowerCase() === EXPECTED_DISCOVERY_WORKER_SERVICE &&
    String(payload.status || "").toLowerCase() === "ok"
  );
}

function classifyDiscoveryWorkerHealthResponse(response, port) {
  const payload = response.json && typeof response.json === "object" ? response.json : null;
  const base = {
    port: normalizeDiscoveryWorkerPort(port),
    statusCode: response.status || 0,
    service: payload && payload.service ? String(payload.service) : "",
    workerStatus: payload && payload.status ? String(payload.status) : "",
  };

  if (isExpectedDiscoveryWorkerPayload(payload) && response.ok) {
    // BEAUDIT G7: healthy, but is it OURS? A worker from another checkout
    // must be reported, never reused or killed from here. Legacy workers
    // without repoRoot keep the old reuse behavior.
    const repoRoot =
      payload && typeof payload.repoRoot === "string" ? payload.repoRoot.trim() : "";
    if (repoRoot && normalizeCheckoutRoot(repoRoot) !== normalizeCheckoutRoot(ROOT)) {
      return {
        ok: false,
        ...base,
        reason: "foreign_checkout",
        repoRoot,
        workerVersion: payload && typeof payload.version === "string" ? payload.version : "",
        message: `Port ${base.port} is served by a discovery worker from another checkout (${repoRoot}).`,
        payload,
        response,
      };
    }
    return {
      ok: true,
      ...base,
      mode: payload.mode ? String(payload.mode) : "",
      payload,
      response,
    };
  }

  if (!response.status) {
    return {
      ok: false,
      ...base,
      reason: "worker_down",
      message: `No discovery worker is listening on 127.0.0.1:${base.port}.`,
      response,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      ...base,
      reason: "worker_unhealthy",
      message: `Port ${base.port} answered /health with HTTP ${response.status}, not a healthy discovery worker identity.`,
      response,
    };
  }

  if (!payload) {
    return {
      ok: false,
      ...base,
      reason: "invalid_health_response",
      message: `Port ${base.port} answered /health but did not return JSON worker identity.`,
      response,
    };
  }

  if (String(payload.service || "").toLowerCase() !== EXPECTED_DISCOVERY_WORKER_SERVICE) {
    return {
      ok: false,
      ...base,
      reason: "wrong_service",
      message: `Port ${base.port} is occupied by a different service.`,
      response,
    };
  }

  return {
    ok: false,
    ...base,
    reason: "worker_unhealthy",
    message: `Discovery worker on port ${base.port} did not report status ok.`,
    response,
  };
}

async function probeDiscoveryWorkerHealth(port) {
  const response = await requestLocalJson({
    host: "127.0.0.1",
    port: normalizeDiscoveryWorkerPort(port),
    path: "/health",
  });
  return classifyDiscoveryWorkerHealthResponse(response, port);
}

/**
 * The env files the worker starter layers, in the same order. The dashboard
 * starts the worker through this module (/__proxy/full-boot), and building
 * the child env from process.env alone gave that worker a DIFFERENT env than
 * `npm run dev` gives it — a credential declared only in the repo's env file
 * was simply absent, and the worker refused every run (2026-09-02).
 */
export function readDiscoveryWorkerEnvFileLayersWithPaths() {
  const paths = [
    join(ROOT, "integrations", "browser-use-discovery", ".env"),
    join(ROOT, "server", ".env"),
    PACKAGED_PATHS.workerEnv,
  ].filter((path, index, all) => path && all.indexOf(path) === index);
  const layers = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    try {
      layers.push({ path, values: parseEnvFileText(readFileSync(path, "utf8")) });
    } catch (err) {
      console.warn(
        `[dev-server] could not read ${path}: ${(err && err.message) || err}`,
      );
    }
  }
  return layers;
}

export function readDiscoveryWorkerEnvFileLayers() {
  return readDiscoveryWorkerEnvFileLayersWithPaths().map((layer) => layer.values);
}

/**
 * BEAUDIT G11: the same key-to-file map the starter logs, served to the
 * dashboard. Paths and the word "process" — never values.
 */
export function resolveDiscoveryWorkerEnvSources() {
  const layers = readDiscoveryWorkerEnvFileLayersWithPaths();
  return resolveLayeredEnvSources(
    layers.map((layer) => layer.values),
    { paths: layers.map((layer) => layer.path), processEnv: process.env },
  ).sources;
}

export function buildDiscoveryWorkerEnv(port, baseEnv = process.env, options = {}) {
  // Files layer first (later file wins, empties never erase), then the real
  // process env on top: an explicit export still outranks any file. Layers
  // are injected, never read here — this builder stays deterministic, and
  // buildDiscoveryWorkerSpawnEnv is what supplies the real files.
  const fileLayers = Array.isArray(options.envFileLayers)
    ? options.envFileLayers
    : [];
  baseEnv = { ...mergeEnvFileValues(fileLayers), ...baseEnv };
  const fallbackGemini = [
    baseEnv.BROWSER_USE_DISCOVERY_GEMINI_API_KEY,
    baseEnv.DISCOVERY_GEMINI_API_KEY,
    baseEnv.GEMINI_API_KEY,
    baseEnv.ATS_GEMINI_API_KEY,
  ]
    .map((value) => String(value || "").trim())
    .find(Boolean);
  const env = {
    ...baseEnv,
    BROWSER_USE_DISCOVERY_RUN_MODE: "local",
    BROWSER_USE_DISCOVERY_HOST: "127.0.0.1",
    BROWSER_USE_DISCOVERY_PORT: String(normalizeDiscoveryWorkerPort(port)),
    BROWSER_USE_DISCOVERY_WORKER_CONFIG:
      baseEnv.BROWSER_USE_DISCOVERY_WORKER_CONFIG ||
      baseEnv.BROWSER_USE_DISCOVERY_CONFIG_PATH ||
      DISCOVERY_WORKER_CONFIG_PATH,
    BROWSER_USE_DISCOVERY_CONFIG_PATH:
      baseEnv.BROWSER_USE_DISCOVERY_CONFIG_PATH ||
      baseEnv.BROWSER_USE_DISCOVERY_WORKER_CONFIG ||
      DISCOVERY_WORKER_CONFIG_PATH,
    BROWSER_USE_DISCOVERY_WORKER_ENV:
      baseEnv.BROWSER_USE_DISCOVERY_WORKER_ENV ||
      baseEnv.BROWSER_USE_DISCOVERY_ENV_FILE ||
      PACKAGED_PATHS.workerEnv,
    BROWSER_USE_DISCOVERY_ENV_FILE:
      baseEnv.BROWSER_USE_DISCOVERY_ENV_FILE ||
      baseEnv.BROWSER_USE_DISCOVERY_WORKER_ENV ||
      PACKAGED_PATHS.workerEnv,
    BROWSER_USE_DISCOVERY_STATE_DB_PATH: baseEnv.BROWSER_USE_DISCOVERY_STATE_DB_PATH || DISCOVERY_WORKER_STATE_DB_PATH,
    BROWSER_USE_DISCOVERY_BROWSER_COMMAND:
      baseEnv.BROWSER_USE_DISCOVERY_BROWSER_COMMAND || DISCOVERY_WORKER_BROWSER_COMMAND,
  };
  if (fallbackGemini) {
    env.BROWSER_USE_DISCOVERY_GEMINI_API_KEY = fallbackGemini;
  } else {
    delete env.BROWSER_USE_DISCOVERY_GEMINI_API_KEY;
  }
  return applyDiscoveryWorkerLlmAliases(env);
}

/**
 * The env an actually-spawned worker gets: the same files the starter layers,
 * with process.env on top. Kept separate from buildDiscoveryWorkerEnv so that
 * builder stays pure and testable.
 */
/** The worker log beside its env file — the same file the keep-alive writes. */
export function resolveDiscoveryWorkerLogPath(workerEnvPath = PACKAGED_PATHS.workerEnv) {
  return join(dirname(String(workerEnvPath)), "logs", "worker.log");
}

/**
 * stdio for a worker that writes to the log: stdout
 * and stderr appended to the worker log, so the worker the DASHBOARD starts
 * leaves the same trail the starter and the keep-alive do. This spawn used
 * `stdio: "ignore"`, and every Beat 5 save force-restarts through it — so
 * the worker that ran a user's first discovery was the one with no output
 * anywhere; a 46-minute scout hang left nothing on disk (2026-09-02).
 * Returns `close()` for the parent's copies of the descriptors; the child
 * keeps its own. If the file cannot be opened, output is ignored rather than
 * failing the boot — an unobservable worker beats no worker.
 */
export function openDiscoveryWorkerLogStdio(logPath) {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    const fd = openSync(logPath, "a");
    return {
      stdio: ["ignore", fd, fd],
      close() {
        try {
          closeSync(fd);
        } catch (_) {
          /* already closed */
        }
      },
    };
  } catch (err) {
    console.warn(
      `[dev-server] worker output will not be logged (${(err && err.message) || err})`,
    );
    return { stdio: ["ignore", "ignore", "ignore"], close() {} };
  }
}

export function buildDiscoveryWorkerSpawnEnv(port, baseEnv = process.env) {
  return buildDiscoveryWorkerEnv(port, baseEnv, {
    envFileLayers: readDiscoveryWorkerEnvFileLayers(),
  });
}

export function discoveryWorkerSpawnMode(env = process.env) {
  const detached = !isDesktopRuntime(env);
  return { detached, unref: detached };
}

async function defaultDiscoveryWorkerStarter({ port = 8644 } = {}) {
  const resolvedPort = normalizeDiscoveryWorkerPort(port);
  const before = await probeDiscoveryWorkerHealth(resolvedPort);
  if (before.ok) {
    return {
      ok: true,
      alreadyRunning: true,
      started: false,
      port: resolvedPort,
    };
  }
  if (before.statusCode > 0) {
    return {
      ok: false,
      started: false,
      port: resolvedPort,
      reason: before.reason,
      statusCode: before.statusCode,
      service: before.service,
      workerStatus: before.workerStatus,
      ...(before.repoRoot ? { repoRoot: before.repoRoot } : {}),
      message:
        before.message ||
        `Port ${resolvedPort} is occupied by a process that is not the discovery worker.`,
    };
  }

  const workerLog = openDiscoveryWorkerLogStdio(resolveDiscoveryWorkerLogPath());
  const spawnMode = discoveryWorkerSpawnMode();
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", DISCOVERY_WORKER_SCRIPT],
    {
      cwd: ROOT,
      detached: spawnMode.detached,
      stdio: workerLog.stdio,
      env: buildDiscoveryWorkerSpawnEnv(resolvedPort),
    },
  );
  if (spawnMode.unref) child.unref();
  workerLog.close();

  for (let attempt = 0; attempt < 12; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const health = await probeDiscoveryWorkerHealth(resolvedPort);
    if (health.ok) {
      return {
        ok: true,
        alreadyRunning: false,
        started: true,
        port: resolvedPort,
        pid: child.pid || 0,
      };
    }
  }

  return {
    ok: false,
    started: true,
    port: resolvedPort,
    pid: child.pid || 0,
    reason: "worker_start_timeout",
    message:
      "Discovery worker did not become healthy with the expected JSON identity after starting.",
  };
}

// Security headers applied to every static response. The CSP allowlist must
// match every provider the dashboard actually contacts: Google Identity /
// Sheets for OAuth + reads, plus the AI providers users can configure
// (Gemini, OpenAI, Anthropic, OpenRouter), the local discovery worker
// (any 127.0.0.1/localhost port — the worker port is user-configurable),
// and the user-owned discovery transports the setup wizard verifies directly
// from the browser (Apps Script, Tailscale, Cloudflare, and ngrok).
// frame-ancestors 'none' makes the page un-iframeable; X-Frame-Options
// echoes that for legacy browsers without CSP3 support.
//
// script-src extends 'self' with:
//   - 'unsafe-inline' for the four inline bootstrap blocks in index.html
//     (the dashboard predates this CSP — moving them out is out of scope
//     for this security sweep). 'unsafe-inline' on script-src is a real
//     tradeoff vs. 'self'-only, but the rest of the policy (default-src,
//     frame-ancestors, connect-src allowlist, X-Frame-Options, nosniff,
//     no-referrer) still buys meaningful hardening over no CSP at all.
//   - https://accounts.google.com for the Google Identity Services client
//     loaded by the dashboard's sign-in gate.
// connect-src + font-src reach gstatic so the self-hosted-font fallback
// (and any data: font payload) loads cleanly; frame-src lets GSI render
// its sign-in iframe.
const STATIC_SECURITY_HEADERS = {
  "content-security-policy": buildContentSecurityPolicy(),
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

// BEAUDIT G10: the served policy admits the origins the local config.js
// names (hosted jobBoredApiUrl, LAN Ollama, custom AI hosts). Re-read only
// when config.js (path or mtime) changes.
let dashboardCspCache = { key: "", policy: STATIC_SECURITY_HEADERS["content-security-policy"] };

export function dashboardSecurityHeaders(configPath = join(ROOT, "config.js")) {
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(configPath).mtimeMs;
  } catch {
    mtimeMs = 0;
  }
  const key = `${configPath}\0${mtimeMs}`;
  if (key !== dashboardCspCache.key) {
    let extraConnectSrc = [];
    if (mtimeMs) {
      try {
        extraConnectSrc = extractConfigConnectOrigins(readFileSync(configPath, "utf8"));
      } catch {
        extraConnectSrc = [];
      }
    }
    dashboardCspCache = {
      key,
      policy: buildContentSecurityPolicy({ extraConnectSrc }),
    };
  }
  return {
    ...STATIC_SECURITY_HEADERS,
    "content-security-policy": dashboardCspCache.policy,
  };
}

function writeStaticGuardResponse(res, status) {
  const message =
    status === 400 ? "Bad request" : status === 403 ? "Forbidden" : "Not found";
  res.writeHead(status, {
    "content-type": "text/plain",
    ...STATIC_SECURITY_HEADERS,
  });
  res.end(message);
}

// AX-26: text assets go out gzipped when the client accepts it. Fonts and
// images are already compressed, so they stay identity. Tiny bodies skip it
// because the gzip header outweighs the saving.
const GZIP_MIN_BYTES = 1024;

export function isCompressibleContentType(contentType) {
  const ct = String(contentType || "").toLowerCase();
  return (
    ct.startsWith("text/") ||
    ct.includes("javascript") ||
    ct.includes("json") ||
    ct.includes("svg") ||
    ct.includes("xml")
  );
}

export function acceptsGzip(acceptEncoding) {
  return String(acceptEncoding || "")
    .split(",")
    .some((part) => {
      const [name, ...params] = part.trim().toLowerCase().split(";");
      if (name !== "gzip" && name !== "*") return false;
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return !q || Number(q.slice(2)) > 0;
    });
}

function sendStaticBody(req, res, contentType, body, dashboardConfigPath) {
  const headers = {
    "content-type": contentType,
    "cache-control": "no-cache",
    ...dashboardSecurityHeaders(dashboardConfigPath),
  };
  let payload = body;
  if (isCompressibleContentType(contentType)) {
    headers.vary = "Accept-Encoding";
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
    if (bytes.length >= GZIP_MIN_BYTES && acceptsGzip(req && req.headers && req.headers["accept-encoding"])) {
      payload = gzipSync(bytes);
      headers["content-encoding"] = "gzip";
    }
  }
  res.writeHead(200, headers);
  res.end(payload);
}

// BEAUDIT G19: assembled-HTML cache. Entries are keyed by file and stay
// valid while the index AND every transitive partial keep their mtime+size,
// so an edit to any include invalidates. A hit stats files but reads none.
const staticHtmlCache = new Map();

function statFingerprint(path, statImpl) {
  try {
    const st = statImpl(path);
    if (!st || typeof st.mtimeMs !== "number") return null;
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

async function collectTransitivePartials(source, baseDir, readFileImpl) {
  const partials = [];
  const seen = new Set();
  const visit = async (text, fromDir, depth) => {
    if (depth > 8) return;
    for (const target of listIncludeTargets(text)) {
      const resolved = resolvePath(fromDir, target);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      partials.push(resolved);
      try {
        await visit(await readFileImpl(resolved, "utf8"), dirname(resolved), depth + 1);
      } catch {
        // The expansion itself reports unreadable partials; the cache only
        // fingerprints what exists.
      }
    }
  };
  await visit(String(source || ""), baseDir, 0);
  return partials;
}

function htmlCacheEntryFresh(key, entry, statImpl) {
  const self = statFingerprint(key, statImpl);
  if (!self || !entry.self) return false;
  if (self.mtimeMs !== entry.self.mtimeMs || self.size !== entry.self.size) {
    return false;
  }
  for (const part of entry.partials || []) {
    const fp = statFingerprint(part.path, statImpl);
    if (!fp || fp.mtimeMs !== part.mtimeMs || fp.size !== part.size) return false;
  }
  return true;
}

export async function loadStaticHtml(
  filePath,
  { readFileImpl = readFile, statImpl = statSync, cache = staticHtmlCache, baseDir = ROOT } = {},
) {
  const key = String(filePath);
  const entry = cache.get(key);
  if (entry && htmlCacheEntryFresh(key, entry, statImpl)) {
    return entry.data;
  }
  const source = await readFileImpl(key, "utf8");
  const data = /<!--\s*@include\s+/.test(source)
    ? expandIndexIncludes(source, baseDir)
    : source;
  const partials = [];
  for (const partialPath of await collectTransitivePartials(source, baseDir, readFileImpl)) {
    const fp = statFingerprint(partialPath, statImpl);
    if (fp) partials.push({ path: partialPath, ...fp });
  }
  cache.set(key, { self: statFingerprint(key, statImpl), partials, data });
  return data;
}

/**
 * A missing config.js is an empty 404 *script*: the dashboard boots without
 * one, and a 403 text/plain made the browser log a MIME error (GFX S3).
 */
function writeMissingConfigScript(res) {
  res.writeHead(404, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-cache",
    ...STATIC_SECURITY_HEADERS,
  });
  res.end("");
}

/**
 * /config.js. With `dashboardConfigPath` (the desktop app passes
 * ~/.jobbored/desktop/config.js) that file is served. Without one, a
 * checkout's own config.js stays private, as BEAUDIT G3 made it.
 */
async function serveDashboardConfig(req, res, dashboardConfigPath) {
  if (!dashboardConfigPath) {
    if (existsSync(join(ROOT, "config.js"))) {
      writeStaticGuardResponse(res, 403);
    } else {
      writeMissingConfigScript(res);
    }
    return;
  }
  let data;
  try {
    data = await readFile(dashboardConfigPath);
  } catch {
    writeMissingConfigScript(res);
    return;
  }
  if (process.env.JOBBORED_DESKTOP === "1") {
    data = Buffer.concat([Buffer.from(data), Buffer.from(desktopRuntimeMarker(process.env))]);
  }
  sendStaticBody(req, res, MIME[".js"], data, dashboardConfigPath);
}

/**
 * Appended to the served desktop config.js (never written to the user's
 * file). Three jobs:
 *
 * GFX R13: the page can only learn it runs inside the desktop app from its
 * own config — when no server answers, there is no ping to ask. An explicit
 * user value is left alone. local-server.js reads it.
 *
 * W3 3.7 / safe default S-2: the app always shows the tabbed dossier. Its
 * API always mounts the workflow service (runtime-env) and the supervisor
 * refuses an API without it, so no config line may switch the page back to
 * the old dossier. An explicit false is overridden, with one console line.
 *
 * W3 C3 / review F9: dossier traffic goes to the API this app started and
 * verified, never to a URL a config line names (that could be another copy
 * of JobBored on another loopback port). On a non-default API port (smoke
 * and check runs) the other three API keys follow too, when they are empty
 * or point at some other loopback port; a non-loopback (hosted) URL is the
 * owner's and is kept. On the default port those three are left exactly as
 * written. The discovery worker's URL is NOT moved here: page scripts the
 * app does not own hard-code 8644 (see the W3-S1 hand-off).
 * @param {Record<string, string | undefined>} [env]
 */
export function desktopRuntimeMarker(env = process.env) {
  const apiPort = resolveApiPortFrom(env);
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const follow = apiPort !== DEFAULT_PROFILE_API_PORT;
  return (
    "\n;(function () { var c = window.COMMAND_CENTER_CONFIG; if (!c) return;" +
    ' if (!c.jobBoredRuntime) c.jobBoredRuntime = "desktop";' +
    " if (c.roleWorkflowEnabled === false && typeof console !== \"undefined\")" +
    ' console.info("JobBored app: the tabbed dossier is always on here; roleWorkflowEnabled: false in config.js is ignored.");' +
    " c.roleWorkflowEnabled = true;" +
    ` var api = ${JSON.stringify(apiOrigin)};` +
    " c.roleWorkflowApiBaseUrl = api;" +
    (follow
      ? " function elsewhere(u) { if (!u) return true; try { var x = new URL(String(u));" +
        ' return /^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(x.hostname) && x.origin !== api; } catch (e) { return false; } }' +
        ' if (elsewhere(c.jobBoredApiUrl)) c.jobBoredApiUrl = api;' +
        ' if (elsewhere(c.jobPostingScrapeUrl)) c.jobPostingScrapeUrl = api;' +
        ' if (elsewhere(c.atsScoringServerUrl)) c.atsScoringServerUrl = api;'
      : "") +
    " })();\n"
  );
}

/** JOBBORED_API_PORT from an env object, as resolveProfileApiPort reads it. @param {Record<string, string | undefined>} env */
function resolveApiPortFrom(env) {
  const port = Number.parseInt(String((env && env.JOBBORED_API_PORT) || "").trim(), 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PROFILE_API_PORT;
}

async function serveStatic(urlPath, res, { req, dashboardConfigPath } = {}) {
  if (urlPath === "/config.js") {
    await serveDashboardConfig(req, res, dashboardConfigPath);
    return;
  }
  const resolved = await resolvePublicFile(urlPath, { root: ROOT });
  if (!resolved.ok) {
    writeStaticGuardResponse(res, resolved.status || 404);
    return;
  }
  const filePath = resolved.filePath;
  try {
    const ext = extname(filePath).toLowerCase();
    const ct = MIME[ext] || "application/octet-stream";
    // Only HTML needs string processing (for <!-- @include --> directives).
    // Everything else — including binary assets like images and fonts — must
    // be served as raw bytes. Reading binary files with "utf8" replaces every
    // non-UTF-8 byte with U+FFFD and corrupts the payload on re-encode, which
    // breaks .webp/.png/.ico/.woff* assets even though they exist on disk.
    // Expand includes only AFTER realpath/deny (F4-D owns expander semantics).
    if (ext === ".html") {
      // BEAUDIT G19: assembled HTML is cached by mtime (index + partials).
      const data = await loadStaticHtml(filePath);
      sendStaticBody(req, res, ct, data, dashboardConfigPath);
      return;
    }
    const data = await readFile(filePath);
    sendStaticBody(req, res, ct, data, dashboardConfigPath);
  } catch {
    writeStaticGuardResponse(res, 404);
  }
}

function isLocalOrigin(req) {
  return authorizeLocalControlRequest(req).ok;
}

function denyNonLocalControl(res, reason = "forbidden") {
  res.writeHead(403, {
    "content-type": "application/json",
    "cache-control": "no-store",
    vary: "Origin",
  });
  res.end(JSON.stringify({ ok: false, reason }));
}

function resolveDashboardOrigin(req, currentPort) {
  const headerOrigin = String((req.headers && req.headers.origin) || "").trim();
  if (headerOrigin) {
    try {
      const parsed = new URL(headerOrigin);
      const host = String(parsed.hostname || "")
        .replace(/^\[|\]$/g, "")
        .toLowerCase();
      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "::1"
      ) {
        return parsed.origin;
      }
    } catch (_) {
      // Fall through to Host-derived origin.
    }
  }
  const hostHeader = String((req.headers && req.headers.host) || "").trim();
  if (hostHeader) {
    const scheme = req.socket && req.socket.encrypted ? "https" : "http";
    return `${scheme}://${hostHeader}`;
  }
  return `http://127.0.0.1:${normalizePort(currentPort)}`;
}

/**
 * GET /discovery-local-bootstrap.json from wherever the state lives
 * (~/.jobbored in the desktop app, GFX F3), so the dashboard's same-origin
 * fetch (settings-profile-tab.js) needs no change. It carries the webhook
 * secret, so only the dashboard's own loopback origin gets it; the static
 * guard still refuses the repo-root file.
 */
async function handleBootstrapStateFile(req, res) {
  if (!isLocalOrigin(req)) {
    denyNonLocalControl(res);
    return;
  }
  let data;
  try {
    data = await readFile(bootstrapStatePath({ repoRoot: ROOT }));
  } catch {
    res.writeHead(404, { ...jsonCorsHeaders(req), "cache-control": "no-store" });
    // The runtime hints let the wizard print a complete Terminal command
    // (cd into the right folder, write where this server reads) exactly when
    // the state file is missing and the user needs that command.
    res.end(JSON.stringify({ ok: false, reason: "not_found", ...localRuntimeInfoFor(req) }));
    return;
  }
  res.writeHead(200, { ...jsonCorsHeaders(req), "cache-control": "no-store" });
  res.end(data);
}

/** Is an executable named `name` on this PATH? (POSIX search; no spawn.) */
export function commandOnPath(name, env = process.env, { exists = existsSync } = {}) {
  const dirs = String((env && env.PATH) || "").split(":").filter(Boolean);
  return dirs.some((dir) => {
    try {
      return exists(join(dir, name));
    } catch {
      return false;
    }
  });
}

/**
 * How a Terminal command on this computer can run the bundled scripts.
 * Desktop: the app's own binary as Node (ELECTRON_RUN_AS_NODE), which is
 * always there, even on a machine without Node.js. Source: `node` from PATH,
 * or "missing" so the wizard can say "needs Node.js" plainly.
 */
export function resolveNodeRuntime(env = process.env, execPath = process.execPath) {
  if (isDesktopRuntime(env) && String(env.ELECTRON_RUN_AS_NODE || "") === "1" && execPath) {
    return { kind: "electron", execPath };
  }
  return commandOnPath("node", env) ? { kind: "node", execPath: "" } : { kind: "missing", execPath: "" };
}

/**
 * Where this dev server runs from and where it reads the bootstrap state.
 * Direct-loopback callers (GET /__proxy/local-runtime, the 404 body of GET
 * /discovery-local-bootstrap.json) use it to build a Terminal command that
 * works from any folder and lands its state where the dashboard looks.
 */
export function buildLocalRuntimeInfo(env = process.env, root = ROOT, execPath = process.execPath) {
  const repoRoot = String(root || "").replace(/[\\/]+$/, "") || String(root || "");
  return {
    repoRoot,
    desktopRuntime: isDesktopRuntime(env),
    bootstrapStatePath: bootstrapStatePath({ env, repoRoot }),
    nodeRuntime: resolveNodeRuntime(env, execPath),
    // The relay deploy runs Cloudflare's wrangler through npx (Node.js).
    wranglerAvailable: commandOnPath("npx", env),
    // A desktop app launched with a custom JOBBORED_HOME keeps its worker env,
    // state and relay credential there; Terminal commands must use it too.
    jobboredHome: desktopJobBoredHome(env),
  };
}

function desktopJobBoredHome(env) {
  if (!isDesktopRuntime(env)) return "";
  const home = String((env && env.JOBBORED_HOME) || "").trim();
  return home.startsWith("/") ? home.replace(/\/+$/, "") || home : "";
}

/**
 * Only a direct loopback request (loopback socket, loopback dashboard Origin,
 * not a Tailscale Serve hop) may learn local filesystem paths.
 */
export function isDirectLoopbackControl(req) {
  const auth = authorizeLocalControlRequest(req);
  return auth.ok === true && !auth.tailnetOwner;
}

/** Runtime info for this request: tailnet callers get it without paths. */
export function localRuntimeInfoFor(req, info = buildLocalRuntimeInfo()) {
  if (isDirectLoopbackControl(req)) return info;
  const {
    repoRoot: _root,
    bootstrapStatePath: _state,
    jobboredHome: _home,
    nodeRuntime,
    ...rest
  } = info;
  return { ...rest, nodeRuntime: { kind: nodeRuntime ? nodeRuntime.kind : "missing", execPath: "" } };
}

/**
 * Stable codes for why a bootstrap run failed, each with a fixed plain
 * message. Subprocess text is only matched here, never forwarded: listener
 * command lines, tunnel URLs and tokens stay on this computer.
 */
const BOOTSTRAP_FAILURES = [
  {
    code: "desktop_worker_auth",
    pattern: /discovery worker is running but does not accept/i,
    message:
      "The JobBored app's discovery worker did not accept the new settings. Quit and reopen JobBored, then click Fix setup again.",
  },
  {
    code: "desktop_worker_down",
    pattern: /JobBored app's discovery worker is not answering/i,
    message:
      "The JobBored app's discovery worker is not answering. Quit and reopen JobBored, then click Fix setup again.",
  },
  {
    code: "quick_tunnel_429",
    pattern: /status 429|429 Too Many Requests/i,
    message:
      "Cloudflare is limiting new quick tunnels right now (status 429). Set up ngrok, or wait a few minutes and click Fix setup again.",
  },
  {
    code: "quick_tunnel_unreachable",
    pattern: /Cloudflare quick tunnel \S+ did not expose the expected/i,
    message:
      "The Cloudflare quick tunnel started but never reached your discovery worker. Click Fix setup again, or set up ngrok.",
  },
  {
    code: "quick_tunnel_unavailable",
    pattern: /did not expose a quick tunnel|requires the `cloudflared` binary/i,
    message:
      "A Cloudflare quick tunnel could not start. Click Fix setup again, or set up ngrok.",
  },
  {
    code: "ngrok_not_authed",
    pattern: /ngrok is installed but not authenticated|could not save the ngrok authtoken/i,
    message:
      "ngrok needs your authtoken once. Copy it from dashboard.ngrok.com, run the Terminal command below with --ngrok-authtoken, then click Fix setup again.",
  },
  {
    code: "ngrok_missing",
    pattern: /ngrok is not installed or not on PATH/i,
    message:
      "ngrok is not installed. Install it from ngrok.com (or install cloudflared), then click Fix setup again.",
  },
  {
    code: "ngrok_tunnel_unreachable",
    pattern: /The ngrok tunnel \S+ did not expose the expected/i,
    message:
      "The ngrok tunnel does not reach your discovery worker. Stop other ngrok tunnels for this port, then click Fix setup again.",
  },
  {
    code: "ngrok_tunnel_unavailable",
    pattern: /ngrok did not expose|no https:\/\/ tunnel targets port|No ngrok tunnel found/i,
    message:
      "ngrok did not open a tunnel for the discovery worker. Stop other ngrok sessions, then click Fix setup again.",
  },
  {
    code: "port_in_use",
    pattern: /already in use by a non-JobBored process|is not the JobBored browser-use discovery worker|occupied by a process that is not/i,
    message:
      "Another program is using the discovery worker's port. Quit that program, then click Fix setup again.",
  },
  {
    code: "worker_unhealthy",
    pattern: /Local discovery health|different webhook secret|is running but does not allow/i,
    message:
      "The local discovery worker is not healthy. Start it from the Server step, then click Fix setup again.",
  },
  {
    code: "node_version",
    pattern: /Node 24 required/i,
    message: "Setup needs Node.js 24 or newer. Update Node.js, then click Fix setup again.",
  },
];

const BOOTSTRAP_FAILURE_UNKNOWN = {
  code: "unknown",
  message:
    "Setup could not finish. Run the Terminal command below to see the full details.",
};

/** { code, message } for a failed bootstrap run; never echoes its output. */
export function classifyBootstrapFailure({ stdout = "", stderr = "" } = {}) {
  const text = `${String(stderr || "")}\n${String(stdout || "")}`;
  const match = BOOTSTRAP_FAILURES.find((entry) => entry.pattern.test(text));
  return match ? { code: match.code, message: match.message } : { ...BOOTSTRAP_FAILURE_UNKNOWN };
}

const RELAY_FAILURES = [
  {
    code: "relay_account_selection",
    pattern: /multiple Cloudflare accounts detected/i,
    message:
      "Your Cloudflare login can see more than one account, so the relay was not updated. Open the Relay step and run the deploy command in Terminal to pick the account.",
  },
  {
    code: "relay_credential_unwritable",
    pattern: /could not save the relay token/i,
    message:
      "The relay token could not be saved on this computer, so the relay was not updated. Check the JobBored folder permissions, then click Fix setup again.",
  },
  {
    code: "relay_wrangler_missing",
    pattern: /could not run npx|npx.*(ENOENT|not found)|spawn npx/i,
    message:
      "Updating the relay needs Cloudflare's wrangler tool, which needs Node.js. Install Node.js from nodejs.org, then click Fix setup again.",
  },
];

/** { code, message } for a failed relay deploy; never echoes its output. */
export function classifyRelayDeployFailure({ stdout = "", stderr = "" } = {}) {
  const text = `${String(stderr || "")}\n${String(stdout || "")}`;
  const match = RELAY_FAILURES.find((entry) => entry.pattern.test(text));
  return match
    ? { code: match.code, message: match.message }
    : {
        code: "relay_deploy_failed",
        message:
          "The relay could not be updated. Open the Relay step and run the deploy command in Terminal to see why.",
      };
}

// Bootstrap fields a non-loopback (tailnet) caller may see: URLs and status,
// never filesystem paths, secrets or commands.
const REMOTE_BOOTSTRAP_FIELDS = [
  "schemaVersion",
  "bootstrapVersion",
  "generatedAt",
  "routeName",
  "localWebhookUrl",
  "localHealthUrl",
  "localPort",
  "tunnelPublicUrl",
  "ngrokPublicUrl",
  "publicTargetUrl",
  "transport",
  "corsOrigin",
  "workerName",
  "status",
];

function looksLikeLocalPath(value) {
  const text = String(value || "");
  return /^(\/|~\/|[A-Za-z]:[\\/])/.test(text) || (!!ROOT && text.includes(String(ROOT).replace(/[\\/]+$/, "")));
}

/** Recursively drop path-named keys and path-looking string values. */
function scrubLocalPaths(value) {
  if (Array.isArray(value)) {
    return value.map(scrubLocalPaths).filter((item) => item !== undefined);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (/(path|logfile|logdir)$|^repoRoot$|^execPath$/i.test(key)) continue;
      const cleaned = scrubLocalPaths(item);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }
  if (typeof value === "string" && looksLikeLocalPath(value)) return undefined;
  return value;
}

/**
 * Every Fix setup response goes through here. A direct loopback caller gets
 * it as is; anyone else (a Tailscale Serve owner) gets an allowlisted
 * bootstrap and no filesystem paths anywhere in the body.
 */
export function shapeFixSetupResponse(req, payload) {
  if (isDirectLoopbackControl(req)) return payload;
  const body = { ...(payload || {}) };
  if (body.bootstrap && typeof body.bootstrap === "object") {
    const picked = {};
    for (const key of REMOTE_BOOTSTRAP_FIELDS) {
      if (key in body.bootstrap) picked[key] = body.bootstrap[key];
    }
    body.bootstrap = picked;
  }
  return scrubLocalPaths(body);
}

/**
 * The relay target Cloudflare last CONFIRMED: the credential file is written
 * only by a deploy that went live. Fix setup compares the current tunnel's
 * target against it, so a failed redeploy is retried next time instead of
 * being forgotten once the bootstrap state already holds the new URL.
 */
export function confirmedRelayTarget(credential, previousBootstrap) {
  const fromCredential =
    credential && typeof credential.targetUrl === "string" ? credential.targetUrl.trim() : "";
  if (fromCredential) return fromCredential;
  const relay = previousBootstrap && previousBootstrap.relay;
  return relay && typeof relay.targetUrl === "string" ? relay.targetUrl.trim() : "";
}

function readBootstrapJson() {
  const filePath = bootstrapStatePath({ repoRoot: ROOT });
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function runScript(scriptPath, args) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => {
      resolve({ ok: false, code: 1, stdout, stderr: stderr || err.message });
    });
    child.on("close", (code) => {
      resolve({ ok: code === 0, code: code ?? 1, stdout, stderr });
    });
  });
}

function parseJsonObjectFromScriptOutput(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    // Some helpers print progress before their --json payload. Keep the
    // helper output human-friendly while letting the dev server consume the
    // final JSON object deterministically.
  }
  const likelyStarts = [];
  const schemaStart = text.indexOf('{\n  "schemaVersion"');
  if (schemaStart >= 0) likelyStarts.push(schemaStart);
  const okStart = text.indexOf('{\n  "ok"');
  if (okStart >= 0) likelyStarts.push(okStart);
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "{") likelyStarts.push(i);
  }
  for (const start of [...new Set(likelyStarts)]) {
    try {
      return JSON.parse(text.slice(start));
    } catch (_) {
      // Try the next object-looking boundary.
    }
  }
  return null;
}

/** True only for a JSON body of exactly {"allowRelayDeploy": true}-style opt-in. */
async function readFixSetupOptIn(req) {
  try {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) return false;
    }
    const parsed = raw ? JSON.parse(raw) : {};
    return !!(parsed && typeof parsed === "object" && parsed.allowRelayDeploy === true);
  } catch (_) {
    return false;
  }
}

async function handleFixSetup(req, res, options = {}) {
  if (!isLocalOrigin(req)) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, phase: "auth_check", message: "Localhost only." }));
    return;
  }

  const corsHeaders = jsonCorsHeaders(req);
  const reply = (status, payload) => {
    res.writeHead(status, corsHeaders);
    res.end(JSON.stringify(shapeFixSetupResponse(req, payload)));
  };
  // The desktop app supervises only the worker process; nothing else there
  // creates the tunnel or writes the bootstrap state, so Fix setup runs in
  // desktop mode too. JOBBORED_DESKTOP=1 flows to the child through
  // process.env: the state lands in ~/.jobbored and the script attaches to
  // the app's worker instead of starting a second one. The only refusal left
  // is a build that does not ship the bootstrap script.
  const bootstrapScript = join(ROOT, "scripts", "bootstrap-local-discovery.mjs");
  const deps = options.deps && typeof options.deps === "object" ? options.deps : {};
  const bootstrapRunner =
    typeof deps.bootstrapRunner === "function" ? deps.bootstrapRunner : runScript;
  const relayDeployRunner =
    typeof deps.relayDeployRunner === "function" ? deps.relayDeployRunner : runScript;
  const readCredential =
    typeof deps.readRelayCredential === "function"
      ? deps.readRelayCredential
      : () => readRelayCredential(ROOT);
  const readPrevious =
    typeof deps.readPreviousBootstrap === "function" ? deps.readPreviousBootstrap : readBootstrapJson;
  if (!deps.bootstrapRunner && !existsSync(bootstrapScript)) {
    reply(409, {
      ok: false,
      reason: "bootstrap_unavailable",
      errorCode: "bootstrap_missing",
      message:
        "This JobBored build cannot set up the tunnel by itself. Run the setup command from a JobBored source folder instead.",
      ...localRuntimeInfoFor(req),
    });
    return;
  }

  // Allow callers (e.g. handleFullBoot) to inject earlier phases so the
  // dashboard sees one continuous timeline.
  const phases = Array.isArray(options.extraPhases) ? [...options.extraPhases] : [];
  const emit = (phase, detail) => phases.push({ phase, ...detail });

  const previousBootstrap = readPrevious();
  const workerPort = resolveDiscoveryWorkerPort(options.workerPort);
  const dashboardOrigin = String(options.dashboardOrigin || "").trim();

  emit("starting_worker", { message: "Running bootstrap to start worker and tunnel..." });
  const bootstrapArgs = ["--json", "--port", String(workerPort)];
  if (dashboardOrigin) {
    bootstrapArgs.push("--cors-origin", dashboardOrigin);
  }
  const bootstrapResult = await bootstrapRunner(bootstrapScript, bootstrapArgs);

  if (!bootstrapResult.ok) {
    const failure = classifyBootstrapFailure(bootstrapResult);
    emit("bootstrap_failed", { message: failure.message, errorCode: failure.code });
    reply(500, {
      ok: false,
      phase: "bootstrap_failed",
      errorCode: failure.code,
      message: failure.message,
      failureReason: failure.message,
      phases,
      ...localRuntimeInfoFor(req),
    });
    return;
  }

  const bootstrapData = parseJsonObjectFromScriptOutput(bootstrapResult.stdout);
  if (!bootstrapData) {
    emit("bootstrap_failed", { message: "Bootstrap output was not valid JSON." });
    reply(500, { ok: false, phases });
    return;
  }

  emit("starting_ngrok", {
    message: "Worker and tunnel are up.",
    tunnelPublicUrl: bootstrapData.tunnelPublicUrl || bootstrapData.ngrokPublicUrl || "",
    localWebhookUrl: bootstrapData.localWebhookUrl || "",
  });

  const oldTunnel = previousBootstrap && previousBootstrap.tunnelPublicUrl
    ? previousBootstrap.tunnelPublicUrl
    : "";
  const newTunnel = bootstrapData.tunnelPublicUrl || bootstrapData.ngrokPublicUrl || "";
  const tunnelChanged = !!oldTunnel && !!newTunnel && oldTunnel !== newTunnel;
  // Compare against the target Cloudflare last confirmed, not the previous
  // bootstrap file: that file already holds the new URL after a failed
  // redeploy, which used to turn the retry into a false "no update needed".
  const confirmedTarget = confirmedRelayTarget(readCredential(), previousBootstrap);
  const newTarget = String(bootstrapData.publicTargetUrl || "").trim();
  const relayStale = confirmedTarget
    ? !!newTarget && confirmedTarget !== newTarget
    : tunnelChanged;

  if (tunnelChanged) {
    emit("tunnel_rotated", {
      message:
        "ngrok gave your local setup a new public URL. The relay now needs to be updated.",
      oldTunnel,
      newTunnel,
    });
  }

  const needsRelayRedeploy = relayStale;

  if (!needsRelayRedeploy) {
    emit("verified", { message: "Setup restored. No relay update needed." });
    reply(200, { ok: true, phases, bootstrap: bootstrapData });
    return;
  }

  // Updating the Cloudflare relay is a remote write: it happens only when the
  // caller explicitly opted in after asking the person. Otherwise report it.
  if (options.allowRelayDeploy !== true) {
    const message =
      "Your local setup is restored, but your Cloudflare relay still points at the old address. Confirm the Cloudflare relay update to fix it.";
    emit("relay_update_needed", { message, errorCode: "relay_update_needs_confirmation" });
    reply(200, {
      ok: true,
      relayRedeployed: false,
      relayUpdateNeeded: true,
      errorCode: "relay_update_needs_confirmation",
      message,
      phases,
      bootstrap: bootstrapData,
    });
    return;
  }

  emit("relay_redeploy_needed", {
    message:
      "Redeploying the relay so it points at the new ngrok URL. Your saved Worker URL will stay the same.",
  });

  const targetUrl = bootstrapData.publicTargetUrl || "";
  const workerName = bootstrapData.workerName || "";
  const corsOrigin = bootstrapData.corsOrigin || "http://localhost:8080";
  const sheetId = bootstrapData.sheetId || "";

  if (!targetUrl) {
    emit("needs_manual_redeploy", {
      message: "Cannot determine the relay target URL. Redeploy manually.",
    });
    reply(200, {
      ok: true,
      relayRedeployed: false,
      phases,
      bootstrap: bootstrapData,
    });
    return;
  }

  emit("redeploying_relay", { message: "Redeploying Cloudflare relay..." });

  const deployArgs = [
    "--json",
    "--target-url", targetUrl,
    "--no-verify",
  ];
  if (corsOrigin) { deployArgs.push("--cors-origin", corsOrigin); }
  if (workerName) { deployArgs.push("--worker-name", workerName); }
  if (sheetId) { deployArgs.push("--sheet-id", sheetId); }

  const deployResult = await relayDeployRunner(
    join(ROOT, "scripts", "deploy-cloudflare-relay.mjs"),
    deployArgs,
  );

  if (!deployResult.ok) {
    const stderrLower = (deployResult.stderr || "").toLowerCase();
    // A missing npx/wrangler is not a sign-in problem: classify it first.
    const wranglerMissing =
      classifyRelayDeployFailure(deployResult).code === "relay_wrangler_missing";
    if (
      !wranglerMissing &&
      (stderrLower.includes("not authenticated") ||
      stderrLower.includes("wrangler login") ||
      stderrLower.includes("cloudflare_api_token"))
    ) {
      emit("needs_cloudflare_auth", {
        message:
          "Cloudflare auth is needed to update the relay behind your saved Worker URL. Run `npx wrangler login` in a terminal, then click Fix setup again.",
      });
      reply(200, {
        ok: true,
        relayRedeployed: false,
        needsAuth: true,
        relayUpdateNeeded: true,
        errorCode: "relay_auth_needed",
        phases,
        bootstrap: bootstrapData,
      });
      return;
    }

    const relayFailure = classifyRelayDeployFailure(deployResult);
    emit("relay_deploy_failed", { message: relayFailure.message, errorCode: relayFailure.code });
    reply(500, {
      ok: false,
      relayRedeployed: false,
      relayUpdateNeeded: true,
      errorCode: relayFailure.code,
      message: relayFailure.message,
      phases,
      bootstrap: bootstrapData,
    });
    return;
  }

  let deployData;
  try {
    deployData = JSON.parse(deployResult.stdout);
  } catch {
    deployData = null;
  }

  emit("verified", {
    message: "Setup fully restored — worker, tunnel, and relay are all up.",
    workerUrl: deployData && deployData.workerUrl ? deployData.workerUrl : "",
  });

  reply(200, {
    ok: true,
    relayRedeployed: true,
    phases,
    bootstrap: bootstrapData,
    deploy: deployData,
  });
}

/**
 * Kill any stale processes squatting on the ports we need (worker 8644, ngrok
 * 4040). Idempotent: if nothing is squatting, returns ok with empty list.
 *
 * Why this exists: greenfield users frequently have a previous Hermes/python
 * gateway, a stranded ngrok, or a half-dead discovery worker from a prior
 * crash holding 8644. Without this they get cryptic "EADDRINUSE" errors.
 */
async function handleKillStale(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, message: "Localhost only." }));
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  const workerPort = resolveDiscoveryWorkerPort(url.searchParams.get("port"));
  const result = await terminateKnownStaleListeners({
    ports: [workerPort, 4040],
    workerPort,
  });

  res.writeHead(200, corsHeaders);
  res.end(JSON.stringify({ ok: result.blocked.length === 0, ...result }));
}

const PORT_INSPECTION_UNAVAILABLE_MESSAGE =
  "port inspection unavailable (lsof not found on this system)";

function listListeningPids(port) {
  const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf8",
  });
  // Windows and minimal Linux images ship without lsof. Pretending "no
  // listeners" here makes the kill-stale recovery button silently do nothing
  // and the user still hits EADDRINUSE — fail loudly instead.
  if (lsof.error && lsof.error.code === "ENOENT") {
    const error = new Error(PORT_INSPECTION_UNAVAILABLE_MESSAGE);
    error.code = "PORT_INSPECTION_UNAVAILABLE";
    throw error;
  }
  return String(lsof.stdout || "")
    .split(/\s+/)
    .filter((s) => /^\d+$/.test(s))
    .map(Number);
}

function getProcessCommand(pid) {
  const ps = spawnSync("ps", ["-p", String(pid), "-o", "command="], {
    encoding: "utf8",
  });
  return String(ps.stdout || "").trim();
}

function listListeningProcesses(port) {
  return listListeningPids(port).map((pid) => ({
    pid,
    command: getProcessCommand(pid),
  }));
}

function isKnownJobBoredWorkerCommand(command) {
  const text = String(command || "").toLowerCase();
  return (
    text.includes("browser-use-discovery") ||
    text.includes("start:discovery-worker")
  );
}

// BEAUDIT G7: ROOT carries a trailing slash (it is a dir URL); the worker's
// repoRoot does not. Compare normalized so our own worker is never foreign.
function normalizeCheckoutRoot(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

/**
 * BEAUDIT G7: which checkout does this process command belong to? Compares
 * the absolute <checkout>/integrations/browser-use-discovery/ path named in
 * the command against this ROOT. Null means "unknown" (no path, or a
 * relative one the starter legitimately spawns) — then the /health repoRoot
 * decides, and legacy workers without one keep the old behavior.
 */
export function commandBelongsToForeignCheckout(command, root = ROOT) {
  const text = String(command || "");
  const marker = "integrations/browser-use-discovery/";
  const at = text.indexOf(marker);
  if (at < 0) return null;
  const token = text
    .slice(0, at)
    .split(/\s+/)
    .filter(Boolean)
    .pop();
  if (!token) return null;
  // A relative token ("integrations/...") is what our own starter spawns —
  // it proves nothing either way.
  if (!token.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(token)) return null;
  const checkout = normalizeCheckoutRoot(token);
  if (!checkout) return null;
  return checkout !== normalizeCheckoutRoot(root);
}

function isKnownNgrokCommandForPort(command, workerPort) {
  const text = String(command || "").toLowerCase();
  if (!text.includes("ngrok")) return false;
  const port = String(normalizeDiscoveryWorkerPort(workerPort));
  return (
    new RegExp(`\\b${port}\\b`).test(text) ||
    text.includes(`localhost:${port}`) ||
    text.includes(`127.0.0.1:${port}`)
  );
}

function isKnownManagedListener(processInfo, port, workerPort) {
  const command = processInfo && processInfo.command ? processInfo.command : "";
  if (port === workerPort) return isKnownJobBoredWorkerCommand(command);
  if (port === 4040) return isKnownNgrokCommandForPort(command, workerPort);
  return false;
}

/**
 * BEAUDIT G7: who owns the worker on this port — us or another checkout?
 * Probes /health once and compares its repoRoot to this ROOT. { foreign,
 * repoRoot }; repoRoot "" means unknown (nothing answering, or a legacy
 * worker without identity), and unknown keeps the legacy kill behavior.
 */
async function defaultWorkerPortOwnership(port) {
  try {
    const health = await probeDiscoveryWorkerHealth(port);
    const payload = health && health.payload ? health.payload : null;
    const repoRoot =
      payload && typeof payload.repoRoot === "string" ? payload.repoRoot.trim() : "";
    if (repoRoot) {
      return {
        foreign: normalizeCheckoutRoot(repoRoot) !== normalizeCheckoutRoot(ROOT),
        repoRoot,
      };
    }
  } catch {
    // fall through to unknown
  }
  return { foreign: false, repoRoot: "" };
}

async function terminateKnownStaleListeners({
  ports = [DEFAULT_DISCOVERY_WORKER_PORT, 4040],
  workerPort = DEFAULT_DISCOVERY_WORKER_PORT,
  healthyDiscoveryWorkerPort = null,
  currentPid = process.pid,
  findProcesses = listListeningProcesses,
  killPid = (pid) => process.kill(pid, "SIGTERM"),
  waitAfterKillMs = 600,
  resolveWorkerOwnership = defaultWorkerPortOwnership,
} = {}) {
  const killedProcesses = [];
  const blocked = [];
  const warnings = [];
  let skippedHealthyWorker = false;
  const ownershipByPort = new Map();
  const ownershipFor = async (port) => {
    if (!ownershipByPort.has(port)) {
      ownershipByPort.set(port, await resolveWorkerOwnership(port));
    }
    return ownershipByPort.get(port);
  };

  for (const port of ports) {
    if (port === healthyDiscoveryWorkerPort) {
      skippedHealthyWorker = true;
      continue;
    }
    let processes = [];
    try {
      processes = findProcesses(port) || [];
    } catch (error) {
      if (
        error &&
        error.code === "PORT_INSPECTION_UNAVAILABLE" &&
        !warnings.includes(error.message)
      ) {
        warnings.push(error.message);
      }
      processes = [];
    }
    for (const processInfo of processes) {
      const pid = Number(processInfo && processInfo.pid);
      if (!Number.isInteger(pid) || pid <= 0 || pid === currentPid) continue;
      const command = String(processInfo.command || "");
      if (!isKnownManagedListener({ pid, command }, port, workerPort)) {
        blocked.push({
          port,
          pid,
          command,
          action:
            port === workerPort
              ? `Stop the foreign listener on port ${workerPort}, or rerun with --port to use another worker port.`
              : "Stop the foreign ngrok/listener on port 4040 before automatic recovery can continue.",
        });
        continue;
      }
      if (port === workerPort) {
        // BEAUDIT G7: a worker-command match is not enough — verify the
        // listener belongs to THIS checkout before killing. /health repoRoot
        // decides; when it is unknown (legacy worker), a checkout path in
        // the command is the fallback signal.
        const ownership = await ownershipFor(port);
        const foreignByIdentity = !!(ownership && ownership.foreign);
        const foreignByCommand =
          !(ownership && ownership.repoRoot) &&
          commandBelongsToForeignCheckout(command) === true;
        if (foreignByIdentity || foreignByCommand) {
          const where =
            ownership && ownership.repoRoot ? ` (${ownership.repoRoot})` : "";
          blocked.push({
            port,
            pid,
            command,
            action: `Worker belongs to another checkout${where}; stop it there instead of killing it from here.`,
          });
          continue;
        }
      }
      try {
        killPid(pid);
        killedProcesses.push({ port, pid, command });
      } catch {
        /* ignore */
      }
    }
  }

  if (killedProcesses.length && waitAfterKillMs > 0) {
    await new Promise((r) => setTimeout(r, waitAfterKillMs));
  }
  return {
    killed: killedProcesses.length,
    killedProcesses,
    blocked,
    warnings,
    skippedHealthyWorker,
  };
}

export async function killFullBootStalePorts({
  ports = [DEFAULT_DISCOVERY_WORKER_PORT, 4040],
  workerPort = DEFAULT_DISCOVERY_WORKER_PORT,
  healthyDiscoveryWorkerPort = null,
  currentPid = process.pid,
  findProcesses = listListeningProcesses,
  killPid = (pid) => process.kill(pid, "SIGTERM"),
  waitAfterKillMs = 600,
  resolveWorkerOwnership,
} = {}) {
  return terminateKnownStaleListeners({
    ports,
    workerPort,
    healthyDiscoveryWorkerPort,
    currentPid,
    findProcesses,
    killPid,
    waitAfterKillMs,
    ...(resolveWorkerOwnership ? { resolveWorkerOwnership } : {}),
  });
}

/**
 * One-call greenfield boot: kill stale → start discovery worker → run
 * fix-setup (which bootstraps ngrok + deploys/refreshes the relay). Returns
 * a single summary so the dashboard can show "Discovery is ready" instead of
 * walking the user through 8 wizard steps.
 */
async function handleFullBoot(req, res, discoveryWorkerStarter, options = {}) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, message: "Localhost only." }));
    return;
  }
  if (isDesktopRuntime()) {
    res.writeHead(409, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "desktop_managed", message: "Discovery is managed by the JobBored app." }));
    return;
  }

  const phases = [];
  const emit = (phase, detail) => phases.push({ phase, ...detail });
  const url = new URL(req.url || "/", "http://localhost");
  const workerPort = resolveDiscoveryWorkerPort(url.searchParams.get("port"));
  // force_restart=1: do NOT spare a healthy worker. Env changes (a freshly
  // saved API key / generated secret) only take effect on a real reboot —
  // the sparing logic made "Save key" write the env and then leave the old
  // worker running, so the status badge never flipped.
  const forceWorkerRestart = url.searchParams.get("force_restart") === "1";
  const skipTunnel = url.searchParams.get("skip_tunnel") === "1";

  // 1. Kill any stale process holding the worker port (and ngrok's 4040 —
  //    but only when this boot owns the tunnel; the Tailscale path must not
  //    take down a running ngrok as collateral).
  try {
    let healthyDiscoveryWorkerPort = null;
    try {
      const health = await probeDiscoveryWorkerHealth(workerPort);
      if (health && health.ok && !forceWorkerRestart) {
        healthyDiscoveryWorkerPort = workerPort;
      }
    } catch {
      healthyDiscoveryWorkerPort = null;
    }
    const cleanup = await killFullBootStalePorts({
      ports: skipTunnel ? [workerPort] : [workerPort, 4040],
      workerPort,
      healthyDiscoveryWorkerPort,
    });
    emit("kill_stale", cleanup);
    if (cleanup.blocked && cleanup.blocked.length) {
      res.writeHead(409, corsHeaders);
      res.end(
        JSON.stringify({
          ok: false,
          phase: "kill_stale",
          reason: "foreign_listener",
          message:
            "A foreign process is using a required local port. Stop it manually or choose another discovery worker port.",
          phases,
        }),
      );
      return;
    }
  } catch (e) {
    emit("kill_stale", { killed: 0, warning: e && e.message });
  }

  // 2. Start the discovery worker if not already running.
  try {
    const starter =
      typeof discoveryWorkerStarter === "function"
        ? discoveryWorkerStarter
        : defaultDiscoveryWorkerStarter;
    const startResult = await starter({ port: workerPort });
    emit("start_worker", startResult || {});
    if (!startResult || !startResult.ok) {
      res.writeHead(502, corsHeaders);
      res.end(
        JSON.stringify({
          ok: false,
          phase: "start_worker",
          message:
            (startResult && startResult.message) ||
            "Discovery worker failed to start.",
          phases,
        }),
      );
      return;
    }
  } catch (e) {
    emit("start_worker", { ok: false, error: e && e.message });
    res.writeHead(500, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        phase: "start_worker",
        message: e && e.message ? e.message : String(e),
        phases,
      }),
    );
    return;
  }

  // Tailscale transport: a running worker is all that's needed — tailscale
  // serve proxies straight to the local worker port, so skip the ngrok
  // bootstrap + Cloudflare relay phases entirely.
  if (skipTunnel) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: true, phases }));
    return;
  }

  // 3. Hand off to the existing fix-setup flow which bootstraps ngrok and
  //    deploys/refreshes the Cloudflare relay.
  return handleFixSetup(req, res, {
    extraPhases: phases,
    workerPort,
    dashboardOrigin: options.dashboardOrigin,
  });
}

// ============================================================================
// Greenfield-automation endpoints
// ----------------------------------------------------------------------------
// Locked contracts (do not widen without orchestrator approval):
//
//   POST /__proxy/install-doctor
//     Body:    {}
//     Success: { ok:boolean,
//                tools:{
//                  gcloud:{ installed:boolean, loggedIn:boolean, version?:string },
//                  wrangler:{ installed:boolean, loggedIn:boolean, version?:string },
//                  ngrok:{ installed:boolean, hasAuthToken:boolean, version?:string },
//                  node:{ version:string, ok:boolean }
//                },
//                missing:string[] }
//
//   POST /__proxy/install-keep-alive
//     Body:    { schedule?:"macos_launchd"|"linux_systemd_user"|"auto" }
//     Success: { ok:true, installedAt:string, jobLabel:string, logPath:string }
//     Failure: { ok:false, reason:string }
//
//   DELETE /__proxy/install-keep-alive
//     Success: { ok:true, removed:boolean }
//
//   GET /__proxy/install-keep-alive/status
//     Success: { installed:boolean, lastRunAt?:string,
//                lastNgrokUrl?:string, jobLabel?:string }
// ============================================================================

// Owner: Backend Worker A
async function handleInstallDoctor(req, res) {
  if (!isLocalOrigin(req)) {
    res.writeHead(403, jsonCorsHeaders(req));
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  const corsHeaders = jsonCorsHeaders(req);
  try {
    const { runInstallDoctor } = await import("./scripts/install-doctor.mjs");
    const result = runInstallDoctor();
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify(result));
  } catch {
    res.writeHead(500, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        tools: {
          gcloud: { installed: false, loggedIn: false },
          wrangler: { installed: false, loggedIn: false },
          ngrok: { installed: false, hasAuthToken: false },
          tailscale: { installed: false },
          vercel: { installed: false },
          netlify: { installed: false },
          gh: { installed: false },
          node: { version: process.version, ok: true },
        },
        missing: ["Install doctor failed. Check the terminal and try again."],
      }),
    );
  }
}

function runTailscaleStatus(args) {
  try {
    return childProcess.spawnSync("tailscale", args, {
      encoding: "utf8",
      env: { ...process.env, FORCE_COLOR: "0" },
      windowsHide: true,
    });
  } catch (error) {
    return { status: 1, stdout: "", stderr: "", error };
  }
}

function parseJsonObject(raw) {
  try {
    const parsed = JSON.parse(String(raw || "").trim() || "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function valueMentionsTailscaleServePort(value, port) {
  if (typeof value === "number") return value === port;
  if (typeof value === "string") {
    const text = value.trim();
    return text === String(port) || text.includes(`:${port}`);
  }
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => valueMentionsTailscaleServePort(item, port));
  }
  return Object.entries(value).some(([key, child]) => {
    if (key === String(port) || key.includes(`:${port}`)) return true;
    return valueMentionsTailscaleServePort(child, port);
  });
}

function readTailscaleServeStatus(ports = [DEFAULT_PORT]) {
  const serving = {};
  for (const port of ports) {
    if (TAILSCALE_SERVE_PORTS.has(port)) serving[String(port)] = false;
  }

  const result = runTailscaleStatus(["serve", "status", "--json"]);
  if (result.error || result.status !== 0) return serving;

  const parsed = parseJsonObject(result.stdout);
  for (const key of Object.keys(serving)) {
    const port = Number.parseInt(key, 10);
    serving[key] = parsed
      ? valueMentionsTailscaleServePort(parsed, port)
      : valueMentionsTailscaleServePort(result.stdout, port);
  }
  return serving;
}

function tailscaleRecommendation(detection, serving) {
  if (!detection.installed) return "needs_install";
  if (!detection.loggedIn) return "needs_login";
  if (!serving["8080"]) return "needs_serve";
  return "ready";
}

/**
 * Localhost-only: resolve the discovery worker's shared webhook secret using
 * the SAME resolve-or-generate helper the local bootstrap uses (process env →
 * worker env file → generate + persist). Lets the wizard's one-click Tailscale
 * setup authenticate its verification without the user pasting anything. The
 * `wrote` flag tells callers a fresh secret was just generated — the worker
 * must (re)boot to load it.
 */
function handleDiscoveryWebhookSecret(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  try {
    const resolved = resolveWebhookSecret();
    res.writeHead(200, corsHeaders);
    res.end(
      JSON.stringify({
        ok: true,
        secret: resolved.secret,
        source: resolved.source,
        wrote: !!resolved.wrote,
      }),
    );
  } catch (e) {
    res.writeHead(500, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        message: e && e.message ? e.message : String(e),
      }),
    );
  }
}

/**
 * Localhost-only: hand the dashboard its Cloudflare relay bearer (G24). The
 * body carries only the relay's Worker URL, token and lock flag; the
 * bootstrap file itself stays denied by static-path-guard. The token comes
 * from the relay credential file first, because a bootstrap refresh rewrites
 * discovery-local-bootstrap.json without its relay block. Neither file is
 * read for a request that fails the local-origin check.
 */
export function handleDiscoveryRelayToken(
  req,
  res,
  {
    readBootstrap = readBootstrapJson,
    readCredential = () => readRelayCredential(ROOT),
  } = {},
) {
  const corsHeaders = jsonCorsHeaders(req, { "cache-control": "no-store" });
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  res.writeHead(200, corsHeaders);
  res.end(
    JSON.stringify(
      buildDashboardRelayTokenResponse(readBootstrap(), readCredential()),
    ),
  );
}

/**
 * Localhost-only: write ONE allowlisted key into the discovery worker's env
 * file (the wizard's in-place key entry — no terminal, no file editing).
 * Strictly a closed set: anything outside the allowlist is a 400. Callers
 * reboot the worker afterwards so it loads the new value.
 *
 * BROWSER_USE_DISCOVERY_ALLOWED_ORIGINS is the Tailscale auto-setup's CORS
 * self-heal (see runDiscoveryTailscaleAutoSetup in discovery-wizard-ui.js):
 * full-boot's skip_tunnel path never runs the bootstrap origins merge, so
 * without this key a healthy worker that rejects the dashboard's origin has
 * no writer to heal it. Origins writes also gain the hosted Pages origin
 * (./CNAME) via appendPagesOriginToAllowedOrigins, so one heal covers the
 * loopback dashboard and the public site together.
 */
const DISCOVERY_ALLOWED_ORIGINS_ENV_KEY =
  "BROWSER_USE_DISCOVERY_ALLOWED_ORIGINS";

const DISCOVERY_ENV_KEY_ALLOWLIST = new Set([
  "SERPAPI_API_KEY",
  "BROWSER_USE_DISCOVERY_GEMINI_API_KEY",
  DISCOVERY_ALLOWED_ORIGINS_ENV_KEY,
]);

/**
 * The hosted app's origin, derived from the repo's ./CNAME (GitHub Pages
 * custom domain). Pure text in, canonical https origin out, "" when the
 * file is missing, empty, or not a dotted https host — "no hosted app"
 * is an ordinary case (local-only installs), never an error.
 */
function pagesHostedOriginFromCnameText(raw) {
  const first = String(raw || "")
    .split("\n")[0]
    .trim();
  if (!first || /\s/.test(first)) return "";
  const candidate = /^https?:\/\//i.test(first)
    ? first
    : `https://${first}`;
  let url;
  try {
    url = new URL(candidate);
  } catch (_) {
    return "";
  }
  if (url.protocol !== "https:") return "";
  if (url.username || url.password) return "";
  const host = String(url.hostname || "").toLowerCase();
  if (
    !host ||
    !host.includes(".") ||
    /[\u0000-\u001F\u007F\u2028\u2029]/.test(host)
  ) {
    return "";
  }
  return `https://${host}${url.port ? `:${url.port}` : ""}`;
}

function readPagesCnameFile() {
  try {
    const { jobBoredRepo } = resolveJobBoredPaths({
      env: process.env,
      repoRoot: ROOT,
    });
    return readFileSync(join(jobBoredRepo, "CNAME"), "utf8");
  } catch (_) {
    return "";
  }
}

/**
 * Allowed-origins writes also carry the hosted Pages origin (when ./CNAME
 * resolves one), so "Set it up for me" heals localhost AND the public
 * site in one write — no hand-editing the worker .env. Idempotent, and a
 * no-op for non-origins callers (there are none — the handler gates on
 * the key). options.cnameText bypasses the disk read for tests.
 */
export function appendPagesOriginToAllowedOrigins(value, options = {}) {
  const text =
    options && typeof options.cnameText === "string"
      ? options.cnameText
      : readPagesCnameFile();
  const pages = pagesHostedOriginFromCnameText(text);
  if (!pages) return String(value || "");
  const parts = String(value || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (parts.includes(pages)) return String(value || "");
  parts.push(pages);
  return [...new Set(parts)].join(",");
}

async function handleDiscoveryEnvKey(req, res) {
  const corsHeaders = buildLocalControlCorsHeaders(req, {
    "content-type": "application/json",
  });
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  let body = {};
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const parsed = raw ? JSON.parse(raw) : {};
    body =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
  } catch (_) {
    body = {};
  }
  const key = String(body.key || "").trim();
  const value = String(body.value || "").trim();
  if (!DISCOVERY_ENV_KEY_ALLOWLIST.has(key)) {
    res.writeHead(400, corsHeaders);
    res.end(
      JSON.stringify({ ok: false, reason: "key_not_allowed", key }),
    );
    return;
  }
  if (!value) {
    res.writeHead(400, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "empty_value" }));
    return;
  }
  const effectiveValue =
    key === DISCOVERY_ALLOWED_ORIGINS_ENV_KEY
      ? appendPagesOriginToAllowedOrigins(value)
      : value;
  try {
    const result = upsertBrowserUseDiscoveryEnvValue(key, effectiveValue);
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: true, key, mode: result && result.mode }));
  } catch (e) {
    if (e && e.code === "ENV_VALUE_CONTROL_CHARS") {
      res.writeHead(400, corsHeaders);
      res.end(JSON.stringify({ ok: false, reason: "invalid_value" }));
      return;
    }
    res.writeHead(500, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        message: e && e.message ? e.message : String(e),
      }),
    );
  }
}

/**
 * The /__proxy routes this build serves, as `GET /__proxy/ping` advertises
 * them (PLAN §R3). A client that needs a route missing here — or a server
 * whose ping has no `routes` at all — reads the server as stale. Pinned
 * against the handler's own route literals by
 * tests/gfx-be-fuel-ping-contract.test.mjs.
 */
const PING_ROUTES = Object.freeze(
  [
    "discovery-env-key",
    "discovery-health",
    "discovery-relay-token",
    "discovery-state",
    "discovery-webhook-secret",
    "fix-setup",
    "full-boot",
    "install-doctor",
    "install-keep-alive",
    "install-worker-autostart",
    "kill-stale",
    "local-health",
    "local-runtime",
    "ngrok-tunnels",
    "ping",
    "serpapi-check",
    "start-discovery-worker",
    "tailscale-serve",
    "tailscale-state",
  ].sort(),
);

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "";
  } catch (_) {
    return "";
  }
}

/**
 * The §R3 ping body. `runtime` is "desktop" only under the desktop app
 * (JOBBORED_DESKTOP=1); `desktopVersion` appears only when the app says
 * which it is. Computed once per server: none of it changes while the
 * process lives.
 */
export function buildPingBody(env = process.env, version = readPackageVersion()) {
  const desktop = String((env && env.JOBBORED_DESKTOP) || "") === "1";
  const desktopVersion = String((env && env.JOBBORED_DESKTOP_VERSION) || "").trim();
  // W3-S1: the app attaches only to a dashboard that echoes its own build.
  const desktopBuild = String((env && env.JOBBORED_DESKTOP_BUILD) || "").trim();
  const desktopWindow = String((env && env.JOBBORED_DESKTOP_WINDOW) || "") === "1";
  return {
    ok: true,
    version,
    runtime: desktop ? "desktop" : "source",
    routes: env?.JOBBORED_PREVIEW === "1" ? ["ping"] : [...PING_ROUTES],
    ...(desktopVersion ? { desktopVersion } : {}),
    ...(desktopBuild ? { desktopBuild } : {}),
    ...(desktopWindow ? { desktopWindow: true } : {}),
  };
}

/**
 * B5 presence probe (spec C2, PLAN §R3): keyless `GET /__proxy/ping`
 * answers the build's version, runtime and routes, so a client can tell
 * "the local server is down" from "the local server is too old" before
 * spending the key. The shared Host gate at the top of the request handler
 * runs first and is unchanged; the Origin posture is the local allowlist
 * PLUS the exact hosted Pages origin from ./CNAME, over a loopback peer (a
 * Pages dashboard on this machine still talks to its loopback dev server).
 * The allowed origin is echoed back exactly — never `*`, never a
 * reflection of an arbitrary Origin. `pagesOrigin` is read from ./CNAME
 * once, when the server starts.
 */
function isPagesPingOrigin(req, pagesOrigin) {
  if (!pagesOrigin) return false;
  const peer = req && req.socket ? req.socket.remoteAddress : "";
  if (!isLoopbackPeer(peer)) return false;
  const headers = (req && req.headers) || {};
  const origin = String(headers.origin || headers.Origin || "").trim();
  return !!origin && origin === pagesOrigin;
}

function pingAuthorization(req, pagesOrigin) {
  const local = authorizeLocalControlRequest(req);
  if (local.ok || isPagesPingOrigin(req, pagesOrigin)) {
    return { ok: true, tailnetOwner: local.tailnetOwner === true };
  }
  return local;
}

function pingCorsHeaders(req, pagesOrigin, extra = {}) {
  const headers = { "cache-control": "no-store", ...extra };
  if (isLocalOrigin(req)) return buildLocalControlCorsHeaders(req, headers);
  headers.vary = "Origin";
  if (isPagesPingOrigin(req, pagesOrigin)) {
    headers["access-control-allow-origin"] = pagesOrigin;
  }
  return headers;
}

function pingPreflightHeaders(req, pagesOrigin) {
  const extra = {
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
  };
  // Chrome's Private Network Access preflight: a public page (the exact
  // Pages origin) reaching loopback must be told yes explicitly. Local
  // origins are not crossing into a more private network, so they never
  // get it.
  if (!isLocalOrigin(req) && isPagesPingOrigin(req, pagesOrigin)) {
    extra["access-control-allow-private-network"] = "true";
  }
  return pingCorsHeaders(req, pagesOrigin, extra);
}

function handlePing(req, res, pagesOrigin, pingBody, launchKey = "") {
  const auth = pingAuthorization(req, pagesOrigin);
  if (!auth.ok) {
    denyNonLocalControl(
      res,
      auth.reason === "tailscale_unavailable" || auth.reason === "tailnet_owner_required"
        ? auth.reason
        : "forbidden",
    );
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, {
      ...pingCorsHeaders(req, pagesOrigin, { "content-type": "application/json" }),
      allow: "GET, OPTIONS",
    });
    res.end(JSON.stringify({ ok: false, reason: "method_not_allowed" }));
    return;
  }
  res.writeHead(
    200,
    pingCorsHeaders(req, pagesOrigin, { "content-type": "application/json" }),
  );
  /* Sol B1: the desktop app checks that this dashboard is the child it
     started by asking for a proof of its per-launch key; the build
     fingerprint alone is public. Only the HMAC of the app's challenge is
     sent, never the key. */
  const proof = launchProof(launchKey, req.headers[LAUNCH_CHALLENGE_HEADER]);
  const body = proof ? { ...pingBody, launchProof: proof } : pingBody;
  res.end(JSON.stringify(auth.tailnetOwner ? { ...body, tailnetOwner: true } : body));
}

/**
 * Localhost-only: ask SerpApi whether a key is real, and what it can still do.
 *
 * SIXBEATS2 NEW-3. Beat 5 used to report "Google Jobs index connected" after
 * an env write and a worker restart — neither of which ever shows the key to
 * SerpApi, so a typo'd key produced a confident green check and a discovery
 * engine that would find nothing. The browser cannot run this check itself:
 * serpapi.com sends no CORS headers, and the key has no business crossing an
 * origin it does not need to. So the check lives here, behind the same
 * local-origin posture as its sibling proxies.
 *
 * Answers `{ok, plan, searchesLeft}` (SIXBEATS2-SPEC locked decision 5), and
 * on failure a NAMED reason, because "wrong key" and "you are offline" need
 * different next actions. Classified outcomes come back 200: the verdict is
 * in `ok`, and the beat has to be able to read `reason` either way.
 */
const SERPAPI_ACCOUNT_URL = "https://serpapi.com/account.json";
const SERPAPI_CHECK_TIMEOUT_MS = 12000;

async function handleSerpApiCheck(req, res) {
  const corsHeaders = buildLocalControlCorsHeaders(req, {
    "content-type": "application/json",
  });
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  let body = {};
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const parsed = raw ? JSON.parse(raw) : {};
    body =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
  } catch (_) {
    body = {};
  }
  const key = String(body.key || "").trim();
  if (!key) {
    res.writeHead(400, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "empty_key" }));
    return;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch (_) {}
  }, SERPAPI_CHECK_TIMEOUT_MS);
  try {
    const url = new URL(SERPAPI_ACCOUNT_URL);
    url.searchParams.set("api_key", key);
    const upstream = await fetch(url.toString(), {
      headers: { accept: "application/json" },
      signal: ctrl.signal,
    });
    let data = null;
    try {
      data = await upstream.json();
    } catch (_) {
      data = null;
    }
    // A rejected key arrives either as 401/403 or as a 200 carrying an
    // `error` string. Trusting `upstream.ok` alone is precisely the
    // green-on-nothing this route exists to end.
    const rejected =
      upstream.status === 401 ||
      upstream.status === 403 ||
      !!(data && typeof data === "object" && data.error);
    if (rejected) {
      res.writeHead(200, corsHeaders);
      res.end(JSON.stringify({ ok: false, reason: "invalid_key" }));
      return;
    }
    if (!upstream.ok || !data || typeof data !== "object") {
      res.writeHead(200, corsHeaders);
      res.end(
        JSON.stringify({
          ok: false,
          reason: "upstream_error",
          status: upstream.status,
        }),
      );
      return;
    }
    const searchesLeft = [data.total_searches_left, data.plan_searches_left].find(
      (value) => Number.isFinite(Number(value)),
    );
    const plan = String(data.plan_name || "").trim();
    res.writeHead(200, corsHeaders);
    res.end(
      JSON.stringify({
        ok: true,
        ...(plan ? { plan } : {}),
        ...(searchesLeft === undefined
          ? {}
          : { searchesLeft: Number(searchesLeft) }),
      }),
    );
  } catch (_) {
    // Never log the exception: an abort or a DNS failure can echo the URL,
    // and the URL carries the key.
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "unreachable" }));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Localhost-only: same-origin proxy for the worker's /health. Direct browser
 * fetches to the worker die on CORS (the /health route sends no CORS
 * headers), which made the enhancements wizard report "unknown / not
 * configured" for a worker that was demonstrably configured.
 */
async function handleDiscoveryHealth(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  const url = new URL(req.url || "/", "http://localhost");
  const workerPort = resolveDiscoveryWorkerPort(url.searchParams.get("port"));
  try {
    const response = await requestLocalJson({
      host: "127.0.0.1",
      port: workerPort,
      path: "/health",
    });
    if (!response || !response.ok || !response.json) {
      res.writeHead(502, corsHeaders);
      res.end(JSON.stringify({ ok: false, reason: "worker_unreachable" }));
      return;
    }
    // Raw passthrough — the wizard reads readiness.* (serpApiGoogleJobs,
    // googleTools) straight off the worker's payload.
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: true, ...response.json }));
  } catch (e) {
    res.writeHead(502, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        message: e && e.message ? e.message : String(e),
      }),
    );
  }
}

async function handleTailscaleState(req, res) {
  if (!isLocalOrigin(req)) {
    res.writeHead(403, jsonCorsHeaders(req));
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  const corsHeaders = jsonCorsHeaders(req);

  const detection = detectTailscale({ spawnSync: childProcess.spawnSync });
  const serving =
    detection.installed && detection.loggedIn
      ? readTailscaleServeStatus([DEFAULT_PORT])
      : { "8080": false };
  const body = {
    installed: detection.installed,
    loggedIn: detection.loggedIn,
    version: detection.version,
    dnsName: detection.dnsName,
    dashboardUrl: deriveTailnetDashboardUrl(detection),
    serving,
    recommendation: tailscaleRecommendation(detection, serving),
  };
  res.writeHead(200, corsHeaders);
  res.end(JSON.stringify(body));
}

/**
 * BEAUDIT G9: the transport block a successful `tailscale serve` writes.
 * Only a serve of the WORKER port describes the worker's public transport;
 * a dashboard serve (or a missing URL) yields null and writes nothing.
 */
export function buildTailscaleTransportState({ serveUrl, servedPort, workerPort }) {
  const url = String(serveUrl || "").trim();
  if (!url) return null;
  if (Number(servedPort) !== Number(workerPort)) return null;
  return { kind: "tailscale", publicUrl: url, stable: true };
}

/**
 * BEAUDIT G9: annotate discovery-local-bootstrap.json with the transport
 * block, preserving every other field. A missing or unparseable file is a
 * no-op (false) — the serve handler annotates bootstrap state, it never
 * creates it.
 */
export function writeBootstrapTransport(filePath, transport) {
  try {
    const raw = readFileSync(String(filePath), "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    writeFileSync(
      String(filePath),
      `${JSON.stringify({ ...parsed, transport }, null, 2)}\n`,
      "utf8",
    );
    return true;
  } catch {
    return false;
  }
}

async function handleTailscaleServe(req, res) {
  if (!isLocalOrigin(req)) {
    res.writeHead(403, jsonCorsHeaders(req));
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  const corsHeaders = jsonCorsHeaders(req);

  let body = {};
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const parsed = raw ? JSON.parse(raw) : {};
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    body = {};
  }
  const port = Object.hasOwn(body, "port") ? body.port : DEFAULT_PORT;
  const result = runTailscaleServe({
    port,
    spawnSync: childProcess.spawnSync,
  });
  // BEAUDIT G9: a worker-port serve records the Tailscale transport so the
  // keep-alive (and discovery-state) stop treating the tailnet target as an
  // unknown/ngrok URL.
  if (result && result.ok) {
    const workerPort = resolveDiscoveryWorkerPort("");
    const transport = buildTailscaleTransportState({
      serveUrl: result.url,
      servedPort: Number.parseInt(String(port), 10),
      workerPort,
    });
    if (transport) {
      writeBootstrapTransport(bootstrapStatePath({ repoRoot: ROOT }), transport);
    }
  }
  res.writeHead(200, corsHeaders);
  res.end(JSON.stringify(result));
}

/**
 * R10/R12: under the desktop app (JOBBORED_DESKTOP=1) the app is the only
 * supervisor, kept alive as a login item. The keep-alive and worker-autostart
 * endpoints then install, remove and probe nothing: no plist, no launchctl.
 * `managedBy` is the contract auth-session.js installKeepAliveOnce keys on.
 */
function answerManagedByDesktop(req, res, body) {
  res.writeHead(200, jsonCorsHeaders(req));
  res.end(JSON.stringify({ ...body, managedBy: "desktop" }));
}

// Owner: Backend Worker B
async function handleInstallKeepAlive(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { ok: true });
    return;
  }
  let body = {};
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    body = raw ? JSON.parse(raw) : {};
  } catch (_) {
    body = {};
  }
  try {
    const { installKeepAlive } = await import("./scripts/install-keep-alive.mjs");
    const result = installKeepAlive({
      schedule: body && typeof body.schedule === "string" ? body.schedule : "auto",
    });
    res.writeHead(200, corsHeaders);
    if (result.ok) {
      res.end(
        JSON.stringify({
          ok: true,
          installedAt: result.installedAt,
          jobLabel: result.jobLabel,
          logPath: result.logPath,
        }),
      );
    } else {
      res.end(JSON.stringify({ ok: false, reason: result.reason || "internal_error" }));
    }
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
  }
}

// Owner: Backend Worker B
async function handleUninstallKeepAlive(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { ok: true, removed: false });
    return;
  }
  try {
    const { uninstallKeepAlive } = await import("./scripts/uninstall-keep-alive.mjs");
    const result = uninstallKeepAlive();
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: true, removed: !!result.removed }));
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
  }
}

// Owner: Backend Worker B
async function handleKeepAliveStatus(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ installed: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { installed: false });
    return;
  }
  try {
    const { getKeepAliveStatus } = await import("./scripts/install-keep-alive.mjs");
    const status = getKeepAliveStatus();
    const response = { installed: !!status.installed };
    if (status.lastRunAt) response.lastRunAt = status.lastRunAt;
    if (status.lastNgrokUrl) response.lastNgrokUrl = status.lastNgrokUrl;
    if (status.jobLabel) response.jobLabel = status.jobLabel;
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify(response));
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ installed: false }));
  }
}

// Worker-autostart: keep the local browser-use discovery worker running across
// reboot (start at login/boot, restart on crash). Mirrors the keep-alive
// handlers above.
async function handleInstallWorkerAutostart(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { ok: true });
    return;
  }
  let body = {};
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    body = raw ? JSON.parse(raw) : {};
  } catch (_) {
    body = {};
  }
  try {
    const { installDiscoveryWorkerAutostart } = await import(
      "./scripts/install-discovery-worker-autostart.mjs"
    );
    const result = installDiscoveryWorkerAutostart({
      schedule:
        body && typeof body.schedule === "string" ? body.schedule : "auto",
    });
    res.writeHead(200, corsHeaders);
    if (result.ok) {
      res.end(
        JSON.stringify({
          ok: true,
          installedAt: result.installedAt,
          jobLabel: result.jobLabel,
          logPath: result.logPath,
          port: result.port,
        }),
      );
    } else {
      res.end(
        JSON.stringify({
          ok: false,
          reason: result.reason || "internal_error",
          ...(result.actionable ? { actionable: result.actionable } : {}),
        }),
      );
    }
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
  }
}

async function handleUninstallWorkerAutostart(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { ok: true, removed: false });
    return;
  }
  try {
    const { uninstallDiscoveryWorkerAutostart } = await import(
      "./scripts/uninstall-discovery-worker-autostart.mjs"
    );
    const result = uninstallDiscoveryWorkerAutostart();
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: true, removed: !!result.removed }));
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
  }
}

async function handleWorkerAutostartStatus(req, res) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ installed: false, reason: "forbidden" }));
    return;
  }
  if (isDesktopRuntime()) {
    answerManagedByDesktop(req, res, { installed: false });
    return;
  }
  try {
    const { getDiscoveryWorkerAutostartStatusAsync } = await import(
      "./scripts/install-discovery-worker-autostart.mjs"
    );
    const status = await getDiscoveryWorkerAutostartStatusAsync();
    const response = { installed: !!status.installed };
    if (status.jobLabel) response.jobLabel = status.jobLabel;
    if (status.port) response.port = status.port;
    // BEAUDIT G8: backend truth (not "plist exists") plus the job's liveness.
    response.artifactPresent = !!status.artifactPresent;
    response.active = !!status.active;
    response.workerUp = !!status.workerUp;
    if (status.lastHealthyAt) response.lastHealthyAt = status.lastHealthyAt;
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify(response));
  } catch (_) {
    res.writeHead(200, corsHeaders);
    res.end(JSON.stringify({ installed: false }));
  }
}

// ============================================================================
// Discovery auto-detect & silent-recover lane
// ----------------------------------------------------------------------------
// GET /__proxy/discovery-state
//
// Aggregates the current health of the local discovery stack so the browser
// can skip the wizard when everything is fine and silently auto-recover when
// it isn't.
//
// Response (locked):
//   {
//     ok: true,
//     worker:  { up: boolean, port: number, lastSeenAt?: string },
//     ngrok:   { up: boolean, url?: string },
//     cloudflared: { up: boolean, url?: string },
//     relay:   { configuredUrl?: string, reachable: boolean },
//     recommendation: "ready" | "auto_recoverable" | "needs_human",
//     recoverableHint?: string
//   }
//
// Recommendation rules:
//   ready              — worker up and no live tunnel URL differs from the
//                        recorded relay URL (a missing tunnel is fine: the
//                        dashboard reaches the worker directly or over Tailscale)
//   auto_recoverable   — worker down OR tunnel rotated (the live ngrok or
//                        cloudflared URL differs from the recorded one while
//                        still serving the worker); /__proxy/full-boot resyncs
//                        the relay onto the live URL
//   needs_human        — anything else (e.g. unknown state, missing CLI auth)
// ============================================================================
async function handleDiscoveryState(req, res, options = {}) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  const workerPort = resolveDiscoveryWorkerPort(url.searchParams.get("port"));
  const dashboardOrigin = String(options.dashboardOrigin || "").trim();

  // Probe in parallel — every probe is best-effort and short-timeout.
  const [workerHealth, ngrokInfo, keepAliveStatus, workerCors] = await Promise.all([
    probeWorkerIdentity(workerPort, 1500),
    probeNgrokTunnel(1500, workerPort),
    safeKeepAliveStatus(),
    probeDiscoveryWorkerCors(workerPort, dashboardOrigin, 1500),
  ]);

  const workerUp = !!(workerHealth && workerHealth.ok);
  const workerOriginAllowed =
    !dashboardOrigin ||
    !workerUp ||
    !workerCors ||
    workerCors.ok !== false;
  const lastNgrokUrl =
    (keepAliveStatus && keepAliveStatus.lastNgrokUrl) || undefined;
  const ngrokUp = !!(ngrokInfo && ngrokInfo.up);
  const liveNgrokUrl = ngrokInfo && ngrokInfo.url;

  const ngrokRotated =
    !!(lastNgrokUrl && liveNgrokUrl && lastNgrokUrl !== liveNgrokUrl);

  // Cloudflare quick tunnels rotate exactly like ngrok tunnels do, and the
  // keep-alive records the live public URL in lastNgrokUrl for EITHER
  // transport — so a cloudflared rotation is the same stale-relay state as an
  // ngrok rotation and recovers the same way (full-boot resyncs the relay).
  // The live cloudflared URL comes from the quick-tunnel log (last URL wins;
  // the log accumulates across spawns) and only counts when it still serves
  // this worker, mirroring how a :4040-listed ngrok URL is live by
  // construction. Rotation is compared within the recorded URL's own
  // transport; stable named-tunnel hostnames and unknown recordings never
  // count as rotated.
  const normalizeTunnelUrl = (value) =>
    String(value || "").trim().replace(/\/+$/g, "");
  const recordedTunnelUrl = normalizeTunnelUrl(lastNgrokUrl);
  let recordedTransportKind = "";
  let liveCloudflaredUrl = "";
  try {
    const transport = await import("./scripts/lib/discovery-transport.mjs");
    recordedTransportKind = transport.inferTransportKindFromUrl(lastNgrokUrl);
    const workerHome = resolveJobBoredPaths({ env: process.env, repoRoot: ROOT })
      .workerHome;
    const tunnelLogPath = join(workerHome, "logs", "discovery-tunnel.log");
    if (existsSync(tunnelLogPath)) {
      liveCloudflaredUrl = normalizeTunnelUrl(
        transport.parseLastQuickTunnelUrl(readFileSync(tunnelLogPath, "utf8")),
      );
    }
  } catch (_) {
    recordedTransportKind = "";
    liveCloudflaredUrl = "";
  }
  // Transport vocabulary owned by scripts/lib/discovery-transport.mjs.
  const recordedIsNgrok = recordedTransportKind === "ngrok";
  const recordedIsCloudflaredQuick =
    recordedTransportKind === "cloudflare_quick";
  const cloudflaredSteady =
    recordedIsCloudflaredQuick &&
    !!recordedTunnelUrl &&
    !!liveCloudflaredUrl &&
    liveCloudflaredUrl === recordedTunnelUrl;
  let cloudflaredCandidateLive = false;
  if (
    recordedIsCloudflaredQuick &&
    recordedTunnelUrl &&
    liveCloudflaredUrl &&
    liveCloudflaredUrl !== recordedTunnelUrl
  ) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      try {
        ctrl.abort();
      } catch (_) {}
    }, 1500);
    try {
      const resp = await fetch(`${liveCloudflaredUrl}/health`, {
        method: "GET",
        signal: ctrl.signal,
      });
      const json = await resp.json().catch(() => null);
      cloudflaredCandidateLive = !!(
        resp.ok &&
        json &&
        String(json.status || "").toLowerCase() === "ok" &&
        String(json.service || "").toLowerCase() ===
          "browser-use-discovery-worker"
      );
    } catch (_) {
      cloudflaredCandidateLive = false;
    } finally {
      clearTimeout(timer);
    }
  }
  const cloudflaredRotated =
    recordedIsCloudflaredQuick &&
    !!recordedTunnelUrl &&
    !!liveCloudflaredUrl &&
    liveCloudflaredUrl !== recordedTunnelUrl &&
    cloudflaredCandidateLive;
  const cloudflaredUp = cloudflaredSteady || cloudflaredCandidateLive;
  // ngrok rotation only counts when the recorded URL is itself an ngrok URL:
  // a cloudflared user with an unrelated live ngrok tunnel must not flip to
  // recovery while their recorded tunnel is steady.
  const tunnelRotated = (recordedIsNgrok && ngrokRotated) || cloudflaredRotated;

  // Check the relay (if its target URL is the live tunnel URL). We don't
  // know the relay URL from the dev-server side, so we only mark relay
  // reachable if the live tunnel for the recorded transport matches the
  // recorded URL — the keep-alive job is responsible for pointing the relay
  // at the live URL.
  const relayInfo = {
    configuredUrl: lastNgrokUrl,
    reachable:
      (ngrokUp && !ngrokRotated) || (cloudflaredUp && !cloudflaredRotated),
  };

  let recommendation;
  let recoverableHint;
  if (workerUp && !workerOriginAllowed) {
    recommendation = "auto_recoverable";
    recoverableHint = "origin_not_allowed";
  } else if (workerUp) {
    // A missing tunnel stays "ready": the dashboard reaches the worker over
    // Tailscale or directly, so tunnel absence must not force setup or
    // intercept runs (which caused the "Setting up local discovery…" popup).
    // A ROTATED tunnel is different: the relay still targets the recorded URL
    // while the live tunnel serves another one, so scheduled relay runs fail
    // until full-boot resyncs it — auto_recoverable for either transport.
    if (tunnelRotated) {
      recommendation = "auto_recoverable";
      recoverableHint = "tunnel_rotated";
    } else {
      recommendation = "ready";
    }
  } else if (
    workerHealth &&
    (workerHealth.reason === "wrong_service" ||
      workerHealth.reason === "invalid_health_response" ||
      workerHealth.reason === "worker_unhealthy" ||
      workerHealth.reason === "foreign_checkout")
  ) {
    recommendation = "needs_human";
    recoverableHint = workerHealth.reason;
  } else {
    recommendation = "auto_recoverable";
    recoverableHint = "worker_down";
  }

  let envSources = {};
  try {
    envSources = resolveDiscoveryWorkerEnvSources();
  } catch {
    envSources = {};
  }

  const body = {
    ok: true,
    envSources,
    worker: {
      up: workerUp,
      port: workerPort,
      ...(dashboardOrigin ? { dashboardOrigin } : {}),
      ...(workerUp && workerCors
        ? {
            originAllowed: workerOriginAllowed,
            ...(workerCors.status ? { corsStatus: workerCors.status } : {}),
          }
        : {}),
      ...(workerHealth && !workerHealth.ok
        ? {
            reason: workerHealth.reason,
            statusCode: workerHealth.statusCode,
            service: workerHealth.service,
            workerStatus: workerHealth.workerStatus,
            message: workerHealth.message,
            listeners: workerHealth.listeners || [],
            ...(workerHealth.repoRoot ? { repoRoot: workerHealth.repoRoot } : {}),
            ...(workerHealth.workerVersion
              ? { workerVersion: workerHealth.workerVersion }
              : {}),
          }
        : {}),
    },
    ngrok: {
      up: ngrokUp,
      ...(liveNgrokUrl ? { url: liveNgrokUrl } : {}),
      ...(ngrokInfo && ngrokInfo.reason ? { reason: ngrokInfo.reason } : {}),
      ...(ngrokInfo && ngrokInfo.tunnels ? { tunnels: ngrokInfo.tunnels } : {}),
    },
    cloudflared: {
      up: cloudflaredUp,
      ...(liveCloudflaredUrl ? { url: liveCloudflaredUrl } : {}),
    },
    relay: relayInfo,
    recommendation,
    ...(recoverableHint ? { recoverableHint } : {}),
  };

  res.writeHead(200, corsHeaders);
  res.end(JSON.stringify(body));
}

async function probeDiscoveryWorkerCors(port, origin, timeoutMs) {
  if (!origin) return { ok: true };
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch (_) {}
  }, timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "OPTIONS",
      signal: ctrl.signal,
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-discovery-secret",
      },
    });
    const allowOrigin = String(
      resp.headers.get("access-control-allow-origin") || "",
    ).trim();
    return {
      ok: resp.ok && (allowOrigin === "*" || allowOrigin === origin),
      status: resp.status || 0,
      allowOrigin,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error && error.message ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best-effort local worker probe with a hard timeout. A response only counts
 * as healthy when /health returns the expected discovery-worker JSON identity.
 */
async function probeWorkerIdentity(port, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch (_) {}
  }, timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "GET",
      signal: ctrl.signal,
    });
    const json = await resp.json().catch(() => null);
    const result = classifyDiscoveryWorkerHealthResponse(
      {
        ok: resp.ok,
        status: resp.status || 0,
        json,
        text: "",
      },
      port,
    );
    if (!result.ok && result.reason !== "worker_down") {
      result.listeners = listListeningProcesses(port);
    }
    return result;
  } catch (error) {
    return classifyDiscoveryWorkerHealthResponse(
      {
        ok: false,
        status: 0,
        json: null,
        text: "",
        error: error && error.message ? error.message : String(error || "error"),
      },
      port,
    );
  } finally {
    clearTimeout(timer);
  }
}

function tunnelMatchesPort(tunnel, port) {
  const configAddr = String(
    tunnel &&
      tunnel.config &&
      Object.prototype.hasOwnProperty.call(tunnel.config, "addr")
      ? tunnel.config.addr
      : "",
  ).trim();
  const resolvedPort = String(normalizeDiscoveryWorkerPort(port));
  return (
    configAddr === resolvedPort ||
    configAddr.endsWith(`:${resolvedPort}`) ||
    configAddr.includes(`localhost:${resolvedPort}`) ||
    configAddr.includes(`127.0.0.1:${resolvedPort}`)
  );
}

/**
 * Hit the local ngrok inspector API and return { up, url? } only for a tunnel
 * whose config.addr points at the resolved discovery worker port. Tolerates
 * ngrok being down entirely.
 */
async function probeNgrokTunnel(timeoutMs, workerPort) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch (_) {}
  }, timeoutMs);
  try {
    const resp = await fetch("http://127.0.0.1:4040/api/tunnels", {
      method: "GET",
      signal: ctrl.signal,
    });
    if (!resp.ok) return { up: false };
    const json = await resp.json().catch(() => null);
    const tunnels = (json && Array.isArray(json.tunnels) && json.tunnels) || [];
    const httpsTunnels = tunnels
      .filter((t) => t && typeof t.public_url === "string" && t.public_url.startsWith("https://"))
      .map((t) => ({
        publicUrl: t.public_url,
        addr: String(t.config && t.config.addr ? t.config.addr : ""),
      }));
    const match = tunnels.find(
      (t) =>
        t &&
        typeof t.public_url === "string" &&
        t.public_url.startsWith("https://") &&
        tunnelMatchesPort(t, workerPort),
    );
    if (match) {
      return { up: true, url: match.public_url };
    }
    return {
      up: false,
      reason: httpsTunnels.length ? "no_matching_tunnel" : "ngrok_down",
      ...(httpsTunnels.length ? { tunnels: httpsTunnels } : {}),
    };
  } catch (_) {
    return { up: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the keep-alive status without throwing if the script/state file
 * doesn't exist yet. Mirrors the same import pattern used in
 * handleKeepAliveStatus.
 */
// BEAUDIT G19: keep-alive status cache. discovery-state is polled every few
// seconds and the status shells out to launchd; a 30s TTL keeps the
// dashboard fresh without a subprocess per poll.
export const KEEP_ALIVE_STATUS_CACHE_TTL_MS = 30_000;
const keepAliveStatusCache = { at: 0, value: null, filled: false };

async function loadKeepAliveStatus() {
  try {
    const { getKeepAliveStatus } = await import("./scripts/install-keep-alive.mjs");
    return getKeepAliveStatus();
  } catch (_) {
    return null;
  }
}

/**
 * Fingerprint for the keep-alive status cache: the home dir plus the state
 * file's content. A hit still requires the TTL, but a rewritten state file
 * (or a new HOME) invalidates immediately — the cache never serves a status
 * older than the file it was read from. Content, not mtime: two writes in
 * the same millisecond must still invalidate. The read is cheap; the
 * launchd spawn it guards is what the cache saves.
 */
function keepAliveStateFingerprint() {
  try {
    const home = homedir();
    let marker = "missing";
    try {
      marker = readFileSync(join(home, ".jobbored", "keep-alive-state.json"), "utf8");
    } catch {
      marker = "missing";
    }
    return `${home}|${marker}`;
  } catch {
    return "";
  }
}

export async function cachedKeepAliveStatus(
  {
    nowMs = Date.now(),
    cache = keepAliveStatusCache,
    loadImpl = loadKeepAliveStatus,
    fingerprintImpl = keepAliveStateFingerprint,
  } = {},
) {
  const fingerprint = fingerprintImpl();
  if (
    cache.filled &&
    nowMs - cache.at < KEEP_ALIVE_STATUS_CACHE_TTL_MS &&
    cache.fingerprint === fingerprint
  ) {
    return cache.value;
  }
  const value = await loadImpl();
  cache.at = nowMs;
  cache.value = value;
  cache.filled = true;
  cache.fingerprint = fingerprint;
  return value;
}

async function safeKeepAliveStatus() {
  return cachedKeepAliveStatus();
}

async function handleStartDiscoveryWorker(req, res, discoveryWorkerStarter) {
  const corsHeaders = jsonCorsHeaders(req);
  if (!isLocalOrigin(req)) {
    res.writeHead(403, corsHeaders);
    res.end(JSON.stringify({ ok: false, message: "Localhost only." }));
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");
  const port = normalizeDiscoveryWorkerPort(url.searchParams.get("port"));
  try {
    const starter =
      typeof discoveryWorkerStarter === "function"
        ? discoveryWorkerStarter
        : defaultDiscoveryWorkerStarter;
    const result = await starter({ port });
    res.writeHead(result && result.ok ? 200 : 502, corsHeaders);
    res.end(JSON.stringify(result || { ok: false, message: "No starter result." }));
  } catch (error) {
    res.writeHead(500, corsHeaders);
    res.end(
      JSON.stringify({
        ok: false,
        message:
          error && error.message
            ? error.message
            : String(error || "Failed to start discovery worker."),
      }),
    );
  }
}

function normalizePort(port) {
  const parsed = Number.parseInt(String(port ?? DEFAULT_PORT), 10);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed < 65536) {
    return parsed;
  }
  return DEFAULT_PORT;
}

function normalizeBooleanFlag(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (value == null) return false;
  const normalized = String(value).trim().toLowerCase();
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  );
}

function ensureLocalTlsMaterial() {
  const {
    dir: tlsDir,
    cert: tlsCertPath,
    key: tlsKeyPath,
  } = resolveTlsPaths();
  if (!existsSync(tlsCertPath) || !existsSync(tlsKeyPath)) {
    mkdirSync(tlsDir, { recursive: true });
    const result = spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-keyout",
        tlsKeyPath,
        "-out",
        tlsCertPath,
        "-sha256",
        "-days",
        "365",
        "-nodes",
        "-subj",
        TLS_CERT_SUBJECT,
        "-addext",
        TLS_CERT_SAN,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    if (result.status !== 0 || result.error) {
      const detail = (
        result.error
          ? result.error.message
          : `${result.stderr || ""}\n${result.stdout || ""}`
      ).trim();
      throw new Error(
        `Failed to generate the local TLS certificate via openssl. ${
          detail || "Ensure OpenSSL is installed and retry."
        }`,
      );
    }
  }

  return {
    key: readFileSync(tlsKeyPath),
    cert: readFileSync(tlsCertPath),
    keyPath: tlsKeyPath,
    certPath: tlsCertPath,
  };
}

/**
 * Tailscale serve publishes the dashboard at https://<mac>.<tailnet>.ts.net
 * (see /__proxy/tailscale-state) and forwards to this loopback listener with
 * that Host. Tailscale owns DNS under ts.net, so a rebinding page cannot aim
 * one of these names at 127.0.0.1.
 */
const DASHBOARD_TUNNEL_HOST_PATTERNS = Object.freeze(["*.ts.net"]);

/**
 * Operator-trusted dashboard names (exact or `*.suffix`), comma separated.
 * When set they bind on every socket, like JOBBORED_API_ALLOWED_HOSTS.
 */
function readDashboardAllowedHosts(env = process.env) {
  return String(env.JOBBORED_DASHBOARD_ALLOWED_HOSTS || "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

function createRequestHandler({
  currentPort,
  logger,
  discoveryWorkerStarter,
  dashboardConfigPath,
  tailnetStatusResolver,
  fixSetupDeps,
}) {
  const log =
    logger && typeof logger.log === "function" ? logger.log.bind(logger) : () => {};
  const logError =
    logger && typeof logger.error === "function"
      ? logger.error.bind(logger)
      : () => {};

  const dashboardAllowedHosts = readDashboardAllowedHosts();
  // Read once per server (GFX-N-stale): the ping is polled, and neither the
  // CNAME nor the build's version changes while the process lives.
  const pagesOrigin = pagesHostedOriginFromCnameText(readPagesCnameFile());
  const pingBody = buildPingBody();
  // Desktop mode only: set by the app for the dashboard child of this launch.
  const desktopLaunchKey = String(process.env.JOBBORED_DESKTOP_LAUNCH_KEY || "").trim();
  const workflowPreview = process.env.JOBBORED_PREVIEW === "1";
  return (req, res) => {
    bindTailnetStatusResolver(req, tailnetStatusResolver);
    // BEAUDIT E1/G2/G3: one Host gate for every route. A DNS-rebound page
    // connects to loopback with its own name in Host; it gets nothing here,
    // not the /profile proxy, not /__proxy/*, not a static file.
    const hostCheck = checkLoopbackRequestHost(req, {
      allowedHosts: dashboardAllowedHosts,
      tunnelHosts: DASHBOARD_TUNNEL_HOST_PATTERNS,
    });
    if (!hostCheck.ok) {
      res.writeHead(hostCheck.status, {
        "content-type": "application/json",
        ...STATIC_SECURITY_HEADERS,
      });
      res.end(JSON.stringify({ ok: false, code: hostCheck.code, error: hostCheck.error }));
      return;
    }
    const parsed = parseRequestUrl(
      req.url,
      `http://127.0.0.1:${currentPort}`,
    );
    if (!parsed.ok) {
      writeStaticGuardResponse(res, parsed.status || 400);
      return;
    }
    const url = parsed.url;
    const decoded = decodeRequestPathname(url.pathname);
    if (!decoded.ok) {
      writeStaticGuardResponse(res, decoded.status || 400);
      return;
    }
    const pathname = decoded.pathname;
    if (pathname.startsWith("/__proxy/") || pathname === "/profile" || pathname.startsWith("/profile/")) {
      // Control-plane and API-proxy requests used to be invisible in this log
      // (only static files were logged), which hid a self-repair full-boot
      // that restarted the dev worker (2026-09-02). Name them.
      log(`  HTTP  ${new Date().toLocaleTimeString()} ${req.socket.remoteAddress} ${req.method} ${pathname}`);
    }

    // B5 presence probe (spec C2): keyless, local origins plus the exact
    // Pages origin. Runs before the generic /__proxy/* guard, which only
    // knows local origins — the Host gate above already ran.
    if (pathname === "/__proxy/ping") {
      if (req.method === "OPTIONS") {
        const auth = pingAuthorization(req, pagesOrigin);
        if (!auth.ok) {
          denyNonLocalControl(
            res,
            auth.reason === "tailscale_unavailable" || auth.reason === "tailnet_owner_required"
              ? auth.reason
              : "forbidden",
          );
          return;
        }
        res.writeHead(204, pingPreflightHeaders(req, pagesOrigin));
        res.end();
        return;
      }
      handlePing(req, res, pagesOrigin, pingBody, desktopLaunchKey);
      return;
    }

    // W3-S4 / Sol F13: the setup-copy page asks its own server which app
    // receiver is pending, instead of trusting the port in its link.
    if (handlePendingHandoffRoute(req, res, { pathname, dashboardConfigPath, port: normalizePort(currentPort) })) {
      return;
    }

    if (workflowPreview && (pathname.startsWith("/__proxy/") || isProfileApiPath(pathname) || pathname === "/discovery-local-bootstrap.json")) {
      res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, code: "preview_only", error: "This local preview uses sample jobs and the workflow service." }));
      return;
    }

    if (pathname.startsWith("/__proxy/")) {
      if (req.method === "OPTIONS") {
        const auth = authorizeLocalControlRequest(req);
        if (!auth.ok) {
          denyNonLocalControl(res);
          return;
        }
        res.writeHead(204, localControlPreflightHeaders(req));
        res.end();
        return;
      }
      if (!isLocalOrigin(req)) {
        denyNonLocalControl(res);
        return;
      }
    }

    // SIXBEATS C3: Beat 4 (POST /profile) and Beat 6 (GET /profile) resolve
    // same-origin whenever `jobBoredApiUrl` is empty — which is every fresh
    // install — and used to hit this static host and 404, so the server fit
    // profile silently never persisted. Forward them to the local API with
    // the same authorization posture as /__proxy/*: loopback peer AND an
    // exact local-origin allowlist.
    if (isProfileApiPath(pathname)) {
      if (req.method === "OPTIONS") {
        if (!isSameOriginProfileRequest(req)) {
          denyNonLocalControl(res);
          return;
        }
        res.writeHead(204, profilePreflightHeaders(req));
        res.end();
        return;
      }
      if (!isSameOriginProfileRequest(req)) {
        denyNonLocalControl(res);
        return;
      }
      if (!PROFILE_PROXY_METHODS.has(String(req.method || ""))) {
        res.writeHead(
          405,
          jsonCorsHeaders(req, { allow: "GET, POST, PUT, DELETE, OPTIONS" }),
        );
        res.end(JSON.stringify({ ok: false, error: "method_not_allowed" }));
        return;
      }
      proxyProfileRequest(req, res, url.pathname + url.search);
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/local-runtime") {
      if (!isLocalOrigin(req)) {
        denyNonLocalControl(res);
        return;
      }
      res.writeHead(200, { ...jsonCorsHeaders(req), "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: true, ...localRuntimeInfoFor(req) }));
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/fix-setup") {
      readFixSetupOptIn(req)
        .then((allowRelayDeploy) =>
          handleFixSetup(req, res, {
            workerPort: resolveDiscoveryWorkerPort(url.searchParams.get("port")),
            dashboardOrigin: resolveDashboardOrigin(req, currentPort),
            deps: fixSetupDeps,
            allowRelayDeploy,
          }),
        ).catch((err) => {
        logError("  Fix-setup error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, message: "Internal error." }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/start-discovery-worker") {
      handleStartDiscoveryWorker(req, res, discoveryWorkerStarter).catch((err) => {
        logError("  Discovery-worker start error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, message: "Internal error." }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/kill-stale") {
      handleKillStale(req, res).catch((err) => {
        logError("  Kill-stale error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, message: "Internal error." }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/full-boot") {
      handleFullBoot(req, res, discoveryWorkerStarter, {
        dashboardOrigin: resolveDashboardOrigin(req, currentPort),
      }).catch((err) => {
        logError("  Full-boot error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, message: "Internal error." }));
        }
      });
      return;
    }

    // === Greenfield-automation endpoints ===
    // Worker A owns: handleInstallDoctor
    // Worker B owns: handleInstallKeepAlive, handleUninstallKeepAlive,
    //               handleKeepAliveStatus
    if (req.method === "POST" && pathname === "/__proxy/install-doctor") {
      handleInstallDoctor(req, res).catch((err) => {
        logError("  Install-doctor error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/tailscale-state") {
      handleTailscaleState(req, res).catch((err) => {
        logError("  Tailscale-state error:", err);
        if (!res.headersSent) {
          res.writeHead(200, jsonCorsHeaders(req));
          res.end(
            JSON.stringify({
              installed: false,
              loggedIn: false,
              version: null,
              dnsName: null,
              dashboardUrl: null,
              serving: { "8080": false },
              recommendation: "needs_install",
            }),
          );
        }
      });
      return;
    }

    if (
      req.method === "GET" &&
      pathname === "/__proxy/discovery-webhook-secret"
    ) {
      handleDiscoveryWebhookSecret(req, res);
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/discovery-relay-token") {
      handleDiscoveryRelayToken(req, res);
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/discovery-health") {
      handleDiscoveryHealth(req, res).catch((err) => {
        logError("  discovery-health error:", err);
        if (!res.headersSent) {
          res.writeHead(502, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/discovery-env-key") {
      handleDiscoveryEnvKey(req, res).catch((err) => {
        logError("  discovery-env-key error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/serpapi-check") {
      handleSerpApiCheck(req, res).catch((err) => {
        logError("  serpapi-check error:", err && err.name ? err.name : "error");
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/tailscale-serve") {
      handleTailscaleServe(req, res).catch((err) => {
        logError("  Tailscale-serve error:", err);
        if (!res.headersSent) {
          res.writeHead(200, jsonCorsHeaders(req));
          res.end(
            JSON.stringify({
              ok: false,
              alreadyServing: false,
              url: null,
              error: "tailscale serve failed.",
            }),
          );
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/install-keep-alive") {
      handleInstallKeepAlive(req, res).catch((err) => {
        logError("  Install-keep-alive error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "DELETE" && pathname === "/__proxy/install-keep-alive") {
      handleUninstallKeepAlive(req, res).catch((err) => {
        logError("  Uninstall-keep-alive error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/install-keep-alive/status") {
      handleKeepAliveStatus(req, res).catch((err) => {
        logError("  Keep-alive-status error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/__proxy/install-worker-autostart") {
      handleInstallWorkerAutostart(req, res).catch((err) => {
        logError("  Install-worker-autostart error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "DELETE" && pathname === "/__proxy/install-worker-autostart") {
      handleUninstallWorkerAutostart(req, res).catch((err) => {
        logError("  Uninstall-worker-autostart error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    if (req.method === "GET" && pathname === "/__proxy/install-worker-autostart/status") {
      handleWorkerAutostartStatus(req, res).catch((err) => {
        logError("  Worker-autostart-status error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }
    // === end greenfield-automation seams ===

    // === discovery auto-detect lane ===
    if (req.method === "GET" && pathname === "/__proxy/discovery-state") {
      handleDiscoveryState(req, res, {
        dashboardOrigin: resolveDashboardOrigin(req, currentPort),
      }).catch((err) => {
        logError("  Discovery-state error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }
    // === end discovery auto-detect lane ===

    const target = parseLocalProxyRoute(pathname, url.searchParams);
    if (target) {
      // Proxy routes expose local worker / ngrok state to whoever can reach
      // this dev server. On Tailscale-served dashboards that can leak worker
      // health + tunnel data to any tailnet peer. Mirror the gating every
      // other /__proxy/* handler already does: localhost-only.
      if (!isLocalOrigin(req)) {
        res.writeHead(403, jsonCorsHeaders(req));
        res.end(JSON.stringify({ ok: false, reason: "forbidden" }));
        return;
      }
      proxyRequest(target, req, res);
      return;
    }

    const ts = new Date().toLocaleTimeString();
    log(`  HTTP  ${ts} ${req.socket.remoteAddress} ${req.method} ${pathname}`);

    if (req.method === "GET" && pathname === "/discovery-local-bootstrap.json") {
      handleBootstrapStateFile(req, res).catch((err) => {
        logError("  Bootstrap-state error:", err);
        if (!res.headersSent) {
          res.writeHead(500, jsonCorsHeaders(req));
          res.end(JSON.stringify({ ok: false, reason: "internal_error" }));
        }
      });
      return;
    }

    serveStatic(pathname, res, { req, dashboardConfigPath }).then(() => {
      log(`  HTTP  ${ts} ${req.socket.remoteAddress} Returned ${res.statusCode} in ${0} ms`);
    });
  };
}

export function createDevServer({
  port = DEFAULT_PORT,
  logger = console,
  tls = false,
  discoveryWorkerStarter,
  dashboardConfigPath,
  tailnetStatusResolver,
  fixSetupDeps,
} = {}) {
  const currentPort = normalizePort(port);
  const useTls = normalizeBooleanFlag(tls);
  const requestHandler = createRequestHandler({
    currentPort,
    logger,
    discoveryWorkerStarter,
    dashboardConfigPath,
    tailnetStatusResolver,
    fixSetupDeps,
  });

  if (useTls) {
    const tlsMaterial = ensureLocalTlsMaterial();
    return createHttpsServer(
      {
        key: tlsMaterial.key,
        cert: tlsMaterial.cert,
      },
      requestHandler,
    );
  }

  return createHttpServer(requestHandler);
}

export function startDevServer({
  port = DEFAULT_PORT,
  host,
  logger = console,
  tls = false,
  discoveryWorkerStarter,
  dashboardConfigPath,
  tailnetStatusResolver,
} = {}) {
  const requestedPort = normalizePort(port);
  const listenHost = resolveListenHost({ host });
  const useTls = normalizeBooleanFlag(tls);
  const log =
    logger && typeof logger.log === "function" ? logger.log.bind(logger) : () => {};

  return new Promise((resolve, reject) => {
    const server = createDevServer({
      port: requestedPort,
      logger,
      tls: useTls,
      discoveryWorkerStarter,
      dashboardConfigPath,
      tailnetStatusResolver,
    });
    server.once("error", reject);
    server.listen(requestedPort, listenHost, () => {
      const address = server.address();
      const actualPort =
        address && typeof address === "object" ? address.port : requestedPort;
      const displayHost = listenHost.includes(":") ? `[${listenHost}]` : listenHost;
      log(`  Dev server listening on ${useTls ? "https" : "http"}://${displayHost}:${actualPort}`);
      if (useTls) {
        log(`  Local TLS certificate: ${resolveTlsPaths().cert}`);
      }
      const workerPort = resolveDiscoveryWorkerPort();
      log(`  Proxying /__proxy/local-health → 127.0.0.1:${workerPort}/health`);
      log(`  Proxying /__proxy/ngrok-tunnels → 127.0.0.1:4040/api/tunnels`);
      log(`  Proxying /profile, /profile/* → 127.0.0.1:${resolveProfileApiPort()}`);
      log(`  POST /__proxy/fix-setup → one-click recovery helper`);
      log(`  POST /__proxy/start-discovery-worker → starts local discovery worker`);
      resolve(server);
    });
  });
}

/**
 * The desktop app's config.js lives at ~/.jobbored/desktop/config.js,
 * seeded once from the bundle's config.example.js and never overwritten.
 * Returns the path to serve, or undefined in a checkout (GFX R23).
 */
export function prepareDesktopDashboardConfig(env = process.env) {
  if (!isDesktopRuntime(env)) return undefined;
  const target = resolveDashboardConfigFile({ env, repoRoot: ROOT });
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, "config.example.js"), target, fsConstants.COPYFILE_EXCL);
  } catch (err) {
    if (!err || err.code !== "EEXIST") {
      console.warn(`  Could not seed ${target}: ${err && err.message ? err.message : err}`);
    }
  }
  return target;
}

const isMainModule = process.argv[1]
  ? resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isMainModule) {
  let runningServer;
  startDevServer({
    port: process.env.PORT || DEFAULT_PORT,
    tls: process.env.COMMAND_CENTER_TLS || process.env.HTTPS,
    dashboardConfigPath: prepareDesktopDashboardConfig(),
  }).then((server) => {
    runningServer = server;
    return runningServer;
  }).catch((error) => {
    console.error("Failed to start dev server:", error);
    process.exitCode = 1;
  });
}
