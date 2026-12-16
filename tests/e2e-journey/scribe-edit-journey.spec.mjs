/**
 * scribe-edit-journey.spec.mjs — EDITOR lane Q1: the Scribe v2 desk, end to
 * end, against the live B2 routes (no `?scribe-api=stub`), plus ASTRA-01/02/03
 * persisted proposal recovery and partial-save contracts.
 *
 * Companion specs split out for balanced CI sharding:
 *   - tests/e2e-journey/scribe-edit-manual.spec.mjs   (manual edits, locks, selection)
 *   - tests/e2e-journey/scribe-edit-keyboard.spec.mjs (keyboard nav, retries, locks)
 */

import { test, expect } from "@playwright/test";
import {
  DISPOSABLE_AUTH,
  HERMETIC_APPLICATION_SLUG,
  installHermeticNetworkFence,
  installScribeEditApi,
  stageSignedInDisposableAuth,
  startHermeticApp,
} from "../e2e-fixtures/hermetic-harness.mjs";
import { renderDocument } from "../../server/materials-render.mjs";
import { applyOps, deriveNodes } from "../../server/materials-nodes.mjs";
import {
  DRAFTED,
  FAMILY,
  MODEL,
  OPS,
  SCRP_OP,
  manifest,
  realDesk,
} from "./_scribe-edit-helpers.mjs";

let app = null;
let api = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterEach(async () => {
  await api?.close();
  api = null;
});

test.afterAll(async () => {
  if (app) await app.close();
});

async function bootSignedIn(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl, pipelineStartsWithJob: true });
  const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  api = await installScribeEditApi(page, {
    slug: HERMETIC_APPLICATION_SLUG,
    render: renderDocument,
    applyOps,
    nodesOf: deriveNodes,
    manifest,
    runs: [
      { runId: "run-00", createdAt: hoursAgo(72), source: "draft", label: "Drafted", model: DRAFTED },
      { runId: "run-01", createdAt: hoursAgo(2), source: "edit", prompt: "Shorter summary", model: MODEL },
    ],
  });
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await expect(page.locator("#dashboard")).toBeVisible();
  return fence;
}

async function openResumeEdit(page) {
  await page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /Pipeline/ }).click();
  const column = page.getByRole("region", { name: "Discovered column" });
  const expand = column.getByRole("button", { name: "Expand Discovered" });
  if (await expand.count()) await expand.click();
  await page.locator(".pipe-sticker", { hasText: "Platform Engineer" }).click();
  const row = page.locator('[data-region="role"] .brief-materials [data-doc="resume"]');
  await expect(row).toBeVisible();
  return row.getByRole("button", { name: "Edit" });
}

const posted = (path) => api.calls.filter((c) => c.method === "POST" && c.path === path);

/** Send from the composer and wait until the browser holds the stream open. */
async function sendAndOpenStream(page, composer, text) {
  const before = api.proposals.length;
  if (text !== null) await composer.fill(text);
  await composer.press("Enter");
  await expect.poll(() => api.proposals.length).toBe(before + 1);
  const id = api.proposals[before].id;
  await api.streamOpened(id);
  return id;
}

/** Review keys work only outside text fields: put focus on the document,
 *  where F6 would take it. */
async function focusDocument(desk) {
  await desk.locator(".scribe__docscroll").focus();
}

test("should take a resume from Edit through review, save, stop, compare and bring back", async ({ page }) => {
  const fence = await bootSignedIn(page);
  await expect(page.locator("jb-scribe")).toHaveCount(0);
  const edit = await openResumeEdit(page);
  await edit.click({ force: true });

  /* The desk mounts on the real render of the current run. */
  const desk = page.getByRole("dialog", { name: "Scribe" });
  await expect(desk).toBeVisible();
  const frame = page.frameLocator("jb-scribe .scribe__docscroll iframe");
  await expect(frame.locator(`[data-doc="resume"][data-family="${FAMILY}"]`)).toHaveCount(1);
  await expect(frame.locator('[data-node="b:acme:c14"]')).toContainText("built a weekly dashboard");
  await expect(desk.getByRole("region", { name: /^Resume, version 1/ })).toHaveAttribute("aria-busy", "false");
  expect(api.calls.some((c) => c.method === "GET" && c.path === "/versions?doc=resume")).toBe(true);
  expect(posted("/preview")[0].body).toMatchObject({ doc: "resume", baseRunId: "run-01" });

  /* A chip fills the composer and sends nothing. */
  const composer = desk.getByRole("textbox", { name: "Ask Scribe for a change" });
  await desk.getByRole("button", { name: "Punchier" }).click();
  await expect(composer).toHaveValue("Punchier");
  expect(posted("/edits"), "a chip never sends").toEqual([]);

  /* Send. The line starts at Reading and waits for the server. */
  const id = await sendAndOpenStream(page, composer, "Make the summary punchier");
  expect(posted("/edits")[0].body).toMatchObject({ doc: "resume", baseRunId: "run-01", instruction: "Make the summary punchier", lockFacts: true });
  const stage = desk.locator(".scribe__stage-short");
  await expect(stage).toHaveText("Reading resume");
  await expect(desk.getByRole("region", { name: /^Resume/ })).toHaveAttribute("aria-busy", "true");
  await page.waitForTimeout(800);
  await expect(stage, "no progress without a server event").toHaveText("Reading resume");

  api.emit(id, "stage", { stage: "reading" });
  api.emit(id, "stage", { stage: "drafting" });
  await expect(stage).toHaveText("Drafting edits");
  api.emit(id, "stage", { stage: "checking", done: 1, total: 4 });
  await expect(stage).toHaveText("Checking facts (1/4)");

  /* Each validated op is marked as it arrives, while the run is still busy. */
  api.emit(id, "op", { op: OPS.o1 });
  await expect(frame.locator('[data-scribe-id="o1"] ins')).toContainText("reduced them");
  await expect(stage).toHaveText("Checking facts (1/4)");
  for (const key of ["o2", "o3", "o4"]) api.emit(id, "op", { op: OPS[key] });
  await expect(frame.locator("[data-scribe-id]")).toHaveCount(4);

  /* A locked fact comes back blocked, in words. */
  api.emit(id, "blocked", { op: { opId: "o5", op: "replace", node: "stmt", text: "Cut fulfillment delays by half." }, reason: "locked", detail: "38%" });
  const log = desk.getByRole("log", { name: "Conversation with Scribe" });
  await expect(log).toContainText("Blocked: that would change a locked fact.");

  api.emit(id, "stage", { stage: "measuring" });
  await expect(stage).toHaveText("Measuring length");
  api.emit(id, "proposal", { summary: { changes: 4, removals: 1, wordsDelta: 2, lossPct: 9, pages: 1, unverified: 1 } });
  api.emit(id, "done", { status: "ready" });
  api.end(id);
  await expect(log).toContainText("4 suggested changes");
  await expect(desk.getByRole("region", { name: /^Resume/ })).toHaveAttribute("aria-busy", "false");

  /* j/k move, a/r decide the focused change. Reading order: o1 o2 o3 o4. */
  const rail = desk.locator(".scribe__rail");
  const note = (op) => rail.locator(`.scribe__mm[data-op="${op}"]`);
  const focusedOp = () => rail.locator('.scribe__mm[data-focus="true"]').getAttribute("data-op");
  await focusDocument(desk);
  await page.keyboard.press("j");
  await expect.poll(focusedOp).toBe("o1");
  await page.keyboard.press("a");
  await expect(note("o1")).toHaveAttribute("data-state", "accepted");
  await expect(frame.locator('[data-scribe-id="o1"]')).toHaveAttribute("data-scribe-state", "accepted");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect.poll(focusedOp).toBe("o3");
  await page.keyboard.press("k");
  await expect.poll(focusedOp).toBe("o2");
  await page.keyboard.press("j");
  await page.keyboard.press("r");
  await expect(note("o3")).toHaveAttribute("data-state", "rejected");

  /* Accept all takes the verified change and leaves the Unverified one. */
  await expect(note("o2")).toContainText("Not in your saved facts — confirm before accepting. Contoso");
  await desk.getByRole("button", { name: "Accept all verified" }).click();
  await expect(note("o4")).toHaveAttribute("data-state", "accepted");
  await expect(note("o2")).toHaveAttribute("data-state", "pending");

  /* Save posts exactly the accepted ops; the list and the preview move on. */
  await desk.getByRole("button", { name: "Save as v2 (2 accepted)" }).click();
  await expect(log).toContainText("Saved as v2");
  const accepted = api.calls.find((c) => c.method === "POST" && c.path === `/edits/${id}/accept`);
  expect(accepted.body).toEqual({ accept: ["o1", "o4"], confirmUnverified: [] });
  await desk.getByRole("tab", { name: "Versions" }).click();
  const versions = desk.getByRole("list", { name: "Resume versions, newest first" });
  await expect(versions.getByRole("listitem")).toHaveCount(3);
  await expect(versions.getByRole("listitem").first()).toContainText("v2");
  await expect(versions.getByRole("listitem").first()).toContainText("Make the summary punchier");
  await expect.poll(() => posted("/preview").at(-1)?.body?.baseRunId).toBe("run-02");
  await expect(frame.locator('[data-node="b:acme:c14"]')).toContainText("reduced them through a weekly operations dashboard");
  await expect(frame.locator('[data-node="line:beta"]')).toContainText("cleared exceptions within one shift");
  await expect(frame.locator("body")).not.toContainText("Contoso");
  await expect(frame.locator("[data-scribe-id]")).toHaveCount(0);

  /* Stop mid-proposal keeps what the server validated, marked partial. */
  await desk.getByRole("tab", { name: "Chat" }).click();
  await desk.getByRole("button", { name: "Shorter" }).click();
  const stopId = await sendAndOpenStream(page, composer, null);
  expect(posted("/edits")[1].body).toMatchObject({ instruction: "Shorter", baseRunId: "run-02" });
  api.emit(stopId, "stage", { stage: "drafting" });
  api.emit(stopId, "op", { op: { opId: "s1", op: "replace", node: "b:acme:c19", text: "Documented the handoff and trained new coordinators.", flags: [], facts: [] } });
  api.holdForStop(stopId, [{ opId: "s2", op: "replace", node: "tool:Analytics", text: "SQL, Spreadsheets, Dashboards", flags: [], facts: [] }]);
  await expect(frame.locator('[data-scribe-id="s1"]')).toHaveCount(1);
  await desk.locator('[data-scribe="stop"]').click();
  await expect(log).toContainText("Stopped.");
  expect(posted(`/edits/${stopId}/stop`)).toHaveLength(1);
  await expect(rail.locator(".scribe__mm")).toHaveCount(2);
  await expect(note("s2"), "the stop reply's late op joins the review").toHaveCount(1);
  await expect(rail.getByRole("button", { name: /^Accept / })).toHaveCount(2);
  await desk.getByRole("button", { name: "Reject all" }).click();
  await desk.locator('[data-review="discard"]').click();
  await expect(log).toContainText("Discarded.");
  expect(api.calls.some((c) => c.method === "DELETE" && c.path === `/edits/${stopId}`)).toBe(true);

  /* `c` opens Compare: previous and current side by side, read-only. */
  await focusDocument(desk);
  await page.keyboard.press("c");
  const compare = desk.getByRole("region", { name: /^Comparing resume v1 with v2\./ });
  await expect(compare).toBeVisible();
  await expect(compare.locator(".scribe__compare-item ins").first()).toBeVisible();
  await expect(compare).toContainText("reduced them");
  await expect(compare.getByRole("button", { name: /accept|reject/i })).toHaveCount(0);
  const [a, b] = await Promise.all([
    compare.locator(".scribe__compare-fig--a .scribe__compare-sheet").boundingBox(),
    compare.locator(".scribe__compare-fig--b .scribe__compare-sheet").boundingBox(),
  ]);
  expect(a.x + a.width, "A sits left of B at 1440").toBeLessThanOrEqual(b.x);
  await page.keyboard.press("c");
  await expect(desk.locator(".scribe__compare")).toBeHidden();

  /* Bring back appends; every version survives. */
  await desk.getByRole("tab", { name: "Versions" }).click();
  await desk.getByRole("button", { name: "Bring back v0 as a new version" }).click();
  await desk.getByRole("group", { name: "Bring back v0" }).getByRole("button", { name: "Bring back as v3" }).click();
  await expect(versions.getByRole("listitem")).toHaveCount(4);
  await expect(versions.getByRole("listitem").first()).toContainText("Brought back from v0");
  for (const n of ["v2", "v1", "v0"]) await expect(versions).toContainText(n);
  expect(posted("/versions/run-00/restore")).toHaveLength(1);
  expect(api.runs.map((r) => r.runId)).toEqual(["run-00", "run-01", "run-02", "run-03"]);
  expect(api.calls.filter((c) => c.method === "DELETE" && !c.path.startsWith("/edits/")), "nothing is ever deleted").toEqual([]);
  await expect(frame.locator('[data-node="stmt"]')).toContainText("tracked fulfillment delays");

  /* Esc closes the desk and hands focus back to Edit. */
  await page.keyboard.press("Escape");
  await expect(page.locator("jb-scribe")).toHaveCount(0);
  await expect(edit).toBeFocused();
  expect(fence.unexpectedExternal).toEqual([]);
  expect(app.hostRequests).toEqual([]);
});

for (const which of ['resume', 'cover_letter']) {
  for (const action of ['close', 'switch', 'resubmit']) {
    test(`SCRP-F21 ASTRA-01 ${which} ${action} recovers a real persisted proposal`, async ({ page }) => {
      const t = await realDesk(app, page, which);
      try {
        await t.send(); await t.ready();
        const id = await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.proposal.id);
        if (action === 'close') { await t.desk.getByRole('button', { name: 'Close Scribe' }).click(); await t.open(); await t.ready(); }
        if (action === 'switch') {
          await t.desk.getByRole('tab', { name: which === 'resume' ? 'Cover letter' : 'Resume', exact: true }).click();
          await expect(t.desk.locator('.scribe__recover')).toContainText('suggested changes waiting');
          await t.send('A second request'); await expect(t.composer).toHaveValue('A second request');
          await t.desk.locator('[data-action="review-request"]').click(); await t.ready();
        }
        if (action === 'resubmit') { await t.send('A second request'); await expect(t.composer).toHaveValue('A second request'); }
        expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.proposal.id)).toBe(id);
        expect(t.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits'))).toHaveLength(1);
        expect(t.calls.filter(c => c.method === 'DELETE')).toHaveLength(0);
        const response = await fetch(`${t.service.baseUrl}${t.pkg.path}/edits/open`);
        const body = await response.json(); expect(body.proposal.proposalId).toBe(id); expect(body.proposal.status).toBe('ready');
        expect(body.proposal.doc).toBe(which === 'resume' ? 'resume' : 'coverLetter');
        expect(t.fence.unexpectedExternal).toEqual([]);
      } finally { await t.service.close(); }
    });
  }
  for (const action of ['Stop', 'close', 'switch', 'new editor']) {
    test(`SCRP-F22 ASTRA-02 ${which} deferred POST then ${action} stops the late ID`, async ({ page }) => {
      const t = await realDesk(app, page, which);
      try {
        const hold = t.service.deferStart(); await t.send(); await hold.entered;
        expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.proposal.id)).toBe(null);
        if (action === 'Stop') { await t.desk.locator('[data-scribe="stop"]').click(); await expect(t.desk.locator('[data-scribe="stop"]')).toHaveText('Stopping…'); }
        if (action === 'close') await t.desk.getByRole('button', { name: 'Close Scribe' }).click();
        const sibling = which === 'resume' ? 'cover_letter' : 'resume';
        if (action === 'switch') await t.desk.getByRole('tab', { name: sibling === 'resume' ? 'Resume' : 'Cover letter', exact: true }).click();
        if (action === 'new editor') await t.open(sibling);
        hold.release();
        await expect.poll(() => t.calls.filter(c => c.path.endsWith('/stop')).length).toBe(1);
        await expect.poll(async () => (await (await fetch(`${t.service.baseUrl}${t.pkg.path}/edits/open`)).json()).proposal).toBe(null);
        expect(t.calls.filter(c => c.path.endsWith('/stream'))).toHaveLength(0);
        if (action === 'switch' || action === 'new editor') expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.proposal)).toBe(null);
        if (action === 'Stop') await expect(t.desk.locator('.scribe__log')).toContainText('Stopped. No changes suggested.');
        expect(t.fence.unexpectedExternal).toEqual([]);
      } finally { await t.service.close(); }
    });
  }
  test(`SCRP-F23 ASTRA-01 ${which} failed discard retains controls`, async ({ page }) => {
    const t = await realDesk(app, page, which);
    try {
      await t.send(); await t.ready();
      await page.route(`${t.service.baseUrl}/**/edits/*`, route => route.request().method() === 'DELETE' ? route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ error: 'Try again.', code: 'unavailable' }) }) : route.fallback());
      await t.desk.locator('[data-review="discard"]').click();
      await expect(t.desk.locator('.scribe__status')).toContainText('The suggested changes are still open.');
      await expect(t.desk.locator('[data-review="discard"]')).toBeVisible();
      await expect(t.desk.locator('[data-review="accept-all"]')).toBeVisible();
      expect((await (await fetch(`${t.service.baseUrl}${t.pkg.path}/edits/open`)).json()).proposal.status).toBe('ready');
    } finally { await t.service.close(); }
  });
  test(`SCRP-F24 ASTRA-03 ${which} real committed 503 saves text exactly once`, async ({ page }) => {
    const t = await realDesk(app, page, which);
    try {
      await page.evaluate(() => { globalThis.__scrpSaved = []; globalThis.addEventListener('jb:scribe:saved', e => globalThis.__scrpSaved.push(e.detail)); });
      await t.send(); await t.ready();
      await t.desk.locator('[data-review="accept-all"]').click(); await t.desk.locator('[data-review="save"]').click();
      await expect(t.desk.locator('.scribe__status')).toContainText('Text saved as v1. PDF unavailable — it’s rebuilt on your next save.');
      await expect(t.desk.locator('[data-review="save"]')).toHaveCount(0);
      await expect(t.desk.locator('.scribe__status-action')).toBeHidden();
      await expect(page.frameLocator('jb-scribe .scribe__frame').locator(`[data-node="${SCRP_OP[which].node}"]`)).toHaveText(SCRP_OP[which].text);
      expect(await page.evaluate(() => globalThis.__scrpSaved.length)).toBe(1);
      expect(t.calls.filter(c => c.path.endsWith('/accept'))).toHaveLength(1);
      const listing = await (await fetch(`${t.service.baseUrl}${t.pkg.path}/versions?doc=${which}`)).json();
      expect(listing.versions).toHaveLength(2); expect(listing.versions[0].n).toBe(1);
      const sibling = which === 'resume' ? 'coverLetter' : 'resume';
      const siblingListing = await (await fetch(`${t.service.baseUrl}${t.pkg.path}/versions?doc=${sibling}`)).json();
      const model = await (await fetch(`${t.service.baseUrl}${t.pkg.path}/versions/${siblingListing.currentRunId}/model`)).json();
      expect(model.model.documents[sibling]).toEqual(t.pkg.model.documents[sibling]);
      expect(siblingListing.versions).toHaveLength(1);
    } finally { await t.service.close(); }
  });
  test(`SCRP-F25 ASTRA-03 ${which} ordinary 503 stays unsaved and retryable`, async ({ page }) => {
    const t = await realDesk(app, page, which);
    try {
      await t.send(); await t.ready();
      await page.route(`${t.service.baseUrl}/**/accept`, route => route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ error: 'Unavailable.', code: 'provider_failed' }) }));
      await t.desk.locator('[data-review="accept-all"]').click(); await t.desk.locator('[data-review="save"]').click();
      await expect(t.desk.locator('.scribe__status')).toContainText('The AI provider didn’t respond. Your document is unchanged.');
      await expect(t.desk.locator('[data-review="save"]')).toBeVisible();
      const listing = await (await fetch(`${t.service.baseUrl}${t.pkg.path}/versions?doc=${which}`)).json(); expect(listing.versions).toHaveLength(1);
    } finally { await t.service.close(); }
  });
}
