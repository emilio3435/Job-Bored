/**
 * RC-8's setup (W4-S6b): one real application in the check stack, made the
 * way the owner makes one, before the browser journey starts.
 *
 *   1. Sample résumé facts go into the check HOME's profile folder (the
 *      synthetic Office V3 evidence the workflow preview uses). The API reads
 *      them per request, so writing them after the stack started is enough.
 *   2. The PDF engine is checked through the app's own probe route
 *      (POST /api/workflow/autopilot/health/probe). Without a browser for PDF
 *      no documents can be written, and RC-8 fails with that reason.
 *   3. One sample posting is pasted for a sample row through the app's own
 *      workflow API (a "research" action with a description), so the real
 *      research step builds the dossier.
 *   4. A manual prepare run is started (POST /api/workflow/autopilot/runs)
 *      and the driver waits for the real drafting and checks to finish.
 *   5. The inbox must then list that role as ready, with PDF files.
 *
 * The sample row's link is on a .localhost name on purpose: the product never
 * reads a local or private address from the server (validateScrapeTarget), so
 * neither the research step nor the application-form check sends a request
 * to an employer, in source mode or in the packaged app (whose servers the
 * driver cannot fence). The form check therefore stops at "missing posting"
 * and the role is offered as "Use these documents".
 *
 * Test code only: never staged, never packaged.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EVIDENCE_DIR = join(REPO_ROOT, "tests", "fixtures", "workflow-preview");

/** The Sheet id the staged session uses (hermetic-harness DISPOSABLE_AUTH). */
export const INBOX_SHEET_ID = "hermetic-sheet-id-1234567890";

/** The sample row the run prepares. It is a Researching row in fixtures.mjs. */
export const INBOX_SAMPLE = Object.freeze({
  company: "Cedar Relay",
  title: "Revenue Operations Lead",
  stage: "Researching",
  fit: 8,
  link: "https://careers.cedar-relay.localhost/jobs/revenue-operations-lead",
});

/** The page's role id for a Sheet link (role-workflow.js roleIdFor). The link above is already in canonical form. */
export const INBOX_ROLE_ID = `posting:${INBOX_SAMPLE.link}`;
/** The inbox item id the page and the server share (server/inbox-model.mjs). */
export const INBOX_ITEM_ID = `application:${INBOX_ROLE_ID}`;

/** What the owner would paste: a full posting, written to overlap the sample résumé facts. */
export const PASTED_POSTING = `Cedar Relay is hiring a Revenue Operations Lead to make weekly pipeline and campaign results easier to explain to sales, marketing and finance. This is a fully remote role in the United States.

What you will do
- Build weekly campaign attribution and reporting for the revenue team.
- Review paid search campaigns and explain conversion trends to marketing leads.
- Extend Google Sheets automation and reconcile weekly reporting data across teams.
- Keep forecast and pipeline dashboards accurate and documented.

Requirements
- Several years of experience in marketing or revenue analytics.
- Strong spreadsheet skills, including automation of recurring reports.
- Clear written explanations of trends for non-specialists.

Preferred qualifications
- Experience in customer acquisition reporting.`;

/** The reason RC-8 must give when no browser for PDF exists (task W4-8). */
export const NO_PDF_BROWSER = "documents not written: no browser for PDF";

const RUN_TIMEOUT_MS = 6 * 60_000;
const RESEARCH_TIMEOUT_MS = 60_000;
const ACTIVE = new Set(["queued", "running"]);

/**
 * Where the API reads approved evidence, relative to JOBBORED_HOME
 * (server/workflow-api.mjs approvedSourcePaths).
 * @param {string} jobboredHome
 */
export function evidencePaths(jobboredHome) {
  const profile = join(jobboredHome, "profile");
  return {
    content: join(profile, "editorial-content.json"),
    ledger: join(profile, "editorial-claims.json"),
    style: join(profile, "JobBored-Office-V3-Style.md"),
  };
}

/**
 * Step 1: copy the synthetic résumé facts into the check HOME. Only a folder
 * inside a throwaway HOME is ever written; a path under the owner's real
 * ~/.jobbored is refused.
 * @param {string} jobboredHome
 * @param {{ realHome?: string }} [options]
 */
export function writeSampleEvidence(jobboredHome, { realHome = process.env.HOME || "" } = {}) {
  const target = resolve(jobboredHome);
  if (realHome && target === resolve(realHome, ".jobbored")) {
    throw new Error("refusing to write sample evidence into the owner's ~/.jobbored");
  }
  const paths = evidencePaths(target);
  mkdirSync(dirname(paths.content), { recursive: true, mode: 0o700 });
  copyFileSync(join(EVIDENCE_DIR, "content.json"), paths.content);
  copyFileSync(join(EVIDENCE_DIR, "ledger.json"), paths.ledger);
  copyFileSync(join(EVIDENCE_DIR, "style.md"), paths.style);
  return paths;
}

/**
 * The PDF engine verdict from the probe answer, in RC-8's words.
 * @param {any} health the probe route's JSON
 * @returns {{ ok: boolean, detail: string, browser: string }}
 */
export function pdfVerdict(health) {
  const browser = health?.pdfBrowser?.name ? String(health.pdfBrowser.name) : "";
  if (health?.pdfEngine === "ok") return { ok: true, detail: `PDF files with ${browser || "an unnamed browser"} (${health.pdfBrowser?.source || "unknown source"})`, browser };
  const why = String(health?.pdfDetail || "");
  if (/Install Google Chrome/i.test(why) || health?.pdfEngine === undefined) {
    return { ok: false, detail: `${NO_PDF_BROWSER}${why ? ` (${why})` : ""}`, browser };
  }
  return { ok: false, detail: `documents not written: the PDF browser did not start (${why || health?.pdfEngine})`, browser };
}

/**
 * Whether the run made the sample role ready: its outcome and the inbox item.
 * @param {any} detail GET /api/workflow/autopilot/runs/:id
 * @param {any} inbox GET /api/workflow/inbox
 * @returns {string[]} problems; empty when RC-8 has a real card to look for
 */
export function runProblems(detail, inbox) {
  const problems = [];
  const role = (detail?.roles || []).find((/** @type {any} */ r) => r.roleId === INBOX_ROLE_ID);
  if (!role) problems.push("the run did not choose the sample role");
  else if (role.outcome !== "ready" && role.outcome !== "documents_ready") problems.push(`the run left the sample role ${role.outcome}: ${role.detail || "no detail"}`);
  if (detail?.run?.state !== "finished") problems.push(`the run is ${detail?.run?.state || "missing"}, not finished`);
  const item = (inbox?.items || []).find((/** @type {any} */ i) => i.itemId === INBOX_ITEM_ID);
  if (!item) problems.push("the inbox does not list the sample role");
  else {
    if (item.state !== "ready") problems.push(`the inbox lists the sample role as ${item.state}${item.problem ? ` (${item.problem.message})` : ""}`);
    const pdfs = (item.packet?.files || []).filter((/** @type {any} */ f) => f.format === "pdf");
    if (!pdfs.length) problems.push("the sample role has no PDF files");
  }
  return problems;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown, timeoutMs?: number }} [init]
 */
async function call(url, { method = "GET", body, timeoutMs = 20_000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/**
 * Steps 1 to 5 against a running check stack. Never throws: every outcome is
 * a verdict the report shows.
 * @param {{ apiPort: number, jobboredHome: string, log?: (line: string) => void }} options
 * @returns {Promise<{ ok: boolean, detail: string, pdfBrowser: string, runId: string, itemId: string, roleId: string, files: string[] }>}
 */
export async function prepareInboxSample({ apiPort, jobboredHome, log = () => {} }) {
  const api = `http://127.0.0.1:${apiPort}`;
  const result = { ok: false, detail: "", pdfBrowser: "", runId: "", itemId: INBOX_ITEM_ID, roleId: INBOX_ROLE_ID, files: /** @type {string[]} */ ([]) };
  const fail = (/** @type {string} */ detail) => ({ ...result, ok: false, detail });
  try {
    writeSampleEvidence(jobboredHome);
    log("inbox: sample résumé facts written into the check HOME");

    const probe = await call(`${api}/api/workflow/autopilot/health/probe`, { method: "POST", body: {}, timeoutMs: 60_000 });
    if (probe.status !== 200) return fail(`the PDF engine probe answered ${probe.status}`);
    if (probe.json?.evidence !== "ok") return fail("the API did not see the sample résumé facts");
    const pdf = pdfVerdict(probe.json);
    result.pdfBrowser = pdf.browser;
    log(`inbox: ${pdf.detail}`);
    if (!pdf.ok) return fail(pdf.detail);

    const row = {
      roleId: INBOX_ROLE_ID, title: INBOX_SAMPLE.title, company: INBOX_SAMPLE.company, url: INBOX_SAMPLE.link,
      stage: INBOX_SAMPLE.stage, fitScore: INBOX_SAMPLE.fit, favorite: false, dateFound: new Date().toISOString().slice(0, 10),
      dismissed: false, location: "Remote", source: "Release check sample",
    };
    const sent = await call(`${api}/api/workflow/autopilot/candidates`, { method: "PUT", body: { sheetId: INBOX_SHEET_ID, rows: [row] } });
    if (sent.status !== 200) return fail(`the API refused the sample row (${sent.status})`);

    // The owner's paste: a research action with the posting's text.
    const pasted = await call(`${api}/api/workflow/actions`, {
      method: "POST",
      body: {
        sheetId: INBOX_SHEET_ID, roleId: INBOX_ROLE_ID, actionId: `rc8-paste-${Date.now().toString(36)}`, type: "research",
        role: { title: INBOX_SAMPLE.title, company: INBOX_SAMPLE.company, url: INBOX_SAMPLE.link, stage: INBOX_SAMPLE.stage },
        input: { description: PASTED_POSTING },
      },
    });
    if (pasted.status !== 200) return fail(`the API refused the pasted posting (${pasted.status}: ${pasted.json?.error || ""})`);
    const roleUrl = `${api}/api/workflow/roles/${encodeURIComponent(INBOX_ROLE_ID)}?sheetId=${encodeURIComponent(INBOX_SHEET_ID)}`;
    let role = null;
    for (const deadline = Date.now() + RESEARCH_TIMEOUT_MS; Date.now() < deadline; await sleep(250)) {
      role = (await call(roleUrl)).json?.role ?? null;
      if (role && !ACTIVE.has(role.jobs?.research?.status ?? "")) break;
    }
    if (role?.dossier?.status !== "ready") return fail(`research did not finish: ${role?.dossier?.reason || role?.jobs?.research?.error || role?.jobs?.research?.status || "no dossier"}`);
    log("inbox: research built the dossier from the pasted posting");

    const started = await call(`${api}/api/workflow/autopilot/runs`, { method: "POST", body: { trigger: "manual", sheetId: INBOX_SHEET_ID }, timeoutMs: 60_000 });
    const runId = started.json?.run?.id;
    if (!runId) return fail(`the prepare run did not start: ${started.json?.reason || started.json?.error || started.status}`);
    result.runId = runId;
    log(`inbox: prepare run ${runId} started`);
    let detail = null;
    for (const deadline = Date.now() + RUN_TIMEOUT_MS; Date.now() < deadline; await sleep(1_000)) {
      detail = (await call(`${api}/api/workflow/autopilot/runs/${encodeURIComponent(runId)}`)).json;
      if (detail?.run && detail.run.state !== "running") break;
    }
    const inbox = (await call(`${api}/api/workflow/inbox?sheetId=${encodeURIComponent(INBOX_SHEET_ID)}`)).json;
    const problems = runProblems(detail, inbox);
    const item = (inbox?.items || []).find((/** @type {any} */ i) => i.itemId === INBOX_ITEM_ID);
    result.files = (item?.packet?.files || []).map((/** @type {any} */ f) => `${f.kind}.${f.format}`);
    if (problems.length) return fail(problems.join("; "));
    return { ...result, ok: true, detail: `run ${runId}: ${detail.run.message} Files: ${result.files.join(", ")}. ${pdf.detail}.` };
  } catch (err) {
    return fail(`the inbox setup stopped: ${/** @type {Error} */ (err).message}`);
  }
}
