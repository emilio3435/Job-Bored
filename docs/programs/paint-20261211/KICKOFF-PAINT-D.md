# Lane D — the role dossier

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint the role dossier in both of its skins (the classic case and the tabbed workflow dossier) so they share one palette and one edge language with the rest of the app.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `tests/paint-D.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- The dossier masthead stays the one dark surface in Paper (navy with paper text); in Night it becomes the one raised surface. The identity header, tabs, evidence and actions use the main palette: no separate dossier navy or parchment.
- `--wf-*` variables in `workflow-ui.css` resolve to semantic tokens.
- The fit gauge, provenance labels and people strip read in both themes.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: dossier; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/D/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `role.css`
- `role-case.css`
- `workflow-ui.css`
- `role.js`, `role-case.js`, `role-workflow.js`, `role-applying.js` (minimal: class additions and empty states)
- `tests/role-case-a11y.test.mjs` (it pins `clip-path: inset(0 round 14px)`, which moves with the radius scale: update that assertion)
- `tests/paint-D.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

From F0's hand-off: F0's audit found navy used as a fill with parchment text here: `role-case.css` `.case__rail`, `.case__btn--primary`, `.case__seg-b--on`, `.case__workflow-actions [aria-pressed]`, `.case__fit-cta button`, `.case__step--done .case__step-dot`, `.case__ev-dot`, and `role.css` around lines 267 and 845. Move each to `--jb-action` / `--jb-on-action`.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- #172 just changed this layout: keep its structure and hierarchy exactly; this is the repaint it deferred.
- Dossier rules from its spec still hold: no `minmax(0,1fr)` track in multi-track rows, no `outline:none` without a `:focus-visible` rule, no font-size below 10px.
- The legacy alias `--navy` is used here for both text and filled controls (`role-case.css` ~71, ~132, ~244). Split the uses: text and icons take the foreground navy; primary controls and fills take `--jb-action` with `--jb-on-action`. Otherwise Night shows cream buttons with cream text.
- `role-materials.js` and `recruiter-strip.*` are not in your fence.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'role\.css|role-case|workflow-ui|role-workflow|role-applying' tests/*.test.mjs | tr '\n' ' ') tests/paint-D.test.mjs
npx playwright test --config tests/e2e-smoke/playwright.config.mjs --ignore-snapshots case-dossier dossier-layout  &&  npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots case-people-writeback
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/D/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/D/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
