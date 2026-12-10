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

- [ ] 2a. Search by title first. Make SerpApi Google Jobs and the Gemini web
      search the default lanes for the daily run; stop the `browser_plus_ats`
      preset from silently excluding the web search.
- [ ] 2b. Company job boards only for companies you name (or that earlier runs
      proved good). Stop guessing companies from old run memory.
- [ ] 2c. "Remote not stated" becomes keep-and-flag instead of drop.
- [ ] 2d. Loosen the title matcher: adjacent titles from the profile count
      (e.g. Head of Growth, Director of Acquisition).
- [ ] 2e. Each lead's Notes says in one line why it was picked.
- [ ] 2f. Honest run labels: a run that saved leads is not reported as a seed
      quality failure.
- [ ] 2g. Measure: compare kept-lead count and on-target share against the
      Oct 3 baseline (15 kept of 890).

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

Round 1 reviewed f8b54bba: BLOCK, 14 blocking. Repairs are in the next
commit; each id has a test in `tests/discovery-streamline-stage1.test.mjs`
(B14 also in the worker's schedule-status tests). Status stays `open` until a
later Sol round confirms `fixed`.

| Id | Claim | Repair | Status |
|---|---|---|---|
| B1 | Packaged app does not ship the runner | Staging closure seeds `desktop/*.mjs` | open (repaired) |
| B2 | Config sheet overrides GitHub/Apps Script `--sheet-id` | Config wins only for `scheduled-local` | open (repaired) |
| B3 | Hosted run status token logged raw | `redactRunTokens` on all printed worker text | open (repaired) |
| B4 | Kept launchd refresh + desktop timer = two runs a day | Timer stands by while `com.jobbored.refresh` is installed and enabled | open (repaired) |
| B5 | Wrapped configs ignored | `scripts/lib/worker-config-shape.mjs` mirrors the worker's read rule | open (repaired) |
| B6 | Failed spawn or down worker spends the day | `--no-start-worker` exit 75 and spawn errors give the day back; 10 min retry | open (repaired) |
| B7 | State-write failure wedges timer or throws | Atomic writes, in-memory state, guarded `finish` | open (repaired) |
| B8 | Quit/update/timeout leave the child running | `stop()` and the timeout send SIGTERM; no start after quit begins | open (repaired) |
| B9 | Clock moved back repeats a day | Due only when today is later than the last run day | open (repaired) |
| B10 | Explicit "Any" falls back to stale config | Silent = null (fall back), explicit = "" (no fall back) | open (repaired) |
| B11 | hybrid_ok/onsite_ok penalize remote jobs | Both map to no restriction | open (repaired) |
| B12 | Commas split one role into several | `protectRoleDelimiters` keeps one role | open (repaired) |
| B13 | Relative profile path silently ignored | Same error as the server; run stops | open (repaired) |
| B14 | Card shows "Not installed yet" while timer is active | Worker counts the desktop timer as installed; breadcrumb restored each tick | open (repaired) |

## Progress log

- 2026-12-10: plan written; Stage 1 code for 1a, 1b, 1c landed on
  `fix/discovery-streamline` (f8b54bba). Sol round 1: BLOCK, 14 findings,
  all repaired with tests; round 2 pending.

## Later ideas (out of scope for this plan)

- None yet.
