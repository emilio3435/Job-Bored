DONE

## 1. Mission
Lane U unifies the integrated repaint (feat/paint-U, worktree .claude/worktrees/paint-U). It fixes two regressions (A1 focus rings, A2 voice-upload draft) and works through B1–B14. Base is 11c39d5f (integration plus kickoff) and head is bd857108. Everything is committed locally and nothing is pushed.

## 2. Claims that went red first (named)
- A1: `scribe-v2.spec.mjs:493` SCRP-U5 failed 4 of 4 before the fix and passed 4 of 4 after. paint-capture `--focus-audit` (Paper 1440) first flagged: `.oneflow-voice__tab[aria-selected]`, the active `.page-nav__pill`, `.pipe-closed__chip`, and `.scribe__btn`/status actions. After the fix it reports 0 misses in Paper 1440 and Night 1440/390.
- A2: `your-voice.spec.mjs:312` was red. The bisect showed it already fails on the pre-paint base 9aeedf12, on paint-O tip bd867998 and on every merge in between, so the kickoff's premise that a paint merge caused it is stale. Root cause: onboarding-flow's 400 ms debounced `saveDraft` against a read about 1.3 s after reload. Fix: `oneflow-beat-voice.js` awaits `JobBoredOneFlow.flushDrafts()` after a file loads. The test now passes 28 of 28 over 4 repeats, and the spec is unchanged.
- B1: `--shadow-audit` found two pops in one group on the brief lead, hunts rows, fit-profile logo row and details save, and the expired-review link. All are fixed and re-audited clean.
- B12: the runs-log 390 capture showed "Save as hunt" wrapped to 3 lines.
- B13: `--button-audit` (1101 buttons, 30 surfaces, 1440) found off-kit heights of 38, 34 and 30 px beside 36/32 kit buttons.
- Floor: the first full `npm test` was red on paint-O's "no selector outside the primaries carries --jb-shadow-pop", tripped by my fit-profile hover pop. Fixed in 8f55c329.

## 3. What shipped, file-and-fence
Commits 19d4fdb9..bd857108 (15). All files are in the fence except the one noted.
- **A1** scribe-v2.css, css/profile-voice.css, flowing-chrome.css, pipeline.css: the :focus-visible ring is restated wherever a shadow rule out-ranks the shared focus rule.
- **A2** oneflow-beat-voice.js: **outside the fence** and named in the commit; it is a one-line flush after upload and is the root-cause fix.
- **B1** dawn.css (second brief primary rests), css/hunts.css, fit-profile.css, css/materials.css, pipeline.css (URL-modal secondary rests).
- **B2** jb-ui.css: `.jb-empty` centres its own parts with justify-self, not justify-items.
- **B3** tokens-v2.css: `--jb-doc-sheet`, `--jb-shadow-none`, a real `--jb-line-strong` (Paper #BFB398, Night #3E6A7E); `--jb-info-bg` already existed. Fallbacks dropped in role-case.css, profile-identity.css, oneflow.css. `Canvas` is replaced by `--jb-doc-sheet` in scribe-v2.css and css/materials.css. DESIGN.md is updated.
- **B4** settings-tabs.css: the `.jb-sync` strip is on the kit: content width, a status dot, 32 px kit buttons, and the 44 px phone rule kept.
- **B5** expired-review-ui.js, blacklist-manager.js, oneflow-beat-payoff.js, fit-profile-editor.js, resume-generation.js, role-materials.js: `.jb-empty` with a sleepy or curious bean, guarded for fake-DOM tests.
- **B6** partials/settings-modal.html (6 emoji become inline stroke SVGs) and settings-tabs.css (icon style).
- **B7** onboarding-celebration.js (confetti from tokens via getComputedStyle) and css/onboarding-celebration.css (burst low, card a horizontal row, clear of title and progress).
- **B8** materials-queue.css (DRAFTING chip uses the amber ink pair).
- **B9** jb-theme.js (`syncThemeColor` on jb:themechange and at load).
- **B10** privacy.html, terms.html (jb-ui.css plus `<jb-theme-switch compact>`) and css/legal.css (header layout).
- **B11** css/materials-modal.css (capture modal on the flex chassis with a top gap; the body scrolls).
- **B12** css/runs-log.css (switch stacks under the reason, nowrap, no pill padding on phones).
- **B13 look-through**, surface by surface:
  - pipeline: "+ Add job from URL" 38 → 36 px.
  - dossier/role-case: "Add your resume" 34 → 32 px (kept inline-block per role-case-render pin).
  - onboarding-google: "Save Client ID" and "Copy" 30 → 32 px.
  - Caveat: all 36 display-font selectors were checked. Each is a view or modal headline, an empty-state line or a handwritten note, so no change.
  - Top bar: checked at 1440, 1280 and 390 in Paper and Night with the momentum strip; aligned, no change.
  - Night literals: lint:tokens finds 0 new; no patches seen in the 60 Night shots.
  - Clipped text: only "Save as hun…" inside the runs table's own sideways scroll at 390, which is pre-existing table overflow.
- **B14** tools/lint-tokens.baseline.json: before, 23 files with 497 distinct literals and 724 uses; after, 2 files (css/brief.css, css/cards-drawer.css) with 40 distinct literals and 50 uses. lint:tokens reports 0 new findings in 42 sheets both before and after.
- **Tooling** tools/paint-capture.mjs: `--focus-audit`, `--shadow-audit`, `--button-audit`, and an opt-in `linkedin-capture` surface (runs only with an explicit `--only linkedin-capture`, so the 60-shot set is unchanged).
- **Tests** tests/paint-U.test.mjs: A1, A2 and B2–B13 pins.

## 4. Floor results and user-acceptance evidence
Head is bd857108 and the floor tree is 8f55c329 (the captures commit adds only PNGs and manifests). The unit suite and the browser suites ran on the M1 via m1run because the local hook routes heavy runs there. Logs: /Users/emilionunezgarcia/.local/state/m1-runs/logs/emilio3435-job-bored-paint-U-floor2-f51d0102103d-20261211-172308-16232.log (typecheck) and /Users/emilionunezgarcia/.local/state/m1-runs/logs/emilio3435-job-bored-paint-U-floor3-8f55c3299544-20261211-173433-27680.log (test and Playwright). The suites ran one at a time; captures ran locally, not alongside a suite.
```
npm run lint:repo        -> exit 0
> command-center@0.3.0 lint:tokens
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
npm run typecheck:repo   -> TYPECHECK_EXIT=0
npm test                 -> TEST_EXIT=0
                            ℹ tests 8766
                            ℹ pass 8756
                            ℹ fail 0
                            ℹ skipped 3
playwright (one at a time, --ignore-snapshots):
SUITE_smoke_EXIT=0
  32 passed (44.5s)
SUITE_journey_EXIT=0
  140 passed (5.1m)
SUITE_visual_EXIT=0
  148 passed (5.3m)
SUITE_onboarding_EXIT=0
  23 passed (41.9s)
   (order: smoke, journey, visual [incl. scribe-v2, finale-burst], onboarding [incl. your-voice:312])
paint-capture paper  -> 60/60 shots ok -> docs/programs/paint-20261211/captures/integrated/paper/manifest.json
paint-capture night  -> 60/60 shots ok -> docs/programs/paint-20261211/captures/integrated/night/manifest.json
gitleaks protect --staged --redact -> no leaks found (exit 0); gitleaks detect 11c39d5f..HEAD -> 15 commits, no leaks
```
The two known base reds did not fail in this run.
Captures: `docs/programs/paint-20261211/captures/integrated/{paper,night}/<surface>-{1440,390}.png`. All 120 were viewed; extra checks at 1280 (today, pipeline, leads, dossier) are in the scratchpad.
Acceptance:
- Focus ring on every control in Scribe, Settings, board toolbar, Today row and onboarding, Paper and Night: **met** (focus audit 0 misses; SCRP-U5 green).
- `.md` voice upload at 390 keeps the draft: **met** (your-voice:312 green on the floor and 28/28 locally).
- One solid shadow per group: **met** (shadow audit clean; paint-O pin green).
- Every empty or waiting state shows the bean and one next step: **met** for the six B5 scripts. The next step comes from each state's existing text, since B5 allows no copy changes.
- All 60 surfaces read correctly in Paper and Night at 1440 and 390: **met** (120 captures viewed).

## 5. Unverified / out of scope / token wishes
- **Stale instruction:** A2 was not a paint regression; it fails on pre-paint base 9aeedf12.
- **Out-of-fence edit:** oneflow-beat-voice.js (the A2 root cause).
- **Kickoff naming:** B5 named fit-profile-wizard.js, but `.fp-brand-logos__empty` lives in fit-profile-editor.js, so that file was edited.
- **Kept on purpose:** pipeline's pressed sort and view chips are mint in Paper while the kit chip is navy. paint-P pins it (paint-P.test.mjs:204), so it was left and is flagged for the integrator.
- **Adjacent:**
  - The runs table scrolls sideways at 390, so later columns are cut at the scroll edge (pre-existing).
  - Leads at 1440 runs wider than the shell's content column (its own wide layout).
- **Floor caveats:**
  - Final captures predate 8f55c329, a hover-only shadow change that captures do not show.
  - The first M1 floor run (paint-U-floor, f51d0102) was invalid because a node_modules cache hit skipped `server` deps. It was superseded by floor2 (typecheck) and floor3 (test and suites).
  - rexrun reported "tab ended without a recorded exit status" while the M1 jobs ran; results are read from the m1run logs.
- **Local hook:** `node --test` with more than 3 files and full Playwright runs are refused locally ("m1-first"), so targeted checks ran in batches of 3 or fewer.
- **Cleanup:** the 10 scratch bisect worktrees (scratchpad/bis-*) were removed.
- **Token wish:** a named `--jb-btn-h-sm` (32) in tokens-v2.css, so legacy families can consume the kit heights instead of literals.
