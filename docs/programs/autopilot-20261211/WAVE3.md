# Wave 2 result and Wave 3 orders

Written by the program host after wave 2 and its closeout. **This file wins over WAVE2.md, PLAN.md and the specs where they disagree.**
Labels: **confirmed** = run by the host or an independent verifier; **reported** = a lane's claim with evidence in its report.

## 1. Wave 2 result

All six lanes are in the four stacked trains (pushed; no pull requests yet; nothing on main).

| Train (branch) | Head | Added in wave 2 |
|---|---|---|
| `feat/autopilot-w4-release-check` | `02f1c0da` | main (with the repaint), W4-S3 packaged mode + release gate, W4-S4 source check on every PR |
| `feat/autopilot-w3-mac-app` | `3082248c` | W3-S2 window, Dock, lifecycle; W4-S2b canary and fingerprint; `pipeline.js` waits for the config; `smokeHoldChildEnv` removed |
| `feat/autopilot-w2-morning-page` | `e13d2bec` | W2-S2 renderers read ownership, W2-S4 morning region, riders R-1 and R-2, release check updated for the morning page |
| `feat/autopilot-w1-approvals-inbox` | `f16e176e` | W1-SRV-B drafting and checks, W1-PROV provider and run controls, PDF-probe security fix |

Proof on the top of the stack (confirmed by an independent verifier, this Mac):
- `npm test`: 9125 tests, 9117 pass, 1 fail (the known `materials-edit-api` red). Lint, typecheck, contracts green. Desktop 131/131.
- `npm run release-check`: RC-1 to RC-7 pass, 0 live-port hits. Removing the line that turns the dossier on makes it fail.
- `npm run release-check:canary`: all 3 breaks caught.
- `npm run dist:unsigned --prefix desktop` then `npm run release-check:packaged`: pass on the real packaged app, ports free afterwards.
- None of the five repaint-owned CSS files differs from main.

Not proven: any GitHub workflow run; the windowed app on a virtual Mac (W3-S2 manual checklist); a real installed Chrome printing a PDF; the Sol review of the W4 train (its first attempt produced no review; it is re-run in wave 3).

Environment note: Playwright 1.63 wants Chromium build 1243 and its download times out on this Mac. Every browser run used the cached build 1255 symlinked under the 1243 names (`PLAYWRIGHT_BROWSERS_PATH`).

## 2. Contract changes since WAVE2.md (binding)

1. **PDF probe:** `POST /api/workflow/autopilot/health/probe` runs the check (loopback pages or no Origin only). A plain `GET .../health` never launches a browser and ignores `?probe=1` unless the request carries the timer token. One probe at a time; a result newer than 30 s is reused.
2. **Morning page DOM:** `[data-region="morning"]` (id `region-morning`) sits before Today; `VIEW_REGIONS.today` is `["morning", "today", "dawn"]`. Hooks are `data-morning-*` (section, card, role, owner, slot). The Ready section's cards are drawn by W2; W1 draws only into `<div data-morning-slot="inbox-controls">`.
3. **Release-check seams:** `tests/release-check/seams.mjs` has `layout: "morning"`; RC-3 requires each sample role to be drawn by exactly one `[data-morning-card]` in the section `getOwnership` names. A W2 change to those hooks must update `seams.mjs` in the same commit.
4. **Provider:** `inbox-data.js` registers `window.JobBoredInbox` (PLAN 4.1). It does NOT wrap handlers in `JBRoleWorkflow.withLock` (Sol F10). People-kind skips are stored under `jobBored:inbox:skip:v1:<sheetId>`.
5. **Timer token:** `desktop/main.mjs` holds `autopilotToken` (per launch, memory only) and passes it to the API child as `JOBBORED_AUTOPILOT_TOKEN`.
6. **STEP history contract** (`REPAINT-CONTRACT.md`): every stage-move `jb:write:succeeded` emit this program owns spreads `window.JobBoredHistory.moveFields({ sheetId, roleKey, fromStage, toStage, undoOf })` when that function exists.
7. **Discovery columns:** Pipeline column AD "Summary" may hold a short description on new rows (worker-written, not in the schema's header row). Treat it as optional text. Column G "Salary" is free text.

## 3. Owner decisions

The owner's answers were relayed by another session and are **not yet confirmed in this program's pane**, so the safe defaults still ship. Build the confirmed-answer path where it is cheap, behind ONE named constant per decision (core logic, not a UI flag), with tests for both values, so the flip is a one-line change:

| Id | Relayed answer | Ships now (default) | Built behind a constant |
|---|---|---|---|
| D-1 | Yes: one-tap Approve also records the permissions the form needs | Button reads "Review" and opens Application prep | `APPROVE_RECORDS_PERMISSIONS = false` in `inbox-data.js`; when true: label "Approve", effect sentence "Approve lets a helper you start fill in this form with your profile, answers and files. It stops before Submit." |
| D-2 | Yes, weekdays: search overnight, results in the inbox by morning | No nightly search; the run prepares roles already in the Sheet | Not built this wave. The discovery session builds the worker side after confirmation (interface in section 5) |
| D-3 | Owner will create the Google "Desktop app" client | Sign-in code built and tested with fakes | n/a (owner task; steps in section 6) |
| D-4 | Keychain-encrypted on disk (recommended; not confirmed) | Memory only | The store interface has both; `SIGN_IN_STORE = "memory"` in the W3 store module |
| D-5 | Yes: the app may stop another copy on the owner's click, worded "Another JobBored is open. Close it and use this one?" | Dialog names the other copy; Try again and Quit only | `stopForeign` built and tested; `OFFER_STOP_OTHER_COPY = false` in `desktop/conflict-flow.mjs` |

## 4. Wave 3 lanes

Each lane starts from its train's head, works in its own worktree, pushes its own branch, opens no pull request.

| Lane | Branch | Starts from | Work |
|---|---|---|---|
| W2 | `feat/autopilot-w2-s5-s6-ready` | train 3 | **W2-S5** "Ready for your approval": cards drawn from `window.JobBoredInbox.getState()`, each showing W1's `approveEffect` and the fixed line "Nothing here is sent to an employer."; verbs approve / edit / skip / retry / restore through `act()`; skipped items as a closed "Skipped (n)" list with Restore; the `urgent` reply line drawn exactly once (Sol F16); when the provider holds follow-up or let-go items, the matching Today band / Brief section shows "N in Ready for your approval" or hides (conflict C-4); the fixture provider file with its registration rule; the inbox-card opener selector in `flowing-chrome.js`; one line of the role's discovery Summary on a card when present. Then **W2-S6**: page states (loading, failed, empty), narrow layout, accessibility pass, `tests/e2e-journey/morning-page.spec.mjs`. Also from the wave-2 screenshots: the "Synced / Blocked / Refresh" bar must not sit between Ready and Needs (move it to the head or the foot of the morning region); the Brief's goals card and the repaint's recap card are both titled "Your week": retitle the Brief's card "Your goals this week"; keep one solid primary button per group. |
| W1-I | `feat/autopilot-w1-int-inbox-on` | train 4 | **W1-INT**: register `inbox.css`, `inbox-data.js`, `inbox-controls.js` in `index.html` (guest edit: tags only; `inbox-data.js` after `role-workflow.js`); follow-ups and let-go flow through the provider; **Sol F2** (guest edit in `today.js` / `today-data.js`: Done and Mark answered capture `jobRef` when the card is drawn and send ONE combined `fields` intent; test a replacement row at the same index); contract change 6 (history fields on this program's stage-move emits); decision D-1 constant; `jobBored:inbox:skip:v1:*` and `jobBored:writeIncident:v1` listed for W3's key classification in the result. |
| W1-T | `feat/autopilot-w1-s5-timer` | train 4 | **W1-S5** nightly timer in the Mac app: `desktop/autopilot-timer.mjs` plus the wiring in `desktop/main.mjs` (guest edit); posts to `/api/workflow/autopilot/runs` only when `supervisor.snapshot().api.own === true`, with `X-JobBored-Autopilot-Token`; off until turned on; 02:00 local; catch-up after sleep (one run, never more than one per night); never wakes the Mac; the Dock badge and a notification from `onRunFinished` (main process). No nightly search (D-2). |
| W3 | `feat/autopilot-w3-s3-s4-signin` | train 2 | **W3-S3** Google sign-in inside the app (system-browser OAuth with a loopback redirect handled by the app; the store interface with both stores, default memory: D-4; smoke sign-in for the release check, unreachable when smoke mode is off: PLAN 4.4; defect W3-7: confirm Google's Desktop-client rules and the Testing-mode expiry against Google's page first and record what you found), then **W3-S4** setup copy from the browser (defect W3-3: nothing is sent until the owner clicks; **Sol F13**: the destination is bound to a pending handoff issued by the verified app through a channel independent of the link fragment; test an unbound receiver that knows the code and receives zero payload bytes) with `desktop-handoff-keys.js` classifying every `localStorage` key, including `jb-brief-seen`, `jb-brief-goals`, `jobBored:writeIncident:v1`, `jobBored:inbox:skip:v1:<sheetId>` and the repaint's keys found on main. Decision D-5 constant. Append the W3-S2 section to `docs/DESKTOP-RELEASE.md` (allowed guest edit). Move Electron's `userData` into the throwaway HOME in smoke mode (W4-A's note). |

Integration order: train 1 += origin/main (it moved one commit). Train 2 = merge train 1, += W3. Train 3 = merge train 2, += W2. Train 4 = merge train 3, += W1-I, += W1-T.
Then on the top: the floor, `release-check`, the canary, `dist:unsigned` and `release-check:packaged`.

Wave 4 (after this): W4-S5 (RC-9: the journey runs in the app window) and W4-S6b (RC-8: a real draft becomes an inbox card), the virtual-Mac checklist, Sol review per train, pull requests, the 0.2.0 dispatch.

## 5. Nightly search interface (for the discovery session, after D-2 is confirmed)

`POST /runs` on the worker with `{ trigger: "nightly", sheetId, maxLeads }` returns `{ runId }`; idempotent per calendar night.
`GET /runs/:id` returns `{ state: "queued" | "running" | "done" | "failed", found, written, startedAt, finishedAt, message }`.
The worker uses its own Google access; this program's unattended code never holds a Sheet write token. Weekdays are decided by this program's timer. `/health` reports whether the worker has Google access.

## 6. Owner task for D-3 (needed before the wave-3 sign-in check)

1. Open Google Cloud Console, the project that holds JobBored's current sign-in client.
2. APIs & Services, Credentials, Create credentials, OAuth client ID, application type **Desktop app**, name "JobBored for Mac". Copy the client ID (and secret, if shown).
3. APIs & Services, OAuth consent screen: set publishing status to **In production** (in Testing, sign-ins expire after 7 days).
4. Give the client ID to this program's session. It goes into the app's config, not into the repository's history as a secret (a Desktop client's ID is not confidential; a secret, if Google issues one, is treated as one anyway).
