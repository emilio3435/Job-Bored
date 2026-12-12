DONE
## 1. Mission
Lane C of STEP-20261211: at phone width a person moves a card with one thumb (bottom-sheet stage menu) and reads the runs log without sideways scroll. Base 55c6906d, head 7abbd2d7 (feat/step-C; a0736a75 + one test-pin fix).

## 2. Claims that went red first (named)
`tests/step-C.test.mjs`, 16 tests; on base 10 failed, 6 passed (the 6 pin desktop/shared behaviour that must not change):
- C1 lists every stage as a row with the current one marked — red
- C1 choosing the current stage closes the sheet without a write — red
- C1 traps Tab and Shift+Tab inside the sheet — red
- C1b passes a phone sheet mode that reads the 430px query — red
- C1c pins the sheet to the bottom edge with rows ≥44px — red
- C2 compact at 430px and below with nothing stored — red
- C3 pipeline.css ends with one block under max-width 430px — red
- C4 labels every cell of a run row / the ghost row (2) — red
- C4 at 600px and below the table becomes labelled blocks — red
All 16 green at head.

## 3. What shipped, file-and-fence
- `jb-a11y.js` (stageMenu primitive): new `opts.sheet` (boolean or function read at open). Sheet mode: `data-mode="sheet"` + aria-label on the list, all stages rendered with `aria-current` on the current one, focus starts on current, Tab/Shift+Tab cycle rows, choosing current closes without commitMove, outside tap closes, returns focus and swallows the tap-through click. Desktop path unchanged.
- `jb-a11y.css`: sheet block (fixed to bottom edge, full width, 44px rows via --jb-touch-min, hairline rows, "Move to stage" title + grab bar, ::backdrop scrim, safe-area/keyboard inset).
- `pipeline.js` attachStageMenu only: `sheet: () => matchMedia("(max-width: 430px)")`; stages and commitMove untouched.
- `jb-density.js`: stored choice wins; else compact at ≤430px, roomy above; follows width changes while nothing is stored.
- `pipeline.css`: one `@media (max-width: 430px)` block at the end (Move always visible, company names wrap instead of ellipsis).
- `runs-tab.js`: `data-label` on every run/ghost/live row cell. No other change.
- `css/runs-log.css`: ≤600px stacked labelled blocks, thead visually hidden, Save as hunt on its own line under the value column.
- `tests/step-C.test.mjs`; captures + `probe-C.mjs` under docs/programs/step-20261211/captures/C/.

## 4. Floor results and user-acceptance evidence
```
$ npm run lint:repo   (EXIT=0)

> command-center@0.3.0 lint:tokens
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)

$ npm test -- tests/paint-P.test.mjs tests/pipeline-stage-menu.test.mjs tests/jb-a11y-move-to-stage.test.mjs
$ npm test -- tests/pipeline-card-scan.test.mjs tests/holes-board-breakpoints.test.mjs tests/runs-tab.test.mjs
$ npm test -- tests/runhist-fe-detail.test.mjs tests/paint-L.test.mjs tests/jb-a11y-phone-geometry.test.mjs
$ npm test -- tests/step-C.test.mjs

results in order:
ℹ tests 75
ℹ pass 75
ℹ fail 0---
ℹ tests 71
ℹ pass 71
ℹ fail 0---
ℹ tests 68
ℹ pass 68
ℹ fail 0---
ℹ tests 16
ℹ pass 16
ℹ fail 0
```
Typecheck and Playwright are refused locally (m1-first guard); ran on M1 against HEAD a0736a75:
```
== $ npm ci --ignore-scripts >/dev/null && (cd server && npm ci --ignore-scripts >/dev/null) && PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots board-apply pipeline-rendered-event; echo SMOKE_EXIT=$?; PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots runhist-fe inline-actions; echo VISUAL_EXIT=$?
  12 passed (14.9s)
SMOKE_EXIT=0
  11 passed (20.0s)
VISUAL_EXIT=0
== finished Fri Dec 11 20:36:35 CST 2026  exit 0  wall 40 s
```
(board-apply incl. the 375 Move-target/AX-19 assertions and runhist-fe incl. "375 px: the story stacks" pass.)
Partial M1 final-floor log seen before the integrator note (job left running, not judged by me):
```
NPM_CI_EXIT=0
SERVER_CI_EXIT=0
LINT_EXIT=0
TYPECHECK_EXIT=0
TEST_EXIT=1
CONTRACT_EXIT=0
SUITE_smoke_EXIT=0
SUITE_journey_EXIT=0
```
TEST_EXIT=1 above was one test caused by this lane: "HUNT-FE-RUNS-1: each Runs row with a run id carries the Save-as-hunt switch" pinned the exact '<td class="runs-why-cell">' markup, which gained data-label. Fixed in the follow-up commit (assertion allows attributes):
```
$ npm test -- tests/holes-hunt-fe-runs-tab.test.mjs tests/holes-disco-runs-tab.test.mjs tests/runs-tab.test.mjs
EXIT=0
ℹ tests 64
ℹ pass 64
ℹ fail 0
```
gitleaks protect --staged --redact: no leaks found (both commits).

Captures (base 55c6906d before, head-tree paper/night; chromium headless shell 1255, widths 1440 and 390): captures/C/before, captures/C/paper, captures/C/night, plus sheet-open-390-paper.png and sheet-open-390-night.png. All looked at.
Probe (`node docs/programs/step-20261211/captures/C/probe-C.mjs <outdir>`, 390/375/1440 × Paper/Night): at 390 and 375 both themes: docOverflow 0, nothing offscreen, no clipped text in toolbar/column heads/cards; sheet mode, bottomGap 0, 9 rows, min row 44px, current marked; Tab stays in; Escape and outside tap close with focus back on Move; runs table wrapOverflow 0, labels "Run at/Status/New roles/Why", rows display block. At 1440: menu mode null, 8 rows (current omitted, as before), runs thead table-header-group.

Acceptance:
- Sheet at 390/375 with ≥44px rows, current marked, move via existing write path, Escape/outside close, focus returns; 1440 unchanged — MET (write path: the sheet calls the same commitMove → adapter; in the capture harness both sheet and desktop moves emit the identical `jb:write:failed {kind:"pipeline:move"}` because its Sheet stub refuses writes; real write coverage is board-apply on M1).
- Density default compact ≤430, roomy above, stored wins — MET (unit C2; probe density compact at 390/375, roomy at 1440).
- No sideways scroll / clipped text at 390/375, Paper and Night — MET (probe + captures).
- Runs log stacked labelled blocks at 390, no sideways scroll; 1440 unchanged — MET.
- Fresh ink, both themes — MET by eye (sheet: one edged layer, hairline rows, no extra shadow).

## 5. Unverified / out of scope noticed / token wishes
- M1 final floor is the integrator's (per integrator note; not retried or judged here). Strict screenshot comparisons likely to move because this lane changed the view: any phone-width pipeline baseline (Move now always visible ≤430, density compact by default) and any ≤600px runs-log baseline.
- typecheck:repo not run locally (guard: M1-only); the M1 log above shows TYPECHECK_EXIT=0 on this commit.
- At ≤600px the runs table's sort headers are visually hidden, so sorting by column is a desktop affordance on phone.
- 1440 board ellipsizes long company names (e.g. "NORTHWIND ANA…") — pre-existing, out of scope.
- The capture harness's Sheet stub refuses board moves (write_failed) for desktop and sheet alike — harness gap, not product.
