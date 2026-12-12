DONE

## 1. Mission
Lane P (PAINT): repaint the pipeline board and sticker cards in Fresh ink on top of merged #181, finish #181's two follow-ups, add the density choice and the stage stamp. Branch `feat/paint-P`, base 75207a3d, head 965cee7b (code 13aee459, captures 965cee7b). Not pushed.

## 2. Claims that went red first (named)
`tests/paint-P.test.mjs` written before any edit; first run 2 pass / 33 fail (saved `.lane-evidence/red-paint-P.txt`). The two that were already true: "recruiter-strip.css has zero colour literals", "pressed sort chip … passes 4.5:1". Red then green:
- colour literals: pipeline.css zero literals; no `--jb-ink-inverse`; navy never a fill.
- recipe: card edge + rest shadow; card hover lift / active press; stage rail `--pipe-card-rail`; columns are hairline groups (paper-2, no edge/shadow); toolbar button = action pair + pop; URL dialog primary = action pair, panel floats; search = inked well; recruiter strip = hairline group; reduced motion drops card movement.
- contrast Paper + Night (resolved from tokens-v2.css): toolbar button, reply/stale/scheduled/prep/offer flags, doc badge, repair badge, company line.
- states: each empty column is `.jb-empty` with a sleepy `<jb-bean>`; loading = sleepy, failed = curious, copy kept.
- #181 follow-up 1: "+N" is role=button tabindex=0 aria-expanded; tap opens (dossier stays shut), Enter opens, Escape closes and returns focus, outside tap closes.
- #181 follow-up 2: list-view star / pencil / Move on `--pipe-tool-size` / `--pipe-tool-gap`.
- density: mounts Roomy/Compact into the host, defaults roomy, persists, reads a stored choice; compact rules exist.
- stage stamp: card that changed stage gets `data-stage-stamp` which clears; keyframes scale + ring in `--pipe-stage`; reduced motion `animation: none`.

## 3. What shipped, file-and-fence
- `pipeline.css` — every object on §2.3: cards (edge, rest, lift/press, 3px stage rail, pop when selected), toolbar chips / button / column toggles / closed-stage chips / URL dialog buttons and close on the .jb-btn recipe, search + URL inputs as inked wells, URL panel float, backdrop `rgba(var(--jb-shade), .48)`, columns hairline groups on paper-2 at radius-lg, drag ghost on float. Flags and badges on kit tone pairs; company line + note on `--jb-accent-ink`. Discovered column dot/rail now `--jb-stage-new` (was yellow tape). Density, stamp, "+N" popover, list-view tool spacing. Toolbar actions wrap to the right edge now that the density host is filled.
- `pipeline.js` — "+N" control and popover (appended to the card; chip text and `.pipe-sticker__detail > span` unchanged); `.jb-empty` + bean in `emptyPlaceholderHtml` and the status line; stage stamp on drag landing and on `jb:write:succeeded` for moves the board did not already show; calls `JobBoredPaint.density.mount(region)` after each shell build. No class, id, data-* hook or element removed.
- `jb-density.js` — filled stub: Roomy/Compact, `data-density` on the region, `localStorage["jb-board-density"]`, off-by-failure.
- `recruiter-strip.css` — the in-card strip is a hairline group (no second edged card).
- `tests/paint-P.test.mjs` — new. No existing test changed.
- Not touched: `pipeline-transitions.js`, `pipeline-transition-adapter.js`, `recruiter-strip.js` (nothing in them paints).

## 4. Floor results and user-acceptance evidence
```
$ npm run lint:repo        -> exit 0; lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
$ npm run typecheck:repo   -> exit 0
$ npm test -- <45 files from the kickoff grep> tests/paint-P.test.mjs
ℹ tests 722  ℹ pass 722  ℹ fail 0
$ npm test   (full unit suite, once)
ℹ tests 8527  ℹ pass 8511  ℹ fail 1
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback   (known base red)
✖ persists and can remove the canonical submission evidence record # blocked on the canonical-ownership gate…  (known base red, reported as todo/blocked)
$ PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots board-apply pipeline-rendered-event
  12 passed (9.8s)
$ PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots inline-actions apply-checklist-strip
  18 passed (36.0s)
$ node tools/paint-capture.mjs --only pipeline,demo-board --out docs/programs/paint-20261211/captures/P/paper            -> 4/4 shots ok
$ node tools/paint-capture.mjs --only pipeline,demo-board --theme night --out docs/programs/paint-20261211/captures/P/night  -> 4/4 shots ok
$ gitleaks protect --staged --redact -> no leaks found
```
Captures (chromium 159.0.8154.6 in all three manifests; 1440x900 and 390x844): `docs/programs/paint-20261211/captures/P/before` @ 75207a3d, `docs/programs/paint-20261211/captures/P/paper` and `docs/programs/paint-20261211/captures/P/night` @ 13aee459. Extra probe shots (not committed) in `.lane-evidence/`: toolbar, chipmore, compact, hover, stamp, failed, empty-night.

**Polish pass (integrator review, head 3ad47c63).** Red first: 7 new claims failed (`.lane-evidence/red-paint-P-polish.txt`), then green.
```
$ npm run lint:repo -> exit 0; lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
$ npm test -- <45 files> tests/paint-P.test.mjs -> ℹ tests 729  ℹ pass 729  ℹ fail 0
$ PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots board-apply pipeline-rendered-event -> 12 passed (9.2s)
$ paint-capture pipeline,demo-board Paper and Night -> 4/4 + 4/4 ok (captures refreshed from the tree committed as 3ad47c63; their manifests name 965cee7b because they ran before the commit)
$ gitleaks protect --staged --redact -> 3:50PM INF no leaks found
```
- Flags whole at 1440 and 390, board and list: **met** (flag top 3px inside the column body; captures).
- Pop shadow only on "+ Add job from URL": **met** (chips, Board/List, density, count, chevrons, closed chips are edge-only at rest; hover lifts 1px).
- Toolbar one row at 1440 with the density icon toggle right before Board/List; at 390 it shares the Board/List row: **met** (measured: groups end 982px, toggle 1015–1049, Board/List 1055–1166, URL 1172–1330, all one row).
- Guarded fixes outside the fence: none.

Acceptance (looked at every final PNG):
- Each surface in Paper and Night at 1440 and 390, readable, no light patch in Night, no clipped text, no new sideways scroll — **met** (pipeline 4 shots; demo-board 4 shots unchanged by this lane, see §5).
- Cards: ink edge, rest shadow, lift on hover, press on click; stage colour only on dot + thin rail; fit and pay in token colours; columns hairline groups — **met** (hover probe; captures).
- #181 follow-up 1 (+N by keyboard and touch) — **met** (unit test + browser probe: Enter → expanded, Escape → collapsed, focus back on the chip).
- #181 follow-up 2 (list view at 375, mouse: star and pencil do not overlap) — **met**. Note: the overlap did not reproduce on the merged base (probed all 13 cards resting and selected at 375); the fix makes the spacing structural so it cannot recur.
- Density: control in the host, changes padding and gaps, persists across reload, defaults roomy — **met** (probe: compact → reload → compact).
- Stage stamp: scale + ring in stage colour, none under reduced motion — **met** (computed `pipe-stage-stamp`, transform scale 1.03 mid-flight; reduced-motion rule pinned).
- Empty, error, long content — **met** for empty column (sleepy bean, Night probe), failed load (curious bean, amber tint), loading (sleepy, unit test); long titles keep the 2-line clamp (smoke "keep the list's 44 px Move target clear of a long title at 375" passes). No 90-character title or logo-less company exists in the capture fixture; not separately captured.

## 5. Unverified / out of scope noticed / token wishes
- Toolbar at 1440 is one row with ~29px to spare; a wider UI font could wrap it again (actions then keep to the right edge).
- `demo-board` (oneflow-demo-board.js, lane O) does not use pipeline.css; its cards still show the pre-Fresh-ink look. Not in this fence.
- Night capture manifests record "Cannot read properties of null (reading 'dataset')" page errors. Source is the `--theme night` init script in `tools/paint-capture.mjs` (`document.documentElement.dataset` on a frame with no documentElement), not app code. Wish for the capture owner: guard `document.documentElement`.
- Screenshot baselines: board specs with snapshots will need regeneration by the integrator (`tests/e2e-smoke/board-apply` and any visual spec that shoots the board).
- `.pipe-sticker__workflow button` (workflow card, only with the role workflow on) keeps its hairline look; not exercised in the fixtures.
- Token wish: none.
- Playwright and the full suite were gated by the machine-load guard; ran after load dropped under the cap (runq claim GO).
