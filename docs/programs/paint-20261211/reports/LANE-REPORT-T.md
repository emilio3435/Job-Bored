DONE

## 1. Mission
Lane T (PAINT, SPEC §3.5): build the four self-contained toys inside F0's stubs: momentum strip, milestone moments, weekly recap, and tab badge. Each mounts into the named host and reads data only.

## 2. Claims that went red first (named)
Every test in `tests/paint-T.test.mjs` was run against the F0 stub files (`git show HEAD:<file>` into a temp dir, loaded with `PAINT_T_SRC=<dir>`). Before the toys landed, all 16 failed:
```
  ✖ counts consecutive local days ending today and fills this week's dots (0.369417ms)
  ✖ keeps a streak alive until today ends, and counts across a DST change (0.086458ms)
  ✖ resets silently: a broken streak shows no streak and no copy about the break (0.056417ms)
  ✖ records today from jb:write:succeeded and shows it in the host (0.281958ms)
  ✖ fires the first time a role reaches interviewing, with a sentence from real counts, then never again (0.675875ms)
  ✖ remembers across reloads, and phone screen and offer each fire once on their own (0.251209ms)
  ✖ stays quiet when another role already sits in that stage, and ignores other writes (0.12ms)
  ✖ renders nothing without found and applied (0.26475ms)
  ✖ shows this week's found and applied, and no replies or offers without a whole-week log (0.236875ms)
  ✖ adds replies and offers only from dated moves when the log covers the week (0.761166ms)
  ✖ counts dated items due today or earlier and skips undated ones (0.188833ms)
  ✖ restores the plain icon at zero (0.189875ms)
ℹ pass 0
ℹ fail 16
```
The first off-by-failure version passed against the stubs (a stub that does nothing cannot throw). I tightened it to require that the toy registers `ready: true` and logs the caught error. It went red on all four stubs, then green.
One real bug was found while going green: an `appliedDate` of "YYYY-MM-DD" was parsed as UTC midnight, so the milestone sentence said 20 days instead of 19 in Chicago. It is now parsed as a local day (`jb-milestones.js` parseMs).

## 3. What shipped, file-and-fence
All files are in the fence. No other file was edited.
- `jb-momentum.js`: counts active days. **Data:** each `jb:write:succeeded` on `document` marks the local day active. Moves arrive as kind `pipeline:move` from pipeline-transition-adapter.js settleSuccess and flowing-writes.js. Stored in `localStorage["jb-toy-momentum"] = {v,days:[YYYY-MM-DD]}`, newest 70 kept. Visible: bean, the day count and dots. The sentence ("N days in a row", "Active today", "Active yesterday") is the accessible name and tooltip only; a broken streak shows no count. Shows Mon–Sun dots with a ring on today. Screen-reader text covers both. Hidden until there is a live streak or an active day this week. A MutationObserver refills `[data-jb-host="momentum"]` when flowing-chrome rebuilds the top bar. Today's dot pops only under `prefers-reduced-motion: no-preference`. At ≤760 px it shows the bean and count, and it steps down further whenever the top bar would overflow (see the polish pass in §4).
- `jb-milestones.js`: the first move into phone screen, interviewing or offer shows a card in `[data-jb-host="milestone"]`. The card has the proud bean, the title "First phone screen booked", "First interview booked" or "First offer", and a sentence such as "Senior Software Engineer at Juniper Labs. That took 9 applications and 35 days." **Data:** `detail.toStage` from the event. Counts come from `window.JobBored.getPipelineJobs()`: roles with an appliedDate, and days since the earliest one. **Truth check:** if another role already sits in that stage, the kind is remembered silently and nothing shows. Stored in `jb-toy-milestones` (seen kinds) and `jb-toy-moves` (a dated move log the recap reads). The card has its own `role=status aria-live=polite` line, filled after insert, and a Dismiss button. It hides after 12 s unless hovered or focused, and lifts itself above any toast that overlaps it (phones). Its rise animation runs under no-preference only.
- `jb-recap.js`: "Your week" card with a date range ("Dec 4 to Dec 11", the brief's own rolling window), found, applied, the bean, and a "Save as picture" button that builds an SVG, draws it to a canvas and downloads `jobbored-week-YYYY-MM-DD.png`. **Data:** `JobBoredApp.brief.getBriefStats()` → `discRecent` and `appRecent`. Replies and offers appear only from `jb-toy-moves` when that log started before the window, so it covers the whole week, and only when above 0. All-time `inLoop` and `offers` are never shown. Refreshes on jb:data:loaded, jb:pipeline:rendered, jb:write:succeeded and jb:themechange. Shows only on the Today view (`body[data-jb-view]`), inside the flow width, continuing the Dawn paper-2 band.
- `jb-tab-badge.js`: **Data:** `JobBored.getTodayQueue().items[].dueMs`; an item counts when it is a number before the next local midnight. Per the integrator note, it reads the inline `<link rel=icon>` href, keeps it as `data-jb-toy-plain`, draws an amber count circle (9+ cap) on a canvas over it, and restores the plain href at 0. It adds no files or head tags.
- `jb-toys.css`: tokens only. Rules are scoped under each host. Night recap uses a paper card with mint ink because the mint action fill swallowed the mint bean (seen in a capture, fixed). `lint:tokens` shows 0 new findings.
- `tests/paint-T.test.mjs`: 16 tests run against a fake window and document; the repo has no jsdom.
- Commits: 11f03acc (toys and tests), 26ff3cfa (lint), cee2a021 (captures), c6a0012a (compact strip polish). Not pushed.

## 4. Floor results and user-acceptance evidence
Base 75207a3d, head cee2a021. Browser: chromium 153.0.8010.12 headless shell (fallback; pinned one missing). Clock fixed at 2026-12-11 09:00 America/Chicago.

`npm run lint:repo` → exit 0
```
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm run typecheck:repo` → exit 0 (includes `node --check` on all four toys, tsc browser-use-discovery, tsc server).

`npm test -- tests/paint-F0.test.mjs tests/paint-T.test.mjs` (the grep matched paint-F0 and paint-T) → exit 0
```
ℹ tests 85
ℹ pass 85
ℹ fail 0
```
Full `npm test`, run through the local run queue, log in `.lane-evidence/npm-test.log` → exit 1, and only the known base reds fail:
```
ℹ tests 8508
ℹ suites 1728
ℹ pass 8500
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
---
✖ failing tests:
✖ persists and can remove the canonical submission evidence record (3.238125ms) # blocked on the canonical-ownership gate; no legal Sheet column or IndexedDB store
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback (885.532917ms)
```
Playwright, through the wrapper (`PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots tests/e2e-smoke/boot-smoke.spec.mjs tests/e2e-smoke/board-apply.spec.mjs`) → exit 0
```
  ✓  11 tests/e2e-smoke/boot-smoke.spec.mjs:128:1 › screen S0 — the demo board — is the cold-start surface, credential gate hidden (410ms)
  ✓  12 tests/e2e-smoke/boot-smoke.spec.mjs:144:1 › demo cards render watermarked, with a fit score and a why-it-fits line (463ms)
  ✓  13 tests/e2e-smoke/boot-smoke.spec.mjs:161:1 › JobBoredOneFlow.open() renders a beat, and its primary action is hittable (540ms)
  ✓  14 tests/e2e-smoke/boot-smoke.spec.mjs:182:1 › requestDiscoverySetup() renders the wizard shell with a usable primary action (430ms)

  14 passed (12.7s)
```
Captures (`tools/paint-capture.mjs --only today,dawn,pipeline`), 1440 and 390:
- before: `docs/programs/paint-20261211/captures/T/before/` 6/6 ok
- paper: `captures/T/paper/` 6/6 ok
- night: `captures/T/night/` 6/6 ok, with the recap card visible under the Daily Brief in today-1440 and today-390
Toy acceptance shots come from a scratch copy of the capture tool with extra surfaces (`.lane-evidence/toy-capture.mjs`, not committed). They are in `captures/T/toys-paper/` and `captures/T/toys-night/`. The toys-night manifest lists only the last re-run (toy-recap); the strip and move PNGs there come from the full run before it.
`gitleaks protect --staged --redact` → exit 0, "no leaks found".

Acceptance:
- Moving a card makes today active, and the strip shows it: **met**. In toy-move, the strip was empty before the move; after a real `jb:pipeline:move` through the adapter against a stateful Sheet stub, the strip read "Active today" and stored `{"days":["2026-12-11"]}`. A seeded 5-day history reads "5 days in a row" with five filled dots (toy-strip-1440/390, both themes; DOM: `on=5`).
- First move to Interviewing shows the card once, and reload plus repeat shows nothing: **met**. The card read "First interview booked. Senior Software Engineer at Juniper Labs. That took 9 applications and 35 days." The live region held the same text. After reload, moving another role gave `againEmpty: true` (toy-move-card-*.png).
- "Save as picture" makes a PNG that opens and matches the card: **met**. recap-download-1440.png and -390.png in both themes were opened and checked against the card.
- The tab icon shows the due count and goes plain when clear: **met**. Fixture count 1 (the overdue Juniper follow-up; tomorrow's prep and undated items are excluded). The href became a PNG data URL (favicon-badged-*.png, opened). After clearing the queue: `count 0, plainRestored: true`.
- Reads well in Paper and Night at 1440 and 390, with no layout shift: **met, with one note**. All PNGs were checked. The milestone is a fixed layer and does not shift anything. The recap appears below the Dawn region (recapTop = dawnBottom), so content above it does not move. The momentum strip widens the right cluster of the top bar when it first appears at boot; the nav does not move.
- Copy is sentence case, with no guilt, no exclamation marks, and real numbers: **met**. A broken streak shows no streak text (test "resets silently").
- Reference items 1, 2, 5 and 6 and the ui-polish pass: **met** as described in §3.

### Polish pass (integrator review, c6a0012a)
The filled strip pushed the settings gear and avatar off the right edge. It is now compact: a small bean, the day count and seven 8 px dots, capped at 150 px (123 px measured at 1440). The sentence ("5 days in a row. Active 5 of 7 days this week.") is the accessible name (screen-reader span) and the `title` tooltip; it is no longer visible text. At ≤760 px the strip shows the bean and count only. At 1280 even the compact strip doesn't fit: without it the bar has only ~37 px to spare (avatar right edge at 1243). So `jb-momentum.js` steps the strip down (full → mini → count → none, keeping the screen-reader text) while any top-bar control would spill off screen, and re-checks on resize and when fonts load. Test "counts consecutive local days…" now pins the compact markup; it went red on the previous strip (`ℹ pass 15 / ℹ fail 1`), then green.
Top-bar fit with the strip filled, checked by measuring every `.page-top` button and link (toy-strip and toy-move, `captures/T/toys-paper|toys-night/`, PNGs viewed):
```
Paper
toy-strip 1440 ok=true level=full stripW=123 clipped=[] baselineClipped=[] last=Account menu — signed in as @1398
toy-move 1440 ok=true move {"stripW":123,"clipped":[]}
toy-strip 1280 ok=true level=mini stripW=43 clipped=[] baselineClipped=[] last=Account menu — signed in as @1243
toy-move 1280 ok=true move {"stripW":43,"clipped":[]}
toy-strip 390 ok=true level=full stripW=43 clipped=[] baselineClipped=[] last=More actions@374
toy-move 390 ok=true move {"stripW":43,"clipped":[]}
Night
toy-strip 1440 ok=true level=full stripW=123 clipped=[] baselineClipped=[] last=Account menu — signed in as @1398
toy-move 1440 ok=true move {"stripW":123,"clipped":[]}
toy-strip 1280 ok=true level=mini stripW=43 clipped=[] baselineClipped=[] last=Account menu — signed in as @1243
toy-move 1280 ok=true move {"stripW":43,"clipped":[]}
toy-strip 390 ok=true level=full stripW=43 clipped=[] baselineClipped=[] last=More actions@374
toy-move 390 ok=true move {"stripW":43,"clipped":[]}
```
Every control (theme, Add job, Run discovery, sheet, briefcase/Portfolio, history, settings, avatar; at 390 the menu button) has `clipped=[]` at 1440, 1280 and 390 in both themes. After the pass: `npm run lint:repo` exit 0 (lint:tokens 0 new findings), `npm run typecheck:repo` exit 0, `npm test -- tests/paint-F0.test.mjs tests/paint-T.test.mjs` → tests 85, pass 85, fail 0; gitleaks: no leaks found. The full suite was not re-run, since the change touches only `jb-momentum.js`, `jb-toys.css` and the test.

## 5. Unverified / out of scope noticed / token wishes
- Shadow hierarchy note: no toy selector uses `--jb-shadow-pop`. Cards use rest, the milestone uses float, and dots are edge-only. "Save as picture" is a kit `.jb-btn--secondary` and follows the kit adjustment.
- The milestone truth check sees current statuses only. A role that reached interviewing and was later rejected is invisible, so "First interview" could fire for someone who had one before installing. The fix would be a dated stage history, which no existing signal provides.
- Recap replies count distinct roles moved into phone screen or interviewing in this browser, and only once the log spans a full week. Moves made directly in the Sheet are not seen, so the field usually stays hidden until a week of in-app moves exists.
- Found and applied both 0 renders nothing, by choice: it avoids a guilt card. Integrator may prefer showing zeros.
- The saved PNG uses the system font, because a canvas cannot load the Caveat web font without a fetch. Layout and colours match the card.
- Every Night capture logs page errors "Cannot read properties of null (reading 'dataset')", in my toy runs and in the plain `paint-capture --theme night` run. Paper runs have none. No toy file touches `dataset`, so this is most likely `paint-capture.mjs`'s Night init script writing `document.documentElement.dataset` before `<html>` exists. Not fixed (not my file).
- Full `npm test` and Playwright were throttled by the machine load guard. I ran them through the `runq` queue, naming spec files explicitly.
- No snapshot specs were touched.
