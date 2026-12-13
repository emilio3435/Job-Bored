/**
 * Unit tests for RC-8's setup (W4-S6b, tests/release-check/inbox-pass.mjs)
 * and its wiring into the driver, the journey and the canary. No check
 * stack, no browser: a fake API on an ephemeral loopback port stands in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INBOX_ITEM_ID,
  INBOX_ROLE_ID,
  INBOX_SAMPLE,
  INBOX_SHEET_ID,
  NO_PDF_BROWSER,
  evidencePaths,
  pdfVerdict,
  prepareInboxSample,
  runProblems,
  writeSampleEvidence,
} from "./inbox-pass.mjs";
import { DISPOSABLE_AUTH, PIPELINE_HEADERS, sampleRows } from "./fixtures.mjs";
import { BREAKS as FENCE_BREAKS } from "./fence.mjs";
import { CASES } from "./canary.mjs";
import { SEAMS } from "./seams.mjs";
import { BREAKS, CHECKS, REPO_ROOT } from "../../scripts/desktop-release-check.mjs";
import { validateScrapeTarget } from "../../server/security-boundaries.mjs";
import { loadWorkflowEvidence } from "../../server/workflow-office-evidence.mjs";
import { DEFAULT_SETTINGS } from "../../server/autopilot-plan.mjs";
import { PDF_BROWSER_MISSING } from "../../server/materials-pdf.mjs";

test("RC-8 is a check of the driver, the journey has it, and its canary break is known to the driver and the fence", () => {
  // RC-8 comes right before RC-9, the packaged app-window check (W4-S5).
  assert.deepEqual(CHECKS.at(-2), { id: "RC-8", title: "Ready for your approval" });
  assert.equal(CHECKS.at(-1).id, "RC-9");
  const spec = readFileSync(join(REPO_ROOT, "tests", "release-check", "release-check.spec.mjs"), "utf8");
  assert.match(spec, /test\("RC-8 Ready for your approval"/);
  for (const tag of ["[RC-8:provider]", "[RC-8:documents]", "[RC-8:card]", "[RC-8:edit]", "[RC-8:fence]"]) assert.ok(spec.includes(tag), tag);
  assert.ok(BREAKS.includes("inbox-unregistered"));
  assert.deepEqual([...FENCE_BREAKS], [...BREAKS]);
  assert.deepEqual(CASES.find((c) => c.name === "inbox-unregistered")?.expect, [{ check: "RC-8", tag: "[RC-8:provider]" }]);
  const driver = readFileSync(join(REPO_ROOT, "scripts", "desktop-release-check.mjs"), "utf8");
  assert.match(driver, /await prepareInboxSample\(/, "the driver runs the inbox pass before the journey");
  assert.match(driver, /JOBBORED_RELEASE_CHECK_INBOX: JSON\.stringify\(inbox\)/, "the journey is told what the inbox pass found");
  assert.ok(SEAMS.inbox, "seams.mjs lists the inbox hooks");
  assert.equal(SEAMS.inbox.documentsTab, "drafts");
});

test("the sample role is the page's Cedar Relay row: same link, same role id, same Sheet, and the run would choose it", () => {
  assert.equal(INBOX_SHEET_ID, DISPOSABLE_AUTH.sheetId);
  const col = (/** @type {string} */ h) => PIPELINE_HEADERS.indexOf(h);
  const row = sampleRows().find((r) => r[col("Company")] === INBOX_SAMPLE.company);
  assert.ok(row);
  assert.equal(row[col("Link")], INBOX_SAMPLE.link);
  assert.equal(row[col("Status")], INBOX_SAMPLE.stage);
  assert.equal(row[col("Title")], INBOX_SAMPLE.title);
  assert.ok(Number(row[col("Fit Score")]) >= DEFAULT_SETTINGS.fitThreshold);
  // role-workflow.js roleIdFor: "posting:" + the normalized link; it is already canonical.
  assert.equal(new URL(INBOX_SAMPLE.link).toString(), INBOX_SAMPLE.link);
  assert.equal(INBOX_ROLE_ID, `posting:${INBOX_SAMPLE.link}`);
  assert.equal(INBOX_ITEM_ID, `application:${INBOX_ROLE_ID}`);
});

test("the app refuses to read the sample link from the server, so the run requests no employer page", () => {
  const target = validateScrapeTarget(INBOX_SAMPLE.link);
  assert.equal(target.ok, false);
});

test("sample evidence lands in the check HOME, the API's evidence reader accepts it, and the owner's ~/.jobbored is refused", async () => {
  const home = mkdtempSync(join(tmpdir(), "rc8-evidence-"));
  try {
    const paths = writeSampleEvidence(join(home, ".jobbored"), { realHome: "/nonexistent-owner-home" });
    assert.deepEqual(paths, evidencePaths(join(home, ".jobbored")));
    for (const p of Object.values(paths)) assert.ok(existsSync(p), p);
    const evidence = await loadWorkflowEvidence({ contentPath: paths.content, ledgerPath: paths.ledger, stylePath: paths.style });
    assert.ok(evidence?.version, "loadWorkflowEvidence found an approved evidence version");
    assert.throws(() => writeSampleEvidence(join(home, ".jobbored"), { realHome: home }), /owner's ~\/\.jobbored/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pdfVerdict: no browser for PDF is a failure with that reason, never a pass; a found browser is named", () => {
  const missing = pdfVerdict({ pdfEngine: "unavailable", pdfBrowser: null, pdfDetail: PDF_BROWSER_MISSING });
  assert.equal(missing.ok, false);
  assert.ok(missing.detail.startsWith(NO_PDF_BROWSER), missing.detail);
  const broken = pdfVerdict({ pdfEngine: "unavailable", pdfBrowser: null, pdfDetail: "the browser did not launch" });
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /^documents not written: the PDF browser did not start/);
  const ok = pdfVerdict({ pdfEngine: "ok", pdfBrowser: { name: "Google Chrome", source: "installed" } });
  assert.deepEqual([ok.ok, ok.browser], [true, "Google Chrome"]);
});

test("runProblems: only a finished run that made the role ready, with PDF files in a ready inbox item, passes", () => {
  const detail = { run: { state: "finished" }, roles: [{ roleId: INBOX_ROLE_ID, outcome: "documents_ready", detail: "" }] };
  const item = { itemId: INBOX_ITEM_ID, state: "ready", packet: { files: [{ kind: "resume", format: "pdf" }] } };
  assert.deepEqual(runProblems(detail, { items: [item] }), []);
  assert.match(runProblems({ ...detail, roles: [] }, { items: [item] }).join(), /did not choose/);
  assert.match(runProblems({ ...detail, roles: [{ roleId: INBOX_ROLE_ID, outcome: "researched", detail: "no PDF" }] }, { items: [item] }).join(), /researched/);
  assert.match(runProblems(detail, { items: [] }).join(), /does not list/);
  assert.match(runProblems(detail, { items: [{ ...item, state: "failed", problem: { message: "x" } }] }).join(), /as failed/);
  assert.match(runProblems(detail, { items: [{ ...item, packet: { files: [{ kind: "resume", format: "html" }] } }] }).join(), /no PDF/);
  assert.match(runProblems({ ...detail, run: { state: "running" } }, { items: [item] }).join(), /not finished/);
});

/** A fake check API: the probe answers as given and records every other request. */
async function fakeApi(probe) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/workflow/autopilot/health/probe") return res.end(JSON.stringify(probe));
    res.statusCode = 500;
    res.end("{}");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", () => done(undefined)));
  return { port: /** @type {any} */ (server.address()).port, seen, close: () => new Promise((done) => server.close(() => done(undefined))) };
}

test("prepareInboxSample: with no browser for PDF it stops before pasting or running and says so", async () => {
  const api = await fakeApi({ ok: true, evidence: "ok", pdfEngine: "unavailable", pdfBrowser: null, pdfDetail: PDF_BROWSER_MISSING });
  const home = mkdtempSync(join(tmpdir(), "rc8-nopdf-"));
  try {
    const result = await prepareInboxSample({ apiPort: api.port, jobboredHome: join(home, ".jobbored") });
    assert.equal(result.ok, false);
    assert.ok(result.detail.startsWith(NO_PDF_BROWSER), result.detail);
    assert.equal(result.pdfBrowser, "");
    assert.deepEqual(api.seen, ["POST /api/workflow/autopilot/health/probe"]);
  } finally {
    await api.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("prepareInboxSample: evidence the API cannot see fails the pass", async () => {
  const api = await fakeApi({ ok: true, evidence: "missing", pdfEngine: "ok", pdfBrowser: { name: "Google Chrome", source: "installed" } });
  const home = mkdtempSync(join(tmpdir(), "rc8-noev-"));
  try {
    const result = await prepareInboxSample({ apiPort: api.port, jobboredHome: join(home, ".jobbored") });
    assert.equal(result.ok, false);
    assert.match(result.detail, /résumé facts/);
  } finally {
    await api.close();
    rmSync(home, { recursive: true, force: true });
  }
});
