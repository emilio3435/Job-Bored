/**
 * Wave 9 C2: RC-8's sample, drafted and fact-checked the way the release
 * check does it, in two time zones, with the environment scrubbed the way the
 * app scrubs it for its servers (desktop/app-config.mjs childBaseEnv: system
 * PATH, locale and time zone only; no keys, no JOBBORED_ or COMMAND_CENTER_
 * settings, no NODE_OPTIONS but the server fence).
 *
 * CI's RC-8 failed while this Mac passed because the fact check read PDFs
 * with Poppler (pdftotext, pdfinfo), which this Mac has from Homebrew and the
 * runners do not. The API here gets the app's PATH with a folder in front
 * whose pdftotext and pdfinfo fail and leave a mark, so every machine behaves
 * like one without Poppler and the test proves the fact check never runs
 * them. A machine without Python 3 or a browser for PDF still
 * fails here, with the reason the product gives: the sample is never allowed
 * to pass unread.
 *
 * Each pass starts the real API (server/index.mjs, desktop mode, a throwaway
 * HOME), runs the driver's own inbox pass (inbox-pass.mjs) against it, and
 * stops the API it started. Nothing reaches a model, Google or an employer:
 * as in the release check, the server fence refuses and logs any socket
 * outside the check ports and the refusing proxy records any request from a
 * subprocess that is not Node. Both must stay empty.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { childBaseEnv } from "../../desktop/app-config.mjs";
import { resolveScraperEnv } from "../../scripts/lib/runtime-env.mjs";
import { INBOX_ROLE_ID, INBOX_SHEET_ID, prepareInboxSample } from "./inbox-pass.mjs";
import { proxyEnv, startEgressProxy } from "./egress-proxy.mjs";
import { ALLOWED_PORTS_ENV, EGRESS_LOG_ENV } from "./server-fence.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVER_FENCE = pathToFileURL(join(REPO_ROOT, "tests", "release-check", "server-fence.mjs")).href;
/* Names that would change drafting or reach a provider if they leaked into the API. */
const LEAK = /KEY|TOKEN|SECRET|GEMINI|OPENAI|ANTHROPIC|LLM|^JOBBORED_(?!HOME$|DESKTOP|REPO$|BOOTSTRAP_STATE_PATH$|DASHBOARD_CONFIG_PATH$|WORKFLOW|API_PORT$|RELEASE_CHECK_)|^COMMAND_CENTER_(?!ALLOWED_ORIGINS$)/i;

/** A free loopback port, never one of the owner's live ports or the release check's. */
async function freePort() {
  for (;;) {
    const port = await new Promise((done, fail) => {
      const probe = createServer();
      probe.once("error", fail);
      probe.listen({ port: 0, host: "127.0.0.1" }, () => {
        const address = probe.address();
        probe.close(() => done(typeof address === "object" && address ? address.port : 0));
      });
    });
    if (port && ![8080, 3847, 8644, 18580, 18581, 18582].includes(port)) return port;
  }
}

const POPPLER_TOOLS = ["pdftotext", "pdfinfo"];

/**
 * A folder holding a pdftotext and a pdfinfo that fail and leave a mark when
 * run. Put first on the API's PATH it stands in for a machine without Poppler
 * (a CI runner, a fresh Mac) on any machine, including a runner that has the
 * real tools in /usr/bin beside python3, where they cannot be taken off PATH.
 * @param {string} home @returns {{ dir: string, mark: string }}
 */
function brokenPoppler(home) {
  const dir = join(home, "no-poppler");
  const mark = join(home, "poppler-was-run");
  mkdirSync(dir);
  for (const tool of POPPLER_TOOLS) {
    writeFileSync(join(dir, tool), `#!/bin/sh\necho ${tool} >> '${mark}'\nexit 127\n`);
    chmodSync(join(dir, tool), 0o755);
  }
  return { dir, mark };
}

/** The folder a shell would run each Poppler tool from on this PATH. @param {string} path */
function popplerFolders(path) {
  const dirs = path.split(":").filter(Boolean);
  return POPPLER_TOOLS.map((tool) => dirs.find((dir) => existsSync(join(dir, tool))) ?? "");
}

/** @param {string} url @param {number} ms */
async function waitForHealth(url, ms) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await new Promise((done) => setTimeout(done, 250))) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok) return true;
    } catch {
      /* not listening yet */
    }
  }
  return false;
}

/** @param {string} timeZone */
async function samplePass(timeZone) {
  const home = mkdtempSync(join(tmpdir(), "jb-rc8-sample-"));
  const tmp = join(home, "tmp");
  mkdirSync(tmp);
  const ports = { api: await freePort(), dashboard: await freePort(), worker: await freePort() };
  const egressLog = join(home, "egress.jsonl");
  /** @type {string[]} */
  const proxied = [];
  const proxy = await startEgressProxy((attempt) => proxied.push(`${attempt.method} ${attempt.target}`));
  const appEnv = childBaseEnv({ TZ: timeZone, LANG: "C" }, tmp);
  const poppler = brokenPoppler(home);
  const baseEnv = {
    ...appEnv,
    PATH: `${poppler.dir}:${appEnv.PATH}`,
    ...proxyEnv(proxy.url),
    NODE_OPTIONS: `--import=${SERVER_FENCE}`,
    [EGRESS_LOG_ENV]: egressLog,
    [ALLOWED_PORTS_ENV]: [ports.dashboard, ports.api, ports.worker, Number(new URL(proxy.url).port)].join(","),
  };
  const spec = resolveScraperEnv({
    appRoot: REPO_ROOT, home, execPath: process.execPath, desktop: true,
    desktopVersion: "0.0.0", desktopBuild: "sample-fact-check", ports, baseEnv,
  });
  const api = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  api.stdout.on("data", (chunk) => { output += chunk; });
  api.stderr.on("data", (chunk) => { output += chunk; });
  try {
    assert.equal(spec.env.TZ, timeZone);
    assert.deepEqual(popplerFolders(spec.env.PATH), [poppler.dir, poppler.dir], "the only pdftotext and pdfinfo the API can run are the failing ones");
    assert.deepEqual(Object.keys(spec.env).filter((key) => LEAK.test(key)), [], "the API gets no key or drafting setting from this shell");
    assert.ok(await waitForHealth(`http://127.0.0.1:${ports.api}/health`, 60_000), `the API did not start:\n${output}`);
    const pass = await prepareInboxSample({ apiPort: ports.api, jobboredHome: spec.env.JOBBORED_HOME });
    const answer = await fetch(`http://127.0.0.1:${ports.api}/api/workflow/roles/${encodeURIComponent(INBOX_ROLE_ID)}?sheetId=${encodeURIComponent(INBOX_SHEET_ID)}`);
    const audit = (await answer.json())?.role?.applying?.audit ?? null;
    const popplerRuns = existsSync(poppler.mark) ? readFileSync(poppler.mark, "utf8").trim() : "";
    return { pass, audit, egress: existsSync(egressLog) ? readFileSync(egressLog, "utf8").trim() : "", proxied, popplerRuns };
  } finally {
    api.kill("SIGTERM");
    await new Promise((done) => (api.exitCode !== null || api.signalCode !== null ? done(null) : api.once("exit", done)));
    await proxy.close();
    rmSync(home, { recursive: true, force: true });
  }
}

for (const timeZone of ["UTC", "America/Chicago"]) {
  test(`RC-8's sample drafts and passes the fact check with TZ=${timeZone} and a scrubbed environment`, { timeout: 8 * 60_000 }, async () => {
    const { pass, audit, egress, proxied, popplerRuns } = await samplePass(timeZone);
    assert.equal(pass.ok, true, `${pass.detail}\naudit issues: ${JSON.stringify((audit?.issues || []).map((/** @type {any} */ issue) => [issue.code, issue.fileId]))}`);
    assert.equal(audit?.status, "verified");
    assert.deepEqual(audit?.issues ?? [], []);
    assert.deepEqual([...pass.files].sort(), ["coverLetter.docx", "coverLetter.html", "coverLetter.pdf", "resume.docx", "resume.html", "resume.pdf"]);
    assert.equal(popplerRuns, "", "the fact check read the PDFs itself and never ran Poppler");
    assert.equal(egress, "", "the API opened no socket outside the check ports");
    assert.deepEqual(proxied, [], "no subprocess sent a request outside");
  });
}
