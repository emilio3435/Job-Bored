# Lane F0 — the shared foundation every other lane builds on

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. No other lane is running. Nine lanes start from your merged result, so what you leave unclear they will each invent differently.

Goal: Land SPEC §3: the Fresh ink tokens in Paper and Night shift, the kit, `<jb-bean>`, the theme plumbing, the hosts and the pre-wired stub files, so that the app already looks repainted wherever it is on tokens and switches to Night without a flash.

Success means:
- `tokens-v2.css` holds every value in SPEC §2.2 and §2.3 for Paper, and a `:root[data-theme="night"]` block that flips the primitives; status, stage and fit tokens have Night values; dossier primitives are aliases of the main palette; `color-scheme` is set per theme.
- `--jb-on-accent` is the dark primitive `#06283A` in both themes (not an alias of navy). Navy's two jobs are separated: `--jb-navy` is foreground and flips; fills go through `--jb-action`/`--jb-on-action`, with `--jb-navy-fill` as the legacy fill alias. You audit every legacy alias in `style.css` `:root` and each use of them inside `style.css` so it resolves to the right role in Night, and you list in report §5 the legacy aliases that other sheets use both ways (for example `--navy` in `role-case.css`) so the owning lanes split them.
- A contrast check you write (in `tests/paint-F0.test.mjs`) computes WCAG ratios from the token values and proves, in both themes: ink, ink-2, ink-3 on paper, paper-2 and paper-3 are at least 4.5:1 (ink-3 on paper-3 is 4.25:1 with the spec's Paper values: darken `--jb-ink-3` by the smallest step that passes and record the value in the spec's §2.2 table and `DESIGN.md`); `--jb-on-action` on `--jb-action` at least 4.5:1; `--jb-on-accent` on mint at least 4.5:1; each status text on its tint at least 4.5:1; `--jb-edge` against `--jb-paper` at least 3:1.
- The kit (`.jb-btn` variants, `.jb-chip`, fields, banner, toast, `.jb-sticker`) uses the §2.3 recipe; `.jb-card`, `.jb-press` and `.jb-empty` exist and are documented in `JB-UI.md`; `jb-ui.demo.html` shows them in both themes.
- `<jb-bean mood size>` renders the canonical drawing from the direction board in all four moods, works without `body.jb-v2`, and follows the theme.
- `window.JobBoredTheme` and `<jb-theme-switch>` work as SPEC §3.1 says; the stored theme is applied before first paint on `index.html`, `privacy.html` and `terms.html`; choosing `system` follows the OS.
- You place all five hosts in SPEC §3.4, each where its owning script builds the surrounding markup: theme and momentum in the right cluster that `flowing-chrome.js` builds (around lines 277–296), density in the toolbar that `pipeline.js` builds (around lines 1391 and 1730; one additive line), milestone as a fixed layer, recap as a sibling right after the `dawn` region in `index.html`, outside the element `dawn.js` replaces. Hosts survive a re-render of their region (prove it in your test). `<jb-theme-switch>` is mounted in the theme host and switches the whole page.
- `assets/brand/bean-curious.svg`, `bean-stoked.svg`, `bean-proud.svg`, `bean-sleepy.svg` exist as standalone files with the same shapes as `<jb-bean>` and fixed Paper colours.
- Every stub in SPEC §3.1 (`jb-toys.css`, `jb-momentum.js`, `jb-milestones.js`, `jb-recap.js`, `jb-tab-badge.js`, `jb-density.js`, `jb-state-bean.js`) is committed as a valid no-op, linked from `index.html` in a sensible order, added to `typecheck:repo`, and allowed by whatever allowlists the repo has (see `tests/beaudit-p-static-allowlist.test.mjs`, `tests/pages-deploy-contract.test.mjs`, `tests/index-html-size.test.mjs`, `dev-server.mjs` read-only).
- `node tools/paint-capture.mjs --theme night` produces Night captures. `DESIGN.md` describes Fresh ink, both themes, the edge recipe and the edge budget.
- Pinned token values that moved (hexes, radii, shadows) are updated in the tests that pin them, each named in the commit body.
- `tests/paint-F0.test.mjs` exists and covers: contrast ratios in both themes; `data-theme=night` changes computed `--jb-paper`; each stub file is linked and parses; `<jb-bean>` defines four moods; `JobBoredTheme.set()` persists and dispatches `jb:themechange`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person opens the app (hermetic harness), clicks the theme control in the top bar, and the whole page turns to Night shift and back, at 1440 and 390. Reloading keeps the choice with no flash of the other theme.
- In Paper, kit buttons and chips show the ink edge and solid shadow, lift on hover and press on click. With reduced motion on, nothing moves.
- In Night, the kit demo page and the top bar are fully readable: no white patches, no dark-on-dark text. Surfaces still on literals will look wrong in Night; that is expected and is the other lanes' work. List the worst ones in report §5 so the integrator can check they get fixed.
- Reference: `direction/direction-board.dc.html`, sections "The mark", "Colour", "Edges and parts".
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: kit, today, dawn, pipeline, login-gate, legal-privacy; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/F0/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- SPEC §3.1 list: `tokens-v2.css`, `style.css`, `jb-ui.css`, `jb-ui.js`, `jb-type.css`, `jb-deco.css`, `jb-a11y.css`, `jb-v2.css`, new `jb-bean.js`, new `jb-theme.js`, the new stub files, `assets/brand/bean-*.svg` (four files), `index.html` (head, link/script lists, hosts), `privacy.html` and `terms.html` (pre-paint snippet and `jb-bean.js`/`jb-theme.js` tags only), `package.json` (`typecheck:repo` list only), `tools/paint-capture.mjs`, `JB-UI.md`, `DESIGN.md`, `jb-ui.demo.html`, `flowing-chrome.js` (only to create the top-bar hosts), `pipeline.js` (only the one-line density host), `tests/paint-F0.test.mjs`, and tests that pin a token value you moved.

Out of fence (leave unchanged): Every surface stylesheet. You repaint through tokens and the kit only; do not chase individual screens.

Visible layout faults already on this surface, yours to fix as part of the paint: on `jb-ui.demo.html` the jb-spark rows, the jb-kbd row and one sticker card render empty; fix the demo page (or drop rows for parts that no longer exist).

## Consumes
Nothing. `tools/paint-capture.mjs` and `captures/before/` already exist on the integration branch.

## Non-negotiables
- Token names that exist today keep working (aliases stay); you change values and add names.
- No `body:not(.jb-v2)` kill-switch on `<jb-bean>` or `<jb-theme-switch>`.
- Classic scripts only: no `import`/`export`, attach to `window`, `defer`, keep load order sane.
- `index.html` stays under 2000 lines and the discovery-sheet link order is unchanged.
- `tools/check-jb-ui-budget.mjs` already fails on main (`css=11369/6000`) and is not a gate; record the new numbers in report §4 and do not chase it.
- Type rules keep `:where(body.jb-v2)` (zero specificity; `tests/ux01-c3-component-kit.test.mjs` preserves it).

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'tokens-v2\.css|style\.css|jb-ui\.(css|js)|jb-type\.css|jb-deco\.css|jb-a11y\.css|jb-v2\.css|index\.html|package\.json' tests/*.test.mjs | tr '\n' ' ') tests/paint-F0.test.mjs
~/.agents/m1run --name paint-F0 . HEAD -- 'npm ci && npm test'
npx playwright test --config tests/e2e-smoke/playwright.config.mjs --ignore-snapshots  &&  npx playwright test --config tests/e2e-journey/playwright.config.mjs --ignore-snapshots shell-today
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/F0/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/F0/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
