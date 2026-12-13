# Wave 4 result and Wave 5 orders (the review fix round)

Written by the program host after wave 4. **This file wins over the earlier wave files, PLAN.md and the specs where they disagree.**

## 1. Wave 4 result

All six lanes passed their checks and are in the trains (pushed; no pull requests; nothing on main).

| Train (branch) | Head |
|---|---|
| `feat/autopilot-w4-release-check` | `22e07731` |
| `feat/autopilot-w3-mac-app` | `21067e06` |
| `feat/autopilot-w2-morning-page` | `3518f285` |
| `feat/autopilot-w1-approvals-inbox` | `2b8d6da7` |

Proof on the top of the stack (integrator, this Mac): `npm test` 9311 tests, 9302 pass, 1 fail (known red); lint, typecheck, contracts
green; desktop 247/247. `release-check` passes RC-1 to RC-8 in source mode and **RC-1 to RC-9 on the real packaged app** (the journey
runs inside the app's own hidden window; a pasted sample posting goes through the real research and drafting and shows as an inbox card;
PDFs from the installed Google Chrome). Canary: all 4 breaks caught, plus the packaged window break.

The owner's decisions are switched on: one-tap Approve (D-1), keychain sign-in store with a memory fallback (D-4), the "Close the other
copy" dialog (D-5), the weekday nightly search caller (D-2).

## 2. Sol reviews: see `SOL-ROUND1.md`

- Train 1, round 2: one blocker left (W4-B4), fixed afterwards in `22e07731`. Two-round cap reached; reported to the owner with evidence.
- Train 2 (W3): BLOCK, 7 blocking, 5 ship-later.
- Train 3 (W2): BLOCK, 6 blocking, 3 ship-later.
- Train 4 (W1): BLOCK, 10 blocking, 2 ship-later.

## 3. Wave 5 lanes: fix every blocking finding, with a test that reproduces it

| Lane | Branch | Starts from | Work |
|---|---|---|---|
| F3 | `feat/autopilot-w3-sol-fixes` | train 2 | `autopilot-w3-train-B1` to `B7`, then `S1` to `S5` where cheap. Plus the leftover from train 1's review: in packaged hold mode with `JOBBORED_SMOKE_CDP_PORT` set, the window stays on the starting page until the driver has installed its fence and navigates it (no unfenced first load). |
| F2 | `feat/autopilot-w2-sol-fixes` | train 3 | `autopilot-w2-train-B1` to `B6`, then `S1` to `S3` where cheap. |
| F1 | `feat/autopilot-w1-sol-fixes` | train 4 | `autopilot-w1-train-B1` to `B10`, then `S1`, `S2` where cheap. Notes on B6 and B7 below. |

Rules for every fix: first write a test that fails for the reason the reviewer gave (use the reviewer's reproduction where one is
described), then fix, then show the test passing. If a finding is wrong, prove it with evidence instead of changing code. A fix that
needs another workstream's file is an allowed guest edit in this wave when the finding names that file; say so in the result.

### W1-B6 (the worker has no `POST /runs` at this head)

The worker side lives on the discovery session's branch `feat/nightly-search-worker` (`f21140c4`), not on main. Do not merge that branch.
Fix on this train: the timer treats `404` and `405` from `POST /runs` as "this build's search helper cannot run a nightly search yet",
says so in the run log in plain words, and goes on to the prepare run. Add a contract test that loads the worker's real router when the
nightly route exists and asserts the request the timer sends is accepted; when the route does not exist at this head the test asserts the
honest fallback instead. The pull request for this train names the worker branch as a dependency for the nightly search.

### W1-B7 (the same night's prepare run does not see the roles the search just added)

The API only knows the rows the page last sent (`PUT /api/workflow/autopilot/candidates`), and nobody refreshes them overnight.
Fix: the nightly sequence hands the new rows to the API itself.
- `NIGHTLY-SEARCH-CONTRACT.md` gains (r4): a finished run's `GET /runs/:id` includes `writtenRows`, at most 200 rows, each
  `{ title, company, link, location, source, salary, fitScore, status, dateFound, summary }` exactly as written to the Sheet
  (the discovery session builds this; until its branch provides it the field is absent).
- The API gains `POST /api/workflow/autopilot/candidates/append` `{ sheetId, rows[] }`: no Origin, timer token required, at most 200
  rows, merged into the stored candidates by the same identity the plan already uses (link, else company + title); a row already
  present is not duplicated and its stored fields are not overwritten.
- The timer, after a `done` search with `writtenRows`, posts them to that route, then starts the prepare run. With no `writtenRows`
  (older worker, failed search) it starts the prepare run as today and the run log says the new roles will be prepared the next night
  or after the owner opens JobBored.
- Tests: the appended rows are chosen by the same night's prepare plan; a page origin and a missing token are refused; duplicates are not created.
