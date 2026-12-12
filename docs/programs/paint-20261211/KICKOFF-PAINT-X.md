# Lane X — settings and the shared modal chassis

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint Settings and every small modal, give all modals one chassis look, and add the theme choice to Settings.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- The Appearance row exists and uses `<jb-theme-switch>`; it adds one line of new copy at most.
- `tests/paint-X.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- Every modal is a floating layer with the same header, close control, body padding and footer button row; `.btn-modal-primary` and `.btn-modal-secondary` look identical to `.jb-btn` primary and secondary everywhere (about 60 uses).
- Settings tabs read as tabs in both themes; form fields follow the input recipe; saved, blocked and error states are clear.
- An Appearance row in Settings offers Paper, Night shift and Match system and stays in step with the top-bar control.
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: settings- (prefix); `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/X/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `settings-tabs.css`
- `css/settings-profile.css`
- `css/brief.css` (live modal rules only; leave legacy brief rules)
- `css/overlay.css`
- `css/blacklist-manager.css`
- live `.detail-*` rules in `css/cards-drawer.css` (leave legacy kanban rules)
- `partials/settings-modal.html`, `partials/scraper-setup-modal.html`, `partials/expired-review-modal.html`, `partials/ingest-manual-modal.html`, `partials/linkedin-capture-modal.html`
- `settings-tabs.js` or `settings-jb-v2-tab.js` (add an Appearance row that mounts `<jb-theme-switch>`)
- `tests/paint-X.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

From F0's hand-off: Mount the full three-way `<jb-theme-switch>` (not the compact toggle) in the Appearance row; it already stays in step with the top-bar control through `jb:themechange`.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- `css/brief.css` and `css/cards-drawer.css` are mixed files: find out which rules are live under `body.jb-v2` before touching them, and leave legacy-only rules alone.
- `settings-modal.js`, `settings-profile-tab.js`, `jb-a11y.js` dialog behaviour are not in your fence.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'settings-tabs|settings-profile|css/brief|overlay\.css|blacklist-manager|cards-drawer|settings-modal|scraper-setup-modal|expired-review-modal|ingest-manual-modal|linkedin-capture-modal' tests/*.test.mjs | tr '\n' ' ') tests/paint-X.test.mjs
npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots ux01-f-states-settings cdesk-modelui-settings  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots settings-judge
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/X/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/X/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
