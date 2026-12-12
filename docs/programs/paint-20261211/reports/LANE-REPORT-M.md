DONE

## 1. Mission
Lane M (materials): repaint the Scribe edit desk, the score/grade modal, materials insights, the portfolio modal and the résumé generation modals with Fresh ink (SPEC §2.3) in Paper and Night shift. I changed paint, edges, states and motion only. No class, id or `data-*` hook was renamed. Branch `feat/paint-M`, base 75207a3d, head 9406943d. Commits: 14421e6d (Scribe + score), f5fe54c9 (materials, portfolio modal, insights, skeleton), c79b0d8c (shadow hierarchy, folded in from the integrator note), 9406943d (captures).

## 2. Claims that went red first (named)
All in `tests/paint-M.test.mjs`. Each was run red, then green.
- M1 "<sheet> has none": red for css/materials.css (90 literals) and css/materials-modal.css (19). The other three sheets already had 0.
- M2 "<selector> consumes <tokens>": 17 selectors went red at first, including the Scribe sheet, buttons, chips, composer and selection bar; the score card, buttons and verdict chip; .modal-card--doc; .btn-doc-primary/secondary; .profile-match-modal; .expired-review-item__link (action pair); .modal-card.profile-modal; .profile-btn-save; .profile-textarea; checklist nav and .mat-copy__text (red against HEAD's materials-insights.css). Also "the Scribe page stays a light sheet in Night shift" and "the expired-review link no longer fills with the foreground navy" (red after its regex was tightened).
- Shadow hierarchy (integrator note): "<sel> carries no offset shadow" (Scribe chips/pills/clear-scope, .jb-grade, score badge, .profile-modal__close, checklist nav) and "<sel> rests (no dark pop shadow)" (.scribe__btn, .jb-score__btn, .jb-ver__btn, .btn-doc-secondary, .profile-btn-secondary): 15 red, then green.
- M3 empty states: Scribe chat intro (curious), versions loading (sleepy), no saved versions (names the next step), document load error (curious). Score modal: versions loading (sleepy), versions error (curious), "no earlier versions" (sleepy). Résumé modal loading skeleton (sleepy). All red before the JS and markup changes.

## 3. What shipped, file-and-fence
- `scribe-v2.css`: the sheet floats (ink edge + `--jb-shadow-float`). Buttons use the edge with the rest shadow; primary and filled recovery/status actions get the pop shadow and lift. Chips, pills and clear-scope are edge-only. Tabs, the segmented control and A/B are inked wells, with the selected item on the action fill. The composer and compare select are inked wells. The floating selection bar and unsaved card get the float shadow. The document page and compare sheets use `color-scheme: light` + `Canvas`, so the generated document stays a light sheet in Night. Docnote and versions empty states are styled.
- `scribe-v2.js` (minimal): a `bean()` helper. The chat intro, versions list empty/loading and document-load error now render `.jb-empty` with `<jb-bean>`. Copy is unchanged except one new next-step line for each of the empty versions list and the load error.
- `css/materials-score.css`: float card with ink edge. The verdict chip and badges are edge-only; buttons rest; primary pops. Empty states sit inline with a small bean.
- `materials-score.js` (minimal): `emptyHtml(words, mood)` and the "no earlier versions" row render `.jb-empty` + bean (error states use curious). The `<p>` elements and their classes are kept.
- `css/materials.css`: 90 literals → tokens (0 left). The doc preview, skeleton and print sheet stay light via `color-scheme: light` + `Canvas`. A Fresh ink section restyles the legacy button families (.btn-doc-*, .btn-empty-cta, .btn-materials* except the top-bar icons, .btn-resume-tool, expired-review actions) to match .jb-btn, following the shadow hierarchy. `.expired-review-item__link` moves to `--jb-action`/`--jb-on-action` (the F0 hand-off). `.btn-empty-cta` no longer puts white on mint. Floating doc, profile-match and expired-review cards get the ink edge + float shadow. Inputs are inked wells.
- `css/materials-modal.css`: 19 literals → tokens (0 left). The portfolio modal floats; source cards get edge + rest. Copy prompt moves off the foreground navy onto the action pair. Copy prompt and Save pop; other buttons rest; the close button is edge-only. Fields are inked wells.
- `materials-insights.css`: fields are inked wells; checklist Copy rests and nav is edge-only. Rows keep hairlines (edge budget), and the inline Download menu does too.
- `partials/resume-generation-modals.html`: the loading skeleton gains `jb-empty` and a sleepy bean. Its `hidden` attribute is preserved by `.doc-skeleton.jb-empty[hidden]`.
- `tests/paint-M.test.mjs` is new. `tests/scribe-v2-carryover.test.mjs` reads `.jb-empty__title` because that row now also carries a next step (the pinned value genuinely moved).
- `!important`: none added or removed. The print rules kept theirs; only their values moved to Canvas/tokens.

## 4. Floor results and user-acceptance evidence
```
$ npm run lint:repo        → exit 0; lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
$ npm run typecheck:repo   → exit 0
$ npm test -- <31 files from the kickoff grep> tests/paint-M.test.mjs
ℹ tests 872 · ℹ pass 872 · ℹ fail 0 · ℹ cancelled 0 · ℹ skipped 0
$ npm test   (full unit suite, local; the M1 was busy, so this used the local runq slot)
ℹ tests 8539 · ℹ pass 8531 · ℹ fail 1 · ℹ cancelled 0 · ℹ skipped 0
  ✖ service path validates proposal, stream, commit, restore and stale PDF without loopback   (known base red)
  ✖ persists and can remove the canonical submission evidence record   (known base red, reported as todo)
$ PAINT_PW_CONFIG=tests/e2e-journey/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots scribe-edit-journey scribe-v2-desk grade-versions
  89 passed (3.4m)    [final head c79b0d8c]
$ PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots grade-states materials-w2 materials-mrev
  36 passed (1.8m)    [final head c79b0d8c]
$ node tools/paint-capture.mjs --only scribe,materials-queue --out docs/programs/paint-20261211/captures/M/paper            → 4/4 ok
$ node tools/paint-capture.mjs --only scribe,materials-queue --theme night --out docs/programs/paint-20261211/captures/M/night → 4/4 ok
$ gitleaks protect --staged --redact → no leaks found
```
Captures: `docs/programs/paint-20261211/captures/M/{before,paper,night}/`. Before = base 75207a3d; paper/night = head c79b0d8c; chromium 159.0.8154.6 both; widths 1440 and 390. Extra looks, not committed (test-results/): the score modal in Paper and Night at 1440/375 (grade-states shots plus a temporary Night copy of that spec), and the portfolio and expired-review modals in Paper and Night at 1440/390 (a temporary spec, deleted). I looked at every PNG.

Acceptance:
- Each surface in Paper and Night at 1440/390, readable, no light patch in Night, no clipped text, no new sideways scroll: **met** for Scribe, the score modal, the portfolio modal and the expired-review modal. The résumé generation modal is hidden in v2 by `jb-v2-legacy-hide.css` (`body.jb-v2 #resumeGenerateModal`), so it could not be seen live; it is painted and checked statically (§5).
- Scribe is a floating layer and the preview keeps its template look as a light sheet on a dark desk in Night: **met** (night/scribe-1440.png, scribe-390.png).
- Margin notes stay in Caveat; diff colours read in both themes: **met** (rules untouched; ins/del use the mint tint and `--jb-err`, which flip per theme). Not seen in a capture, because the captured state has no pending changes.
- `tests/e2e-visual/scribe-v2.spec.mjs` baselines not updated: **met** (listed in §5).
- Empty, error and long content still read: **met** for the empty/error states in the unit tests and in the Scribe chat empty state capture. A 90-character job title and a company with no logo were not specifically captured (§5).
- Shadow hierarchy (integrator note): **met**. Only the main action pops (Send, Repair, Copy prompt, Run cleanup now). No straddling badge is clipped: `.jb-grade__stale` sits at -3px on the chip, and no fenced parent has `overflow: hidden`.

## 5. Unverified / out of scope noticed / token wishes
- Colour-literal survivors: none. The document sheets use the system colour `Canvas` under `color-scheme: light` instead of `#fff` (not a lint literal, and it does not flip in Night). Token wish: `--jb-doc-sheet`, a fixed light paper for generated-document previews.
- Snapshot baselines that will change (not updated): `tests/e2e-visual/scribe-v2.spec.mjs-snapshots` (known red on main). The grade-states, materials-w2 and materials-mrev runs used `--ignore-snapshots`.
- The résumé generation modal (`#resumeGenerateModal`) is hidden in v2 by `jb-v2-legacy-hide.css`, so it is effectively legacy. Painted anyway; not visually verified live.
- The doc-output status error/loading text is set by `resume-generation.js` (out of fence), so it has no bean. Same for `.mat-hist__empty` (role-materials.js) and `.profile-empty` (no renderer found).
- Pre-existing, not mine: the Night captures log page errors "Cannot read properties of null (reading 'dataset')". The same errors occur on base 75207a3d in Night (verified in a scratch worktree); Paper has none.
- materials-queue (lane S's `materials-queue.css`): in Night the amber "DRAFTING" chip text is low-contrast on its dark fill.
- Not captured: a 90-character title and a company with no logo inside Scribe and the score modal. Text uses `overflow-wrap`/ellipsis rules that are unchanged.
- The Scribe compare view, rail margin notes and the 390 single-change card were not exercised in a capture (covered by the scribe-v2-desk journey: 89 passed).
