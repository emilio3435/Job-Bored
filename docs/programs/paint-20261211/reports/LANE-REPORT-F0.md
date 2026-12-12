DONE

## 1. Mission
Lane F0 of PAINT (SPEC §3): Fresh ink tokens in Paper and Night shift, the kit on the §2.3 recipe, `<jb-bean>`, theme plumbing (`JobBoredTheme`, `<jb-theme-switch>`, pre-paint), the five §3.4 hosts and the pre-wired stubs, so the nine surface lanes start from one substrate. Branch `feat/paint-F0`, base `3839e953`, head `c9f90399` (code `846d099c` + captures `c9f90399`). Not pushed.

## 2. Claims that went red first (named)
`tests/paint-F0.test.mjs` copied onto a detached worktree of the base `3839e953` (evidence: `.lane-evidence/red-base.txt`, `.lane-evidence/green-head.txt`):
```
base 3839e953:  ℹ tests 65   ℹ pass 15   ℹ fail 50
head 846d099c:  ℹ tests 69   ℹ pass 69   ℹ fail 0
```
Red on base, each by name: every Night contrast pair (no Night block); paper `--jb-ink-3 on --jb-paper-3` (4.25:1); `--jb-edge` vs paper (undefined); "defines a Night shift block"; "Paper holds the SPEC §2.2 values"; "data-theme=night changes the resolved --jb-paper"; "sets color-scheme per theme"; "--jb-on-accent is #06283A in both themes"; "separates navy's two jobs"; "status, stage and fit tokens resolve in Night"; "dossier primitives alias the main palette"; "SPEC §2.3 edge tokens + legacy shadows"; all JobBoredTheme claims (set persists/applies/dispatches, system follows OS, applies stored theme on load, fade only with motion, pre-paint in index/privacy/terms); all `<jb-bean>` claims (four moods, token fills, static SVGs); each stub linked/parses/type-checked; load order; the three host claims (top bar rebuild, density on every render, recap/milestone placement); the kit-wears-Fresh-ink claims.
Green on base (pre-existing properties kept): 14 Paper contrast pairs that already held, and "Night only changes values" (vacuous without a Night block).

## 3. What shipped, file-and-fence
All inside the §3.1 fence.
- `tokens-v2.css` — §2.2 Paper values; `:root[data-theme="night"]` flipping primitives; `color-scheme` per theme; Night values for status (`ok|warn|err|info` + `-bg|-tint`), stage (`new|phone|passed|expired`; the rest alias flipping primitives) and fit; dossier primitives → aliases of the main palette; §2.3 tokens (`--jb-edge|shade|gloss|edge-w|press-shift`, radius 4/8/12/18, `--jb-shadow-rest|pop|lift|pressed|float|inset`); legacy shadows re-pointed (pencil/sticker/card/sm/md → rest; lg/hover/soft/strong/drawer → float); `--jb-on-accent: #06283A`; `--jb-action` own primitive (navy) → mint in Night, `--jb-navy-fill` alias; `--jb-amber-ink`, `--jb-bean-line`, `--jb-bean-eye`; 200 ms theme cross-fade under `html.jb-theme-fading`, not under reduced motion.
- `--jb-ink-3` → `#546C7C` (smallest step to 4.51:1 on paper-3); recorded in SPEC §2.2 and `DESIGN.md`.
- **Deviation (confirmed by the integrator):** Night `--jb-edge` is `#5A7F93` (3.48:1 on Night paper), not the spec's `#03131B` (1.26:1), because the kickoff requires edge vs paper ≥ 3:1 in both themes. The solid shadow stays dark via `--jb-shade`. Recorded in SPEC §2.2 and DESIGN.md.
- `style.css` — legacy alias audit by role (comment block in `:root`); all 32 colour literals → tokens; `.error-btn-primary:hover` text on mint → `--jb-on-accent`; legacy toast on ink edge + float, `--toast-info-bg` → opaque `--jb-info-tint`; host layout rules (`[data-jb-host]:empty`, milestone fixed layer at `--jb-z-toast`).
- `jb-ui.css` — kit on Fresh ink (`.jb-btn` variants with pop/lift/pressed, `.jb-chip` inked + pressable chips, inked-well fields, banner, float toast, sticker), new `.jb-card` (+`--pop`, `__group`), `.jb-press`, `.jb-empty`, `<jb-theme-switch>` and `<jb-bean>` styles; reduced motion drops every transform. `jb-a11y.css`: dialog + stage menu float, fields inked, scrim on `--jb-shade` (1 literal → 0). `jb-v2.css`: 5 literals → 0. `jb-type.css`, `jb-deco.css`: already token-only, unchanged.
- `jb-bean.js` (new) — `<jb-bean mood size decorative label>`, four moods from the board's symbols, token fills with Paper fallbacks, `role="img"` + per-mood label, no kill-switch; `window.JobBoredBean`.
- `assets/brand/bean-{curious,stoked,proud,sleepy}.svg` — generated from `jb-bean.js`, fixed Paper colours (test keeps shapes in step).
- `jb-theme.js` (new) — `JobBoredTheme.get/set/resolved`, `localStorage["jb-theme"]`, `jb:themechange`, system follows OS live, cross-tab sync; `<jb-theme-switch>` (three buttons) and `<jb-theme-switch compact>` (one toggle, used in the top bar).
- Pre-paint snippet at the top of `<head>` in `index.html`, `privacy.html`, `terms.html` (+ `jb-theme.js`/`jb-bean.js` tags on the legal pages). CSP: dev server and Pages meta both allow `'unsafe-inline'` script (existing pattern).
- Hosts: `flowing-chrome.js` `buildPaintHosts()` inside `buildActionsShell()` (theme + momentum; theme holds `<jb-theme-switch compact>`); `pipeline.js` one line in `buildToolbar` (density); `index.html` recap after `region:dawn:end`, milestone after the toast container.
- Stubs (valid no-ops on `window.JobBoredPaint.*`): `jb-toys.css`, `jb-momentum.js`, `jb-milestones.js`, `jb-recap.js`, `jb-tab-badge.js` (T), `jb-density.js` (P), `jb-state-bean.js` (S). Load order: theme/bean after `jb-ui.js`; state-bean after `today.js`; density after `pipeline.js`; toys after `pipeline-transition-adapter.js`; `jb-toys.css` before `jb-v2-legacy-hide.css`. `index.html` 1522 → 1550 lines; discovery-sheet order unchanged.
- `package.json` `typecheck:repo`: `node --check` for the 8 new scripts + `jb-ui.js`.
- `tools/paint-capture.mjs`: `--theme night` emulates a dark colour scheme and writes `data-theme` only for night.
- `jb-ui.demo.html` rebuilt on the kit with a full `<jb-theme-switch>`; spark/kbd rows dropped (retired in C4); busy sticker captioned.
- `JB-UI.md` (recipe, card/press/empty, bean, theme API, hosts), `DESIGN.md` Visual tokens rewritten (Fresh ink, both themes, edge recipe, edge budget).
- No existing test pinned a moved token value; none edited.

## 4. Floor results and user-acceptance evidence
Head `c9f90399` (code identical to `846d099c`).

`npm run lint:repo` — exit 0:
```
> command-center@0.3.0 lint:tokens
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm run typecheck:repo` — exit 0 (tail):
```
> tsc --noEmit --project integrations/browser-use-discovery/tsconfig.json


> command-center@0.3.0 typecheck:server
> tsc --noEmit --project server/tsconfig.json
```
`npm test -- <75 files matching the kickoff grep> tests/paint-F0.test.mjs` — exit 0:
```
ℹ tests 1187
ℹ suites 246
ℹ pass 1181
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 6
ℹ duration_ms 15211.9555
```
(Baseline of the same set on `3839e953` before any edit: 1118 tests, 0 fail.)

Playwright, `--ignore-snapshots`. The pinned chromium-headless-shell 1243 is not installed and `npx playwright install` fails to download, so both suites ran through a scratch wrapper config that imports the repo config unchanged and sets `launchOptions.executablePath` to the installed shell 1255 (harness issue filed):
```
e2e-smoke:              32 passed (38.1s)
e2e-journey shell-today:   13 passed (11.5s)
```
**Hermetic suites without the pinned Chromium (integrator follow-up):** the wrapper is now committed as `tools/paint-pw.config.mjs`. The Chromium lookup moved to `tools/paint-chromium.mjs` and `tools/paint-capture.mjs` uses it too. Usage:
```
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots [filters]
```
It imports the named config unchanged, resolves `testDir` and `outputDir` against that config's folder, and sets `use.launchOptions.executablePath` to `PAINT_CHROMIUM`, or else to the newest cached headless shell (or leaves the pinned browser if none is cached). Proof:
```
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs   … --ignore-snapshots              → 32 passed (38.0s)  (EXIT=0)
PAINT_PW_CONFIG=tests/e2e-journey/playwright.config.mjs … --ignore-snapshots shell-today  → ✓  11 tests/e2e-journey/shell-today.spec.mjs:320:1 › should not call a loading or failed pipeline empty in the Brief (1.4s)
  13 passed (15.1s)  (EXIT=0)
resolved: testDir=tests/e2e-smoke, outputDir=tests/e2e-smoke/test-results, exe=…/chromium_headless_shell-1255/…; PAINT_CHROMIUM=/opt/custom/chrome → exe=/opt/custom/chrome
npm run lint:repo → EXIT=0; paint-capture --only kit after the refactor → 1/1 shots ok
```

Live acceptance spec (scratch, hermetic harness, same wrapper):
```
ACCEPT width=1440 paperBg=rgb(255, 253, 246) nightBg=rgb(14, 42, 56) topBarNight=color(srgb 0.054902 0.164706 0.219608 / 0.88)
ACCEPT width=390 paperBg=rgb(255, 253, 246) nightBg=rgb(14, 42, 56) topBarNight=color(srgb 0.054902 0.164706 0.219608 / 0.88)
ACCEPT first-body theme=["night","#0E2A38"]
ACCEPT hosts before=1,1,1,1,1 after=1,1,1,1,1 recapPrev=region-dawn switch=true
ACCEPT hover=["matrix(1, 0, 0, 1, -2, -2)","rgba(0, 56, 81, 0.95) 5px 5px 0px 0px, rgba(255, 255, 255, 0.9) 0px 1px 0px 0px inset"] press=matrix(1, 0, 0, 1, 2, 2) reduced=["none","rgba(0, 56, 81, 0.95) 5px 5px 0px 0px, rgba(255, 255, 255, 0.9) 0px 1px 0px 0px inset"]
  6 passed (8.9s)
```
`gitleaks protect --staged --redact`: "no leaks found" for both commits.

`node tools/check-jb-ui-budget.mjs` (not a gate): jb-ui.js min=4959 (unchanged, ✓); jb-ui.css min=15960 (base 11369; budget 6000 ✗, failing before this lane).

Captures (`docs/programs/paint-20261211/captures/F0/`, chromium 159.0.8154.6 in all three manifests, widths 1440 and 390): `before/` at base `3839e953` (Paper); `paper/` and `night/` at `846d099c`. Ids: kit, today, dawn, pipeline, login-gate, legal-privacy. 12/12 ok each. Looked at: kit 1440 both themes, kit-390 night, today 1440/390 both, dawn-1440 night, pipeline-1440 both, login-gate-1440 both, legal-privacy-1440 night.

Acceptance:
- Theme control in the top bar turns the whole page to Night and back at 1440 and 390 — **met** (live spec: body `rgb(255,253,246)` ↔ `rgb(14,42,56)`, `aria-pressed` flips, storage written).
- Reload keeps the choice with no flash — **met** (first animation frame already has `data-theme="night"` and `--jb-paper: #0E2A38`).
- Match system follows the OS — **met** (live spec).
- Paper kit buttons/chips show ink edge + solid shadow, lift on hover, press on click — **met** (hover `matrix(1,0,0,1,-2,-2)` + lift shadow, active `matrix(…,2,2)`; kit-1440 paper).
- Reduced motion: nothing moves — **met** (transform `none`, shadow change only).
- Night: kit demo and top bar fully readable — **met** (kit-1440/390 night, today-1440 night: no white patches, no dark-on-dark in the kit or top bar).
- Hosts survive a re-render — **met** (unit test rebuilds the cluster and renders the toolbar twice; live: `JB_V2.disable(); enable()` leaves 1 of each host, recap still right after `#region-dawn`, switch mounted).
- Demo page empty rows fixed — **met** (spark/kbd rows dropped; busy sticker captioned).

## 5. Unverified / out of scope noticed / token wishes
- **Not run:** the full unit suite (integrator, on the M1). Visual snapshot specs with baselines the integrator regenerates: `tests/e2e-visual/leads.spec.mjs-snapshots`, `tests/e2e-visual/scribe-v2.spec.mjs-snapshots`.
- **Legacy names used both ways (owning lanes split them):**
  - `--navy` (now `--jb-navy`, foreground, flips): used as a fill with `--parchment` text in `role-case.css` (`.case__rail`, `.case__btn--primary`, `.case__seg-b--on`, `.case__workflow-actions [aria-pressed]`, `.case__fit-cta button`, `.case__step--done .case__step-dot`, `.case__ev-dot`) and `role.css` (lines ~267, ~845) — lane D: fills → `--jb-action` / `--jb-on-action`. Readable in Night today (cream fill, dark text) but not the mint primary.
  - `--jb-navy` as a fill with `--jb-ink-inverse` text: `pipeline.css` `.pipe-tool__btn`, `.pipe-url-modal__primary` (lane P); `flowing-chrome.css` `.page-nav__pill.is-active`, `.page-top__action--primary` (lane S). Same: readable, not mint.
  - `--jb-ink-inverse` as text on mint/amber/rose/violet/mint-deep flags in `pipeline.css` (~1089, 1344–1370): white on mint in Paper; lane P → `--jb-on-accent` on mint.
  - `css/materials.css` `.expired-review-item__link` uses `--jb-navy` as fill with `--text-inverse` (lane M). `--text-inverse` in `css/login-gate.css` and `css/oneflow.css` (3 each) need a check (lane O).
- **Worst surfaces still on literals (Night will show them):** `css/discovery-setup-wizard.css` 137, `css/materials.css` 99, `fit-profile.css` 92, `css/brief.css` 58, `css/cards-drawer.css` 40, `role.css` 39, `css/discovery-drawer.css` 37, `materials-queue.css` 33, `role-case.css` 30, `css/oneflow.css` 26, `css/login-gate.css` 25 (baseline counts). Seen in captures: login gate "Did you know?" heading is dark-on-dark in Night and "Log in with Google" is white on a mint gradient (lane O); Dawn's score sticky note goes olive in Night (`--jb-yellow-tape` night value; lane S may want its own alias).
- Baseline literal counts dropped (style.css 32→0, jb-v2.css 5→0, jb-a11y.css 1→0); `tools/lint-tokens.baseline.json` not regenerated (integrator).
- Night `--jb-edge` `#5A7F93`: confirmed by the integrator.
- Hosts notes for owners: the milestone host has no `aria-live` (lane T owns the polite announcement); every host is `display:none` while empty.
- Compact theme switch is one toggle (Paper ↔ Night); "Match system" lives in the full `<jb-theme-switch>`, which lane X mounts in Settings.
- Token wishes: none outstanding; new names available to lanes: `--jb-navy-fill`, `--jb-amber-ink`, `--jb-shadow-inset`, `--jb-bean-line`, `--jb-bean-eye`.
- Harness: Playwright pinned chromium 1243 missing and not downloadable here (`report-harness-issue` filed); suites run on the newest cached shell through `tools/paint-pw.config.mjs`.
