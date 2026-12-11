# Lane L — leads, the discovery drawer, hunts and the runs log

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint everything about finding jobs: the Leads region (filters and chat), the discovery drawer with its coach marks and run preview, Hunts, and the runs log modal.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `tests/paint-L.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- Leads rows are a hairline list, with the selected lead as the one edged object; the chat composer follows the input recipe.
- The discovery drawer and runs log are floating layers (edge plus float shadow), with the live-run states (running, ok, warning, failed) readable in both themes.
- The `leads.spec.mjs` screenshot baselines will fail by design; do not update them, list them in report §5.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: leads, discovery-drawer, hunts, runs-log; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/L/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `leads.css`
- `leads.js`, `leads-core.js`, `leads-tune.js`, `leads-agent.js` (minimal: class additions and empty states)
- `css/discovery-drawer.css`
- `css/discovery-coachmark.css`
- `css/discovery-run-preview.css`
- `css/hunts.css`, `hunts-ui.js` (minimal)
- `css/runs-log.css`, `runs-tab.js` (minimal)
- `partials/discovery-drawer.html`, `partials/discovery-runs-modal.html`, `partials/discovery-run-preview.html`
- `tests/paint-L.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- `discovery-drawer.js`, `discovery-coach.js`, `discovery-run-preview.js`, `discovery-run-tracker.js` are not in your fence: CSS and the three partials only.
- `tests/index-html-size.test.mjs` pins the discovery sheet link order; you do not touch `index.html`.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'leads|discovery-drawer|discovery-coachmark|discovery-run-preview|hunts|runs-log|runs-tab' tests/*.test.mjs | tr '\n' ' ') tests/paint-L.test.mjs
~/.agents/m1run --name paint-L . HEAD -- 'npm ci && npm test'
npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots leads-journey  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots runhist-fe
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/L/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/L/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
