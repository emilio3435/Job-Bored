# Wave 3 result and Wave 4 orders

Written by the program host after wave 3. **This file wins over WAVE3.md, WAVE2.md, PLAN.md and the specs where they disagree.**
Owner decisions D-1 to D-5 are confirmed: see `DECISIONS.md`. Nightly search contract: `NIGHTLY-SEARCH-CONTRACT.md`.

## 1. Wave 3 result

All four lanes passed their checks and are in the trains (pushed; no pull requests; nothing on main).

| Train (branch) | Head | Added in wave 3 |
|---|---|---|
| `feat/autopilot-w4-release-check` | `ae0c0461` | main (`db7038e4`), Sol's six blocking fixes W4-B1 to W4-B6 |
| `feat/autopilot-w3-mac-app` | `174ca2bd` | W3-S3 Google sign-in in the app (system browser + loopback redirect; two token stores), W3-S4 setup copy from the browser, `stopForeign` |
| `feat/autopilot-w2-morning-page` | `bd3c334b` | W2-S5 approval cards, W2-S6 page states / narrow / a11y / journey spec; sync bar moved; "Your goals this week" |
| `feat/autopilot-w1-approvals-inbox` | `476a1f1b` | W1-INT inbox registered in the page, Sol F2 (Done / Mark answered by job ref, one combined save), W1-S5 nightly timer |

Proof on the top of the stack (integrator, this Mac): `npm test` 9265 tests, 9257 pass, 1 fail (known red); lint, typecheck,
contracts green; desktop 205/205; `release-check` RC-1 to RC-7 pass in source mode and on the packaged app; canary catches all 3 breaks.
The packaged app's morning page shows "Ready for your approval" with real cards, "Prepare now" and the overnight switch.

Sol review of train 1 (round 1): BLOCK, 6 blocking, all fixed in `ba98e690`, `fe441efc`, `ca587ae8`; 6 ship-later open (W4-S1 to W4-S6).
Owner step created by W4-B1: a protected GitHub environment `desktop-release` (main only) holding the signing secrets (`docs/DESKTOP-RELEASE.md`).

## 2. Decision constants flip this wave

| Constant | File | New value | Also |
|---|---|---|---|
| `APPROVE_RECORDS_PERMISSIONS` | `inbox-data.js` | `true` | Remove the constant and the "Review"-only path once tests cover the confirmed behaviour; a form with open questions still opens Application prep. |
| `SIGN_IN_STORE` | W3's store module | `"keychain"` | Memory stays as the fallback when the keychain refuses; the owner is told which one is in use. |
| `OFFER_STOP_OTHER_COPY` | `desktop/conflict-flow.mjs` | `true` | Dialog: "Another JobBored is open. Close it and use this one?" |

## 3. Wave 4 lanes

| Lane | Branch | Starts from | Work |
|---|---|---|---|
| W4-L | `feat/autopilot-w4-ship-later` | train 1 | Sol's ship-later findings W4-S1 to W4-S6 on the release check and the desktop workflow. |
| W3-F | `feat/autopilot-w3-flips-token` | train 2 | Flip D-4 and D-5. Pass `JOBBORED_AUTOPILOT_TOKEN` to the worker child too. Export one main-process function that returns a fresh Google access token from the sign-in store (for the nightly search), never logged. |
| W4-9 | `feat/autopilot-w4-s5-window-pass` | train 2 | **W4-S5 / RC-9**: in packaged hold mode the journey runs inside the app's own (hidden) window through `JOBBORED_SMOKE_CDP_PORT`; origin is the check dashboard; `info.capabilities.googleSignIn === true`; smoke sign-in gets the page past the gate. |
| W2-X | `feat/autopilot-w2-wave4-fixes` | train 3 | `morning.js` `inboxMatches` reads `root.sheetsWrite` (wrong: it is `root.JobBoredApp.sheetsWrite`); an application card must offer its verbs (not only Open); the follow-up headline is drawn twice (headline and summary); night-theme and narrow captures reviewed. |
| W1-N | `feat/autopilot-w1-s6-nightly-search` | train 4 | Flip D-1. **W1-S6**: the timer runs the nightly search first on Monday to Friday mornings (contract file), with a Google access token minted by an injected `mintGoogleAccessToken`, then the prepare run either way. The overnight switch's copy says what it now does. |
| W4-8 | `feat/autopilot-w4-s6b-inbox-pass` | train 4 | **W4-S6b / RC-8**: in the check stack a pasted sample posting goes through the REAL research and drafting, produces documents, and shows as a card in "Ready for your approval"; Edit opens the tabbed dossier. |

Integration order: train 1 += origin/main, += W4-L. Train 2 = merge train 1, += W3-F, += W4-9. Train 3 = merge train 2, += W2-X.
Train 4 = merge train 3, += W1-N, += W4-8; then wire `mintGoogleAccessToken` from W3-F's function into the timer in `desktop/main.mjs`.
Then: floor, release check (RC-1 to RC-9), canary, packaged check; Sol round 2 on train 1 and round 1 on trains 2, 3 and 4.

## 4. After wave 4 (host)

Virtual-Mac checklist on an unsigned build (leased VM); owner steps (Google client, `desktop-release` environment, first sign-in);
four stacked pull requests; the 0.2.0 dispatch; the owner reviews the screenshots and publishes.
