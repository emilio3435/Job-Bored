/**
 * scribe-edit-keyboard.spec.mjs — Scribe v2 keyboard-only navigation, manual
 * retry/exhaustion timers, and D29/R8 locked-block enforcement.
 *
 * Split from tests/e2e-journey/scribe-edit-journey.spec.mjs for balanced CI
 * Playwright sharding.
 */

import { test, expect } from "@playwright/test";
import { startHermeticApp } from "../e2e-fixtures/hermetic-harness.mjs";
import { deriveNodes } from "../../server/materials-nodes.mjs";
import {
  MODEL,
  arrowToBlock,
  keyboardBlock,
  keyboardEditBlock,
  realDesk,
  selectBlocks,
  tabToBlock,
  typeBlock,
} from "./_scribe-edit-helpers.mjs";

let app = null;

test.beforeAll(async () => {
  app = await startHermeticApp();
});

test.afterAll(async () => {
  if (app) await app.close();
});

for (const which of ['resume', 'cover_letter']) for (const width of [1440, 375]) {
  test(`SCRP-F814 KBD-01 ${which} ${width} keyboard-only blocks, locks, manual save and Escape`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 667 : 900 });
    const h = await realDesk(app, page, which);
    try {
      const frame = page.frameLocator('jb-scribe .scribe__frame');
      const blocks = await frame.locator('[data-node]').evaluateAll(els => els.map(el => ({ id: el.dataset.node, label: el.getAttribute('aria-label') })));
      await tabToBlock(page);
      const reached = [];
      for (let i = 0; i < blocks.length; i++) {
        reached.push(await keyboardBlock(page));
        await expect(frame.locator('[data-node][tabindex="0"]')).toHaveCount(1);
        await page.keyboard.press('ArrowDown');
      }
      expect(reached).toEqual(blocks.map(b => b.id));
      for (const block of blocks) expect(block.label).toMatch(/, (locked|editable)$/);
      expect(await frame.locator('[data-node][tabindex="0"]').evaluate(el => el.ownerDocument.defaultView.getComputedStyle(el).outlineStyle)).toBe('solid');
      const current = await keyboardBlock(page); await page.keyboard.press('j'); await page.keyboard.press('k'); expect(await keyboardBlock(page)).toBe(current);
      await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown'); expect(await keyboardBlock(page)).toBe(current);
      if (which === 'resume') {
        await arrowToBlock(page, 'seat:acme', blocks.length);
        await expect(frame.locator('[data-node="seat:acme"]')).toHaveAttribute('aria-label', /, locked$/);
        await page.keyboard.press('Enter'); await expect(h.desk.locator('.scribe__status')).toHaveText('Employer, title and dates are locked.');
        await expect(frame.locator('[data-node="seat:acme"]')).toBeFocused();
        await expect(h.composer).not.toBeFocused();
        await expect(frame.locator('[data-node="seat:acme"]')).not.toHaveAttribute('contenteditable', 'plaintext-only');
      }
      // D29 announces metric blocks as locked and directs keyboard editing to Scribe.
      const metric = which === 'resume' ? 'stmt' : 'p:p2';
      await arrowToBlock(page, metric, blocks.length);
      await expect(frame.locator(`[data-node="${metric}"]`)).toHaveAttribute('aria-label', /, locked$/);
      await page.keyboard.press('F2');
      await expect(h.desk.locator('.scribe__status')).toHaveText('This line has locked figures. Ask Scribe to change it.');
      await expect(h.composer).toBeFocused();
      await expect(frame.locator(`[data-node="${metric}"]`)).not.toHaveAttribute('contenteditable', 'plaintext-only');
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(0);
      if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
      await tabToBlock(page);
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      await arrowToBlock(page, id, blocks.length);
      await page.keyboard.press('Space'); await expect(h.desk.locator('.scribe__selection-actions button').first()).toBeFocused();
      await page.keyboard.press('Escape'); await expect(frame.locator(`[data-node="${id}"]`)).toBeFocused();
      await keyboardEditBlock(page, h.desk);
      await expect(frame.locator(`[data-node="${id}"]`)).toHaveAttribute('contenteditable', 'plaintext-only');
      const text = which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.';
      await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(text); await page.keyboard.press('Tab');
      await expect(h.desk.locator('.scribe__manual-state')).toContainText('Text saved as v1.', { timeout: 15000 });
      expect(h.calls.filter(c => c.method === 'POST' && /\/edits\/manual$/.test(c.path))).toHaveLength(1);
      const listing = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json();
      expect(listing.versions).toHaveLength(2);
      const saved = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions/${listing.currentRunId}/model`)).json();
      expect(deriveNodes(saved.model).find(n => n.id === id).text).toBe(text);
      const sibling = which === 'resume' ? 'coverLetter' : 'resume';
      const siblingListing = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${sibling}`)).json();
      expect(siblingListing.versions).toHaveLength(1);
      expect(h.fence.unexpectedExternal).toEqual([]);
      await expect(h.desk.locator('.scribe__frame')).toHaveAttribute('sandbox', 'allow-same-origin');
      expect(await frame.locator('script').count()).toBe(0);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F104 R5-#4 ${which} real recovery does not save under an unanswered navigation prompt`, async ({ page }) => {
    const h = await realDesk(app, page, which);
    try {
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      await typeBlock(page, id, which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.');
      const sibling = which === 'resume' ? 'cover_letter' : 'resume';
      const response = await fetch(`${h.service.baseUrl}${h.pkg.path}/edits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ doc: sibling, baseRunId: 'r0', instruction: 'Shorten existing wording.', scope: 'all', lockFacts: true }) });
      expect(response.status).toBe(202);
      await expect(h.desk.locator('[data-action="continue-request"]')).toBeVisible({ timeout: 15000 });
      await h.desk.getByRole('tab', { name: sibling === 'resume' ? 'Resume' : 'Cover letter', exact: true }).click();
      await expect(h.desk.locator('.scribe__unsaved')).toBeVisible();
      await h.desk.locator('[data-action="discard-request"]').click();
      await expect.poll(() => page.evaluate(() => !globalThis.JB_SCRIBE_V2.current().openProposal)).toBe(true);
      await page.waitForTimeout(2300);
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(1);
      await expect(h.desk.locator('.scribe__unsaved')).toBeVisible();
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Your text is kept.');
      await h.desk.locator('[data-unsaved="discard"]').click();
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F105 R5-#5 ${which} a running materials request has truthful manual retry copy`, async ({ page }) => {
    const h = await realDesk(app, page, which);
    try {
      const pending = route => route.fulfill({ status: 409, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ code: 'materials_pending', error: 'Role is busy.' }) });
      await page.route(`${h.service.baseUrl}${h.pkg.path}/edits/manual`, pending);
      await page.route(`${h.service.baseUrl}${h.pkg.path}/edits/open`, pending);
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      const text = which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.';
      await typeBlock(page, id, text);
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Not saved. Your text is kept.Try again', { timeout: 15000 });
      await expect(h.desk.locator('.scribe__recover')).toBeHidden();
      await h.desk.locator('[data-manual="retry"]').click();
      await expect.poll(() => h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual')).length).toBe(2);
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Not saved. Your text is kept.Try again');
      expect(await page.evaluate(id => globalThis.JB_SCRIBE_V2.current().manual.drafts[id].text, id)).toBe(text);
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F106 R5-#6 ${which} a hung pending claim stops automatically and exposes Try again`, async ({ page }) => {
    const h = await realDesk(app, page, which);
    try {
      await page.route(`${h.service.baseUrl}${h.pkg.path}/edits/manual`, route => route.fulfill({ status: 409, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ code: 'materials_pending', error: 'Role is busy.' }) }));
      const openReadsBefore = h.calls.filter(c => c.method === 'GET' && c.path.endsWith('/edits/open')).length;
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      await typeBlock(page, id, which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.');
      await page.waitForTimeout(11500);
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(4);
      expect(h.calls.filter(c => c.method === 'GET' && c.path.endsWith('/edits/open'))).toHaveLength(openReadsBefore + 4);
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Not saved. Your text is kept.Try again');
      await expect(h.desk.locator('.scribe__recover')).toBeHidden();
      expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().manual.timer)).toBeNull();
      await h.desk.locator('[data-manual="retry"]').click();
      await expect.poll(() => h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual')).length).toBe(5);
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) for (const [style, base] of [['asterisk', 'Cut defects 38%* across teams.'], ['backtick', 'Hit `38%` across teams.']]) {
  test(`SCRP-F107 D29 ${which} ${style} metric markup cannot enter manual editing`, async ({ page }) => {
    const model = structuredClone(MODEL);
    const id = which === 'resume' ? 'b:acme:c14' : 'p:p2';
    if (which === 'resume') {
      const at = base.indexOf('38%');
      model.documents.resume.sections.find(s => s.kind === 'experience').entries[0].bullets[0].runs = [{ t: base.slice(0, at) }, { n: '38%' }, { t: base.slice(at + 3) }];
    } else model.documents.coverLetter.paragraphs[1].text = base;
    const h = await realDesk(app, page, which, { model });
    try {
      const block = page.frameLocator('jb-scribe .scribe__frame').locator(`[data-node="${id}"]`);
      await block.dblclick();
      await expect(block).not.toHaveAttribute('contenteditable', 'plaintext-only');
      await expect(h.desk.locator('.scribe__status')).toHaveText('This line has locked figures. Ask Scribe to change it.');
      await expect(h.composer).toBeFocused(); await expect(block).toHaveText(base);
      const saved = await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json();
      expect(saved.versions).toHaveLength(1);
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(0);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) {
  test(`SCRP-F116 R6-#7 ${which} 375px Chat and Versions expose scheduled Save and exhausted Try again`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const h = await realDesk(app, page, which);
    try {
      await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000));
      await page.route(`${h.service.baseUrl}${h.pkg.path}/edits/manual`, route => route.fulfill({ status: 409, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ code: 'materials_pending', error: 'Role is busy.' }) }));
      const id = which === 'resume' ? 'line:beta' : 'p:p3';
      const text = which === 'resume' ? 'Tracked daily shipments.' : 'I welcome a conversation about improving daily operations.';
      await typeBlock(page, id, text); await page.clock.fastForward(2000);
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Your text is kept. Saves in 2 seconds.Save');
      const visibleAction = async action => {
        for (const seg of ['chat', 'versions']) {
          await h.desk.locator(`button[data-seg="${seg}"]`).click();
          await expect(h.desk.locator('.scribe__stage')).toBeVisible();
          const button = h.desk.locator(`[data-manual="${action}"]`);
          await expect(button).toBeVisible(); await expect(button).toBeEnabled();
          const box = await button.boundingBox(); expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(667);
          await button.focus(); await expect(button).toBeFocused();
          await expect(h.desk.locator('.scribe__docscroll')).toBeHidden();
        }
      };
      await visibleAction('save');
      for (let attempts = 2; attempts <= 4; attempts++) {
        await page.clock.fastForward(2000);
        await expect.poll(() => h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual')).length).toBe(attempts);
        await expect.poll(() => page.evaluate(() => globalThis.JB_SCRIBE_V2.current().manual.saving)).toBe(false);
      }
      await expect(h.desk.locator('.scribe__manual-state')).toHaveText('Not saved. Your text is kept.Try again');
      await visibleAction('retry');
      expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().manual.timer)).toBeNull();
      await h.desk.locator('[data-manual="retry"]').click();
      await expect.poll(() => h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual')).length).toBe(5);
      expect(await page.evaluate(id => globalThis.JB_SCRIBE_V2.current().manual.drafts[id].text, id)).toBe(text);
      expect(h.fence.unexpectedExternal).toEqual([]);
      await expect(h.desk.locator('.scribe__frame')).toHaveAttribute('sandbox', 'allow-same-origin');
    } finally { await h.service.close(); }
  });
}

for (const which of ['resume', 'cover_letter']) for (const entry of ['double-click', 'Edit text', 'keyboard']) {
  test(`SCRP-F121 D29 ${which} real-service metric block denies ${entry}`, async ({ page }) => {
    const h = await realDesk(app, page, which);
    try {
      const id = which === 'resume' ? 'stmt' : 'p:p2';
      const frame = page.frameLocator('jb-scribe .scribe__frame'), block = frame.locator(`[data-node="${id}"]`);
      const original = await block.textContent();
      if (entry === 'double-click') await block.dblclick();
      else if (entry === 'Edit text') {
        await selectBlocks(page, [id]);
        const edit = h.desk.locator('[data-selection="edit"]');
        await expect(edit).toHaveAttribute('aria-disabled', 'true'); await edit.click({ force: true });
      } else {
        await tabToBlock(page); await arrowToBlock(page, id, await frame.locator('[data-node]').count());
        await page.keyboard.press('F2');
      }
      await expect(block).not.toHaveAttribute('contenteditable', 'plaintext-only');
      await expect(block).toHaveAttribute('aria-label', /, locked$/);
      await expect(h.desk.locator('.scribe__status')).toHaveText('This line has locked figures. Ask Scribe to change it.');
      await expect(h.composer).toBeFocused();
      expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().scope.ids)).toEqual([id]);
      // Real typing now goes to the composer, never to the locked document.
      await page.keyboard.type('Ask Scribe to shorten this.');
      await expect(block).toHaveText(original);
      expect(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/edits/manual'))).toHaveLength(0);
      expect((await (await fetch(`${h.service.baseUrl}${h.pkg.path}/versions?doc=${which}`)).json()).versions).toHaveLength(1);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}

for (const width of [1440, 375]) for (const id of ['seat:acme', 'cred:education']) {
  test(`SCRP-F130 R8-#4 ${width} ${id} whole lock keeps fixed copy and document focus`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const h = await realDesk(app, page, 'resume');
    try {
      if (width === 375) await h.desk.locator('button[data-seg="doc"]').click();
      const block = page.frameLocator('jb-scribe .scribe__frame').locator(`[data-node="${id}"]`);
      await block.dblclick();
      const lockCopy = id === 'cred:education' ? 'Degree and school are locked.' : 'Employer, title and dates are locked.';
      await expect(h.desk.locator('.scribe__status')).toHaveText(lockCopy);
      await expect(h.desk.locator('.scribe__manual-state')).toBeVisible();
      await expect(h.desk.locator('.scribe__manual-state')).toContainText(lockCopy);
      await expect(block).toBeFocused(); await expect(h.composer).not.toBeFocused();
      await expect(block).not.toHaveAttribute('contenteditable', 'plaintext-only');
      expect(await page.evaluate(() => globalThis.JB_SCRIBE_V2.current().scope.ids)).toEqual([id]);
      expect(h.calls.filter(c => c.method === 'POST' && c.path.includes('/edits'))).toHaveLength(0);
      expect(h.fence.unexpectedExternal).toEqual([]);
    } finally { await h.service.close(); }
  });
}
