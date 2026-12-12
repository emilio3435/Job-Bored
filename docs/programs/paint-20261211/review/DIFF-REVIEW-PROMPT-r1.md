Sol review assignment: INTEGRATED DIFF REVIEW AND VERIFICATION (read-only). Apply your Sol review block.

Repo worktree: /Users/emilionunezgarcia/Job-Bored/.claude/worktrees/paint-integration, branch feat/paint-integration. Review the frozen head named at the bottom of this prompt against its merge base with origin/main (`git merge-base origin/main HEAD`; `git diff <base>..HEAD -- . ':!docs/programs/paint-20261211/captures'`). The branch also contains PR #181's card work (origin/feat/pipeline-card-scan, already reviewed; do not re-review it except where the repaint changed it).

What this is: PAINT, a visual repaint of JobBored (vanilla HTML/CSS/JS, no build step) by ten parallel build lanes plus one consistency lane. Spec with the owner's locked decisions: docs/programs/paint-20261211/SPEC-PAINT-20261211.md (§0 is locked; do not re-litigate taste, palette or the feature list). Lane reports: docs/programs/paint-20261211/reports/. Kit and token reference: JB-UI.md, DESIGN.md "Visual tokens". Captures of every surface in both themes: docs/programs/paint-20261211/captures/integrated/.

This is a look-and-delight change. Review for what would hurt a user or their data, not for style. Focus:

1. Behaviour regressions from "paint only" edits: every .js file the repaint touched (pipeline.js, flowing-chrome.js, role*.js, scribe-v2.js, materials-score.js, settings-jb-v2-tab.js, hunts-ui.js, runs-tab.js, leads*.js, oneflow-demo-board.js, onboarding-celebration.js, discovery-wizard-ui.js, go-live-wizard-ui.js, and the scripts lane U touched). Did any edit change a handler, a selector another script or test depends on, a data-action / data-stable-key write-back hook, focus management, or an aria attribute? Any renamed or removed class, id or hook (the spec forbids it, §0.7)?
2. New scripts: jb-theme.js, jb-bean.js, jb-state-bean.js, jb-momentum.js, jb-milestones.js, jb-recap.js, jb-tab-badge.js, jb-density.js. Can any of them throw at load and break the page, leak listeners or observers, write outside localStorage keys of their own, make a network call, write to the Sheet, or show a false statement (a "first interview" that is not first, a weekly number that is not weekly)? Is user or job text inserted with innerHTML anywhere (XSS from Sheet content)? Is the recap "Save as picture" path safe?
3. Theme plumbing: the pre-paint snippet in index.html, privacy.html, terms.html; CSP compatibility with the dev server and the Pages build (scripts/assemble-index.mjs injects a meta CSP; the repaint must not have edited scripts/**); no flash; "system" mode; cross-tab sync.
4. Accessibility on touched behaviour: focus-visible rings on every control family, text contrast in both themes (tokens-v2.css values; tests/paint-F0.test.mjs computes ratios), reduced-motion handling on every new animation, live-region use in the milestone card, the +N chip's keyboard and touch behaviour on board cards, the density toggle's accessible name and state.
5. Contracts with the two peer sessions (§0.9, §0.10): confirm the diff does not edit dawn.js, dawn-data.js, today.js, today-data.js, integrations/**, schemas/**, scripts/**, server/**, dev-server.mjs, setup-doctor.js, templates/materials/**, visual-themes.js.
6. Repo guards: index.html under 2000 lines and discovery sheet link order unchanged; lint:tokens baseline regenerated downward only; new files allowed by the static allowlist and the Pages asset guard; package.json typecheck list.

Host-run floor on this exact head (judge it; you need not rerun): pasted at the bottom of this prompt. Known reds on the base, not caused here: unit tests "persists and can remove the canonical submission evidence record" and "service path validates proposal, stream, commit … stale PDF without loopback".

You may run read-only commands and the cheap checks (`npm run lint:repo`, `node --check <file>`, `npm test -- <a few files>`). Do not run the browser suites; do not write files.

Output: the verdict line first, then findings, most severe first, each with: tag (blocking | ship-later | nit), file:line, what a user would experience, and the smallest fix. Then a short "verified" list. Keep it under 1100 words.

Frozen head: 04d13607e0f9b00626f814379a76f0884262db16 (feat/paint-integration). Merge base with origin/main: 506874541e04d4cfff590a0a572961ac3a143bcf.

Host-run floor (M1 Pro, pinned Playwright Chromium) on code identical to this head (lane U floor tree 8f55c329; `git diff feat/paint-U HEAD -- . ':!docs'` is empty):
- npm run lint:repo: exit 0 ("lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)")
- npm run typecheck:repo: exit 0
- npm test: 8766 tests, 8756 pass, 0 fail, 3 skipped, 7 todo
- browser suites, one at a time, --ignore-snapshots: e2e-smoke 32 passed; e2e-journey 140 passed; e2e-visual 148 passed; e2e-onboarding 23 passed
- gitleaks detect over the lane ranges: no leaks
A second run of the same floor on this exact head, with real snapshot comparison and regeneration of the changed screenshot baselines, is in progress on the M1; treat its result as unverified.
Before the repaint, on the integration base aa10f055 (M1): e2e-smoke 32, e2e-journey 140, e2e-visual 148, e2e-onboarding 23, all passed.
