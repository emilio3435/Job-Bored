DONE

## 1. Mission
Lane V (PAINT): close review r1 blockers PAINT-B1 (job details survive sign-out), PAINT-B2 ("first" claims) and PAINT-B3 (recap totals) with red-then-green tests in `tests/paint-V.test.mjs`, plus four ship-later items (Brief lead label contrast, +N chip touch target and focus, theme storage clear, review prompt EOF). Nothing else.

## 2. Claims that went red first (named)
All 16 tests then in `tests/paint-V.test.mjs` were written first and run against 954f8df7 (base): 16 failed.
```
  ✖ B1: ending the authed state with a milestone open empties every host, the live region and the tab icon (2.364541ms)
  ✖ B1: toys render nothing before the authed state, and come back when it starts (1.802959ms)
  ✖ B1: a second Sheet id sees none of the first one's history, and old unscoped keys are removed (0.557333ms)
  ✖ B1: a Sheet switch while signed in clears the open milestone (0.547833ms)
  ✖ B2: an earlier interview now Rejected, then a new role to Interviewing, gives no 'first' wording (0.488167ms)
  ✖ B2: phone screen and offer use the neutral titles (0.257042ms)
  ✖ B2: an Undo, a same-stage event and a move backwards produce no card and use up nothing (0.509667ms)
  ✖ B3: the card and the PNG model contain exactly found and applied (0.652458ms)
  ✖ B3: the printed range spans seven calendar dates, the same window as the figures (0.2705ms)
  ✖ B3: an Undo or a role seen at two row indices cannot change any figure (0.816875ms)
  ✖ the Paper Brief lead label uses the amber ink token (0.314292ms)
  ✖ the +N chip gets the board's touch target on coarse pointers (0.53475ms)
  ✖ the +N disclosure closes when focus leaves it, and a later Escape leaves focus alone (17.623458ms)
  ✖ Escape elsewhere does not pull focus to a chip opened by tap (11.714458ms)
  ✖ a storage clear in another tab (key null) reapplies the default theme (0.429167ms)
  ✖ the review prompt ends with exactly one newline (1.667541ms)
✖ B1: ending the authed state with a milestone open empties every host, the live region and the tab icon (2.364541ms)
  AssertionError [ERR_ASSERTION]: milestone open
✖ B1: toys render nothing before the authed state, and come back when it starts (1.802959ms)
  AssertionError [ERR_ASSERTION]: recap
✖ B1: a second Sheet id sees none of the first one's history, and old unscoped keys are removed (0.557333ms)
  AssertionError [ERR_ASSERTION]: jb-toy-momentum removed
✖ B1: a Sheet switch while signed in clears the open milestone (0.547833ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
✖ B2: an earlier interview now Rejected, then a new role to Interviewing, gives no 'first' wording (0.488167ms)
  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /&gt;Interview booked&lt;|>Interview booked</. Input:
✖ B2: phone screen and offer use the neutral titles (0.257042ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
✖ B2: an Undo, a same-stage event and a move backwards produce no card and use up nothing (0.509667ms)
  AssertionError [ERR_ASSERTION]: undo
✖ B3: the card and the PNG model contain exactly found and applied (0.652458ms)
  RangeError: Invalid time value
✖ B3: the printed range spans seven calendar dates, the same window as the figures (0.2705ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  8 !== 7
✖ B3: an Undo or a role seen at two row indices cannot change any figure (0.816875ms)
  AssertionError [ERR_ASSERTION]: no move log is kept
✖ the Paper Brief lead label uses the amber ink token (0.314292ms)
  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /color:\s*var\(--jb-amber-ink\)/. Input:
✖ the +N chip gets the board's touch target on coarse pointers (0.53475ms)
```
One more went red later: while checking sign-out in the browser, a real `JobBoredApp.auth.signOut()` left `#dashboard` shown (the hermetic app has no OAuth client id, so it falls back to the board in the same task) and `body.jb-authed` never read false, so the milestone stayed. New test "B1: a sign-out that re-shows the dashboard (demo board) still clears every toy", run against 35372cec's toys (`PAINT_V_SRC`):
```
  ✖ B1: a sign-out that re-shows the dashboard (demo board) still clears every toy (3.173917ms)
  AssertionError [ERR_ASSERTION]: milestone host emptied
```
Green at d6c3808b.

## 3. What shipped, file-and-fence
Commits 35372cec, d6c3808b, plus this report's capture commit. Not pushed.
- **B1** (`jb-milestones.js`, `jb-recap.js`, `jb-momentum.js`, `jb-tab-badge.js`): each toy treats the app as signed in only when `body.jb-authed` is set (app-bootstrap.js) **and** `JobBored.getAccessToken()` returns a token. A MutationObserver on the body's class, plus `jb:pipeline:rendered` / `jb:data:loaded`, clears every host, the milestone's live region, all pending timeouts (hide, live fill, refresh, fit), and restores the plain favicon. Nothing re-renders while signed out. A Sheet id change dismisses an open milestone. Storage is keyed by `JobBored.getSheetId()` (`jb-toy-milestones:<id>`, `jb-toy-momentum:<id>`); nothing is stored without an id. The old keys `jb-toy-milestones`, `jb-toy-moves`, `jb-toy-momentum` are removed at start, not migrated. `auth-session.js` untouched.
- **B2** (`jb-milestones.js`): titles "Phone screen booked", "Interview booked", "Offer in". Body: role at company, plus "N roles applied in this pipeline so far." (rows with an appliedDate, counted now). "That took N applications and M days" is gone. Undo (`detail.undo`), same-stage and backward moves (by phone < interview < offer) show nothing and use up nothing. Still once per kind per Sheet; the quiet "another role already in this stage" rule is kept.
- **B3** (`jb-recap.js`): two figures only, found and applied, on the card and in the saved PNG. Window is seven calendar dates (today−6 … today, "Dec 5 to Dec 11"). The brief's `getBriefStats` window spans eight dates (today−7 00:00 → tomorrow 00:00), so the recap calls `getBriefStats(rows)` with rows dated on that eighth date dropped per field (parsed with `new Date(str)`, as the brief does); figures and printed range now cover the same seven dates. Move-log code (`logMove`, `jb-toy-moves`) deleted. PNG file name uses the local date.
- **Ship-later**: `dawn.css` `.brief-lead__eyebrow` → `var(--jb-amber-ink)`. `pipeline.css`: +N chip gets `min-width/min-height: var(--jb-touch-min, 44px)` under `@media (pointer: coarse)`, as the board's other controls. `pipeline.js`: disclosure closes on `focusout` leaving chip and list; document Escape refocuses the chip only when focus is on the chip or its list. `jb-theme.js`: storage listener also reapplies on `key === null`. Review prompt: trailing blank line removed.
- **Tests**: `tests/paint-V.test.mjs` (19 tests). `tests/paint-T.test.mjs`: fake window now signed in with a Sheet id and token; assertions that pinned the old titles, "That took…" sentence, "Dec 4 to Dec 11", replies/offers and unscoped keys were changed because that behaviour moved on purpose. `tests/paint-P.test.mjs` unchanged and green.

## 4. Floor results and user-acceptance evidence
Head d6c3808b (code); base 954f8df7.

Blockers:
- **PAINT-B1: fixed.** Proved by "B1: ending the authed state with a milestone open empties every host, the live region and the tab icon", "B1: a sign-out that re-shows the dashboard (demo board) still clears every toy", "B1: toys render nothing before the authed state, and come back when it starts", "B1: a second Sheet id sees none of the first one's history, and old unscoped keys are removed", "B1: a Sheet switch while signed in clears the open milestone"; browser probe below.
- **PAINT-B2: fixed.** Proved by "B2: an earlier interview now Rejected, then a new role to Interviewing, gives no 'first' wording", "B2: an Undo, a same-stage event and a move backwards produce no card and use up nothing", "B2: phone screen and offer use the neutral titles".
- **PAINT-B3: fixed.** Proved by "B3: the card and the PNG model contain exactly found and applied", "B3: the printed range spans seven calendar dates, the same window as the figures", "B3: an Undo or a role seen at two row indices cannot change any figure".

`npm run lint:repo` → exit 0
```
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm test -- tests/paint-V.test.mjs tests/paint-T.test.mjs tests/paint-P.test.mjs` → exit 0
```
ℹ tests 75
ℹ suites 18
ℹ pass 75
ℹ fail 0
```
`~/.agents/m1run --name paint-V-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'` via rexrun (Rex session `agents-paint-V`, tab "Lane V, final floor on M1"). Read from the m1run log `/Users/emilionunezgarcia/.local/state/m1-runs/logs/emilio3435-job-bored-paint-V-floor-d6c3808baac9-20261211-181704-93032.log` (rexrun's own wait returned 3 early; the job ran on):
```
== m1run paint-V-floor  emilio3435-job-bored@d6c3808baac9005ddb28e27fbdcc85fd597feedb  slot 2/6  started Fri Dec 11 18:17:08 CST 2026  node v24.21.0  free 336 GiB  nm-cache=1
== $ bash docs/programs/paint-20261211/final-floor.sh
NPM_CI_EXIT=0
SERVER_CI_EXIT=0
LINT_EXIT=0
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
TYPECHECK_EXIT=0
TEST_EXIT=0
ℹ tests 8783 ℹ pass 8773 ℹ fail 0 ℹ skipped 3 ℹ todo 7 
✖ failing tests:
CONTRACT_EXIT=0
SUITE_smoke_EXIT=0
  32 passed (44.6s)
SUITE_journey_EXIT=0
  140 passed (5.1m)
SUITE_onboarding_EXIT=0
  23 passed (42.4s)
SUITE_visual_EXIT=0
  148 passed (5.4m)
SNAPSHOT_STATUS:
<<<SNAPSHOTS-BEGIN
```
The visual suite ran with `--update-snapshots=changed` on the M1 and rewrote 17 leads/scribe-v2 baselines there; none were brought back or committed here (integrator's call).
`gitleaks protect --staged --redact` → "no leaks found" for each commit.

Acceptance (hermetic app, `.lane-evidence/v-signout-probe.mjs` = `tools/paint-capture.mjs` plus one surface; chromium 153.0.8010.12 headless shell; clock 2026-12-11 09:00 America/Chicago; manifests in `captures/V/{paper,night}/manifest.json`, head d6c3808b; raw DOM results in `captures/V/probe-results.json`). The Interviewing rows were removed from the fixture Sheet so the move is not silenced by the quiet rule; Soylent Systems stays Rejected. The hermetic Sheet stub refuses the writer's row-identity read ("Sheet write refused: target row missing"), so the probe does what `settleSuccess` does on a landed move: sets the local row to Interviewing and emits `jb:write:succeeded`. Sign-out is the real `JobBoredApp.auth.signOut()`.
```
paper 1440: open title="Interview booked" body="Senior Software Engineer at Juniper Labs. 7 roles applied in this pipeline so far." hasFirst=false recap=[found=5,applied=1] badged=true keys=jb-toy-milestones:hermetic-sheet-id-1234567890,jb-toy-momentum:hermetic-sheet-id-1234567890 | signed out: token=false milestone/recap/momentum innerHTML lengths=0/0/0 iconPlain=true visibleRoleText=false toyLive=[] roleStillInDOM=SPAN.feed-item__title#briefAction,SPAN.feed-item__title#briefAction
paper 390: open title="Interview booked" body="Senior Software Engineer at Juniper Labs. 7 roles applied in this pipeline so far." hasFirst=false recap=[found=5,applied=1] badged=true keys=jb-toy-milestones:hermetic-sheet-id-1234567890,jb-toy-momentum:hermetic-sheet-id-1234567890 | signed out: token=false milestone/recap/momentum innerHTML lengths=0/0/0 iconPlain=true visibleRoleText=false toyLive=[] roleStillInDOM=SPAN.feed-item__title#briefAction,SPAN.feed-item__title#briefAction
night 1440: open title="Interview booked" body="Senior Software Engineer at Juniper Labs. 7 roles applied in this pipeline so far." hasFirst=false recap=[found=5,applied=1] badged=true keys=jb-toy-milestones:hermetic-sheet-id-1234567890,jb-toy-momentum:hermetic-sheet-id-1234567890 | signed out: token=false milestone/recap/momentum innerHTML lengths=0/0/0 iconPlain=true visibleRoleText=false toyLive=[] roleStillInDOM=SPAN.feed-item__title#briefAction,SPAN.feed-item__title#briefAction
night 390: open title="Interview booked" body="Senior Software Engineer at Juniper Labs. 7 roles applied in this pipeline so far." hasFirst=false recap=[found=5,applied=1] badged=true keys=jb-toy-milestones:hermetic-sheet-id-1234567890,jb-toy-momentum:hermetic-sheet-id-1234567890 | signed out: token=false milestone/recap/momentum innerHTML lengths=0/0/0 iconPlain=true visibleRoleText=false toyLive=[] roleStillInDOM=SPAN.feed-item__title#briefAction,SPAN.feed-item__title#briefAction
```
PNGs (opened and looked at): `captures/V/{paper,night}/milestone-open-{1440,390}.png`, `signed-out-{1440,390}.png`, `recap-card-{1440,390}.png`, `recap-saved-{1440,390}.png` (the downloaded file, `jobbored-week-2026-12-11.png`).
- Sign-out with a milestone open leaves no toy content, no live-region text, plain tab icon, recap and strip gone, both themes, 1440 and 390: **met for every toy**. Visible page text has no role or company. **Not fully met page-wide**: "Juniper Labs" remains in the DOM in `#briefAction .feed-item__title` (Daily Brief action feed, daily-brief.js, outside this fence; not visible). See §5.
- Moving a role to Interviewing shows "Interview booked" with role and company and no "first": **met** (all four runs; live region carries the same text).
- Recap shows two numbers and a seven-day range on the card and in the saved picture: **met** ("Dec 5 to Dec 11", 5 found, 1 applied; PNG matches).
- Copy: sentence case, no exclamation marks, numbers from rows present now: **met**.

## 5. Unverified / out of scope noticed / token wishes
- **Adjacent leak, not fixed (not my file):** after sign-out the Daily Brief keeps the signed-out role in `#briefAction` (`SPAN.feed-item__title`, twice) in the DOM. `endSessionLocally` clears rows and calls `dawn.clearPrivateState`, but that feed is not re-rendered. Owner: daily-brief.js / auth-session.js.
- **Adjacent:** in the hermetic app (no OAuth client id) a sign-out leaves `#dashboard` shown (gate mode "loading", then the board comes back), so `body.jb-authed` stays true after sign-out. The toys no longer depend on it alone. Whether a real install with a client id hides the dashboard was not checked in a browser.
- **Adjacent:** `getBriefStats`'s "last 7 days" window spans eight calendar dates; the Brief's own stat cards still count eight. The recap works around it; daily-brief.js is outside the fence.
- The milestone acceptance used an emitted success event, not a full Sheet write (hermetic stub refuses the row-identity read). The writer path is unchanged by this lane.
- Toys now hide on the zero-config demo board (no token). Before this lane they could render there.
- The M1 visual run rewrote 17 leads/scribe-v2 snapshots under `--update-snapshots=changed`; nothing taken back here.
- Not in scope, left for follow-up as the kickoff says: dashboard manifest and apple-touch links.
