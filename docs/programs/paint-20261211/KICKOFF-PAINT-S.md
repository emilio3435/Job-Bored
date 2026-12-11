# Lane S — the top bar, Today, the Daily Brief and the queue strip

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint the page shell: the sticky top bar, the Today queue, the Daily Brief stickers, funnel, feed and noticings, the materials queue strip and the what's-next banner.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `tests/paint-S.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- The top bar shows the bean, the live wordmark, the nav pills, the theme control and the momentum host without wrapping badly at 390 (the More menu still works).
- The Daily Brief headline stays in Caveat; the four stat stickers are edged cards with sparklines in token colours; the funnel and feed use hairlines, not edges.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: today, dawn, materials-queue; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/S/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `flowing-chrome.css`
- `flowing-chrome.js` (only the contents of the brand mark, around lines 161–179: inside the existing brand container, replace the raster `<picture>` and the wordmark SVG with `<jb-bean>` plus the live-text wordmark; keep the container's classes, every adopted button and F0's hosts)
- `tests/flowing-chrome-brand.test.mjs` (it pins the `<picture>`, its sources and the old wordmark SVG: update those assertions to the new mark)
- `today.css`
- `dawn.css`
- `materials-queue.css`
- scoped what's-next banner rules in `flowing-chrome.css` (the banner borrows `.btn-modal-secondary` and `.login-gate__text-btn`; override them under the banner root, do not edit `css/overlay.css` or `css/login-gate.css`)
- `jb-state-bean.js` (stub from F0): a self-contained decorator that watches the Today and Dawn regions and adds a `<jb-bean>` in the right mood to their existing empty and waiting state elements, found by their existing classes (`today.js` ~242–265 and ~334–343, `dawn.js` ~176–198 render them); it survives re-renders and never edits their text
- `tests/paint-S.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

Visible layout faults already on this surface, yours to fix as part of the paint: at 390 the Daily Brief date line runs into "3 MIN READ"; the brief's content sits flush against the left edge at 390 and 1440.

From F0's hand-off: F0's audit found, in `flowing-chrome.css`: `.page-nav__pill.is-active` and `.page-top__action--primary` use `--jb-navy` as a fill with `--jb-ink-inverse` text. Move them to the action pair so the active pill and "Add job" are mint in Night, not cream.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js` are never edited (§0.9). If a look needs new markup there, write the request in report §5.
- Hosts are placed by F0; do not move or re-create them.
- `jb-state-bean.js` is read-only toward the app: it adds one element per state, wrapped so an exception cannot break the page.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'flowing-chrome\.(css|js)|today\.css|dawn\.css|materials-queue\.css|whats-next' tests/*.test.mjs | tr '\n' ' ') tests/paint-S.test.mjs
npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots shell-today  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots shell-structure
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/S/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/S/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
