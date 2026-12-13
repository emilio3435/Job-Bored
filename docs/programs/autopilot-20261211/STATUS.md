# Autopilot program: status after wave 9 and the merge of main (2026-12-12)

Written by the program host. The wave files hold the history; this file is the current state.

## Branches

Four stacked trains; each contains the one below it. Nothing is on main.

| Train | Branch | What it holds |
|---|---|---|
| 1 | `feat/autopilot-w4-release-check` | The release check (RC-1 to RC-9), its canary, the release workflow guards |
| 2 | `feat/autopilot-w3-mac-app` | The Mac app: own servers, window and Dock, Google sign-in, setup copy, "close the other copy" |
| 3 | `feat/autopilot-w2-morning-page` | One morning page, three tabs, operation ids on every card action |
| 4 | `feat/autopilot-w1-approvals-inbox` | Approvals inbox, verified saves, nightly prepare run and search caller, account-owned stored records |

Evidence branch, never merged: `feat/autopilot-nightly-proof` (train 4 + the discovery session's worker at `571e324d`).

## Proof on the top of the stack

- `npm test`: 9,500+ tests, 1 known red (`tests/integration/materials-edit-api.test.mjs`, also red on main) and one expected-fail marker.
- Lint, typecheck, contract tests: green. Desktop tests: green.
- `npm run release-check`: RC-1 to RC-8 pass. Packaged app (`release-check:packaged`): RC-1 to RC-9 pass, hidden window.
- Canary: every planted break is caught (four in source mode, one packaged).

## Review state (Sol, two rounds allowed per scope)

| Scope | Round 1 | Round 2 | Since |
|---|---|---|---|
| Train 1 (release check) | BLOCK, 6 | BLOCK, 1 (W4-B4) | Fixed in `22e07731` and the starting-page wait; not re-reviewed (cap reached) |
| Train 2 (Mac app) | BLOCK, 7 | **not run** (Codex hardware-key wall, twice) | All 7 fixed and independently verified in wave 5 |
| Train 3 (morning page) | BLOCK, 6 | BLOCK, 3 | All 3 fixed in wave 6; adversary tried 18 attacks, broke none; cap reached |
| Train 4 (inbox) | BLOCK, 10 | BLOCK, 7 | Fixed across waves 6 to 8 with adversary passes; B6/B7 proven on the evidence branch; cap reached |

Owner decisions owed: a third Sol round on trains 1, 3 and 4 limited to the ids fixed after round 2 (host recommends yes); the hardware
key for train 2's round 2.

## Open items

1. **Nightly search depends on the discovery session's worker branch** (`feat/nightly-search-worker`, `571e324d`) reaching main. Until
   then the timer logs that this build's search helper cannot run a nightly search and still runs the prepare step.
2. **Worker launch proof:** the worker cannot yet answer the launch challenge on `/health`, so a worker left over from an earlier launch
   is treated as not this app's for the nightly path (asked of the discovery session).
3. **Unconfirmed-account window:** after a quiet token refresh, single-key records (the incident list, the recents list, a day's skips)
   written during the window replace the stored copy; if Google's confirmation fails the window can last about 55 minutes. Queued moves
   are not affected. Fix needs a per-record merge.
4. **Two live tabs of one account** can post the same queued move twice (same action id; the helper applies the same stage change).
5. **Signing in as another account over a live session without signing out** joins the Sheet read already in flight. No owner-reachable
   path found (the gate shows no Sign in while a token is live).
6. **Storage that predates this program** and is not separated by Google account (from `tests/autopilot-w1-storage-audit.test.mjs`):

| Key | Holds | Recommendation |
|---|---|---|
| `jobbored.favorites.pending` | favourites not yet in the Sheet (a queued write) | owner-tag; today it survives sign-out |
| `jb_oneflow_draft_resumeText` | résumé text typed during onboarding | owner-tag or clear once saved |
| `jb_enrichment_v1`, `jb_ats_scorecard_v1` | posting summaries, ATS scorecards (caches) | drop at sign-out and owner-tag |
| `jb_viewedKeys`, `command_center_hunts_cache_v1`, `command_center_discovery_run_state` | viewed cards, saved hunts, last run progress | drop at sign-out |
| IndexedDB `command-center-user-content` | résumés, writing samples, generated drafts | decide whether it is per Google account |
| IndexedDB `jobbored-leads` | leads found for the owner | owner-tag or drop at sign-out |
| `jb-brief-seen` | hashed row identities | owner-tag when the recap baseline can wait for the account |

7. **Not yet done by hand:** the virtual-Mac checklist in `docs/DESKTOP-RELEASE.md` (windowed launch, Dock, real sign-in, setup copy,
   the stop dialog, a timer run, update from 0.1.x).
8. **Owner-only steps:** the Google "Desktop app" sign-in client id; the `desktop-release` GitHub environment restricted to `main` with
   the signing secrets moved into it.

## Integration with the repaint session's STEP branch (`feat/step-integration`)

Draft PR #188 is open from the top of this stack into main. The repaint session's STEP branch is opening its own draft against main.
Files both changed: `flowing-writes.js`, `pipeline-transition-adapter.js`, `sheets-writeback.js`, `index.html`. Whoever lands second
merges main and wires the other in. This program's side when STEP is on main:

- At every stage-move emit, spread `window.JobBoredHistory.moveFields({ sheetId, roleKey, fromStage, toStage, undoOf })` into the
  event detail, inside its own try/catch so a failure never suppresses the event; always dispatch the original detail.
- `roleKey` is `sheetsWrite.historyKeyOf(row)`, not `jobKeyOf`. STEP listens to `jb:write:succeeded` only.
- When a write promotes a role to a new identity (`manual:` id), emit the post-write identity and the pinned Sheet.
- This program's operation id and STEP's move id are independent and ride in the same detail.
- `index.html`: keep both sets of script tags (`jb-history.js` before `jb-momentum.js`; `owner-records.js` before `stage-registry.js`).

### Agreed with the repaint session (PR #189, head `388d321c`, trial merge 2026-12-12)

Six conflict hunks in four files, all keep-both; `index.html` and `pipeline.js` merge cleanly. Whoever merges main second applies them:

1. `flowing-writes.js`, moveStage fallback success emit: keep this program's live-row re-read and `tagged(withMoveHistory(...))`
   wrapper, and spread STEP's `moveContract(...)` fields into the same detail.
2. `pipeline-transition-adapter.js`, `settleSuccess`: keep STEP's `promotedPin` and `contractFields` lines, and dispatch
   `withOpId(Object.assign({...}, contract), payload)`.
3. `sheets-writeback.js`, export object: export `jobKeyOf` and `historyKeyOf`; keep `getWorkflowSheetId: workflowSheetId` (the
   signed-out gate) and `endWorkflowSession`.
4. `package.json`: union of the two `typecheck:repo` file lists; keep the four release-check scripts.

Undo: `undoOf` carries the `moveId` of the move being undone, read from that move's `jb:write:succeeded` detail (`detail.moveId`).
When the original move had no `moveId`, leave `undoOf` out.

## After wave 9 (2026-12-12): CI fixes, main merged, worker on main

Draft PR #188 head: `feat/autopilot-w1-approvals-inbox` @ `6d80cfb7`. It contains main through `b62a6a49` (the repaint's STEP, PR #189, and
the nightly search worker, PR #191). Trains 1 to 3 were last extended at wave 9 (main `0d44a6e1`) and do not carry the later merges of main;
the pull request is the top branch only.

### What wave 9 changed (orders in WAVE9.md)

- **Hosted PDF check:** `POST /health/probe` on the hosted server (token gate, any `Origin` refused, rate limited, one shared
  single-flight gate in `server/probe-gate.mjs`); health GETs still launch nothing. The CI Docker smoke uses it.
- **Fact check reads its own PDFs:** `server/workflow-office-pdf.mjs` replaces Poppler (`pdftotext`, `pdfinfo`), which a fresh Mac and the
  CI runners do not have, so every document there "needed you". It refuses any file it cannot fully read. About 550 lines, no new
  dependency. **Not reviewed by Sol.**
- **Dossier:** Escape on the Download menu no longer closes the dossier (a real bug since the morning-page train).
- **Today journey tests:** three tests predated the inbox (a slipped follow-up now shows once, under "Ready for your approval"); updated.
- **Nightly caller:** the timer hands over `uncertainRows`; the app checks an attached worker's launch proof under the worker's own label
  (contract r5, r5.1). The r6 fields (sign-in code, unconfirmed-save marker) are being built on `feat/autopilot-w1-worker-r6`.
- **STEP wired in:** the four agreed resolutions, plus `moveFields` at every stage-move emit (adapter success and undo, the Status-only
  fallback, the Passed cell write). One change to the agreed text: `withMoveHistory` leaves a detail that already has a `moveId` alone, so
  one move is recorded once.

### Proof on `6d80cfb7`

- `npm test`: 9,682 tests, 0 failing (one expected-fail marker). Desktop 313/313. Lint, typecheck, contracts green.
- The worker contract test runs its strict path against the real worker now on main, and passes.
- On `9226a7c2` (before the merge of the worker, which touched only the worker folder and two docs): e2e-smoke 33, e2e-journey 155,
  e2e-visual 146 (two Leads pixel baselines at 375 fail on this Mac only); release check RC-1 to RC-8, packaged RC-1 to RC-9, canaries.

### Open after wave 9

- Sol has not seen: the PDF reader, the hosted probe route, the worker launch proof and `uncertainRows` handling, the STEP wiring. All
  four review scopes are at their two-round cap or blocked (hardware key); a further round is the owner's decision.
- A Passed written through the Status cell (workflow off) emits `kind: "passed"`, which STEP's history ignores. Raised with the repaint session.
- `jb-history:<sheetId>` (STEP) is kept at sign-out and carried to the desktop app: a hash of the role key, stage keys, times; no role
  text. Listed in the storage audit; carry versus skip is the owner's call.
- The hosted Docker images have no Poppler; before wave 9 the hosted fact check could not read PDFs at all (inferred, not exercised).
- Desktop app 0.1.4 (repaint only, from main `0e52c9a7`) was built as a draft release at the owner's request; it does not use the new release check.

## State on 2026-12-12, evening (after wave 9 C5 and C6)

- Draft PR #188 head `69b389d5`: all 21 CI jobs pass; mergeable, clean, 0 behind main (`90bc9911`).
- Since the last section: the PDF browser wall proven per launch on every platform (C5); a page that is leaving sends nothing further,
  through one helper `page-leaving.js` at twelve sites (C5, C6); the account tag around a silent refresh and a reload (C6); the save module
  tolerates a draw before the app is wired (C6). Details and evidence: WAVE9.md, sections C5 and C6.
- Not reviewed by Sol: everything since Sol round 1 on this train (the PDF reader, `POST /health/probe`, the worker launch proof and timer,
  the STEP wiring, the PDF browser wall, `page-leaving.js` and its sites, the owner-records changes).
- Waiting on the owner: Codex hardware-key sign-in for Sol; yes or no on a further Sol round; the Google "Desktop app" client ID; the
  `desktop-release` environment; the four questions at the end of WAVE9.md C6; the go-ahead to merge and release 0.2.0.
- Not done: the hands-on pass on a virtual Mac (docs/DESKTOP-RELEASE.md).
- Open, known: two tabs on one account can lose a move queued in an unconfirmed window (ATK7); trains 1 to 3 do not carry the latest main.

