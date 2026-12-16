/* global document, innerWidth, DataTransfer, ClipboardEvent */
/**
 * scribe-edit-manual.spec.mjs — Scribe v2 manual block editing, selection
 * scoping, locked-fact refusals, conflict handling, and phone recovery.
 *
 * Split from tests/e2e-journey/scribe-edit-journey.spec.mjs for balanced CI
 * Playwright sharding.
 */

import { test, expect } from "@playwright/test";
import { startHermeticApp } from "../e2e-fixtures/hermetic-harness.mjs";
import { deriveNodes } from "../../server/materials-nodes.mjs";
import {
  MODEL,
  SCRP_OP,
  leaveBlock,
  realDesk,
  selectBlocks,
  typeBlock,
} from "./_scribe-edit-helpers.mjs";

let app = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  if (app) await app.close();
});

test('SCRP-F815 UX-FE-1 Dossier resume 375 preserves bullet layout during edit, retained blur/error and restored spans', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const h = await realDesk(app, page, 'resume', { model: MODEL });
  try {
    const frame = page.frameLocator('jb-scribe .scribe__frame');
    await expect(frame.locator('.sheet')).toHaveAttribute('data-family', 'dossier');
    const bullet = frame.locator('[data-node="b:acme:c14"]');
    const text = SCRP_OP.resume.text;
    const layout = () => bullet.evaluate(el => {
      const inner = el.ownerDocument;
      const style = inner.defaultView.getComputedStyle(el);
      const row = el.getBoundingClientRect();
      const spans = [...el.children].filter(child => child.tagName === 'SPAN');
      const range = inner.createRange(); range.selectNodeContents(spans.length ? spans[spans.length - 1] : el);
      return {
        spans: spans.length,
        rowWidth: row.width,
        textWidth: range.getBoundingClientRect().width,
        lines: parseFloat(style.height) / parseFloat(style.lineHeight),
        spanWidths: spans.map(span => span.getBoundingClientRect().width),
      };
    });
    const rendered = async () => {
      const box = await layout();
      expect(box.spans).toBe(2);
      expect(box.spanWidths[0]).toBeLessThan(box.rowWidth * 0.2);
      expect(box.spanWidths[1]).toBeGreaterThan(box.rowWidth * 0.75);
    };
    const plain = async () => {
      const box = await layout();
      expect(box.spans).toBe(0);
      expect(box.textWidth, 'plain bullet text must use the row rather than the ledger gutter').toBeGreaterThan(box.rowWidth * 0.6);
      expect(box.lines, 'a short bullet must not wrap into a tall gutter column').toBeLessThan(3);
      await expect(bullet).toHaveText(text);
    };
    const capture = state => h.desk.screenshot({ path: test.info().outputPath(`ux-fe-1-${state}.png`) });
    await rendered(); await capture('rendered');
    await bullet.dblclick(); await expect(bullet).toHaveAttribute('contenteditable', 'plaintext-only');
    await bullet.fill(text);
    await plain(); await capture('editing');
    await page.route(`${h.service.baseUrl}${h.pkg.path}/edits/manual`, route => route.fulfill({
      status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Example save failed.', code: 'fixture_failure' }),
    }), { times: 1 });
    await page.keyboard.press('Tab');
    await h.desk.locator('button[data-seg="doc"]').click();
    await expect(bullet).not.toHaveAttribute('data-scribe-editing');
    await plain(); await capture('blurred');
    await expect(h.desk.locator('.scribe__manual-state')).toContainText('Not saved. Your text is kept.', { timeout: 15000 });
    await plain(); await capture('error-kept');
    expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=resume`)).json()).versions).toHaveLength(1);
    await h.desk.locator('[data-manual="retry"]').click();
    await expect(h.desk.locator('.scribe__manual-state')).toContainText('Text saved as v1.', { timeout: 15000 });
    await expect(h.desk.locator('.scribe__docscroll')).toHaveAttribute('aria-busy', 'false');
    await expect(bullet).toHaveText(text);
    await rendered(); await capture('restored');
    expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=resume`)).json()).versions).toHaveLength(2);
    expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(2);
    expect(h.fence.unexpectedExternal).toEqual([]); expect(h.fence.hostPathRequests).toEqual(h.hostPathsAtOpen);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await h.service.close(); }
});

for (const which of ['resume', 'cover_letter']) {
  for (const width of [1440, 375]) {
    test(`SCRP-F43 GAP-02 ${which} ${width} substring, multi-block, keyboard, payload and stale refusal`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const h = await realDesk(app, page, which);
      try {
        const id = which === 'resume' ? 'b:acme:c14' : 'p:p3';
        const multi = which === 'resume' ? ['b:acme:c14', 'b:acme:c19'] : ['p:p2', 'p:p3'];
        await selectBlocks(page, multi); await expect(h.desk.locator('.scribe__scope')).toContainText('Selected: 2 blocks');
        await selectBlocks(page, [id], true);
        const toolbar = h.desk.locator('.scribe__selection-actions'); await expect(toolbar).toBeVisible();
        const buttons = toolbar.locator('button');
        await page.frameLocator('jb-scribe .scribe__frame').locator(`[data-node="${id}"]`).focus(); await page.keyboard.press('Tab'); await expect(buttons.first()).toBeFocused();
        await page.keyboard.press('Shift+Tab'); await expect(buttons.last()).toBeFocused();
        await page.keyboard.press('Tab'); await expect(buttons.first()).toBeFocused();
        await page.keyboard.press('Escape'); await expect(toolbar).toBeHidden();
        await expect(page.frameLocator('jb-scribe .scribe__frame').locator(`[data-node="${id}"]`)).toBeFocused();
        await selectBlocks(page, [id], true);
        if (width === 375) for (const box of await buttons.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) expect(box.height).toBeGreaterThanOrEqual(44);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const restored = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
        expect(restored.run.runId).toBeTruthy();
        const sibling = which === 'resume' ? 'cover_letter' : 'resume';
        await page.evaluate(doc => globalThis.JB_SCRIBE_V2.current().setDoc(doc), sibling);
        await page.evaluate(doc => globalThis.JB_SCRIBE_V2.current().setDoc(doc), which);
        await expect(h.desk.locator('.scribe__docscroll')).toHaveAttribute('aria-busy', 'false');
        expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.currentRunId)).toBe(restored.run.runId);
        if (width === 375) await h.desk.locator('[data-seg="chat"]').click();
        await h.send(); await expect(h.desk.locator('.scribe__status')).toContainText('Your selection changed. Select the text again.');
        expect(h.calls.filter(c => c.method === 'POST' && /\/edits$/.test(c.path))).toHaveLength(0);
        if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
        await selectBlocks(page, [id], true); await toolbar.locator('[data-selection="shorten"]').click();
        const request = page.waitForRequest(req => req.method() === 'POST' && /\/edits$/.test(new URL(req.url()).pathname));
        await h.composer.press('Enter'); expect((await request).postDataJSON().scope).toEqual([id]);
        await h.ready();
        await h.desk.locator('[data-review="reject-all"]').click();
        await h.desk.locator('[data-review="discard"]').click();
        await expect.poll(() => page.evaluate(() => { const ctl = globalThis.JB_SCRIBE_V2.current(); return !ctl.discarding && !ctl.state.loading && !ctl.state.proposal && !ctl.openProposal && !ctl.request; })).toBe(true);
        await expect(h.desk.locator('.scribe__docscroll')).toHaveAttribute('aria-busy', 'false');
        await selectBlocks(page, multi);
        if (width === 375) await h.desk.locator('.scribe__selection-actions [data-selection="shorten"]').click();
        const multiRequest = page.waitForRequest(req => req.method() === 'POST' && /\/edits$/.test(new URL(req.url()).pathname));
        await h.send(); expect((await multiRequest).postDataJSON().scope).toEqual(multi); await h.ready();
        const current = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/model`)).json(); expect(current.model).toEqual(h.pkg.model);
        expect(h.fence.unexpectedExternal).toEqual([]); expect(h.fence.hostPathRequests).toEqual(h.hostPathsAtOpen);
      } finally { await h.service.close(); }
    });
    test(`SCRP-F44 GAP-01 ${which} ${width} one debounced manual version keeps v0 and sibling`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const h = await realDesk(app, page, which);
      try {
        const id = which === 'resume' ? 'line:beta' : 'p:p3';
        const text = which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.';
        const before = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/model`)).json();
        const requests = []; page.on('request', req => { if (req.method() === 'POST' && /\/edits\/manual$/.test(new URL(req.url()).pathname)) requests.push(req.postDataJSON()); });
        await typeBlock(page, id, text);
        if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
        expect(requests).toHaveLength(0);
        await expect(h.desk.locator('.scribe__manual-state')).toContainText('Text saved as v1.', { timeout: 15000 });
        await expect(h.desk.locator('.scribe__status')).toContainText('Text saved as v1. PDF unavailable — it’s rebuilt on your next save.');
        expect(requests).toHaveLength(1); expect(requests[0].manualOps).toHaveLength(1); expect(requests[0].manualOps[0]).toMatchObject({ op: 'replace', node: id, text });
        const listing = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json();
        expect(listing.versions).toHaveLength(2); expect(listing.versions.some(v => v.runId === 'r0')).toBe(true);
        const after = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/${listing.currentRunId}/model`)).json();
        const sibling = which === 'resume' ? 'coverLetter' : 'resume';
        const siblingListing = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${sibling}`)).json();
        const siblingModel = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/${siblingListing.currentRunId}/model`)).json();
        expect(siblingModel.model.documents[sibling]).toEqual(before.model.documents[sibling]); expect(siblingListing.versions).toHaveLength(1);
        expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/model`)).json()).model).toEqual(before.model);
        expect(deriveNodes(after.model).find(n => n.id === id).text).toBe(text);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      } finally { await h.service.close(); }
    });
    test(`SCRP-F45 GAP-01 ${which} ${width} metric refusal, plain paste, confirm, conflict and unsaved choices`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const h = await realDesk(app, page, which);
      try {
        const frame = page.frameLocator('jb-scribe .scribe__frame');
        const metric = which === 'resume' ? 'stmt' : 'p:p2';
        for (const locked of which === 'resume' ? ['seat:acme', 'cred:education', metric] : [metric]) {
          if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
          const block = frame.locator(`[data-node="${locked}"]`), original = await block.textContent();
          await block.dblclick();
          await expect(block).not.toHaveAttribute('contenteditable', 'plaintext-only');
          await expect(h.desk.locator('.scribe__status')).toHaveText(locked === 'seat:acme' ? 'Employer, title and dates are locked.' : locked === 'cred:education' ? 'Degree and school are locked.' : 'This line has locked figures. Ask Scribe to change it.');
          if (locked === metric) await expect(h.composer).toBeFocused();
          else { await expect(block).toBeFocused(); await expect(h.composer).not.toBeFocused(); }
          await expect(block).toHaveText(original);
          expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(0);
        }
        if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
        const id = which === 'resume' ? 'line:beta' : 'p:p3'; const target = frame.locator(`[data-node="${id}"]`);
        await target.dblclick();
        await target.evaluate(node => {
          const inner = node.ownerDocument, range = inner.createRange(); range.selectNodeContents(node); inner.getSelection().removeAllRanges(); inner.getSelection().addRange(range);
          const data = new DataTransfer(); data.setData('text/html', '<b>Tracked Contoso operations.</b>'); data.setData('text/plain', 'Tracked Contoso operations.');
          node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await expect(target).toHaveText('Tracked Contoso operations.'); expect(await target.locator('b').count()).toBe(0);
        await leaveBlock(page);
        await expect(h.desk.locator('.scribe__manual-state')).toContainText('Some of this text isn’t in your saved facts:', { timeout: 15000 });
        await expect(h.desk.locator('.scribe__manual-state')).toContainText('“Tracked Contoso operations.”');
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
        const newer = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json(); expect(newer.run.runId).toBeTruthy();
        if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
        await h.desk.locator('[data-manual="confirm"]').click();
        await expect(h.desk.locator('.scribe__manual-state')).toContainText('A newer version exists. Your text is kept.'); await expect(target).toHaveText('Tracked Contoso operations.');
        await h.desk.locator('[data-manual="review"]').click(); await expect(h.desk.locator('.scribe__compare')).toBeVisible();
        expect(await h.desk.locator('.scribe__compare-frame').evaluateAll(els => els.every(f => !f.contentDocument.querySelector('[contenteditable]')))).toBe(true);
        await h.desk.locator('[data-cmp-act="exit"]').click();
        await h.desk.locator('[data-manual="reapply"]').click();
        await expect(h.desk.locator('[data-manual="save"]')).toBeVisible();
        await h.desk.locator('[data-manual="save"]').click();
        await expect(h.desk.locator('[data-manual="confirm"]')).toBeVisible(); await h.desk.locator('[data-manual="confirm"]').click();
        await expect(h.desk.locator('.scribe__manual-state')).toContainText('Text saved as v2.', { timeout: 15000 });
        await typeBlock(page, id, which === 'resume' ? 'Tracked operations.' : 'I welcome a conversation.');
        await h.desk.locator('[data-scribe="close"]').click(); await expect(h.desk.locator('.scribe__unsaved')).toBeVisible();
        await h.desk.locator('[data-unsaved="stay"]').click(); await expect(h.desk).toBeVisible();
        await h.desk.locator('[data-scribe="close"]').click(); await h.desk.locator('[data-unsaved="discard"]').click(); await expect(h.desk).toHaveCount(0);
        expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(3);
      } finally { await h.service.close(); }
    });
  }
  test(`SCRP-F46 GAP-02 ${which} server rejects unselected and sibling ops without a save`, async ({ page }) => {
    const id = which === 'resume' ? 'b:acme:c14' : 'p:p3';
    const h = await realDesk(app, page, which, { propose: async () => ({ ops: [
      { opId: 'outside', op: 'replace', node: which === 'resume' ? 'line:beta' : 'p:p1', text: 'Tracked operations.' },
      { opId: 'sibling', op: 'replace', node: which === 'resume' ? 'p:p3' : 'line:beta', text: 'Tracked operations.' },
    ], blocked: [], summary: { changes: 2 } }) });
    try {
      await selectBlocks(page, [id]); await h.send();
      await expect.poll(() => page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.busy)).toBe(false);
      const proposalId = await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.proposal.id);
      for (const opId of ['outside', 'sibling']) {
        const response = await fetch(`${h.service.baseUrl}${h.pkg.path}/edits/${proposalId}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accept: [opId], confirmUnverified: [] }) });
        expect(response.status).toBe(400); expect((await response.json()).code).toBe('out_of_scope');
      }
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/model`)).json()).model).toEqual(h.pkg.model);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F56 SCRP-F92 R4-#3 ${which} pending sibling recovery retains the manual draft and gates Continue`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 1000 });
    const h = await realDesk(app, page, which); const errors = []; page.on('pageerror', error => errors.push(error.message));
    try {
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      const text = which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.';
      await typeBlock(page, id, text);
      const sibling = which === 'resume' ? 'cover_letter' : 'resume';
      const response = await fetch(`${h.service.baseUrl}${h.pkg.path}/edits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: sibling, baseRunId: 'r0', instruction: 'Shorten existing wording.', scope: 'all', lockFacts: true }) });
      expect(response.status).toBe(202);
      const openBeforeFailure = h.calls.filter(c => c.method === 'GET' && c.path.endsWith('/edits/open')).length;
      await expect(h.desk.locator('[data-action="continue-request"]')).toBeVisible({ timeout: 15000 });
      expect(h.calls.filter(c => c.method === 'GET' && c.path.endsWith('/edits/open'))).toHaveLength(openBeforeFailure + 1);
      await h.desk.locator('[data-action="continue-request"]').click(); await expect(h.desk.locator('.scribe__unsaved')).toBeVisible();
      await h.desk.locator('[data-unsaved="stay"]').click(); expect(errors).toEqual([]);
      await expect(h.desk.locator('.scribe__manual-state')).toContainText('Review or discard the open changes first.');
      await page.waitForTimeout(2200);
      await h.desk.locator('[data-seg="doc"]').click();
      await expect(h.desk.locator('[data-manual="retry"]')).toBeVisible();
      await h.desk.locator('[data-seg="chat"]').click();
      expect(await page.evaluate(id => globalThis.JB_SCRIBE_V2.current().manual.drafts[id].text, id)).toBe(text);
      expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.doc)).toBe(which);
      await h.desk.locator('[data-action="discard-request"]').click();
      await expect.poll(() => page.evaluate(() => { const ctl = globalThis.JB_SCRIBE_V2.current(); return !ctl.discarding && !ctl.openProposal; })).toBe(true);
      await h.desk.locator('[data-seg="doc"]').click();
      // R4-#3 clearing the gate re-arms the save even after Stay has waited longer than the debounce.
      await expect(h.desk.locator('.scribe__manual-state')).toContainText('Text saved as v1.', { timeout: 15000 });
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(2);
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F27 R1 #10 ${which} real-service locked fact uses fixed blocked copy`, async ({ page }) => {
    const op = which === 'resume'
      ? { opId: 'locked', op: 'replace', node: 'seat:acme', text: 'Invented title' }
      : { opId: 'locked', op: 'replace', node: 'p:p2', text: 'Reduced carrier delays by 40%.' };
    const h = await realDesk(app, page, which, { propose: async () => ({ ops: [], blocked: [{ op, reason: 'locked', detail: '38%' }], summary: { changes: 0 } }) });
    try {
      await h.send();
      await expect(h.desk.locator('.scribe__msg--blocked')).toHaveText('Blocked: that would change a locked fact.');
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      await expect(h.desk.locator('[data-review="save"]')).toHaveCount(0);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F58 ${which} phone recovery Review reveals the document`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 1000 });
    const h = await realDesk(app, page, which);
    try {
      await h.desk.locator('[data-seg="chat"]').click();
      await h.send(); await h.ready();
      const newer = await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/r0/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: which }) });
      const restored = await newer.json(); expect(restored.run.runId).toBeTruthy();
      if (newer.status === 503) expect(restored.run.pdf).toBe('stale');
      await page.evaluate(async doc => { const ctl = globalThis.JB_SCRIBE_V2.current(); await ctl.setDoc(doc === 'resume' ? 'cover_letter' : 'resume'); await ctl.setDoc(doc); }, which);
      await h.desk.locator('[data-seg="chat"]').click();
      await expect(h.desk.locator('[data-action="review-request"]')).toBeVisible();
      await h.desk.locator('[data-action="review-request"]').click();
      await expect(h.desk.locator('.scribe__docpane')).toBeVisible();
      await expect(h.desk.locator('button[data-seg="doc"]')).toHaveAttribute('aria-selected', 'true');
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits'))).toHaveLength(1);
    } finally { await h.service.close(); }
  });
}
