# Lane C — a phone pass on the board and the runs log

Read `docs/programs/step-20261211/SPEC-STEP-20261211.md` in full (§0 is locked and overrides this file; section C is your work and your fence) and `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, traps, floor, commit rules: they apply here with this program's paths). Two other lanes are running on disjoint files, and the pipeline session is building in `pipeline.js`'s card template and the discovery run UI on its own branch (§0.5).

Goal: at phone width a person can move a card with one thumb and read the runs log without scrolling sideways.

First action: create `.lane-evidence/LANE-REPORT-C.md` with first line `PENDING` and the five headings. Then `npm ci` if `node_modules` is missing.

Success means: section C of the spec is built inside its fence; `tests/step-C.test.mjs` holds a test for every claim below, each red before it was green; the floor is pasted in report §4.

## User acceptance
- At 390 and 375, tapping a card's move control opens a bottom sheet with every stage as a row at least 44px tall and the current stage marked; choosing one moves the card through the existing write path; Escape and a tap outside close it; focus returns to the control. At 1440 the existing menu is unchanged.
- With no stored density, the board is compact at 430px and below and roomy above; a stored choice wins at any width.
- At 390 and 375 the board toolbar, column headers and cards show no sideways scroll and no clipped text, in Paper and Night.
- At 390 the runs log shows each run as a stacked block with labelled values and no sideways scroll; at 1440 the table is unchanged.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md`; the look is Fresh ink (`JB-UI.md`, `DESIGN.md`), one solid shadow per group, both themes.

Collector: this lane, `node tools/paint-capture.mjs --only <ids> --out docs/programs/step-20261211/captures/C/<before|paper|night> [--theme night]` (ids: pipeline, runs-log; `--list` prints them). Capture before your first edit and after your last; add a short Playwright probe where a screenshot cannot prove the claim. Look at the final shots. Commit the capture folder with `git add --force`.

## Fence
As written in spec section C. Out of fence: everything in §0.5 and the other two lanes' files.

## Definition of Done
```
npm run lint:repo
npm test -- <three files at a time from this list; the local hook refuses bigger runs>
#   tests/paint-P.test.mjs tests/pipeline-stage-menu.test.mjs tests/jb-a11y-move-to-stage.test.mjs
#   tests/pipeline-card-scan.test.mjs tests/holes-board-breakpoints.test.mjs tests/runs-tab.test.mjs
#   tests/runhist-fe-detail.test.mjs tests/paint-L.test.mjs tests/jb-a11y-phone-geometry.test.mjs
npm test -- tests/step-C.test.mjs
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots board-apply pipeline-rendered-event  &&  PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots runhist-fe inline-actions
git add <your fence paths> && gitleaks protect --staged --redact && git commit ...      # commit FIRST: the M1 run checks out HEAD
~/.agents/m1run --name step-C-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
```
The M1 floor runs lint, typecheck, the full unit suite, the contract tests and all four browser suites with strict screenshot comparison; read its result from the m1run log (the Rex wrapper may return early) and judge every logged `*_EXIT=` line and the final `FLOOR_FAILED=` line, not only the job's exit code. A screenshot comparison that fails because your lane changed that view is expected: name it in report §5 and do not update baselines. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
