DONE

# LANE-REPORT-D: the role dossier on Fresh ink

## 1. Mission
Repaint the role dossier, both the classic Case and the tabbed workflow skin, on Fresh ink in Paper and Night without changing layout, hierarchy, copy or hooks. Also fold in the integrator's SHADOW HIERARCHY note: the dark pop shadow goes only on the one main action, secondary buttons get the edge plus rest, and chips, toggles, icons and segments get the edge only.

## 2. Claims that went red first (named)
All claims live in tests/paint-D.test.mjs (23 tests). Each was run against the base fence files at 75207a3d, swapped in and restored afterwards: 18 of 21 failed. The three that passed at base are guards that already held there: workflow-ui literals, `--wf-*` resolving to tokens, and the edge budget (fit/notes/doc carry no edge).
- Claim 1: zero colour literals in role.css, role-case.css and workflow-ui.css, including var() fallbacks. Red at base because of the undefined `--jb-cream, #FBF7EE` region fill (the Night light patch) and the rgba literals.
- Claim 2: `.case` frame has the edge plus rest. Buttons carry the edge. Shadow hierarchy: primaries get pop; `.case__btn`, the workflow buttons and `.brief-materials__btn` get rest; the icon gets `box-shadow: none`; `seg-b` gets the edge with no shadow. Lift on hover and press on active. Five navy fills use `--jb-action`. Masthead `--case-rail-bg` with a Night `--jb-paper-3` override.
- Claim 3: workflow blanks render `.case__empty.jb-empty` with a `jb-bean`. Also checked: the classic posting blank, the fitWait states, the skeleton head, and the role shelf `.jb-empty` (`.role-shelf-empty`).
- Shadow hierarchy (integrator note): 4 tests were red against 3ef373c4 before d2e83565: ".case .case__btn … rest", "workflow buttons … rest", "shadow hierarchy …" and "pressable … lift".
- Out-of-fence specs that went red during the lane and are now green:
  - tests/e2e-smoke/dossier-layout.spec.mjs "no label may be shredded" was red against d2e83565. The cause was `font: …/1` on 36px buttons, which the spec reads as 3 lines. Fixed in 41e9313e (line-height 1.2; same rendered height).
  - tests/role-shelf-css-home.test.mjs (DS-09) was red in the first full run: role.css may not mention `.jb-shelf`. Fixed in f772f082 (wrapper renamed `.role-shelf-empty`).

## 3. What shipped, file-and-fence
Base 75207a3d, head 5253182e on feat/paint-D. Local only, not pushed.
```
5253182e docs(paint): lane D final dossier captures, Paper and Night
f772f082 fix(paint): the shelf's empty wrapper keeps .jb-shelf out of role.css
41e9313e fix(paint): dossier buttons keep a 1.2 line-height
d2e83565 fix(paint): dossier shadow hierarchy, one dark pop per group
3ef373c4 feat(paint): repaint the role dossier, both skins, on Fresh ink
```
- role-case.css: edge + rest frame; masthead via `--case-rail-bg/ink/accent` (navy in Paper, raised `--jb-paper-3` in Night); every rgba moved to color-mix of tokens; undefined-token fallbacks replaced; `.case__btn` matches `.jb-btn` (rest), primary/fit-cta/return primary take action + pop + lift; icon and seg take the edge only; inputs follow the input recipe; radii on the 4/8/12/18 scale; frame clip-path extends 8px so straddling badges aren't clipped; `.jb-empty` placement rules.
- workflow-ui.css: frame edge + rest; buttons get rest, the primary group (`--primary`, `data-tone=primary`, `.case__doc-open`) gets pop + lift; seg/tab-mark fills use `--jb-action`; the `.case__empty` dashed border became a hairline.
- role.css: region fill is `--jb-paper-2` (the Night light patch is gone); rgba moved to color-mix; `.brief-materials__btn` rest and primary pop; stepper current uses action; `.role-shelf-empty` spacing.
- role-case.js: `stateBean` / `fitWait` helpers; beans added to empty, waiting and skeleton states. No class, id, data-* hook or copy was removed.
- role.js: the empty shelf heading block is wrapped in `.jb-empty.role-shelf-empty` with the curious bean.
- tests/role-case-a11y.test.mjs: two pinned values that genuinely moved (clip-path inset, `--case-mint-on-light` token).
- tests/paint-D.test.mjs: new.
- docs/programs/paint-20261211/captures/D/{before,paper,night}: PNGs + manifests (force-added).
Not touched: role-workflow.js, role-applying.js, and every never-edit file.

## 4. Floor results and user-acceptance evidence
npm run lint:repo (exit 0)
```
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
npm run typecheck:repo: exit 0

Targeted: npm test -- $(grep -lE 'role\.css|role-case|workflow-ui|role-workflow|role-applying' tests/*.test.mjs) tests/paint-D.test.mjs (28 files + paint-D)
```
ℹ fail 0
ℹ pass 542
ℹ tests 542
```
Full npm test at f772f082 (load-guard slot via runq)
```
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback (749.264583ms)
✖ persists and can remove the canonical submission evidence record (2.905167ms) # blocked on the canonical-ownership gate; no legal Sheet column or IndexedDB store
ℹ tests 8515
ℹ pass 8507
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 7
ℹ duration_ms 69097.257167
✖ failing tests:
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback (749.264583ms)
✖ persists and can remove the canonical submission evidence record (2.905167ms) # blocked on the canonical-ownership gate; no legal Sheet column or IndexedDB store
```
Both reds are the known base reds named in the kickoff ("persists and can remove the canonical submission evidence record", "service path validates proposal, stream, commit, restore and stale PDF without loopback"). Not mine.

Playwright smoke: PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots case-dossier dossier-layout
```
Running 6 tests using 1 worker

[1/6] tests/e2e-smoke/case-dossier.spec.mjs:233:1 › The Case renders in a real browser from seeded pipeline data
[2/6] tests/e2e-smoke/case-dossier.spec.mjs:459:3 › real-shape posting › at 1240px renders no empty section and stays truthful
[3/6] tests/e2e-smoke/case-dossier.spec.mjs:502:3 › real-shape posting › at 1240px caps requirements and reveals all 25
[4/6] tests/e2e-smoke/case-dossier.spec.mjs:513:3 › real-shape posting › at 720px is single-column and still reveals all 25
[5/6] tests/e2e-smoke/dossier-layout.spec.mjs:238:1 › the dossier holds every track at 1280 and 1440
[6/6] tests/e2e-smoke/dossier-layout.spec.mjs:293:1 › the dossier collapses to one honest column on a narrow frame
  6 passed (20.6s)
```
Playwright journey: PAINT_PW_CONFIG=tests/e2e-journey/playwright.config.mjs … case-people-writeback
```
Running 2 tests using 1 worker

  ✓  1 tests/e2e-journey/case-people-writeback.spec.mjs:354:1 › the Case People controls write contact, last contact, reply, and follow-up to the Sheet (3.8s)
  ✓  2 tests/e2e-journey/case-people-writeback.spec.mjs:425:1 › the Case shows one fit number on its gauge, and no second number (4.2s)

  2 passed (8.6s)
```
gitleaks protect --staged --redact: "no leaks found" on every commit.

Captures (paint-capture --only dossier, chromium 153.0.8010.12, widths 1440 and 390, head f772f082):
- docs/programs/paint-20261211/captures/D/paper/dossier-{1440,390}.png
- docs/programs/paint-20261211/captures/D/night/dossier-{1440,390}.png
- base reference: captures/D/before (head 75207a3d)
- Night manifest notes "page errors: Cannot read properties of null (reading 'dataset')". This is pre-existing: the base 75207a3d Night capture and F0's Night captures carry the same note; Paper is clean on base and head.
- Workflow skin and edge cases (not reachable by paint-capture) were rendered on the real sheets with a scratch harness, 1440/390 × Paper/Night: Applied, empty blanks, a 90-character title, and a company with no logo.

Acceptance:
- Paper and Night shift at 1440 and 390; nothing unreadable, no light patch in Night, no clipped text, no new sideways scroll: MET (captures + harness; the dossier-layout overflow/shred specs are green).
- Masthead stays navy with paper text in Paper and is the one raised surface in Night: MET (`--case-rail-bg` = `--jb-action` / Night `--jb-paper-3`; see night/dossier-1440.png).
- `--wf-*` resolve to semantic tokens: MET (paint-D claim 2).
- Fit gauge, provenance labels and people strip read in both themes: MET (captures; case-people-writeback fit-gauge spec green).
- Empty state, error state, 90-character title and no-logo company read well: MET for empty, 90-character title and no-logo (harness + captures). Error states stay inline `.case__notice` text, legible in both themes, and are not converted to `.jb-empty` (see §5).
- Shadow hierarchy (integrator note): MET (one pop per group; straddling "NOTES · YOURS" badge is not clipped).

## 5. Unverified / out of scope noticed / token wishes
- Unverified: the workflow skin was checked only with the scratch harness, not paint-capture (that needs the workflow API fixture). Snapshot specs were run with --ignore-snapshots; the dossier smoke snapshots need regenerating by the integrator.
- Design note: the button label case changed from uppercase mono to sentence-case body font to match `.jb-btn`. Workflow buttons keep their 40px height.
- Left as-is: `case__notice` error lines stay inline notices (they sit beside live content, so a full `.jb-empty` would mislead), and role-applying.js `case__quiet` placeholders.
- Out of scope noticed: the Night-only page error "Cannot read properties of null (reading 'dataset')" is pre-existing on base and on F0, and belongs to someone outside this fence. The `.jb-shelf` styles live in flowing-chrome.css (lane S).
- Token wishes: a named raised-masthead token (instead of `--jb-paper-3` in a Night override); defined `--jb-line-strong` and `--jb-info-bg` so sheets stop carrying fallbacks.
