# Lane A — a dated stage history and the three things it unlocks

Read `docs/programs/step-20261211/SPEC-STEP-20261211.md` in full (§0 is locked and overrides this file; section A is your work and your fence) and `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, traps, floor, commit rules: they apply here with this program's paths). Two other lanes are running on disjoint files, and the pipeline session is building in `pipeline.js`'s card template and the discovery run UI on its own branch (§0.5).

Goal: the dossier's record, the milestone card and the weekly recap say only what the history proves.

First action: create `.lane-evidence/LANE-REPORT-A.md` with first line `PENDING` and the five headings. Then `npm ci` if `node_modules` is missing.

Success means: section A of the spec is built inside its fence; `tests/step-A.test.mjs` holds a test for every claim below, each red before it was green; the floor is pasted in report §4.

## User acceptance
- Moving a card writes one dated entry; an Undo removes it; reload keeps it; a second Sheet id sees none of it; signing out leaves nothing rendered.
- Opening a role's dossier after moving it shows "Moved to <stage>" with today's date in The record, in date order, in Paper and Night at 1440 and 390; a role with no recorded moves shows the record exactly as before.
- The milestone card says "First interview booked" only in the proven case (fresh log that predates every Applied Date, no other row at or past interviewing); with an older interviewed-then-rejected role, or a log younger than the earliest Applied Date, it keeps the neutral title.
- The recap shows a third figure, replies, only when the log covers the whole seven-date window; otherwise two figures. Card and saved picture agree. Check under TZ=America/Chicago, UTC and Asia/Tokyo.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md`; the look is Fresh ink (`JB-UI.md`, `DESIGN.md`), one solid shadow per group, both themes.

Collector: this lane, `node tools/paint-capture.mjs --only <ids> --out docs/programs/step-20261211/captures/A/<before|paper|night> [--theme night]` (ids: dossier, today, pipeline; `--list` prints them). Capture before your first edit and after your last; add a short Playwright probe where a screenshot cannot prove the claim. Look at the final shots. Commit the capture folder with `git add --force`.

## Fence
As written in spec section A. Out of fence: everything in §0.5 and the other two lanes' files.

## Definition of Done
```
npm run lint:repo
npm test -- <three files at a time from this list; the local hook refuses bigger runs>
#   tests/pipeline-transition-adapter.test.mjs tests/paint-V.test.mjs tests/paint-W.test.mjs
#   tests/paint-T.test.mjs tests/role-case-render.test.mjs tests/role-case-a11y.test.mjs
#   tests/role-case-interactions.test.mjs tests/paint-D.test.mjs tests/holes-board-toast.test.mjs
npm test -- tests/step-A.test.mjs
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots case-dossier dossier-layout board-apply
git add <your fence paths> && gitleaks protect --staged --redact && git commit ...      # commit FIRST: the M1 run checks out HEAD
~/.agents/m1run --name step-A-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
```
The M1 floor runs lint, typecheck, the full unit suite, the contract tests and all four browser suites with strict screenshot comparison; read its result from the m1run log (the Rex wrapper may return early) and judge every logged `*_EXIT=` line and the final `FLOOR_FAILED=` line, not only the job's exit code. A screenshot comparison that fails because your lane changed that view is expected: name it in report §5 and do not update baselines. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
