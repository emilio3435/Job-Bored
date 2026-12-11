# Discovery streamline plan

Goal: make the pipeline generator (daily job discovery) simple, automatic and
useful: one process, one daily timer, one source of truth for who you are, one
sheet, and better leads per run.

Success means:
- A daily run fires on its own from the desktop app, with no launchd jobs.
- Every run (button or daily) searches with the current profile from the
  resume and wizard (`~/.jobbored/profile.json`), not a stale copy.
- Every run writes to the one sheet the dashboard uses.
- Unattended runs can save leads without the dashboard open.
- A typical run keeps more on-target leads (performance-marketing, director,
  remote) and says plainly why each lead was picked.
- The hosting/tunnel/watchdog machinery is gone, and the 8 background jobs are
  down to zero outside the desktop app.

Stop when: all three stages below are checked off, each with its floor checks
passing, or a step needs Emilio (credentials, a deletion decision).

Origin: critical review on 2026-12-10. Facts that drove it: 8 launchd jobs, all
disabled; daily runs stopped 2026-08-12; scheduled runs read
`worker-config.json` (last edited Sep 16) and never `profile.json`; three
different sheet ids received leads; the last run kept 15 of 890 listings, with
235 dropped only for unstated remote status; about 72k lines across the worker
and dashboard discovery code. Supersedes the unfinished
`docs/DAILY-DISCOVERY-GOAL.md` for scheduling and intent.

## Release split (Emilio, 2026-12-10) — read this first

Stage 1 (scheduled runs) went through its Sol rounds: scope
`discovery-stage1` hit the cap, the rebuild `discovery-stage1-v2` hit the cap,
Emilio deferred the desktop timer, and the verification round on the
narrowed revision (837e1ef0) still blocked on 5 scheduled-run issues
(v2-B2/B22 old launchd job from an old checkout, v2-B8 Mac enable control,
v2-B19 profile path only in server/.env, v2-B20 blank-intent filler keyword,
v2-B21 docs still promising launchd). Emilio then chose: **defer all
scheduling, ship the search improvements on their own.**

| What | Where | Status |
|---|---|---|
| Ship now: 2a-1 grounded web default, 2a Google Jobs by title (with B9, B10, B22 repairs), 2f honest run labels (with B12 repair) | `feat/discovery-search-quality` (from main) | Emilio cut to these after the follow-up scope's 3 rounds (2026-12-11); one verification round pending |
| Parked for a spec-first redesign: 2c keep-and-flag remote not stated, 2d title cleaner + adjacent growth titles, 2e why-picked Notes | `feat/discovery-search-quality-followup` (2260cc5a) | carries r3 B4, B8, B18, B19, B25, B26 as open; restart as a new scope only after a written spec for remote-denial, title-suffix and role-claim rules |
| Stage 1: profile-driven scheduled runs, launchd retirement, one-sheet rule; plus scheduled-run parts of Stage 2 (runner sends `mergedUserProfile`, 2b `companyScope`) | `fix/discovery-streamline` (837e1ef0) and `feat/discovery-better-leads` | deferred to the scheduling program; carried open ids listed above |
| Desktop daily timer, day record, status UI | `feat/desktop-daily-timer` (31bcea16) | deferred to the scheduling program; carries v2-B3, v2-B4, v2-B12, v2-B14, v2-B16, v2-B17, v2-B18, B14/B18 as open |

The sections below are the program history as written on the Stage 2
branch; on this branch, items 2b and the runner change of 2a are not
included.

### 2g measurement (2026-12-10, dry run, no sheet writes)

One real search with the Stage 2 code and the cap at 30, against a throwaway
copy of worker state (tool on `feat/discovery-better-leads` at 8b604539, not
shipped): 664 listings scanned, 30 selected for writing, 13 on-target
titles (the dry-run writer counted every selected candidate as written, with
no duplicate or blacklist checks, so this is selection, not Sheet yield; a
like-for-like Sheet comparison waits for the real run) (Oct 3: 890
scanned, 15 kept, 7 on-target). Director-level growth roles now land (Life360,
Puffy, Flex, Wpromote, Arizent, Kiddom, Pro Coffee Gear). Two gaps found:
"remote not stated" was still dropped (207 `remote_policy_mismatch`) by the
normalizer's location-only remote gate, fixed in round-1 repairs; and spare
slots fill with weak company-board jobs (Angi, Red Ventures), which 2b
`companyScope` addresses in the deferred scheduling program.

### Sol ledger, scope `discovery-search-quality`

Round 1 on d29db505: BLOCK, 14 blocking, 2 ship-later. Repairs:

| ID | Status | Repair |
|---|---|---|
| B1, B2, B3, B13 | removed | Dry-run mode and its script are not shipped (served their one measurement). |
| B14 | removed | Replay script not shipped. |
| B4 | fixed | `deniesRemote()` in the shared prefilter; "not a remote position" rejects instead of flagging. |
| B5 | fixed | Backlog promotion tags `remote_not_stated` from the prefilter and sorts after confirmed-remote; tagging is in place so identity-keyed ledgers keep their record. |
| B6 | fixed | `reconcileRemoteNotStatedTag`: the marker follows Work Mode (Z) on re-discovery; other tags untouched. |
| B7 | fixed | New growth adjacents are a title-only rule; description mentions no longer make legal/sales/warehouse jobs growth roles. |
| B8 | fixed | A trailing title segment with a role word is never a location. |
| B9 | fixed | Each title's own query leads its group regardless of seed; groups rotate when titles exceed slots. |
| B10 | fixed | Leadership growth adjacents need a growth/marketing acquisition phrase and skip talent/M&A; no level word is prefixed to a title that has one. |
| B11 | fixed | Why-picked line only for leads a discovery run selected (`metadata.pickedByDiscovery`). |
| B12 | fixed | Sheet-only warnings report `failureClass: sheet_review`, not `source_degraded`. |
| Ship-later: changelog Notes wording | fixed | Changelog row names the Expired reopening notice. |
| Ship-later: dry-run log deletion | removed | Tool not shipped. |
| Extra (2g finding) | fixed | Normalizer remote-policy gate reads location+description+title and keeps unstated listings (`remoteNotStatedPasses`). |

Round 2 on 90efce5b: BLOCK, 12 blocking, 1 ship-later. Confirmed: B1-B3,
B13, B14 removed; B7, B11 and the changelog wording fixed. Repairs:

| ID | Status | Repair |
|---|---|---|
| B15 (new), B6 | fixed by removal | "Remote not stated" is no longer written to Tags (J); it ranks leads inside the run and shows as blank Work Mode plus the Notes line. No J cell is rewritten, so formulas and other delimiters are untouched. |
| B4 | fixed | Denial check reads "work-from-home" like "work from home". |
| B16 | fixed | `remotePolicy: remote` without a structured profile runs the same remote-only prefilter and flag (run-level test). |
| B17 | fixed | Lead `metadata.remoteBucket` and Work Mode (Z) come from location, description and title; generated fit-assessment prose is excluded (fingerprint keys unchanged). |
| B5 | fixed | Backlog paging continues past unstated leads until confirmed-remote leads fill the slots or the examined-row cap hits. |
| B8 | fixed | A suffix is a location only when every word is a place, work mode, region code or filler. |
| B9 | fixed | Each group builds its own ladder; dedupe happens when queries are sent, so overlapping titles each send their own query. |
| B10 | fixed | Finance titles (equity, capital, venture, fund) get no growth-marketing adjacents. |
| B18 | fixed | The title-only adjacent rule skips intern and finance titles. |
| B19 | fixed | The run builds the Notes line (`metadata.whyPicked`) with its config: no role-match claim without target roles; only Google Jobs/web search name a query. |
| B12 | fixed | Informational warnings (intentional opt-outs) are not counted as source problems. |
| Ship-later: measurement wording | fixed | See qualifier in the 2g entry. |

Round 3 (final) on 580e8726: BLOCK, 4 blocking (B4 "cannot be performed
remotely" admitted as unstated; B5 a fresh unstated lead takes the last slot
from a confirmed-remote backlog lead; B18 below-director titles reach a
director's Pipeline through the adjacent title list; B19 Notes name the
posting URL as the Google Jobs query, and claim a role match for a
keyword-only hit), 5 ship-later, 1 nit. Fixed/confirmed: B1-B3, B6, B7,
B8, B9, B10, B11, B12, B13-B17.

**Emilio's decision (2026-12-10): defer the three features behind the open
findings, ship the rest.** The narrowed release removes 2c (remote-only
returns to main's rule: unstated listings are dropped), the 2d adjacent
growth-title list, and 2e (Notes line). Files for those features are main's
versions again; the follow-up branch `feat/discovery-search-quality-followup`
at 580e8726 holds them with every repair so far. Kept: 2a-1, 2a (B9, B10
repairs), 2d title cleaner (B8 repair) and AI-prompt wording, 2f (B12
repair). Next: one Sol verification round on the narrowed revision.

Verification round on the narrowed revision 24054daf: BLOCK, 3 blocking
(B8 `Director — SEO` loses "SEO" as a region code, and `Clinical Analyst -
San Diego, CA` keeps the city and matches a "San Diego Market Manager"
target; B10 `Director of Growth Finance` gets marketing queries; B12 a
grounded-search zero-result advisory plus a Sheet duplicate warning reads
`source_degraded`). **Emilio's decision (2026-12-10): ship nothing now; fold
the narrowed release and the deferred features into one follow-up scope
`discovery-search-followup` with 3 fresh rounds on
`feat/discovery-search-quality-followup`.**

### Sol ledger, scope `discovery-search-followup`

Carried open at start: B4, B5, B18, B19 (from r3 on 580e8726) and B8, B10,
B12 (from the verification round). Also carried as ship-later: r3 notes
(peripheral query expansion, legacy remote-policy backlog, older backlog
rows with fit-prose remote, `Director - SEO, SEM`, "This is a work-from-home
position" read as unstated, ranking-comment nit).

Round 1 on 8c8ff9e0: FIX-THEN-PASS, 7 blocking. Fixed: B5, B10, B12. Still
open and repaired after r1: B4 (negation after the remote wording, "Working
remotely is not allowed"), B8 (a bare city or lowercase state suffix; the
cleaner now drops a suffix unless it carries role words, an acronym or a
specialty list, as main always dropped it), B18 (`lead` is not leadership
level; accounting and real estate excluded, checked against the full title),
B19 (a role match needs every target-role word in the title; a web-search
query is named only when exactly one ran). New and repaired: B20 (unstated
leads sit out the first selection so they cannot use a company's limit),
B21 (new rows show "Remote not stated" in Tags; existing rows never take
it), B22 (a target's own searches come before adjacent titles). Ship-later:
legacy `remotePolicy: remote` backlog prefilter, older fit-prose remote
buckets, "work-from-home position" read as unstated, `Marketing Manager`
ladder variants; nit: inner query-loop indentation.

Round 2 on 15aba228: FIX-THEN-PASS, 6 blocking. Fixed: B20, B21, B22.
Repaired after r2, each as a class rather than the quoted phrase: B4 (any
sentence that mentions remote work and negates it denies remote, in the
shared prefilter and mirrored in the dashboard's leads-core.js), B8 (a
trailing suffix is kept only for role words, specialty words or an acronym
list; "SAN DIEGO" and "San Diego, California" drop), B18 (junior and
support titles, M&A and mergers never join through the growth rule), B19
(seniority words count; a junior title never claims a match). New and
repaired: B23 (a confirmed-remote posting seen before outranks a new
unstated one), B24 (a later confirmed-remote sighting clears a stale
marker from Tags). Also fixed the ship-later doc drift (changelog and
scoring contract now describe the Tags marker). Ship-later still open:
legacy backlog prefilter, older fit-prose remote buckets, "work-from-home
position" read as unstated, `Marketing Manager` ladder variants, older
profiles holding `groundedWebEnabled: false`, the warning summary omitting
a 429, the cap log counting deferred leads; nit: loop indentation.

Round 3 on 2260cc5a: BLOCK, 6 blocking. Fixed: B23, B24. Open: B25
(new-from-fix: the B24 Tags cleanup rewrites populated Tags cells, so a
formula becomes text), B4 ("Work-from-home is prohibited", "Telework
eligible? No."), B26 (deduplication keeps a copy without the remote
evidence before remote-first selection), B18 (reporting lines, corporate
development), B8 ("BANGOR, MAINE" read as acronyms), B19 ("Executive
Secretary to the Director of ..."). **Emilio's decision (2026-12-11): ship
only 2a-1, 2a and 2f on `feat/discovery-search-quality` after one
verification round; park 2c, 2d and 2e for a spec-first redesign.** The
text heuristics kept yielding new phrasings each round, so the next
attempt starts from a written rule set, not more patches.

Verification round on bcccc687: FIX-THEN-PASS, 1 blocking (B10: "Real-Estate",
"M & A" and "FP&A" spellings still got growth-marketing queries). Parked
features confirmed gone; B9, B12, B22 confirmed fixed. **Emilio's decision
(2026-12-11): one-line exception: normalize those spellings, add the test,
rerun the floor, open the Draft PR without another round.** Ship-later:
the warning summary can omit a 429; `Marketing Manager remote` still spends
a query for a performance-marketing director; profiles that saved the old
`groundedWebEnabled: false` default stay off. Nits: query cap comment says
five, query loop indentation, `sheet_review` type comment.

Not fixed here (pre-existing, outside this scope): the older lane
variations in `directional-prompting.ts` still add marketing phrasings for
non-marketing titles under a remote policy.

## Guardrails (read before each step)

- Stay on this plan. Work outside it goes to "Later ideas" at the bottom, not
  into the branch.
- One PR train: `fix/discovery-streamline`, Draft until all stages land.
- Make it work before making it smaller. No deletion until Stage 3, and Stage 3
  only after the new path has run cleanly for 7 days.
- Deletions and outward actions (credentials, pushing, enabling the timer on
  the live Mac) are listed for Emilio first.
- Floor checks for every step: `npm run test:browser-use-discovery`, the root
  tests touched by the step, and `npm run typecheck:repo`.
- Do not touch the resume, cover letter or dossier work (another agent owns it).

## Stage 1: make it work (no deletions)

- [x] 1a. Daily runs read the profile. `scripts/run-scheduled-discovery.mjs`
      takes target roles, seniority and work mode from `profile.json`; the
      worker config only fills gaps (keywords, locations, lead cap).
- [x] 1b. One sheet. The sheet the dashboard saved into the worker config wins
      over a stale `--sheet-id` from an old launchd job, with a warning in the
      log when they disagree.
- [x] 1c. One daily timer. `desktop/daily-discovery.mjs` runs inside the
      desktop app, follows the dashboard's schedule setting (on/off, hour,
      minute), fires once a day, and catches up after sleep.
- [ ] 1d. Unattended saving. Needs a Google service account or OAuth token
      file for the worker (`BROWSER_USE_DISCOVERY_GOOGLE_SERVICE_ACCOUNT_FILE`
      or `_OAUTH_TOKEN_FILE`). Emilio step; see the PR body.
- [ ] 1e. Live proof. With the timer on, one daily run lands leads in the
      dashboard's sheet using the current profile. Emilio step (turn on the
      schedule in the dashboard, keep the desktop app running).

## Stage 2: better leads

Branch `feat/discovery-better-leads` (on top of Stage 1). Planning findings
(Fable, 2026-12-10, from the Oct 3 run's catalog):
- The 15 kept leads were the per-run cap: 253 listings qualified.
- Supply is the limit: only ~21 of 890 listings were director-level
  marketing/growth titles. Search-by-title (Google Jobs) is the lever.
- `browser_plus_ats` never excluded grounded_web; the dashboard sent
  `groundedWebEnabled: false` (a missing value read as off), and the warning
  blamed the preset.
- The title matcher strips any trailing " - X" as a location, so "Senior
  Director - Performance Marketing" became "Senior Director" and failed.
- The AI matcher treated the company list as a requirement.
- Daily runs skipped the AI scorer (no `mergedUserProfile`).

Owner decisions (Emilio, 2026-12-10): why-line in Notes (O, new rows only);
"remote not stated" kept and flagged in every case, ranked below confirmed
remote; daily cap 15 → 30; one dry run, one real run and the AI scorer on daily
runs approved. Defaults taken: "proven" company = at least one written lead in
180 days, daily runs only; grounded web on unless explicitly off.

Order: 2f, 2a-1, 2d (with a title replay script), 2c, 2e, 2b, 2a-2, 2g.

- [ ] 2a. Search by title first. Make SerpApi Google Jobs and the Gemini web
      search the default lanes for the daily run; stop the `browser_plus_ats`
      preset from silently excluding the web search.
- [ ] 2b. Company job boards only for companies you name (or that earlier runs
      proved good). Stop guessing companies from old run memory.
- [ ] 2c. "Remote not stated" becomes keep-and-flag instead of drop.
- [ ] 2d. Loosen the title matcher: adjacent titles from the profile count
      (e.g. Head of Growth, Director of Acquisition).
- [ ] 2e. Each lead's Notes says in one line why it was picked.
- [x] 2f. Honest run labels: a run that saved leads is not reported as a seed
      quality failure (`saved_with_warnings` / `source_degraded`).
- [x] 2g. Measure: compare kept-lead count and on-target share against the
      Oct 3 baseline (15 kept of 890). Dry run done (see Release split);
      the real run waits for the merged code.

## Stage 3: make it smaller (after 7 clean days)

Each item is a surfaced deletion; Emilio approves the list before it runs.

- [ ] 3a. Retire the 8 launchd jobs and their installers (worker, watchdog,
      keep-alive, tunnel, resilience tick, refresh, expired cleanup, materials
      watcher); move expired cleanup onto the desktop timer.
- [ ] 3b. Remove tunnel and relay machinery (ngrok, Cloudflare quick tunnel
      and relay, keep-alive) if nothing in the desktop path needs it.
- [ ] 3c. Remove alternate schedulers (cron, Windows Task Scheduler, GitHub
      Actions, Apps Script) and the in-worker hunt scheduler if unused.
- [ ] 3d. Collapse settings sources: profile for who you are, worker config
      for machine settings only; drop duplicated intent fields.
- [ ] 3e. Trim the run engine stages that Stage 2 made unused.
- [ ] 3f. Update README, SETUP, AGENTS.md and the setup wizard copy.

## Stage 1 review ledger (Sol, scope `discovery-stage1`)

Round 1 reviewed f8b54bba: BLOCK, 14 blocking. Round 2 reviewed 0788661b:
BLOCK; B1, B2, B3, B6, B8, B9, B12, B13 fixed; B4, B5, B7, B10, B11, B14
open; new B15-B18. Round-2 repairs are in the next commit; every id has a
test in `tests/discovery-streamline-stage1.test.mjs` (B10/B11/B14 also in
the worker's tests). Round 3 is the last; a failure there goes to Emilio as
a decision card.

| Id | Claim | Repair | Status |
|---|---|---|---|
| B1 | Packaged app does not ship the runner | Staging closure seeds `desktop/*.mjs` | fixed (round 2) |
| B2 | Config sheet overrides GitHub/Apps Script `--sheet-id` | Config wins only for `scheduled-local` | fixed (round 2) |
| B3 | Hosted run status token logged raw | `redactRunTokens` on all printed worker text | fixed (round 2) |
| B4 | Kept launchd refresh + desktop timer = two runs a day | The runner claims each local day (`scheduled-dispatch/<day>.claim`, exclusive create); whoever fires second sends nothing. The launchctl guess is removed | open (repaired r2) |
| B5 | Wrapped configs ignored; first group sheet used | Shared `worker-config-shape.mjs` with all 5 group keys; group sheets named only when single; the timer picks the enabled local sheet and passes `--sheet-id` | open (repaired r2) |
| B6 | Failed spawn or down worker spends the day | `--no-start-worker` exit 75 and spawn errors give the day back; 10 min retry | fixed (round 2) |
| B7 | State-write failure loses or resurrects a day | In-process state is the authority after load; every write persists all of it; the runner's day claim is the cross-process guard | open (repaired r2) |
| B8 | Quit/update/timeout leave the child running | `stop()` and the timeout send SIGTERM; no start after quit begins | fixed (round 2) |
| B9 | Clock moved back repeats a day | Due only when today is later than the last run day | fixed (round 2) |
| B10 | Explicit "Any" falls back to stale config (worker `\|\|` merge) | New optional `discoveryProfile.intentFromProfile`; the worker then keeps empty values; contract, schema, changelog updated | open (repaired r2) |
| B11 | hybrid_ok/onsite_ok restricted or refilled | Both send "" with `intentFromProfile`; the worker's profile pre-filter keeps their work-mode meaning | open (repaired r2) |
| B12 | Commas split one role into several | `protectRoleDelimiters` keeps one role | fixed (round 2) |
| B13 | Relative profile path silently ignored | Same error as the server; run stops | fixed (round 2) |
| B14 | Card says "Not installed yet" while the timer runs | Timer and worker use the same schedule rules (mode must be `local`); the worker reports installed under the desktop app | open (repaired r2) |
| B15 | Env-only sheet ids lost for non-local triggers | Non-local triggers keep the original order: `--sheet-id`, env, config | open (repaired r2) |
| B16 | Worker vanishing after health check spends the day | Refused connection = nothing sent: claim released, exit 75 | open (repaired r2) |
| B17 | Timer reads a different config path than the worker | Same `~`/relative expansion as the worker's `resolvePath` | open (repaired r2) |
| B18 | Card says "Installed" when no timer will fire | Timer uses the worker's boolean/int parsing; the timer writes no marker (no stale desktop marker for a later source-mode worker) | open (repaired r2) |

## Stage 1 rebuild (scope `discovery-stage1-v2`)

Emilio chose option 1 on 2026-12-10: retire the launchd daily refresh and make
the desktop app's timer the only local scheduler on macOS. This is a rebuild,
so it gets a fresh ledger and three fresh Sol rounds; the round-1..3 ids
become the checklist below. Design:

- Removed `scripts/install-launchd-refresh.mjs`, `templates/launchd/com.jobbored.refresh.plist`
  and `npm run schedule:install-local`. On macOS `npm run schedule:install`
  explains the desktop timer; `schedule:uninstall-local` stays to remove old
  jobs. Emilio's installed `com.jobbored.refresh` job was removed with it.
- The runner refuses `scheduled-local` on macOS unless `--desktop-timer`.
- `scripts/lib/scheduled-claim.mjs` is the record of today's run: claimed
  before anything is sent, marked `sent` before the request leaves, released
  on every path that provably sent nothing (worker down, refused, 409
  `run_active`). The timer reads it instead of keeping its own state.
- The timer writes a heartbeat (`desktop-timer.json` beside the worker
  config) naming the sheet it serves; schedule-status reports installed only
  while it is fresh and names that sheet.

| Old id | Status in v2 | Evidence |
|---|---|---|
| B1 | addressed | staging seeds `desktop/*.mjs`; packaging test includes `scheduled-claim.mjs` |
| B2, B15 | addressed | non-local triggers keep the original sheet order; tests per trigger and env var |
| B3 | addressed | `redactRunTokens`; end-to-end test asserts no token in output |
| B4, B22 | addressed | no launchd installer; runner refuses non-timer `scheduled-local` on macOS (end-to-end test sends nothing); Emilio's old job removed |
| B5 | addressed | shared wrapper rules (5 group keys); timer passes `--sheet-id`; no legacy caller on macOS |
| B6, B16, B21 | addressed | worker down, refused, or 409 `run_active`: exit 75, day open, timer retries after back-off (end-to-end tests) |
| B7 | addressed | timer keeps no day state; relaunch reads the runner's record (test) |
| B8 | addressed | stop/timeout SIGTERM; no start after quit |
| B9 | addressed | a sent later-day record keeps today done; only days older than 14 are pruned |
| B10 | addressed | `intentFromProfile` (contract, schema, example fixture) |
| B11 | disproved | remaining claim is the documented scoring contract: `docs/SCORING-CONTRACT.md:77` ("hybrid_ok: onsite uses the conservative location check"), enforced by `tests/leads-core.test.mjs:155`. Emilio's profile is remote_only. Label wording "Remote or hybrid" vs that contract is a product follow-up |
| B12, B13 | addressed | role delimiters; server path rule |
| B14, B18 | addressed | heartbeat with sheet id and 3-minute freshness; worker test covers live, stale, other sheet, off, github |
| B17 | addressed | `resolveConfigPath` mirrors the worker |
| B19 | addressed | `pending` + live owner is `busy` (exit 75, retry), never "sent"; a dead owner's claim is taken over |
| B20 | addressed | a failed claim write removes the partial file (test) |
| ship-later | addressed | `examples/discovery-webhook-request.v1-scheduled-profile.json`, checked by `scripts/test-contract.mjs` |

### v2 ledger

Round 1 on bc7b3576: BLOCK, 8 blocking. Repairs in the next commit, each with
a test.

| Id | Claim | Repair | Status |
|---|---|---|---|
| v2-B1 | Timer dispatches through a worker the app only attached to (other config, other sheet) | Timer runs only while the supervisor's own worker is `running` | open (repaired r1) |
| v2-B2 | A kept launchd job from an older checkout still dispatches | App retires `com.jobbored.refresh` on every start (moved to `~/.jobbored/launchagents-disabled`); timer does not start if it cannot | open (repaired r1) |
| v2-B3 | Retired darwin breadcrumb / blank-sheet heartbeat report "Installed"; CLI status ignores the timer | darwin breadcrumbs ignored; heartbeat must name the sheet; `schedule:status` on macOS reads the heartbeat | open (repaired r1) |
| v2-B4 | Concurrent stale-claim takeover lets two runners send; exit hook can delete a successor's claim | Read-decide-write under an exclusive `<day>.lock` (stale after 30 s); `markSent`/`release` check ownership | open (repaired r1) |
| v2-B5 | A pre-acceptance refusal (e.g. 409 missing Sheets credential) spends the day | Any non-2xx releases the day; timer retries in 1 h (10 min when the worker was down or busy) | open (repaired r1) |
| v2-B6 | Turning GitHub off turns the desktop schedule off | schedule-save ignores a disable for a different mode than the enabled one | open (repaired r1) |
| v2-B7 | Company-only run drops the profile block and its explicit Any | Runner keeps a profile-marked blank block; parser defers to the company preflight (contract updated) | open (repaired r1) |
| v2-B8 | Mac walkthrough and card still point at the retired installer | Card hides the command and copy button on macOS; SETTINGS-SCHEDULE.md macOS note | open (repaired r1) |

Round 2 on 1fd1dabc: BLOCK, 10. Fixed: v2-B2, v2-B5, v2-B7. Open and repaired
again (r2), with new ids:

| Id | Claim | Repair (r2) |
|---|---|---|
| v2-B1 | Supervisor replacement window reads `running` with no pid | Timer requires `running` and a live pid |
| v2-B3 | CLI counted a blank-sheet beat; desktop beat returned the retired plist as artifact; beat written while the worker was unavailable | CLI requires a sheet; artifact is the desktop timer when it serves the sheet; heartbeat only while the app's own worker is serving |
| v2-B4 | Stale-lock removal race let two owners in | Lock removed: each attempt is a new `<day>.<generation>.claim` created exclusively, so one takeover wins; files only touched by their creator |
| v2-B6 | Overlapping local-on / GitHub-off saves | Guard re-runs inside the serialized config write (`mutate`) |
| v2-B8 | Checkbox/uninstall copy and sleep wording | Neutral checkbox text; uninstall button hidden on macOS; walkthrough says macOS catches up |
| v2-B9 | Grouped config with two enabled local sheets ran the old one | Enabling local on a sheet turns it off on the others (`exclusiveLocalSchedule`) |
| v2-B10 | Sync worker 500 after the run started released the day | Only 4xx releases; 5xx keeps the day spent |
| v2-B11 | A run spawned before midnight claimed tomorrow | Timer passes `--day`; runner claims that day |
| v2-B12 | Upgrade day: old launchd run plus desktop run | Retiring the old job records today as sent (`recordSentDay`) |
| v2-B13 | Snapshot / mergedUserProfile refilled marked empties | With `intentFromProfile`, only top-level and `searchPlan.query` count (contract updated) |
| B14/B18 | Badge could stay "Not installed yet" after enabling | Card re-checks up to 3 times, 70 s apart, while enabled-local and not installed |

## Progress log

- 2026-12-10: plan written; Stage 1 code for 1a, 1b, 1c landed on
  `fix/discovery-streamline` (f8b54bba). Sol round 1: BLOCK, 14 findings,
  all repaired with tests (0788661b). Sol round 2: BLOCK, 6 carried + 4 new
  open, all repaired with tests; round 3 (final) pending.
- 2026-12-10: Sol round 3 on 707274d0: BLOCK, 11 blocking + 1 ship-later.
  Fixed: B1-B3, B6, B8, B10, B12, B13, B15-B17. Open: B4, B5, B7, B9
  (reopened), B11, B14, B18, and new B19 (in-flight claim reads as sent),
  B20 (failed claim write keeps the day), B21 (a manual run in progress
  drops the scheduled run), B22 (a kept launchd job ignores the dashboard's
  off switch). Ship-later: add an `examples/` fixture for
  `intentFromProfile`. Most open ids come from the old launchd scheduler
  coexisting with the new timer. Round cap reached: decision card to
  Emilio (hold, cut, or defer). Review text: /tmp/discovery-stage1-r3-review.md.

## Later ideas (out of scope for this plan)

- None yet.
