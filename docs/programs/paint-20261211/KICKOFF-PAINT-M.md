# Lane M — materials: the Scribe editor, scores, insights and the résumé modals

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint the writing side of the app: the Scribe edit desk, the score and grade modal, materials insights, the portfolio modal and the résumé generation modals.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `tests/paint-M.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- The Scribe desk is a floating layer; the document preview inside it keeps its own template look untouched (it shows a generated résumé or letter, which has its own design). Only the chrome around it is repainted, and in Night the preview stays a light sheet on a dark desk.
- Handwritten margin notes stay in Caveat. Diff colours (added, removed) read in both themes.
- `tests/e2e-visual/scribe-v2.spec.mjs` is already red on main and its screenshot baselines will change: do not update them, list them in report §5.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: scribe, materials-queue; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/M/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `scribe-v2.css`, `scribe-v2.js` (minimal)
- `css/materials.css`
- `css/materials-modal.css`
- `css/materials-score.css`, `materials-score.js` (minimal)
- `materials-insights.css`
- `partials/profile-materials-modal.html`
- `partials/resume-generation-modals.html`
- `tests/paint-M.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

From F0's hand-off: F0's audit found `css/materials.css` `.expired-review-item__link` using `--jb-navy` as a fill with `--text-inverse`; move it to the action pair. `css/materials.css` carries 99 colour literals, the second most in the repo.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- Never edit `templates/materials/**`, `visual-themes.js`, `document-templates.js`, or the `--jb-materials-*` family tokens: generated documents are out of scope.
- `css/materials.css` has 13 `!important` rules; remove one only when you have proved what it was beating.
- `role-materials.js` is not in your fence.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'scribe-v2|css/materials|materials-score|materials-insights|profile-materials-modal|resume-generation-modals' tests/*.test.mjs | tr '\n' ' ') tests/paint-M.test.mjs
npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots scribe-edit-journey scribe-v2-desk grade-versions  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots grade-states materials-w2 materials-mrev
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/M/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/M/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
