DONE

## 1. Mission
Lane X (PAINT): repaint Settings and every small modal on Fresh ink, give all modals one chassis, add an Appearance row (full `<jb-theme-switch>`) to Settings. Base 75207a3d (feat/paint-integration), head 554081e7 + capture commit.

## 2. Claims that went red first (named)
`tests/paint-X.test.mjs`, run before any CSS edit: 13 of 16 red (✖), then 16/16 green:
  ✖ settings-tabs.css has zero colour literals (1.634458ms)
  ✖ css/settings-profile.css has zero colour literals (0.8845ms)
  ✖ css/brief.css live modal rules (after the marker) have zero colour literals (0.276583ms)
  ✖ .modal-card floats: ink edge + --jb-shadow-float (0.7045ms)
  ✖ .detail-drawer floats: ink edge + --jb-shadow-float (0.203541ms)
  ✖ .btn-modal-primary matches .jb-btn--primary (action pair, edge, pop, lift, press) (0.106125ms)
  ✖ .btn-modal-secondary matches .jb-btn--secondary (paper, navy ink, edge, pop) (0.102541ms)
  ✖ close controls share one inked icon-button look (0.093375ms)
  ✖ the selected Settings tab is inked; the setup blocks stay hairline (edge budget) (0.469541ms)
  ✖ modal inputs follow the input recipe (edge, desk fill, inset) (1.673292ms)
  ✖ the Fit Profile loading placeholder renders .jb-empty + <jb-bean mood=sleepy> (0.288667ms)
  ✖ mounts the full three-way <jb-theme-switch> in an Appearance block, before the v2 block (1.493042ms)
  ✖ mounts once, however many times init runs (0.543416ms)
(The 3 that passed at once were literal checks on css/overlay.css, css/blacklist-manager.css and .detail-drawer__close, which had no literals to begin with; their edge/shadow claims above were red.)
Shadow-hierarchy follow-up (integrator note), run against HEAD e98be64f CSS before the change:
  ✖ .btn-modal-secondary is a secondary: paper, navy ink, edge, light rest shadow (no pop) (0.699417ms)
  ✖ close controls are inked icon buttons: edge only, no offset shadow (0.271709ms)
  ✖ the selected Settings tab is inked; the setup blocks stay hairline (edge budget) (0.405208ms)
ℹ pass 13
ℹ fail 3
Green after 554081e7: pass 16, fail 0.

## 3. What shipped, file-and-fence
- `css/overlay.css`: modal chassis. `.btn-modal-primary` = `.jb-btn--primary` (action pair, ink edge, pop, lift, press); `.btn-modal-secondary` = secondary (paper, navy, edge, rest shadow, lifts to pop). One inked close control for every `.modal-overlay` (`.settings-modal-close`, `.profile-modal__close-x`): edge only, no offset shadow. `.detail-drawer` floats (edge + `--jb-shadow-float`). Reduced-motion: no transform.
- `css/brief.css`: marker comment "PAINT X: live modal rules below" before the live settings/scraper/discovery-modal rules; every literal below it moved to tokens; `.modal-card` floats (paper, edge, radius-lg, float); `.modal-input` follows the input recipe; `.btn-discovery`, `.btn-discovery-setup(--secondary)`, `.btn-copy-scraper(--primary)` look like `.jb-btn` with the shadow hierarchy. Legacy brief above the marker untouched.
- `settings-tabs.css`: zero literals. Open tab = ink edge + fill + mint tab mark (no offset shadow); setup blocks, receipts, judge = hairline + desk fill (edge budget); danger block on err tokens; v2 switch inked; sync bar buttons on recipe (primary moved navy+ink-inverse → action pair); doctor dialog floats; grading fields/buttons on recipe; `#settingsModal .status-select` input recipe; Appearance row layout (one line at 390).
- `css/settings-profile.css`: zero literals; status/badge colours on ok/warn/err tokens; buttons inked.
- `css/cards-drawer.css`: only the live `.detail-drawer__close` (+hover/focus). Legacy kanban rules untouched.
- `partials/settings-modal.html`: Fit Profile loading placeholder wrapped in `.jb-empty` with `<jb-bean mood="sleepy" decorative>`; the existing `<p class="settings-tab-panel__lede">` and copy kept.
- `settings-jb-v2-tab.js`: `ensureAppearanceRow()` builds a setup block "Appearance" (the one new line of copy) mounting the full `<jb-theme-switch label="Appearance">` before the v2 block; idempotent; stays in step with the top bar through jb-theme.js.
- `tests/paint-X.test.mjs`: literals, edge/shadow consumption, `.jb-empty`, Appearance row (node:vm + fake DOM).
- No class, id, data-* or element renamed or removed. `partials/scraper-setup-modal.html`, `expired-review-modal.html`, `ingest-manual-modal.html`, `linkedin-capture-modal.html`, `css/blacklist-manager.css` needed no change (chassis/CSS carry them; blacklist sheet already literal-free).
Commits: e98be64f (surfaces), 554081e7 (shadow hierarchy), then captures.

## 4. Floor results and user-acceptance evidence
`npm run lint:repo` → eslint clean; `lint:skills` OK; `lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)`
`npm run typecheck:repo` → exit 0 (tsc browser-use-discovery, server: no output)
`npm test -- <44 files from the kickoff grep> tests/paint-X.test.mjs` → `ℹ tests 749 · pass 743 · fail 0 · todo 6` (re-run after the shadow change: paint-X pass 16 fail 0; lint:tokens ok)
Full `npm test` (local, via runq, at 554081e7):
```
ℹ tests 8508
ℹ pass 8500
ℹ fail 1
ℹ todo 7
✖ persists and can remove the canonical submission evidence record  (known base red)
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback  (known base red)
```
Playwright (wrapper tools/paint-pw.config.mjs, --ignore-snapshots, spec files named explicitly because the load guard reads bare filters as a whole-suite run):
- e2e-journey ux01-f-states-settings + cdesk-modelui-settings: `9 passed (17.7s)`
- e2e-visual settings-judge: `2 passed (4.5s)`
(run at e98be64f; the later change is shadow tokens only)
`gitleaks protect --staged --redact` → `no leaks found`

Captures (1440 and 390, Paper and Night, head 554081e7, chromium 159.0.8154.6, same browser as before-set):
- `captures/X/before/` (base 75207a3d), `captures/X/paper/`, `captures/X/night/`: settings-google|ai|fit-profile|scraping|ats-scoring|upgrades — 12/12 ok each.
- `captures/X/paper/modals/`, `captures/X/night/modals/`: Appearance row, scraper setup, expired review, ingest manual, LinkedIn capture, Dismissed & blocked — 12/12 ok each. These ids are not in the collector; they came from an uncommitted scratch copy of tools/paint-capture.mjs with six extra surfaces (forced `display:flex` for the three modals with no opener).
```
docs/programs/paint-20261211/captures/X/night/manifest.json:  "head": "554081e7ce1ce61aca0e62658806b558c31a800d",
docs/programs/paint-20261211/captures/X/night/manifest.json:  "browser": "chromium 159.0.8154.6",
docs/programs/paint-20261211/captures/X/paper/modals/manifest.json:  "head": "554081e7ce1ce61aca0e62658806b558c31a800d",
docs/programs/paint-20261211/captures/X/paper/modals/manifest.json:  "browser": "chromium 159.0.8154.6",
docs/programs/paint-20261211/captures/X/before/manifest.json:  "head": "75207a3dbac5c9c37e0c0b6db771f12b75a35c9a",
docs/programs/paint-20261211/captures/X/before/manifest.json:  "browser": "chromium 159.0.8154.6",
```
All 48 final PNGs opened and looked at.

Acceptance:
- Each surface in Paper and Night at 1440/390, nothing unreadable, no leftover light patch, no clipped text, no new sideways scroll: **met** for Settings (6 tabs) and the five modals.
- Every modal is a floating layer with the same header, close control, body padding and footer row; `.btn-modal-*` look like `.jb-btn` primary/secondary: **met** for the chassis parts X owns. The expired-review head/toolbar and LinkedIn-capture header keep their own layout from css/materials.css / css/materials-modal.css (lane M), see §5.
- Settings tabs read as tabs in both themes; fields follow the input recipe; saved/blocked/error states clear: **met** (settings-judge saved/key-error states green; danger block and sync banner on err/warn tokens).
- Appearance row offers Paper / Night shift / Match system and stays in step with the top bar: **met** (night capture shows Night shift pressed; behaviour is jb-theme.js `jb:themechange`).
- Empty/error/long content: **met** for what X renders (long sheet id wraps in the receipt; blocked list long titles wrap). Fit Profile waiting state uses `.jb-empty` + sleepy bean.
- Shadow hierarchy (integrator note): **met** in X's selectors. Straddling badges: none in X's surfaces.

## 5. Unverified / out of scope noticed / token wishes
- Literal survivors in X's files, all in legacy-only rules left alone per the kickoff: css/brief.css above the marker (legacy brief dashboard: lines ~69–687, 10 literals); css/cards-drawer.css legacy kanban/drawer rules (~38 literals; only `.detail-drawer__close` is live, the rest is pipeline-render.js).
- Empty/error states rendered by scripts outside the fence, not given `.jb-empty`: expired-review "All clear" (`expired-review-ui.js` → `.expired-review-empty`), blacklist empty line (`blacklist-manager.js`). Need a one-line markup change in those scripts.
- The loading `.jb-empty` names no next step (it is a transient waiting state; adding an action would be new copy).
- Lane M overlap: `.settings-modal-head/.settings-modal-close/.modal-card--wide` live in css/materials.css; `.profile-modal__close-x` in css/materials-modal.css. X restyles the close controls under `.modal-overlay` (0,2,0) in css/overlay.css so M's 0,1,0 rules lose cleanly. Expired-review card head gradient, mint "Run cleanup now" pill and bulk pills are M's.
- LinkedIn capture modal at 1440 runs edge to edge vertically (no top gap) — css/materials-modal.css, M's fence; pre-existing.
- Upgrades tab uses emoji icons (🎯🪪☁️🔗) in markup — copy/markup unchanged per §0.8; a candidate for the polish pass.
- `.modal-textarea` (css/materials.css) is not on the input recipe inside X's modals; it already reads correctly in both themes.
- The kit's `jb-a11y-dialog` Restore buttons and `jb-theme-switch` segmented look are F0's; Restore still carries pop (integrator is adjusting the kit).
- Specs with snapshots touched by this repaint (integrator regenerates): tests/e2e-visual/settings-judge.spec.mjs (ran with --ignore-snapshots).
- No token wishes.
