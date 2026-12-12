#!/usr/bin/env node
/* STEP lane A probe: a real stage move through the adapter in the hermetic
   app, then the record, reload, second Sheet, Undo, sign-out, recap and the
   milestone line, with element shots in Paper and Night at 1440 and 390.
   Reuses tools/paint-capture.mjs (boot, fixed clock, fixtures) by loading a
   copy with its CLI call removed. Usage:
     node docs/programs/step-20261211/captures/A/probe-history.mjs --out <dir> */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../../..");
const outArg = process.argv.indexOf("--out");
const out = resolve(process.cwd(), outArg > -1 ? process.argv[outArg + 1] : join(here, "probe"));
mkdirSync(out, { recursive: true });

let src = readFileSync(join(repo, "tools/paint-capture.mjs"), "utf8");
src = src.replace(/main\(\)\.catch\([\s\S]*$/, "");
src = src.replace(/from "\.\.\/([^"]+)"/g, (_, p) => 'from "' + pathToFileURL(join(repo, p)).href + '"');
src = src.replace(/from "\.\/([^"]+)"/g, (_, p) => 'from "' + pathToFileURL(join(repo, "tools", p)).href + '"');
src += "\nexport { PIPELINE_ROWS, PIPELINE_HEADERS, bootSignedIn, openCard, showView, settle, launchBrowser, startHermeticApp, FIXED_NOW, TIMEZONE, HEIGHTS };\n";
const tmp = join(here, ".paint-capture-lib.tmp.mjs"); // inside the repo so packages resolve
writeFileSync(tmp, src);
const lib = await import(pathToFileURL(tmp).href);

const TITLE = "Design Systems Lead";
const results = [];
const note = (k, v) => { results.push({ k, v }); console.log(k.padEnd(44), JSON.stringify(v)); };

const app = await lib.startHermeticApp();
const browser = await lib.launchBrowser();
try {
  const ctx0 = { baseUrl: app.baseUrl, cleanups: [] };
  for (const theme of (process.env.PROBE_ONE ? ["paper"] : ["paper", "night"])) {
    for (const width of (process.env.PROBE_ONE ? [1440] : [1440, 390])) {
      const context = await browser.newContext({
        viewport: { width, height: lib.HEIGHTS[width] || 900 }, deviceScaleFactor: 1, reducedMotion: "reduce",
        colorScheme: theme === "night" ? "dark" : "light", locale: "en-US", timezoneId: lib.TIMEZONE,
      });
      const page = await context.newPage();
      await page.clock.setFixedTime(lib.FIXED_NOW);
      await page.addInitScript((t) => {
        try { window.localStorage.setItem("jb-theme", t); } catch { /* */ }
        if (t === "night" && document.documentElement) document.documentElement.dataset.theme = "night";
      }, theme);
      const ctx = { ...ctx0, cleanups: [] };
      const tag = theme + "-" + width;
      await lib.bootSignedIn(page, ctx);
      // The writer re-reads the target row before writing (identity guard):
      // answer a one-row Pipeline range with that row, as the Sheet would.
      await page.route("https://sheets.googleapis.com/**", async (route) => {
        const url = decodeURIComponent(route.request().url());
        const hdr = { status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" } };
        const rowAt = (r) => (r === 1 ? lib.PIPELINE_HEADERS : lib.PIPELINE_ROWS[r - 2] || []);
        if (route.request().method() === "GET" && url.includes("values:batchGet")) {
          const ranges = [...url.matchAll(/ranges=([^&]+)/g)].map((x) => x[1]);
          const valueRanges = ranges.map((rg) => {
            const mm = /Pipeline!A(\d+):[A-Z]+(\d+)/.exec(rg);
            return { range: rg, majorDimension: "ROWS", values: mm ? [rowAt(Number(mm[1]))] : [] };
          });
          await route.fulfill({ ...hdr, body: JSON.stringify({ valueRanges }) });
          return;
        }
        if (route.request().method() === "GET" && /Pipeline!B2:E(?![0-9])/.test(url)) {
          await route.fulfill({ ...hdr, body: JSON.stringify({ range: "Pipeline!B2:E", majorDimension: "ROWS", values: lib.PIPELINE_ROWS.map((r) => r.slice(1, 5)) }) });
          return;
        }
        const m = /Pipeline!A(\d+):[A-Z]+(\d+)/.exec(url);
        if (route.request().method() === "GET" && m && m[1] === m[2]) {
          await route.fulfill({ ...hdr, body: JSON.stringify({ range: "Pipeline!A" + m[1], majorDimension: "ROWS", values: [rowAt(Number(m[1]))] }) });
          return;
        }
        await route.fallback();
      });

      const reqs = [];
      if (process.env.PROBE_ONE) page.on("request", (r) => { if (/sheets.googleapis/.test(r.url())) reqs.push(r.method() + " " + decodeURIComponent(r.url()).slice(0, 160) + " " + (r.postData() || "").slice(0, 200)); });
      if (process.env.PROBE_ONE) page.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") reqs.push("console " + m.text().slice(0, 200)); });
      const moved = await page.evaluate(async (title) => {
        const jobs = window.JobBored.getPipelineJobs();
        const i = jobs.findIndex((j) => j.title === title);
        const roleKey = window.JobBoredApp.sheetsWrite.jobKeyOf(jobs[i]);
        const seen = [];
        document.addEventListener("jb:write:succeeded", (e) => seen.push(e.detail));
        const res = await window.JobBoredPipelineTransitionAdapter.move({ jobKey: i, fromStage: "researching", toStage: "applied", source: "probe", confirmation: { submitted: true, date: "2026-12-11", source: "Probe" }, announce: false });
        return { ok: !!(res && res.ok), code: res && [res.code, res.message].join(" | "), roleKey, detail: seen[seen.length - 1] || null, moves: window.JobBoredHistory.forRole(roleKey) };
      }, TITLE);
      note(tag + " move ok / one dated entry", { ok: moved.ok, code: moved.code, entries: moved.moves.length, day: moved.moves[0] && moved.moves[0].day, to: moved.moves[0] && moved.moves[0].to });
      if (process.env.PROBE_ONE) console.log(reqs.join("\n"));
      note(tag + " event contract", moved.detail && { sheetId: !!moved.detail.sheetId, roleKey: moved.detail.roleKey === moved.roleKey, from: moved.detail.fromStageKey, to: moved.detail.toStageKey, moveId: /^mv-/.test(moved.detail.moveId || "") });

      await page.reload({ waitUntil: "load" });
      await page.locator("#dashboard").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForFunction(() => !!window.JobBoredHistory?.forRole && !!window.JobBored?.getPipelineJobs?.()?.length, null, { timeout: 15_000 });
      note(tag + " after reload", await page.evaluate((k) => window.JobBoredHistory.forRole(k).length, moved.roleKey));

      await lib.openCard(page, TITLE);
      const rec = page.locator('[data-region="role"] .case__section--record').first();
      await rec.scrollIntoViewIfNeeded().catch(() => {});
      await lib.settle(page, 200);
      note(tag + " record labels", await rec.locator(".case__ev").allInnerTexts().then((a) => a.map((s) => s.replace(/\s+/g, " ").trim())));
      await rec.screenshot({ path: join(out, "record-" + tag + ".png"), animations: "disabled" });

      note(tag + " second Sheet sees none", await page.evaluate((k) => {
        const orig = window.JobBored.getSheetId;
        window.JobBored.getSheetId = () => "another-sheet-id";
        const n = window.JobBoredHistory.forRole(k).length;
        window.JobBored.getSheetId = orig;
        return n;
      }, moved.roleKey));

      // Undo: a second move, then its Undo removes it.
      note(tag + " undo removes", await page.evaluate(async (k) => {
        const jobs = window.JobBored.getPipelineJobs();
        const i = jobs.findIndex((j) => window.JobBoredApp.sheetsWrite.jobKeyOf(j) === k);
        const res = await window.JobBoredPipelineTransitionAdapter.move({ jobKey: i, fromStage: "applied", toStage: "phone-screen", source: "probe", announce: false });
        const before = window.JobBoredHistory.forRole(k).length;
        if (res && typeof res.undo === "function") await res.undo();
        return { moveOk: !!(res && res.ok), before, after: window.JobBoredHistory.forRole(k).length };
      }, moved.roleKey));

      // Recap with a log begun today: it does not cover the window, two figures.
      await page.evaluate(() => window.JobBoredPaint.recap.render());
      note(tag + " recap figures (log begun today)", await page.locator('[data-jb-host="recap"] .jb-recap__stat').allInnerTexts().then((a) => a.map((s) => s.replace(/s+/g, " "))));
      // Recap: an older log (seeded startedAt 8 days back) covers the window.
      await page.evaluate(() => {
        const id = window.JobBored.getSheetId();
        const key = "jb-history:" + id;
        const s = JSON.parse(localStorage.getItem(key));
        s.startedAt -= 8 * 86400000;
        s.log.push({ k: "rprobe", f: "applied", t: "phone-screen", at: Date.now() - 86400000, id: "mv-probe" });
        localStorage.setItem(key, JSON.stringify(s));
        window.JobBoredPaint.recap.render();
      });
      await lib.showView(page, "today");
      const recap = page.locator('[data-jb-host="recap"] .jb-recap').first();
      if (await recap.count()) {
        await recap.scrollIntoViewIfNeeded().catch(() => {});
        note(tag + " recap figures", await page.locator('[data-jb-host="recap"] .jb-recap__stat').allInnerTexts().then((a) => a.map((s) => s.replace(/\s+/g, " "))));
        await recap.screenshot({ path: join(out, "recap-" + tag + ".png"), animations: "disabled" });
      } else note(tag + " recap figures", "no recap card rendered");

      // Milestone line look (logic is unit-proved; the fixture has an Offer row).
      await page.evaluate(() => window.JobBoredPaint.milestones.show({ kind: "interview", title: "Interview booked", body: "Design Systems Lead at Meridian Labs. 4 roles applied in this pipeline so far.", note: "The first one recorded in this browser." }));
      const ms = page.locator('[data-jb-host="milestone"] .jb-milestone').first();
      await ms.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
      await lib.settle(page, 100);
      if (await ms.count()) await ms.screenshot({ path: join(out, "milestone-" + tag + ".png"), animations: "disabled" });

      // Sign out: nothing rendered, nothing read.
      note(tag + " signed out", await page.evaluate((k) => {
        document.body.classList.remove("jb-authed");
        return new Promise((done) => setTimeout(() => done({
          forRole: window.JobBoredHistory.forRole(k).length,
          recap: document.querySelector('[data-jb-host="recap"]')?.innerHTML.length || 0,
          milestone: document.querySelector('[data-jb-host="milestone"]')?.innerHTML.length || 0,
        }), 300));
      }, moved.roleKey));
      await context.close();
    }
  }
} finally {
  await browser.close().catch(() => {});
  await app.close().catch(() => {});
}
writeFileSync(join(out, "probe-results.json"), JSON.stringify(results, null, 2) + "\n");
rmSync(tmp, { force: true });
