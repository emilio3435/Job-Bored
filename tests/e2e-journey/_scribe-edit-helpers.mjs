/* global document */
/**
 * Shared fixtures and interaction helpers for the split Scribe edit journey
 * specs:
 *   - tests/e2e-journey/scribe-edit-journey.spec.mjs  (walkthrough + ASTRA recovery)
 *   - tests/e2e-journey/scribe-edit-manual.spec.mjs   (manual edits, locks, selection)
 *   - tests/e2e-journey/scribe-edit-keyboard.spec.mjs (keyboard nav, retries, locks)
 *
 * Non-*.spec.mjs filename ensures neither Playwright nor scripts/pw-shards.mjs
 * treats this module as a standalone spec file.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import {
  DISPOSABLE_AUTH,
  HERMETIC_APPLICATION_SLUG,
  REPO_ROOT,
  installHermeticNetworkFence,
  stageSignedInDisposableAuth,
} from "../e2e-fixtures/hermetic-harness.mjs";
import { retargetModel } from "../../server/materials-render.mjs";
import { resolveFamily } from "../../server/materials-templates.mjs";
import { startScribeRealService } from "../e2e-fixtures/scribe-real-service.mjs";
import { applyOps } from "../../server/materials-nodes.mjs";

export const FAMILY = "dossier";
export const MODEL = retargetModel(
  JSON.parse(readFileSync(join(REPO_ROOT, "docs/programs/editor-20260927/fixtures/model.json"), "utf8")),
  resolveFamily(FAMILY),
);

/* v0 words the summary differently, so Compare and Bring back have real text to move. */
export const DRAFTED = applyOps(MODEL, [{
  opId: "seed",
  op: "replace",
  node: "stmt",
  text: "Operations analyst who tracked fulfillment delays 38% through careful measurement and practical process changes. Builds clear dashboards, tests assumptions, and helps teams turn reliable evidence into daily decisions.",
}]);

export const OPS = {
  o1: { opId: "o1", op: "replace", node: "b:acme:c14", text: "Measured carrier delays and reduced them through a weekly operations dashboard.", rationale: "Lead with the outcome", flags: [], facts: [] },
  o2: { opId: "o2", op: "insert", after: "b:acme:c14", claimId: "c22", text: "Built a daily exception review with the Contoso carrier team.", rationale: "New proof point", flags: ["unverified"], facts: ["Contoso"] },
  o3: { opId: "o3", op: "remove", node: "b:acme:c19", rationale: "Weakest bullet" },
  o4: { opId: "o4", op: "replace", node: "line:beta", text: "Tracked daily shipments and cleared exceptions within one shift.", rationale: "Show the pace", flags: [], facts: [] },
};

export const SCRP_OP = {
  resume: { opId: "safe-edit", op: "replace", node: "b:acme:c14", text: "Measured carrier delays through a weekly operations dashboard.", flags: [], facts: [] },
  cover_letter: { opId: "safe-edit", op: "replace", node: "p:p3", text: "I welcome a conversation about improving daily operations.", flags: [], facts: [] },
};

export function manifest() {
  const at = "2026-09-27T15:00:00.000Z";
  const doc = (type, label, stem) => ({
    type,
    label,
    status: "ready",
    primary: `${stem}.pdf`,
    lastModifiedAt: at,
    files: [
      { filename: `${stem}.pdf`, format: "pdf", size: 120000, modifiedAt: at },
      { filename: `${stem}.html`, format: "html", size: 40000, modifiedAt: at },
    ],
  });
  return {
    slug: HERMETIC_APPLICATION_SLUG,
    company: "Acme",
    title: "Platform Engineer",
    derived: false,
    updatedAt: at,
    template: { family: FAMILY, source: "draft" },
    documents: [doc("resume", "Tailored Resume", "resume"), doc("cover_letter", "Cover Letter", "cover-letter")],
  };
}

export async function realDesk(app, page, which, options = {}) {
  const service = await startScribeRealService({
    pdfSession: async () => null,
    propose: async () => ({ ops: [SCRP_OP[which]], blocked: [], summary: { changes: 1 }, factCheck: "model" }),
    ...options,
  });
  const pkg = await service.seed({ slug: "acme-example", model: options.model });
  const calls = [];
  page.on("request", (req) => {
    if (req.url().startsWith(service.baseUrl)) {
      calls.push({ method: req.method(), path: new URL(req.url()).pathname });
    }
  });
  const fence = await installHermeticNetworkFence(page, { baseUrl: app.baseUrl });
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  await page.goto(`${app.baseUrl}/?jb-v2=1`, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
  await service.pointPage(page);
  const open = async (doc = which) => {
    await page.evaluate(
      ({ slug, doc, base }) => globalThis.JB_SCRIBE_V2.open({ slug, doc, base }),
      { slug: pkg.slug, doc, base: service.baseUrl },
    );
    await expect(page.locator("jb-scribe .scribe__docscroll")).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => page.evaluate(() => globalThis.JB_SCRIBE_V2.current().state.loading)).toBe(false);
  };
  await open();
  const desk = page.locator("jb-scribe");
  const composer = desk.locator("textarea");
  const send = async (text = "Shorten the wording using only existing facts.") => {
    await composer.fill(text);
    await composer.press("Enter");
  };
  const ready = async () => {
    await expect(page.frameLocator("jb-scribe .scribe__frame").locator("[data-scribe-id]")).toHaveCount(1);
    await expect(desk.locator('[data-review="accept-all"]')).toBeVisible();
  };
  return { service, pkg, fence, desk, composer, calls, open, send, ready, hostPathsAtOpen: fence.hostPathRequests.slice() };
}

export async function selectBlocks(page, ids, substring = false) {
  await page.evaluate(({ ids, substring }) => {
    const inner = document.querySelector("jb-scribe .scribe__frame").contentDocument;
    const els = ids.map((id) => [...inner.querySelectorAll("[data-node]")].find((el) => el.dataset.node === id));
    const range = inner.createRange();
    range.setStart(els[0].firstChild, substring ? 2 : 0);
    range.setEnd(els[els.length - 1].lastChild, substring ? 6 : els[els.length - 1].lastChild.textContent.length);
    const selection = inner.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    inner.dispatchEvent(new Event("selectionchange"));
  }, { ids, substring });
}

export async function leaveBlock(page) {
  await page.evaluate(() => {
    const ctl = globalThis.JB_SCRIBE_V2.current();
    if (ctl.isNarrow()) ctl.setSeg("chat");
    ctl.refs.prompt.focus();
  });
}

export async function typeBlock(page, id, text) {
  await page.evaluate(() => {
    const ctl = globalThis.JB_SCRIBE_V2.current();
    if (ctl.isNarrow()) ctl.setSeg("doc");
  });
  const el = page.frameLocator("jb-scribe .scribe__frame").locator(`[data-node="${id}"]`);
  await el.dblclick();
  await expect(el).toHaveAttribute("contenteditable", "plaintext-only");
  await el.fill(text);
  await leaveBlock(page);
  return el;
}

export async function keyboardBlock(page) {
  return page.evaluate(() => {
    const frame = document.querySelector("jb-scribe .scribe__frame");
    return document.activeElement === frame ? frame.contentDocument.activeElement?.getAttribute("data-node") : null;
  });
}

export async function tabToBlock(page) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await keyboardBlock(page)) return;
  }
  expect(await keyboardBlock(page), "Tab must reach the document without injected focus").toBeTruthy();
}

export async function arrowToBlock(page, id, count) {
  for (let i = 0; i < count; i++) {
    if (await keyboardBlock(page) === id) return;
    await page.keyboard.press("ArrowDown");
  }
  expect(await keyboardBlock(page)).toBe(id);
}

export async function keyboardEditBlock(page, desk) {
  await page.keyboard.press("Enter");
  const toolbar = desk.locator(".scribe__selection-actions");
  await expect(toolbar).toBeVisible();
  await expect(toolbar.locator("button").first()).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  await expect(toolbar.locator('[data-selection="edit"]')).toBeFocused();
  await page.keyboard.press("Enter");
}
