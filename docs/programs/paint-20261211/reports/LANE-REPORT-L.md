DONE
# LANE-REPORT-L — leads, discovery drawer, hunts, runs log

## 1. Mission
Repaint Leads (filters + chat), the discovery drawer (coach marks, run preview), Hunts and the runs log modal in Fresh ink, both themes; empty/loading/error states on `.jb-empty` + `<jb-bean>`. Branch `feat/paint-L`, base 75207a3d, commits 4cc999dd (paint + test), b74eb3d0 (polish fixes + captures).

## 2. Claims that went red first (named)
`tests/paint-L.test.mjs` (31 tests) run against the base 75207a3d in a scratch worktree: **27 failed, 4 passed**. The 4 that passed are the zero-literal guards for sheets that already had none (coachmark, run preview, hunts, leads.css); they pin that state. Red on base:
```
✖ .detail-overlay--discovery .detail-drawer--discovery wears the ink edge and --jb-shadow-float (0.345833ms)
✖ .discovery-coachmark__step wears the ink edge and --jb-shadow-float (0.141583ms)
✖ .discovery-drawer__coach-btn wears the ink edge and --jb-shadow-pop (0.261167ms)
✖ .discovery-drawer__section wears the ink edge and --jb-shadow-rest (0.384875ms)
✖ .hunts-item wears the ink edge and --jb-shadow-rest (0.193875ms)
✖ .hunts-switch wears the ink edge and --jb-shadow-pop (0.17975ms)
✖ .jb-leads .jbl-btn wears the ink edge and --jb-shadow-pop (0.5005ms)
✖ .jb-leads .jbl-dialog wears the ink edge and --jb-shadow-float (0.522333ms)
✖ .jb-leads .jbl-lens wears the ink edge and --jb-shadow-rest (1.001875ms)
✖ .jb-leads .jbl-menu wears the ink edge and --jb-shadow-float (0.747334ms)
✖ .jb-leads .jbt-group wears the ink edge and --jb-shadow-rest (0.656291ms)
✖ .jb-leads .jbt-review wears the ink edge and --jb-shadow-float (0.558667ms)
✖ .jb-leads .jbt-side wears the ink edge and --jb-shadow-rest (0.505166ms)
✖ .modal-card.runs-modal wears the ink edge and --jb-shadow-float (0.918917ms)
✖ .runs-filter-chip wears the ink edge and --jb-shadow-pop (0.829459ms)
✖ .runs-refresh-btn wears the ink edge and --jb-shadow-pop (0.484ms)
✔ css/discovery-coachmark.css has zero colour literals (0.167917ms)
✖ css/discovery-drawer.css has zero colour literals (1.485958ms)
✔ css/discovery-run-preview.css has zero colour literals (0.112041ms)
✔ css/hunts.css has zero colour literals (0.189833ms)
✖ css/runs-log.css has zero colour literals (1.197209ms)
ℹ fail 27
✖ failing tests:
✖ hunts: empty and loading lists render .jb-empty with a bean (1.233083ms)
✖ leads chat: the empty change history is a .jb-empty with a sleepy bean (0.405958ms)
✖ leads: an empty sheet renders .jb-empty with the bean and one next step (2.011917ms)
✖ leads: every list empty state (empty, all hidden, no match) is a .jb-empty (0.433958ms)
✔ leads.css has zero colour literals (2.723334ms)
ℹ pass 4
✖ pressed toggles use the action pair, never dark ink on mint-soft (0.571208ms)
✖ runs log: the empty and error states render .jb-empty with a bean (1.428458ms)
✖ the chat composer and search follow the input recipe (0.589084ms)
✖ the inline runs-log styles in the partial use jb tokens, not legacy aliases (0.448375ms)
✖ the selected lead is the one edged row; other rows stay on hairlines (0.872709ms)
```
On head: `ℹ pass 31 ℹ fail 0`.

## 3. What shipped, file-and-fence
- `css/discovery-drawer.css` — 37 colour literals → 0. Drawer is a floating layer (ink edge on its open side + `--jb-shadow-float`); sections are the one edged card inside it; strata cards, doctor issues, chip lists on hairlines; state chips and badges on opaque `--jb-*-tint`. Scoped under `.detail-drawer--discovery`: legacy `.btn-modal-*` / `.btn-discovery-setup` wear the `.jb-btn` coat (primary = accent look), inputs are inked wells, sticky footer on paper (was a white strip in Night).
- `css/discovery-coachmark.css` — coachmark floats (edge + float); "?" button = `.jb-btn` secondary/icon coat with lift/press.
- `css/discovery-run-preview.css` — hairline group on paper-2; disclosure summary styled.
- `css/hunts.css` + `hunts-ui.js` — hunt rows are cards (rest), paused rows flat; "Save as hunt" switch is a pressable chip; badges/trends inked; editor inputs inked wells; banners edged with a tone bar. Empty and loading lists → `.jb-empty` with curious / sleepy bean (same copy, split title/body).
- `css/runs-log.css` + `runs-tab.js` + `partials/discovery-runs-modal.html` — 5 literals → 0; runs modal floats (`.modal-card.runs-modal`); filter chips pressable, chosen one on the action pair; Reload = secondary coat; table on a hairline, mono caps headers, failure wash from `--jb-err-tint`; header actions spaced off the Trigger legend; inline partial styles moved off legacy aliases (the mint "new roles" link was mint text on paper). Empty and "Couldn't load runs" → `.jb-empty` with sleepy / curious bean (`runs-empty__icon` element kept, now holds the bean).
- `leads.css` + `leads.js` + `leads-tune.js` — mode toggle, segmented filters and chat radios: pressed state on `--jb-action`/`--jb-on-action` (dark ink on mint-soft was unreadable in Night). Role lens, chat groups, now/next and side panel are cards (rest); `.jbl-btn` = `.jb-btn` coat; search, sort, company filter, chipset, number field and chat composer are inked wells; menus, dialogs, review bar, phone filter sheet float. Rows stay hairlines; `.jbl-row.is-active` is the one edged row (edge ring + rest shadow + mint bar). Three list empty states and chat history empty → `.jb-empty` + bean.
- `tests/paint-L.test.mjs` — new.
- Not touched: `leads-core.js`, `leads-agent.js`, `partials/discovery-drawer.html`, `partials/discovery-run-preview.html` (no change needed). No class, id, data hook or element removed or renamed.

## 4. Floor results and user-acceptance evidence
`npm run lint:repo` (tail):
```
> eslint .
OK integrations/openclaw-command-center/SKILL.md
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm run typecheck:repo`: exit 0 (tsc browser-use-discovery + server, no diagnostics).
`npm test -- <70 kickoff-grep files> tests/paint-L.test.mjs`:
```
ℹ tests 1172
ℹ pass 1172
ℹ fail 0
```
Full unit suite (`npm test`, run via runq slot on this Mac):
```
ℹ tests 8523
ℹ suites 1723
ℹ pass 8507
ℹ fail 1
ℹ cancelled 0
ℹ skipped 8
ℹ todo 7
ℹ duration_ms 86960.229708
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback
✖ persists and can remove the canonical submission evidence record  # blocked on the canonical-ownership gate
```
Both are the two known base reds named in the shared kickoff; nothing else fails.
Playwright (wrapper `tools/paint-pw.config.mjs`, `--ignore-snapshots`; whole-suite form refused by the load guard, run with the spec file named):
```
PAINT_PW_CONFIG=tests/e2e-journey/playwright.config.mjs … tests/e2e-journey/leads-journey.spec.mjs
  9 passed (9.5s)
PAINT_PW_CONFIG=tests/e2e-visual/playwright.config.mjs … tests/e2e-visual/runhist-fe.spec.mjs
  7 passed (4.6s)
```
`gitleaks protect --staged --redact`: "no leaks found" for both commits.

Captures (`docs/programs/paint-20261211/captures/L/`), chromium 159.0.8154.6 for all three sets, clock 2026-12-11T15:00 CT:
- before/ — head 75207a3d, Paper, 1440 + 390, ids leads, discovery-drawer, hunts, runs-log.
- paper/ and night/ — head 4cc999dd working tree = b74eb3d0 content (taken after the last CSS edit, before committing it), 1440 + 390.
- Extra fixture (not committed; scratchpad): empty leads, 90-character title + company-less row, selected row, runs empty + error, hunts empty + loading, both themes at 1440 and 390.

Acceptance:
- Each surface in Paper and Night at 1440/390, nothing unreadable, no light patch in Night, no clipped text, no new sideways scroll — **met** (looked at all 16 PNGs; the Night drawer footer white strip and grey Night inputs found on the first pass were fixed).
- Leads rows hairline list, selected lead the one edged object; chat composer follows the input recipe — **met** (selected row seen in fixture; composer pinned by test).
- Drawer and runs log are floating layers; live-run states readable in both themes — **met** for ok/warning/failed badges and the drawer/runs float; the running (in-progress) state is not in the capture fixtures, its tokens (`--jb-info-tint`/`--jb-info`) are the same opaque pair as the others.
- `leads.spec.mjs` screenshot baselines will fail by design — **met**, listed in §5, not updated.
- Empty state, error state, long content — **met** (fixture shots).
- Copy pass: no new copy beyond splitting existing sentences into title/body.

### Polish pass (integrator review: shadow hierarchy) — commit 728d410d
Rule applied: the solid `--jb-shadow-pop` is only for the one main action in a group (Run discovery in the drawer footer and runs header; Run now on a saved hunt; `.jbl-btn--primary`). Secondary buttons (Close, Discovery setup, Reload, Show more runs, Edit for this run, Add, Scrape, Refresh, Run again, Pause, Edit, Delete, the coach "?", `.jbl-btn`) wear the edge + `--jb-shadow-rest` and no longer lift. Filter pills, chips, status badges, the Save-as-hunt switch, the role lens, segmented controls and the Filters/Chat wrapper are edge only (selected = fill).
New claims red on the previous head b74eb3d0 (test file overlaid in a scratch worktree):
```
✖ .discovery-drawer__coach-btn wears the ink edge and --jb-shadow-rest (0.433709ms)
✖ .hunts-switch is edge only, no offset shadow (0.196917ms)
✖ .jb-leads .jbl-btn wears the ink edge and --jb-shadow-rest (0.506334ms)
✖ .jb-leads .jbl-btn--primary wears the ink edge and --jb-shadow-pop (0.547792ms)
✖ .jb-leads .jbl-lens is edge only, no offset shadow (0.985125ms)
✖ .jb-leads .jbl-modes is edge only, no offset shadow (0.450125ms)
✖ .runs-filter-chip is edge only, no offset shadow (0.532375ms)
✖ .runs-refresh-btn wears the ink edge and --jb-shadow-rest (1.00225ms)
ℹ fail 9
✖ failing tests:
✖ legacy buttons: only the main action pops, secondaries rest (0.268542ms)
ℹ pass 29
```
After: `tests/paint-L.test.mjs` 38/38 pass. Tests changed because the pinned values moved (coach button, Reload, `.jbl-btn` → rest; filter chip and hunts switch → edge-only list); named in the commit body.
- `npm run lint:repo`: `lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)`
- `npm run typecheck:repo`: exit 0
- `npm test -- <68 kickoff-grep files> tests/paint-L.test.mjs`: `ℹ tests 1179 ℹ pass 1179 ℹ fail 0`
- leads-journey: 9 passed (8.6s); runhist-fe: 7 passed (4.3s)
- gitleaks protect --staged --redact: no leaks found
- Captures paper/ and night/ refreshed at 1440 + 390 (8/8 shots each) and viewed: only the main action pops in each group; pills and switches sit flat with their edge in both themes.
- The full `npm test` above ran on b74eb3d0; this pass changes CSS and the lane test only, covered by the targeted run.

## 5. Unverified / out of scope noticed / token wishes
- Screenshot baselines that will move: `tests/e2e-visual/leads.spec.mjs-snapshots/` (by design; integrator regenerates).
- Leads loading state stays the 7-row skeleton (`tests/leads-ui.test.mjs` pins 7 `.jbl-skel`; a list-shaped skeleton is the better wait here). Chat `.jbt-err` and hunts offline/warn banners stay inline banners (kit's `.jb-banner` role), not `.jb-empty`.
- Shared chassis not in this fence, restyled only under my roots: `.btn-modal-*` (css/overlay.css, lane X), `.btn-discovery-setup` and `.modal-input` (css/brief.css, lane X), `.discovery-drawer__footer` (css/fit-profile-overlay.css, lane O, still has `rgba(255,255,255,.96)`). If X/O repaint those globally my scoped rules become redundant, not conflicting.
- The drawer's close "×" (`.settings-modal-close`) and the runs modal's chassis radius/padding come from X's files.
- Pre-existing, not fixed: at 390 the runs table "Save as hunt" switch wraps to three lines in the Why column (same in before/).
- Token wish: none required.
