# Lane U — unify: two regressions, then one consistency pass over the integrated repaint

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, traps, floor) and `SPEC-PAINT-20261211.md` §0, §2, §3. §0 overrides this file. All ten build lanes are merged; you are the only lane running, on the integrated branch. `JB-UI.md` and the "Visual tokens" section of `DESIGN.md` are the reference, including the **shadow hierarchy** (solid pop shadow only on the one main action in a group; secondary buttons rest light; chips, toggles, tabs, segmented controls, icon buttons and badges are edge-only; cards rest light). The integrated captures are in `docs/programs/paint-20261211/captures/integrated/paper|night/` (60 shots each); the lane reports in `docs/programs/paint-20261211/reports/` list what each lane left open.

Goal: make the integrated repaint correct and consistent: fix the two browser regressions the merge produced, close the cross-surface leftovers below, and leave every suite green.

## Part A — regressions (do these first; each is deterministic on this branch and passed on the base)

1. `tests/e2e-visual/scribe-v2.spec.mjs:493` "SCRP-U5 … live scope, multi-block hint, manual editing and unsaved navigation" (4 cases) fails at "every action has a visible keyboard focus ring" (line ~378: a focused button must have a box-shadow or an outline of at least 2px). Find which Scribe button lost its ring and why, fix the cause, then sweep: every button family touched by the repaint (kit and legacy) must show a visible `:focus-visible` ring in both themes. Add a unit test that pins it for the families you fix.
2. `tests/e2e-onboarding/your-voice.spec.mjs:312` "should take an uploaded .md file, refuse other files, and fit a phone" fails: after the upload `JobBoredOneFlow.getState().drafts.voiceDraft` is `undefined`. It passes on `feat/paint-O`. Bisect the merge commits on this branch (`git log --merges --oneline`) to find the merge that broke it, find the root cause, and fix that (do not weaken the test).

Run them with: `PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots scribe-v2` and `PAINT_PW_CONFIG=tests/e2e-onboarding/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots your-voice`.

## Part B — consistency (work through in order; commit after each group)

1. **Shadow hierarchy audit.** Grep every linked stylesheet for `--jb-shadow-pop` and `--jb-shadow-lift`; each use must be the one main action of its group (or a selected/hovered state the docs allow). Fix the rest to rest or edge-only. Check the top bar: "Add job" is the main action; "Run discovery" rests light.
2. **Kit:** `.jb-empty` uses `justify-items: center`, which current Chromium also applies in block layout; scope it so adding `.jb-empty` to a block container does not shrink-wrap its children.
3. **Tokens** (`tokens-v2.css`, both themes): add `--jb-doc-sheet` (a fixed light paper for generated-document previews; replace the `Canvas` system colour uses in the materials sheets), define `--jb-line-strong` and `--jb-info-bg` properly if any sheet still carries a fallback for them, and add `--jb-shadow-none` as the named edge-only value. Update `DESIGN.md`.
4. **The sync strip** under the top bar ("Synced just now", Blocked, Refresh) still has its old pill look; bring it onto the kit (find which sheet owns it).
5. **Empty and waiting states built by scripts** that the lanes could not touch. Each needs a one-line markup change to use `.jb-empty` with a `<jb-bean>` in the right mood and one next step, keeping the existing text: `expired-review-ui.js` (`.expired-review-empty`), `blacklist-manager.js` (empty line), `oneflow-beat-payoff.js` (`.oneflow-payoff__empty`), `fit-profile-wizard.js` (`.fp-brand-logos__empty`), `resume-generation.js` (doc-output status), `role-materials.js` (`.mat-hist__empty`). Keep every existing class and hook.
6. **Upgrades tab** (`partials/settings-modal.html`): replace the emoji icons with small inline stroke SVG icons in `currentColor` (`aria-hidden`), same meaning.
7. **Celebration** (`onboarding-celebration.js`): the confetti colours are hex literals; read them from the tokens with `getComputedStyle`. In `captures/integrated/paper/onboarding-payoff-1440.png` the celebration card covers the wizard's title and progress bar; place it so it covers neither (still one burst, about 2.5 s, non-blocking).
8. **Materials queue in Night:** the amber "DRAFTING" chip text is low-contrast on its dark fill; use the amber ink pair.
9. **Theme colour:** update the `<meta name="theme-color">` content on `jb:themechange` so the browser chrome follows an in-app Night choice (small addition in `jb-theme.js`).
10. **Legal pages:** add the compact `<jb-theme-switch>` to the header of `privacy.html` and `terms.html`.
11. **LinkedIn capture modal** at 1440 runs edge to edge vertically (no top gap); give it the same chassis spacing as the other modals.
12. **Runs table at 390:** the "Save as hunt" switch wraps to three lines in the Why column; keep it on one line (stack it under the reason).
13. **Whole-app look-through.** Open all 120 integrated captures. Fix what reads inconsistent between surfaces: button heights and radii between kit and legacy families, heading faces (Caveat only for view headlines and handwritten notes), stray colour literals that show as patches in Night, clipped or overflowing text, misaligned top-bar items at 1440/1280/390 with the momentum strip filled. List what you fixed, surface by surface, in report §3.
14. **Lint baseline:** when the literal counts are final, run `npm run lint:tokens -- --update-baseline` and commit `tools/lint-tokens.baseline.json` (you are the single owner now). Report the total before and after.

## Fence
Any stylesheet linked from `index.html`, the kit and token files, `jb-*.js`, `index.html`, `partials/*.html`, `privacy.html`, `terms.html`, the six scripts named in B5, `onboarding-celebration.js`, `tools/lint-tokens.baseline.json`, `tools/paint-capture.mjs`, `JB-UI.md`, `DESIGN.md`, `tests/paint-U.test.mjs`, and an existing test only where a pinned value genuinely moved.

Out of fence, never edit (§0.9, §0.10): `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`, `integrations/**`, `schemas/**`, `scripts/**`, `server/**`, `dev-server.mjs`, `setup-doctor.js`, `discovery-wizard-ui.js` beyond what is already there, `templates/materials/**`, `visual-themes.js`, any `*-snapshots/` folder. No class, id, hook or element is renamed or removed (§0.7). No copy changes except where an item above says so.

## User acceptance
- Tabbing through Scribe, Settings, the board toolbar, a Today row and the onboarding wizard shows a clear focus ring on every control, in Paper and Night.
- Uploading a `.md` voice guide in the "Your voice" step at 390 keeps the draft.
- On any screen, a person can tell the one main action of each group at a glance: it is the only control with the solid shadow.
- Every empty or waiting state shows the bean and one next step.
- All 60 surfaces read correctly in Paper and Night at 1440 and 390.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md`.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test            # only the two known base reds may fail
for s in smoke journey visual onboarding; do PAINT_PW_CONFIG=tests/e2e-$s/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots; done   # all four green
node tools/paint-capture.mjs --out docs/programs/paint-20261211/captures/integrated/paper
node tools/paint-capture.mjs --theme night --out docs/programs/paint-20261211/captures/integrated/night
git add <paths> && gitleaks protect --staged --redact
```
Run the four browser suites one at a time, not in parallel with captures (the "Your voice" and Scribe failures above are real; do not explain a failure away as load without rerunning it alone). Look at the final captures. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
