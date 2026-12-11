# Lane P — the pipeline board and cards

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint the board and its sticker cards on top of the merged #181 card work, finish #181's two noted follow-ups, and add the density choice and the stage stamp.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `jb-density.js` sets `data-density` on the pipeline region and stores the choice locally.
- The two #181 follow-ups are done and named in the commit.
- `tests/paint-P.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- Cards are the showpiece: ink edge, rest shadow, lift on hover, press on click; stage colour only on the dot and a thin rail; fit and pay chips in token colours. Columns are hairline groups, not edged boxes (edge budget).
- #181 follow-up 1: the contents of the "+N" chip are reachable by keyboard and touch (focusable, opens on tap and Enter, closes on Escape and outside tap).
- #181 follow-up 2: in list view at 375 with a mouse, the star and pencil controls no longer overlap.
- Density: a roomy/compact control in `[data-jb-host="density"]` changes card padding and gaps, persists across reload, and defaults to roomy.
- Stage stamp: when a card changes stage it lands with a short stamp (scale and a ring in the stage colour); reduced motion gets none.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: pipeline, demo-board; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/P/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `pipeline.css`
- `pipeline.js`
- `pipeline-transitions.js`
- `pipeline-transition-adapter.js`
- `recruiter-strip.css`
- `recruiter-strip.js`
- `jb-density.js` (stub from F0; the `[data-jb-host="density"]` host in the toolbar is already placed by F0)
- `tests/paint-P.test.mjs`, and `tests/pipeline-*.test.mjs` only where a pinned value genuinely moved

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

From F0's hand-off: F0's audit found, in `pipeline.css`: `.pipe-tool__btn` and `.pipe-url-modal__primary` use `--jb-navy` as a fill with `--jb-ink-inverse` text (move to the action pair), and the flags around lines 1089 and 1344–1370 put `--jb-ink-inverse` text on mint, amber, rose and violet fills (white on mint in Paper today: move to `--jb-on-accent` or the right ink).

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- Write-back contracts stay: `data-action`, `data-stable-key`, the selectors in `PIPELINE-CARDS-HANDOFF.md`, expand persistence.
- Breakpoints stay on the token scale (`tests/holes-board-breakpoints.test.mjs`).
- `tests/pipeline-chip-contrast.test.mjs` must still pass in Paper; add the Night pairs to your own test.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'pipeline\.(css|js)|pipeline-transition|recruiter-strip|jb-density' tests/*.test.mjs | tr '\n' ' ') tests/paint-P.test.mjs
npx playwright test --config tests/e2e-smoke/playwright.config.mjs --ignore-snapshots board-apply pipeline-rendered-event  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots inline-actions apply-checklist-strip
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/P/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/P/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
