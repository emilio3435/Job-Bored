# Wave 6 result and Wave 7 orders (the sign-out leftovers)

Written by the program host after wave 6. **This file wins over the earlier wave files where they disagree.**

## 1. Wave 6 result

| Train (branch) | Head |
|---|---|
| `feat/autopilot-w4-release-check` | `cd3cb734` |
| `feat/autopilot-w3-mac-app` | `4d57187e` |
| `feat/autopilot-w2-morning-page` | `c3e16831` |
| `feat/autopilot-w1-approvals-inbox` | `c7bb62c4` |

Top of the stack: `npm test` 9427 tests, 9419 pass, 1 fail (known red); lint, typecheck green; release check RC-1 to RC-8 (source) and
RC-1 to RC-9 (packaged) pass; canary catches every break.

- Morning page (W2-B1, B3, B4): fixed; an adversary tried 18 attacks with the real modules and broke none.
- Inbox (W1-B1, B3, B4, B6, B7, B8): fixed and held. **W1-B5 is partly fixed**: two sign-out gaps remain (section 2).
- Nightly search proof (`feat/autopilot-nightly-proof` @ `51fabad2`, evidence only): the real timer against the real worker router at
  `571e324d` passes the strict contract test, search-to-prepare and the r4.1 failed-run case; no token in any log or record.
- Sol round 2 on the Mac app train did not run again: Codex needs the owner's hardware key.

## 2. Wave 7 lane H1 (`feat/autopilot-w1-sol-fixes-3`, from train 4)

1. **W1-B5 residual A:** after sign-out, `role-workflow.js`'s poll (started in `app.js`, every 4 seconds) still requests
   `GET /api/workflow/roles?sheetId=...` and fires `jb:workflow:changed`. While signed out no browser-facing workflow read is made and
   no workflow event is fired; the poll resumes at the next sign-in. `sheetsWrite.getWorkflowSheetId()` answers nothing while signed out.
2. **W1-B5 residual B:** sign-out drops only the `inbox-approve-*` outbox entries. A queued stage move (with the role's title in its
   snapshot) stays in `localStorage` (`jobBored:workflowAction:v1:*`) and is posted in the next session. Sign-out removes every queued
   workflow action and every other key this program or the workflow dossier writes that holds role text; nothing queued in an ended
   session is ever posted in a later one. The owner sees, at sign-out time when something was queued, one plain line saying the unsaved
   action was dropped.
3. The WAVE6 test: sign out on train 4 with everything loaded, fire every refresh path (`jb:inbox:changed`, `jb:workflow:changed`, the
   poll tick, a late fetch answer, a sign-in as another account), and find no role text in the document, in `localStorage`, or in
   `sessionStorage`. List in the result every storage key that still holds role text by design, with the reason.
4. **W1-B4 nit:** the server refuses an approval whose posted Title and Company are blank, or that carries no identity, when the stored
   role has one.
5. **Run log wording:** the worker's `found` counts roles it looked at, including ones already in the Sheet. The timer says
   "looked at N roles and added M new ones to your Sheet", never "found N new roles".
6. **Flake:** `tests/autopilot-append.test.mjs` and `tests/autopilot-sheet-scope.test.mjs` sometimes die at exit under full load with
   Node's native `Assertion failed: (env_->execution_async_id()) == (0)`. Find the cause (most likely a database or server still open
   when the process exits) and close it; show 20 clean runs of each under load.
7. **Worker `own`:** a desktop test that a worker child this app spawned is reported `own: true` in `supervisor.snapshot()`, so the
   nightly search runs, and that an attached leftover from an earlier launch is not.
8. `tests/nightly-search-worker-contract.test.mjs` takes its ports from the environment with a free-port fallback, not a fixed band.
