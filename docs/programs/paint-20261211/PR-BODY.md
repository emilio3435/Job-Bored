## What this is

A full repaint of JobBored that keeps its character (warm paper, navy pen, mint bean, handwritten headlines) and gives every live screen a new coat: **Fresh ink**. The logo and the interface are now drawn with the same pen: an ink outline, a solid shadow to sit on, a thin highlight along the top. Direction board: https://claude.ai/artifact/Q9wj2ukjrkmN3UeBmCgvnv

It also folds in PR #181 (roomier, scannable pipeline cards), as decided, so #181 can be closed in favour of this one.

## What changed for a person using the app

- **Two themes.** Paper (default) and Night shift, plus "Match system". Switch from the top bar or Settings; the choice is applied before first paint, so there is no flash.
- **One vector bean.** The mascot is redrawn once as a vector with four moods (curious, stoked, proud, sleepy). New tab icon, app icon, share image and wordmark come from the same drawing.
- **Every surface repainted** in both themes: top bar, Today, Daily Brief, board and cards, leads, discovery drawer, hunts, runs log, dossier (both skins), Scribe and materials, onboarding and the login gate, settings and every modal, legal pages.
- **One main action per group.** Only the main action carries the solid shadow; other buttons rest light; chips, tabs and toggles are outline-only.
- **Empty and waiting states** show the bean in the right mood and one next step.
- **New small features**, each in its own file and safe to remove:
  - Momentum strip: days in a row and this week as seven dots.
  - Milestone card: a one-time card when a role reaches phone screen, interview or offer.
  - Weekly recap card with "Save as picture" (found and applied this week).
  - Tab badge: the count of dated items due today on the browser tab.
  - Board density: roomy or compact.
  - Stage stamp: a short animation when a card changes stage (off under reduced motion).
- From #181's follow-ups: the "+N" chip on cards works by keyboard and touch; list-view controls no longer overlap at phone width.

## Before and after

| | Before | After (Paper) | After (Night shift) |
|---|---|---|---|
| Today and Daily Brief | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/before/today-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/paper/today-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/night/today-1440.png?raw=true) |
| Board | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/before/pipeline-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/paper/pipeline-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/night/pipeline-1440.png?raw=true) |
| Dossier | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/before/dossier-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/paper/dossier-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/night/dossier-1440.png?raw=true) |
| Login gate | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/before/login-gate-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/paper/login-gate-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/night/login-gate-1440.png?raw=true) |
| Settings | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/before/settings-google-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/paper/settings-google-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/paint-integration/docs/programs/paint-20261211/captures/integrated/night/settings-google-1440.png?raw=true) |

All 30 surfaces at 1440 and 390, in both themes: `docs/programs/paint-20261211/captures/integrated/` (before: `docs/programs/paint-20261211/captures/before/`). Rerun with `node tools/paint-capture.mjs --out <dir> [--theme night]`.

## How it is built

- `tokens-v2.css` is still the only place values live. Night shift flips the primitives, so anything on tokens follows. Colour literals outside the token file went from **724 to 50** (the rest are in legacy-only rules that the default UI never shows); `tools/lint-tokens.baseline.json` is regenerated downward.
- Kit: `jb-ui.css` (`.jb-btn`, `.jb-chip`, `.jb-card`, `.jb-press`, `.jb-empty`), `jb-bean.js` (`<jb-bean mood>`), `jb-theme.js` (`JobBoredTheme`, `<jb-theme-switch>`). Reference: `JB-UI.md` and the "Visual tokens" section of `DESIGN.md`.
- No class, id, `data-*` hook or element was renamed or removed. No Sheet column, webhook, schema, worker or server change. Not touched at all: `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`, `integrations/**`, `schemas/**`, `scripts/**`, `server/**`, `templates/materials/**`.
- Program record (spec, kickoffs, lane reports, reviews): `docs/programs/paint-20261211/`.

## Verification

Final floor on the M1 Pro (pinned Playwright Chromium), code head `6ea46965`:

| Check | Result |
|---|---|
| `npm run lint:repo` (eslint, skills, `lint:tokens`) | pass |
| `npm run typecheck:repo` | pass |
| `npm test` | 8,783 tests, 8,773 pass, 0 fail (3 skipped, 7 todo) |
| `npm run test:contract:all` | pass |
| `test:e2e-smoke` / `-journey` / `-onboarding` / `-visual` | 32 / 140 / 23 / 148 passed, with real screenshot comparison |
| Screenshot baselines | 17 regenerated on the M1 (leads, Scribe), committed |
| `gitleaks` over every lane range | no leaks |

Same commands on the pre-repaint base (`aa10f055`): 32 / 140 / 148 / 23 browser tests passed; the unit suite had 2 failures that this branch no longer has.

Review (Sol, read-only, two rounds):
- Plan check before any lane started: FIX-THEN-PASS, 8 findings folded into the spec.
- Round 1 on the integrated branch: 3 blockers, all in the new toys, none in the repaint. Round 2: **B1 fixed** (job details stayed on screen after sign-out in the milestone card; all toys now require a live session and clear on sign-out), **B2 fixed** (the card no longer claims a "first" interview it cannot know).
- **Known issue, shipped by the owner's decision (B3):** the weekly recap card can undercount in US time zones, because date-only Sheet values are parsed as UTC and an entry on the first day of the window can be dropped. The milestone card's "N roles applied" sentence can also count a non-date cell such as "TBD". A follow-up fix is being added to this PR.
- Round 1 also confirmed: the peer-owned files are untouched, the Pages build and CSP accept the new assets, job text is escaped everywhere it is inserted, and the new scripts make no Sheet writes or network calls.

Two things found along the way that predate this branch and are owned elsewhere: the legacy Daily Brief feed keeps a signed-out role in hidden DOM, and `getBriefStats()` counts eight dates as "last 7 days". Both are queued on the morning-page program.

## Follow-ups (not in this PR)

- The dashboard does not yet link the web manifest and apple-touch icon: the Pages asset-digest guard (`scripts/assemble-index.mjs`) only stamps scripts and styles, and `scripts/` was out of bounds here. The legal pages link them.
- The Daily Brief renders "Open dossier" and "Draft cover letter" as two primary buttons in one group (`dawn.js`); the morning-page program has it queued.
- Selected-state colour differs in Paper between board chips (mint) and kit chips and segmented controls (navy); pick one.
- Pre-existing, noticed while painting: the runs table scrolls sideways at 390; Leads runs wider than the page column at 1440.
- Milestones cannot know stage history (a role interviewed earlier and later rejected is invisible), so the card makes no "first" claim.
- This branch's history carries about 70 MB of capture evidence. If that is unwelcome, it can be re-cut as one squashed commit before merge.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_0127i88v3eWMGueQEXqshWs1
