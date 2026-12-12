# Sol reviews after wave 4

Round 1 on trains 2, 3 and 4 (each reviewed against the train below it), and round 2 on train 1.
Heads reviewed: train 1 `22e07731` (round 2 ran on `ae0c0461`), train 2 `21067e06`, train 3 `3518f285`, train 4 `2b8d6da7`.
Every blocking finding below is fixed in wave 5 with a test that reproduces it, or disproved with evidence. Round 2 then verifies each id.


## Train 2: the Mac app (W3): `autopilot-w3-train`

verdict: BLOCK blocking=7 ship-later=5 nit=0

| Id | Severity | Where | Defect | Fix asked |
|---|---|---|---|---|
| autopilot-w3-train-B1 | blocking | desktop/main.mjs:336,366; desktop/protocol.mjs:15; desktop/identity.mjs:66; desktop/window.mjs:67,80; desktop/ipc.mjs:38,132 | A foreign dashboard can inherit the Google and setup bridge. The IPv4 probe is followed by loading localhost, which can resolve to a separate IPv6 listener. The build ID is public and self-reported. Same-origin navigation bypasses openTarget, and IPC trusts window and origin only, so an admitted document can get a Sheets access token or take a pending setup payload. | Serve the privileged renderer from an app-owned origin or authenticated transport. Bind IPC to the authenticated document, revoke access on navigation, keep bearer tokens in main behind narrowly scoped operations. |
| autopilot-w3-train-B2 | blocking | desktop/supervisor.mjs:114,312,637-645; desktop/test/supervisor.test.mjs:529-540 | The stop dialog can authorize SIGTERM to an unrelated process: one IPv4 endpoint is probed, but all TCP listeners on the port are listed and every eligible PID is signalled. A test expects a signal for a responder with no build fingerprint. | Tie the verified listening socket to one process identity. Recheck address, PID and identity at the click. Withhold stop for legacy, ambiguous or unverified listeners. |
| autopilot-w3-train-B3 | blocking | desktop/google-auth.mjs:449-454,498-502,552-563; desktop/test/google-auth.test.mjs:191 | Cancel or sign-out settles the pending attempt while the token exchange continues; on success it caches the access token, saves the refresh token and focuses the window without checking the attempt is still current, so a durable sign-in can survive cancel, sign-out or replacement. | Invalidate and abort superseded OAuth operations, serialize session commit and clear, discard or revoke credentials from invalidated attempts, and test cancel, replacement and sign-out during exchange and refresh. |
| autopilot-w3-train-B4 | blocking | desktop-handoff.js:239-251,259-271,412-416; desktop/handoff.mjs:195-207 | A stale setup page binds its destination at load, drops the expiry, and reuses the destination on Send. The receiver closes at expiry and a replacement listener can answer a self-asserted /hello, receiving the full payload. Fetches permit redirects. | Revalidate the pending record at Send, authenticate the receiver independently of browser-sent data, reject redirects, or forward a same-origin submission over an app-owned channel. |
| autopilot-w3-train-B5 | blocking | desktop/main.mjs:70-84; desktop/electron-builder.yml:72; desktop/test/smoke-hold.test.mjs:204-227 | A real-data launch can retain Chromium remote debugging: only the appended switch is gated, inherited Chromium debugging switches stay, and tests do not cover command-line switches. A debugging endpoint controls the page and its bridge. | Strip Chromium remote-debugging port and pipe switches before ready, append only the validated smoke-hold setting, and verify in a packaged disposable-profile launch with a listener check in normal and smoke modes. |
| autopilot-w3-train-B6 | blocking | desktop-handoff.js:297-309,475-483 | A failed setup import overwrites existing data: settings are written before IndexedDB completes, stores use independent transactions. Reviewer reproduction in memory with a quota failure returned importReport.failed true while storage held the Imported value instead of Original. | Stage and validate before committing, use one IndexedDB transaction across stores, and give localStorage changes a recoverable commit or rollback. |
| autopilot-w3-train-B7 | blocking | desktop/main.mjs:111; desktop/supervisor.mjs:340-344,379-380,590-612; server/autopilot-api.mjs:72,154-157 | Crash recovery can attach a same-build orphan API as own, but it holds the earlier launch's token, so it returns 403 autopilot_nightly_refused for the replacement app's token. Both look healthy while nightly preparation stays broken. | Require proof of current-launch credentials before treating a service as usable for nightly work; re-key a verified service securely or replace it with a child of the current launch; verify crash, relaunch and a successful nightly claim. |
| autopilot-w3-train-S1 | ship-later | desktop/window.mjs:72-75 | Navigation checks cover main-frame events and redirects only; the specified will-frame-navigate guard is missing. Subframes remain subject to CSP and the IPC parent check. | Guard subframe navigations explicitly and cover them in Electron. |
| autopilot-w3-train-S2 | ship-later | desktop/window.mjs:153-155,177 | Arbitrary renderer warning text and raw external-open errors are written to the desktop log and could persist URL or credential material. | Use reason codes for external-open failures and allowlisted or redacted renderer diagnostics. |
| autopilot-w3-train-S3 | ship-later | desktop/handoff.mjs:152,167-168 | An interrupted setup upload leaves the receiver in receiving state, so retries answer 409 used until a new handoff starts. | Reset the in-progress state on aborted or incomplete requests. |
| autopilot-w3-train-S4 | ship-later | desktop/google-auth.mjs:474-477,528-550 | The system browser is told 'You're signed in' before code exchange and scope validation can fail. | Say JobBored received the response and will show the result. |
| autopilot-w3-train-S5 | ship-later | desktop/identity.mjs:56; scripts/lib/runtime-env.mjs:85,169-172 | Unpackaged launch fails from a checkout path containing non-ASCII characters because the raw path is embedded in the fingerprint and rejected by ASCII-only validation. | Derive the source fingerprint from an encoded or hashed canonical path. |

<details><summary>Review text, verbatim</summary>

````text
Wrapper exit code: 0 (rexrun reported exit 0; codex pid 96860 exited and /tmp/sol-w3-train-review.md is 9771 bytes). Stderr (/tmp/sol-w3-train.err) shows only MCP startup warnings (context7 auth required, cockpit pending), not a failure. Review file: /tmp/sol-w3-train-review.md. Prompt: /tmp/sol-w3-train-prompt.md. Rex session could not be created, so rexrun ran inline; log at /Users/emilionunezgarcia/.local/state/rexrun/logs/20261211-233445-96826-Sol-review-sol-w3-train.log.

--- review text verbatim ---

verdict: BLOCK blocking=7 ship-later=5 nit=0

Reviewed `22e07731...21067e06` in the read-only Sol profile. No files changed. The packaged smoke check passed on the integrated build at `2b8d6da7`. It exercised the sample sign-in and the app window. The findings below require fixes and focused verification before release.

## Blocking findings

| ID | Defect and proof | Fix |
|---|---|---|
| **autopilot-w3-train-B1** · blocking | **A foreign dashboard can inherit the Google and setup bridge.** `desktop/main.mjs:336` probes IPv4, then `desktop/protocol.mjs:15` and `desktop/main.mjs:366` load `localhost`, which can resolve to a separate IPv6 listener. The build ID is public and self-reported (`desktop/identity.mjs:66`, `dev-server.mjs:2503`). Same-origin navigation also bypasses `openTarget` (`desktop/window.mjs:67,80`). IPC then trusts the window and origin alone (`desktop/ipc.mjs:38,132`). Any document admitted that way can silently obtain a Sheets access token or take a pending setup payload. | Serve the privileged renderer from an app-owned origin or authenticated transport. Bind IPC to the authenticated document, revoke access when it navigates, and keep bearer tokens in main behind narrowly scoped operations. |
| **autopilot-w3-train-B2** · blocking | **The stop dialog can authorize `SIGTERM` to an unrelated process.** `desktop/supervisor.mjs:312` probes one IPv4 endpoint, while `:114` lists all TCP listeners on the port and `:637–645` signals every eligible PID. An unrelated listener on a different address can be present throughout. The fingerprint requirement is also absent: the existing test at `desktop/test/supervisor.test.mjs:529–540` explicitly expects a signal for a responder with no build fingerprint. | Tie the verified listening socket to one process identity. At the click, recheck the exact address, PID and process identity displayed in the dialog. Withhold the stop action for legacy, ambiguous or otherwise unverified listeners. |
| **autopilot-w3-train-B3** · blocking | **Cancel or sign-out can leave a durable Google sign-in.** `desktop/google-auth.mjs:449–454` settles the pending attempt, while the exchange launched at `:498–502` continues. Its success path at `:552–563` caches the access token, saves the refresh token and focuses the window without checking whether the attempt is still current. A successful exchange arriving after Cancel, sign-out or a replacement attempt can restore or overwrite the session. The existing cancellation test ends attempts before exchange (`desktop/test/google-auth.test.mjs:191`). | Invalidate and abort superseded OAuth operations. Serialize session commits and clearing, and discard or revoke credentials obtained by an invalidated attempt. Cover cancel, replacement and sign-out during exchange and refresh. |
| **autopilot-w3-train-B4** · blocking | **A stale setup page can disclose its payload to a replacement listener.** `desktop-handoff.js:239–251` binds the destination at page load and drops the expiry. The Send click at `:412–416` reuses that destination. The receiver closes at expiry (`desktop/handoff.mjs:195–207`), and `:259–271` accepts a self-asserted `/hello` response before sending the full payload. Both fetches also permit redirects. A successful JSON reply therefore fails to establish that the original app still owns the destination. | Revalidate the pending record at Send, authenticate the receiver independently of data sent by the browser, and reject redirects. A same-origin submission forwarded over an app-owned channel would remove the browser's dependency on a reusable port. |
| **autopilot-w3-train-B5** · blocking | **A real-data launch can retain Chromium remote debugging.** `desktop/main.mjs:70–84` gates the switch it appends, while leaving inherited Chromium debugging switches in place. `desktop/electron-builder.yml:72` disables Node inspector arguments. The test at `desktop/test/smoke-hold.test.mjs:204–227` checks environment inputs and the single append call, leaving command-line switches outside its coverage. A debugging endpoint in a real-data window grants control of the page and its bridge. | Remove Chromium remote-debugging port and pipe switches before readiness, then append only the validated smoke-hold setting. Verify this with a packaged launch in a disposable profile, with a listener check for both normal and smoke modes. |
| **autopilot-w3-train-B6** · blocking | **A failed setup import can overwrite the app's existing data.** `desktop-handoff.js:475–483` writes settings before IndexedDB completes. `:297–309` also uses independent transactions per store. I ran the pinned handoff code in memory with a quota failure after the first write. It returned `{"importReport":{"failed":true},"storedAfterFailure":"{\"title\":\"Imported\"}"}`. The original setting was `"Original"`. | Stage and validate the import before committing. Use one IndexedDB transaction across its stores and a recoverable commit or rollback for the localStorage changes. |
| **autopilot-w3-train-B7** · blocking | **Crash recovery can attach an API that rejects every nightly claim.** `desktop/main.mjs:111` generates a new token on each launch. `desktop/supervisor.mjs:340–344,379–380` marks a same-build orphan `own` based on its build fingerprint. Restart leaves attached processes alive (`:590–612`). On the integrated revision, `server/autopilot-api.mjs:72,154–157` captures the earlier process's token and returns `403 autopilot_nightly_refused` for the replacement app's token. Both processes can therefore appear healthy while nightly preparation stays broken. | Require proof of current-launch credentials before treating a service as usable for nightly work. Re-key a verified service securely or replace it with a child of the current launch. Verify crash and relaunch followed by a successful nightly claim. |

## Follow-ups

| ID | Defect and proof | Fix |
|---|---|---|
| **autopilot-w3-train-S1** · ship-later | `desktop/window.mjs:72–75` applies navigation checks to main-frame events and redirects only. The specified `will-frame-navigate` guard is missing. Subframes remain subject to CSP and the IPC parent check. | Guard subframe navigations explicitly and cover them in Electron. |
| **autopilot-w3-train-S2** · ship-later | `desktop/window.mjs:153–155,177` writes arbitrary renderer warning text and raw external-open errors into the desktop log. The OAuth tests cover the auth module's own log calls. These additional sinks can persist URL or credential material passed to them. | Use reason codes for external-open failures and allowlisted or redacted renderer diagnostics. |
| **autopilot-w3-train-S3** · ship-later | An interrupted setup upload leaves the receiver stuck. `desktop/handoff.mjs:152` sets `receiving`, and `:167–168` clears it only on `end`. A cancelled upload can make later retries answer `409 used` until the owner starts a new handoff. | Reset the in-progress state on aborted or incomplete requests. |
| **autopilot-w3-train-S4** · ship-later | `desktop/google-auth.mjs:474–477` tells the system browser "You're signed in" before code exchange and scope validation can fail at `:528–550`. | Tell the user that JobBored received the response and will show the result. |
| **autopilot-w3-train-S5** · ship-later | Unpackaged launch fails from a checkout path containing non-ASCII characters. `desktop/identity.mjs:56` embeds the raw path, which the ASCII-only validation in `scripts/lib/runtime-env.mjs:85,169–172` rejects. | Derive the source fingerprint from an encoded or hashed canonical path. |

## Verification

**Pinned head `21067e06`**

```text
git diff --check 22e07731...21067e06   exit 0
Syntax checks                         65 files, all passed
Desktop tests in memory              127 passed, 0 failed, 16 skipped
```

The first desktop attempt encountered `EPERM` for temporary files and loopback sockets. The passing rerun explicitly excluded those cases. The full desktop suite and repository floors remain unverified on the standalone head.

**Host evidence at integrated revision `2b8d6da7`**

```text
M5_OK="autopilot floor" npm test   exit 1, 9311 tests, 9302 passed, 1 failed
npm run lint:repo                  exit 0
npm run typecheck:repo             exit 0
npm run test:contract:all          exit 0
npm --prefix desktop test          247/247 passed
npm run release-check              RC-1–RC-8 passed, RC-9 not applicable in source mode
Packaged release check             RC-1–RC-9 passed, ports freed
Missing-bridge canary              RC-9 failed as expected
```

The host identified `materials-edit-api` as the known red and `submission-record-audit` as an expected-fail marker. Neither test changed in this train. I read back the packaged reports and confirmed the build fingerprint included `2b8d6da71c2b`. [Packaged release check](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/desktop/dist/release-check/release-check.md) · [Missing-bridge canary](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/desktop/dist/release-check-canary/window-bridge-missing/release-check.md)

The pinned source confirms random OAuth `state`, S256 PKCE, an ephemeral IPv4 listener, static callback responses, and refresh-token storage in main. The ordinary environment selects real sign-in. Live Google consent, native Keychain behavior, a normal packaged launch's debugging state, and a real browser-to-app setup transfer remain unverified. The integrated worker still returns `405` for `POST /runs` at `integrations/browser-use-discovery/src/webhook/worker-router.ts:303–306`, so the parallel worker lane's nightly token acceptance remains unverified too.

--- end review ---

Exit code: 0.

Apply `${AGENT_RULES:-$HOME/.agents/agent-rules}/blocks/sol-pass.md` (one-round advisory default; accept FIX-THEN-PASS after passing tests; allow round 2 only for privacy, auth, secret, reproducible data-loss or crash blockers; speculative timing windows are ship-later; 2-round max).
````

</details>


## Train 3: the morning page (W2): `autopilot-w2-train`

verdict: BLOCK blocking=6 ship-later=3 nit=0

| Id | Severity | Where | Defect | Fix asked |
|---|---|---|---|---|
| autopilot-w2-train-B1 | blocking | auth-session.js:1459; morning.js:172; flowing-store.js:217 | Sign-out leaves private role data behind: after sign-out the pipeline is empty but the approval card title remains in .morning-card__title and title+company remain in jb-v2-flowing-recents. Morning can redraw from the retained inbox after its row is gone. | Clear the inbox, Morning action state and recents at the session boundary, and reject late results from the ended session. |
| autopilot-w2-train-B2 | blocking | morning.js:663; dawn.js:887 | A stale Open button opens another role: after a reorder [A,B] to [B,A] and before repaint, clicking A's Open opens B because Open uses the rendered numeric index. Fresh dossier and cover-letter shortcuts also pass an index directly. | Capture the rendered role's reference and resolve it at action time; refuse the action if the reference no longer resolves uniquely. |
| autopilot-w2-train-B3 | blocking | today.js:616; today.js:699 | Snoozing A can change B's displayed follow-up date (Nov 13 to Nov 16) when rows reorder during the save, because snooze sends no job reference and the ack updates by index. The pinned train also redirected Done to B before repaint (the integrated stack's Done carries A's reference). | Apply the same job-reference handling to both Snooze inputs and their pending state as Done has. |
| autopilot-w2-train-B4 | blocking | dawn.js:936; pipeline-transition-adapter.js:355 | A completed Fresh move leaves an unrelated role stuck on 'Saving...': after reorder during the save the adapter reports jobKey 1, originalJobKey '0', Dawn leaves its pending entry at 0, disabling B's buttons. | Correlate pending moves by stable role or operation identity and let the transition adapter own the local stage update. |
| autopilot-w2-train-B5 | blocking | today-data.js:734; morning-data.js:449 | Skip immediately puts the same follow-up back in the work queue: provider returns 'Hidden until tomorrow' but the role moves into Needs and also appears in the expanded Skipped list, drawn twice. The skipped card's empty role tag lets the uniqueness assertion miss it. | Keep ordinary skipped follow-ups in Skipped and handle a newly urgent reply without drawing two full cards. |
| autopilot-w2-train-B6 | blocking | morning.js:106; morning-data.js:394 | A broken inbox can look empty or actionable: provider HTTP 500 shows 'Prepared applications did not load' in run controls while Ready says 'Nothing is waiting for your approval'; a provider returning ready without items gives the same empty claim; a missing act() draws an Approve button that silently does nothing. | Validate provider methods and state at the boundary; show the application failure in Ready while keeping valid people cards actionable. |
| autopilot-w2-train-S1 | ship-later | morning.js:380 | Inbox repaint interrupts keyboard navigation: a refresh closes the open Skipped disclosure while Restore holds focus, and the run-controls slot is detached so focus capture skips it. | Preserve disclosure state and restore focus to a visible control or section heading. |
| autopilot-w2-train-S2 | ship-later | dawn.js:778 | The sixth cold role cannot be opened from its section: six Sheet-only cold roles give count six, five cards and plain '+1 more like these on the board' text. | Add the expansion control or link directly to the relevant board view. |
| autopilot-w2-train-S3 | ship-later | morning-data.js:150 | The new-reply jump always targets Needs even when Ready owns the role and shows its urgent line, so it can lead away from the reply. | Route the jump using the replied rows' actual owners. |

<details><summary>Review text, verbatim</summary>

````text
verdict: BLOCK blocking=6 ship-later=3 nit=0

Reviewed `21067e06...3518f285` read-only. The legacy Brief clears on sign-out and the seven-date tests pass. The new approval cards retain private text after sign-out. Refresh and reorder also exposed failures in role targeting and action state. Those failures reproduced with synthetic rows on the integrated stack.

### Blocking

1. **autopilot-w2-train-B1 · Sign-out leaves private role data behind.** With a real W1 follow-up card loaded, I opened its dossier and signed out. After rendering settled, the pipeline held zero rows, but the title remained in `.morning-card__title` and the title and company remained in `jb-v2-flowing-recents`. Sign-out clears Dawn and the legacy Brief. Morning can redraw from the retained inbox after its row is gone. Clear the inbox, Morning action state and recents at the session boundary, and reject late results from the ended session. [auth-session.js:1459](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/auth-session.js:1459) · [morning.js:172](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning.js:172) · [flowing-store.js:217](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/flowing-store.js:217)

2. **autopilot-w2-train-B2 · A stale Open button opens another role.** With A's approval card still drawn, I replaced `[A, B]` with `[B, A]`, queued the refresh repaint, and clicked A's Open before that repaint. The dossier opened B. Open uses the rendered numeric index. The Fresh dossier and cover-letter shortcuts also pass an index directly. Capture the rendered role's reference and resolve it when the user acts. Refuse the action if that reference no longer resolves uniquely. [morning.js:663](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning.js:663) · [dawn.js:887](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/dawn.js:887)

3. **autopilot-w2-train-B3 · Snoozing A can change B's displayed follow-up date.** I snoozed A, reordered the rows during the save, and delivered the success event for A. B's loaded follow-up date changed from November 13 to November 16. Snooze sends no job reference, so its acknowledgment still updates by index. The pinned train also redirected **Done** to B before repaint. The integrated stack's **Done** correctly carried A's reference. Apply that same reference handling to both Snooze inputs and their pending state. [today.js:616](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/today.js:616) · [today.js:699](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/today.js:699)

4. **autopilot-w2-train-B4 · A completed Fresh move leaves an unrelated role stuck on "Saving…".** I started researching A at index 0, reordered during the save, then let the real transition adapter finish. It updated A to Researching and reported `jobKey: 1, originalJobKey: "0"`. Dawn left its pending entry at 0, disabling B's buttons. Correlate pending moves by stable role or operation identity and let the transition adapter own the local stage update. [dawn.js:936](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/dawn.js:936) · [pipeline-transition-adapter.js:355](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/pipeline-transition-adapter.js:355)

5. **autopilot-w2-train-B5 · Skip immediately puts the same follow-up back in the work queue.** With the real W1 provider, I skipped an overdue follow-up. The provider returned "Hidden until tomorrow," but the role moved straight into Needs. Expanding Skipped showed the same title a second time. The skipped card's empty role tag lets the uniqueness assertion miss it. Keep ordinary skipped follow-ups in Skipped and handle a newly urgent reply without drawing two full cards. [today-data.js:734](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/today-data.js:734) · [morning-data.js:449](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning-data.js:449)

6. **autopilot-w2-train-B6 · A broken inbox can look empty or actionable.** A real W1 provider given HTTP 500 showed "Prepared applications did not load" in the run controls, while Ready claimed "Nothing is waiting for your approval." A provider returning `ready` without `items` produced the same empty claim. One missing `act()` drew an Approve button that silently did nothing. Validate provider methods and state at the boundary. Show the application failure in Ready while keeping any valid people cards actionable. [morning.js:106](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning.js:106) · [morning-data.js:394](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning-data.js:394)

### Ship-later

- **Inbox repaint interrupts keyboard navigation.** A refresh rebuilt the open Skipped disclosure closed while Restore held focus. Repaint also detaches the run-controls slot, which focus capture skips. Preserve disclosure state and restore focus to a visible control or section heading. [morning.js:380](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning.js:380)
- **The sixth cold role has no way to open from its section.** Six Sheet-only cold roles produced a count of six, five cards and plain "+1 more like these on the board" text. Add the expansion control or link directly to the relevant board view. [dawn.js:778](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/dawn.js:778)
- **The new-reply jump can lead away from the reply.** It always targets Needs, even when Ready owns the role and displays its urgent line. Route the jump using the replied rows' actual owners. [morning-data.js:150](/private/var/folders/mz/s4_hwhz948b9f94lgg07qhnm0000gn/T/w4int-stack/morning-data.js:150)

### Verification

- **Pinned head:** 257 focused tests passed across 10 files. `git diff --check` passed. Source inspection found no HTML-injection path through the changed Sheet and inbox text rendering.
- **Integrated stack `2b8d6da7`:** I ran `npm run lint:repo` and it passed (`44 sheet(s), 0 new finding(s), 0 brace error(s)`). The packaged receipt reports RC-1 through RC-9 passed. The supplied floor reports typecheck and contracts exit 0, and desktop tests 247/247.
- **Full-suite gap:** The supplied `npm test` exited 1 with the known materials stale-PDF failure and the submission-record expected-failure marker. I did not rerun the broad floor or browser journey on `3518f285`, or independently confirm the known red on `21067e06`. The packaged receipt used sample rows.

---
Run facts: rexrun could not create the Rex session agents-feat-daily-brief-moves and ran inline; exit code 0. The codex process exited and /tmp/autopilot-w2-train-review.md is non-empty (6700 bytes). Files: /tmp/autopilot-w2-train-prompt.md, /tmp/autopilot-w2-train-run.sh, /tmp/autopilot-w2-train-review.md, /tmp/autopilot-w2-train.jsonl, /tmp/autopilot-w2-train.err (stderr only had Sol's own blocked-hook notes for heavy npm runs, no sign-in problem). The prompt text abbreviated the known-red test name because a command guard hook false-positived on a word in it.

Apply `${AGENT_RULES:-$HOME/.agents/agent-rules}/blocks/sol-pass.md` (one-round advisory default; accept FIX-THEN-PASS after passing tests; allow round 2 only for privacy, auth, secret, reproducible data-loss or crash blockers; speculative timing windows are ship-later; 2-round max).
````

</details>


## Train 4: the approvals inbox (W1): `autopilot-w1-train`

verdict: BLOCK blocking=10 ship-later=2 nit=0

| Id | Severity | Where | Defect | Fix asked |
|---|---|---|---|---|
| autopilot-w1-train-B1 | blocking | server/index.mjs:266, server/index.mjs:326, server/index.mjs:376, server/health-deep.mjs:150, server/materials-pdf.mjs:130 | Legacy deep-health GET calls deepHealth(), allowed through requireApiAuth() without a token on loopback and through the Origin middleware with no Origin; deepHealth() invokes probePdfBrowser(), which falls back to installed Chrome/Chromium/Edge. A web request can launch the PDF browser. | Make deep-health GET report cached readiness; put active PDF probing behind the protected POST and shared cooldown. Add a full API test with no Origin asserting zero browser launches from either health GET. |
| autopilot-w1-train-B2 | blocking | sheets-writeback.js:157, sheets-writeback.js:615, sheets-writeback.js:1369 | resolveTargets() accepts any nonempty row at the metadata location, then verifies the write against that same row's identity. With rows moved just before the manual role marker was created, checkRow returned ok for the wrong role and commitRow succeeded after changing the wrong row. | After resolving metadata, check Link, Title and Company against the captured reference; verify marker creation before adopting the ID. |
| autopilot-w1-train-B3 | blocking | sheets-writeback.js:401, sheets-writeback.js:427, sheets-writeback.js:824 | Put back restores the browser's old values over cells that were overwritten, replacing a newer Sheet value (fixture: follow-up 2026-12-21 replaced by 2026-12-03). | Use the affected row's exact preflight values where uniquely bound; when prior values cannot be established, show the incident and link to the Sheet instead of offering Put back. |
| autopilot-w1-train-B4 | blocking | role-workflow.js:84, inbox-data.js:238, inbox-data.js:312, inbox-data.js:806, server/workflow-state.mjs:251 | Role IDs derive from URL; the inbox takes the first row for a role ID and overlays the server's title/company. With two Researching rows sharing a link, the card showed Beta while holding Alpha's row reference and posting Alpha's snapshot with Beta's handoff version; the server merges the posted snapshot before applying approval. | Refuse ambiguous posting IDs, match the card to the full Sheet identity, and carry the captured identity and displayed handoff through the approval request. |
| autopilot-w1-train-B5 | blocking | auth-session.js:1459, inbox-data.js:966, sheets-writeback.js:785, inbox-controls.js:99, server/autopilot-api.mjs:107, server/autopilot-api.mjs:164 | Inbox has no session reset: after sign-out, getState() still returns the old card and run, open incidents remain readable with no token, and the API selects the latest run globally so another Sheet can receive the previous Sheet's run summary and log. | Clear browser caches and open log panels on sign-out, discard late responses, scope incidents and browser-facing run reads to the active Sheet, and check that scope on the server. |
| autopilot-w1-train-B6 | blocking | desktop/autopilot-timer.mjs:401, integrations/browser-use-discovery/src/webhook/worker-router.ts:303, desktop/test/nightly-token-wiring.test.mjs:43 | The timer posts to the worker's /runs but the exact-head worker route accepts only GET (405 method_not_allowed from the real router). The matching worker commit f21140c4 is outside this head; the wiring test substitutes a successful worker response. | Integrate the matching worker contract and exercise the real timer and worker together with synthetic credentials; verify one search across relaunch, refusals for missing credentials or browser requests, and credential-free logs and run records. |
| autopilot-w1-train-B7 | blocking | desktop/autopilot-timer.mjs:283, desktop/autopilot-timer.mjs:442, server/autopilot.mjs:329, server/autopilot.mjs:339, app-bootstrap.js:139 | After a successful search the timer immediately posts the prepare claim and gets no refreshed rows: the API selects from its saved browser snapshot and the hidden dashboard skips refresh polling, so the same night's prepare run does not see new roles. | Wait for a fresh candidate snapshot for the searched Sheet before selecting roles, pin that Sheet through the claim, and test with the window hidden and a role available only after discovery. |
| autopilot-w1-train-B8 | blocking | inbox-data.js:774, inbox-data.js:805, role-workflow.js:271, role-workflow.js:407, server/workflow-state.mjs:210, server/workflow-service.mjs:337 | Inbox shows 'Approved.' on {ok:true, queued:true} before approval is recorded; the outbox can later reject and the inbox caches the optimistic success. After cancelling Applying, an identical handoff on a new attempt reuses the old action ID and is acknowledged as a duplicate without restoring permission. | Show pending until the server confirms approval for the current attempt, surface refusals, and bind the idempotency key to the Applying attempt as well as the handoff. |
| autopilot-w1-train-B9 | blocking | inbox-data.js:400, inbox-data.js:829 | Follow-up Done writes both Follow-up Date and Last contact but compares only Follow-up Date; the fixture replaced a newer Last contact 2026-12-15 with 2026-12-11. | Capture and compare both values before committing the pair. |
| autopilot-w1-train-B10 | blocking | server/autopilot.mjs:214, server/autopilot.mjs:232, server/autopilot.mjs:380 | The reconciler awaits an action then continues its loop checking only whether the service closed; after a confirmed stop, a paused Alpha action released and Beta was queued. | Recheck the active run after awaits and before every dispatch; add a test that stops during an in-flight dispatch. |
| autopilot-w1-train-S1 | ship-later | server/materials-pdf.mjs:163, server/materials-pdf.mjs:328 | A late PDF browser launch is left open: openPdfSession() returned null with zero close calls when the browser arrived. | Apply the late-launch cleanup already used by the probe. |
| autopilot-w1-train-S2 | ship-later | desktop/autopilot-timer.mjs:64, server/autopilot-plan.mjs:168, server/autopilot.mjs:389 | Timer and API disagree on the night id during the DST fall-back repeated hour (timer night-2026-10-31, API resume night-2026-11-01); a restart can close a run still belonging to the current night. | Share the wall-clock calculation and test restart in the repeated hour. |

<details><summary>Review text, verbatim</summary>

````text
verdict: BLOCK blocking=10 ship-later=2 nit=0

Reviewed `2b8d6da7` against `3518f285`. The unattended prepare path is limited to research, drafting, and form checks. The form inspection reads public pages, and the approval path records permissions for a helper the owner starts. I found no employer submission or message-send path in this train. The draft path uses cached logos and makes no paid model call.

### Blocking findings

1. **autopilot-w1-train-B1 · blocking · A web request can still launch the PDF browser.** The legacy deep-health GET calls `deepHealth()`, and `requireApiAuth()` allows it through without a token on loopback. The missing-Origin request also passes the shared Origin middleware. `deepHealth()` invokes the same `probePdfBrowser()` that now falls back to installed Chrome, Chromium, or Edge. **Fix:** Make deep-health GET report cached readiness and put active PDF probing behind the same protected POST and shared cooldown. Add a full API test with no Origin that asserts zero browser launches from either health GET. `server/index.mjs:266`, `server/index.mjs:326`, `server/index.mjs:376`, `server/health-deep.mjs:150`, `server/materials-pdf.mjs:130`.

2. **autopilot-w1-train-B2 · blocking · A metadata-backed save can succeed on the wrong row.** `resolveTargets()` accepts any nonempty row at the metadata location, then verifies the write against that same row's identity. In the Sheet fixture, I moved two rows just before the app created a manual role marker. `checkRow` returned `ok: true` for Revenue Operations Lead when the target was Growth Analyst, and `commitRow` returned success after changing Revenue Operations Lead. **Fix:** Check Link, Title, and Company against the captured reference after resolving metadata, and verify marker creation before adopting the ID. `sheets-writeback.js:157`, `sheets-writeback.js:615`, `sheets-writeback.js:1369`.

3. **autopilot-w1-train-B3 · blocking · Put back can replace a newer Sheet value with an old browser value.** The incident checks whether untouched cells match the browser, then uses that browser's values for the cells that were overwritten. In the fixture, the affected row's follow-up was already `2026-12-21` before preflight. The misplaced save offered Put back, which reported success and restored `2026-12-03`. **Fix:** Use the affected row's exact preflight values where they are available and uniquely bound. When the prior values cannot be established, show the incident and link to the Sheet. `sheets-writeback.js:401`, `sheets-writeback.js:427`, `sheets-writeback.js:824`.

4. **autopilot-w1-train-B4 · blocking · Approval can mix one role's card and handoff with another role's Sheet row.** Workflow role IDs are derived from URL. The inbox takes the first row for a role ID, then overlays the server's title and company. With two Researching rows sharing a link, the browser fixture showed **Beta**, held **Alpha's** row reference, and posted **Alpha's** snapshot with **Beta's** handoff version. The server merges the posted snapshot before applying approval. **Fix:** Refuse ambiguous posting IDs, match the card to the full Sheet identity, and carry the captured identity and displayed handoff through the approval request. `role-workflow.js:84`, `inbox-data.js:238`, `inbox-data.js:312`, `inbox-data.js:806`, `server/workflow-state.mjs:251`.

5. **autopilot-w1-train-B5 · blocking · Private inbox data survives sign-out and can appear across Sheets.** Sign-out clears Pipeline rows, but the inbox has no session reset. After the fixture cleared the rows and emitted the Pipeline render event, `getState()` still returned the old card and run. Open incidents also remained readable with no token. The inbox API selects the latest run globally, so another Sheet can receive the previous Sheet's run summary and log. **Fix:** Clear browser caches and open log panels on sign-out, discard late responses, scope incidents and browser-facing run reads to the active Sheet, and check that scope on the server. `auth-session.js:1459`, `inbox-data.js:966`, `sheets-writeback.js:785`, `inbox-controls.js:99`, `server/autopilot-api.mjs:107`, `server/autopilot-api.mjs:164`.

6. **autopilot-w1-train-B6 · blocking · The bundled worker cannot start the weekday search.** The timer posts to the worker's `/runs`, but the exact-head worker route accepts only GET. Calling the real router in memory returned `405 method_not_allowed` before reading the body. The separate worker commit `f21140c4` is outside this head. The timer's wiring test substitutes a successful worker response. **Fix:** Integrate the matching worker contract and exercise the real timer and worker together with synthetic credentials. Verify one search across relaunch, refusals for missing credentials or browser requests, and credential-free logs and run records. `desktop/autopilot-timer.mjs:401`, `integrations/browser-use-discovery/src/webhook/worker-router.ts:303`, `desktop/test/nightly-token-wiring.test.mjs:43`.

7. **autopilot-w1-train-B7 · blocking · A successful search still does not feed the same night's prepare run.** With a fixture worker reporting one new row written, the timer immediately posted the prepare claim. It obtained no refreshed rows. The API selects from its saved browser snapshot, and the dashboard skips refresh polling while hidden. **Fix:** Wait for a fresh candidate snapshot for the searched Sheet before selecting roles. Pin that Sheet through the claim, and test with the window hidden and a new role available only after discovery. `desktop/autopilot-timer.mjs:283`, `desktop/autopilot-timer.mjs:442`, `server/autopilot.mjs:329`, `server/autopilot.mjs:339`, `app-bootstrap.js:139`.

8. **autopilot-w1-train-B8 · blocking · The inbox confirms approval before it is recorded.** A fixture that returned only `{ok:true, queued:true}` immediately showed "Approved." The outbox can later record a rejection, and the inbox caches its optimistic success. Also, cancelling Applying clears the approval, but an identical handoff on a new attempt reuses the old action ID and can be acknowledged as a duplicate without restoring permission. **Fix:** Show pending until the server confirms approval for the current attempt. Surface refusals and bind the idempotency key to the Applying attempt as well as the handoff. `inbox-data.js:774`, `inbox-data.js:805`, `role-workflow.js:271`, `role-workflow.js:407`, `server/workflow-state.mjs:210`, `server/workflow-service.mjs:337`.

9. **autopilot-w1-train-B9 · blocking · Follow-up Done can overwrite newer contact history.** The inbox writes both Follow-up Date and Last contact, but compares only Follow-up Date. Using those exact options, the Sheet fixture accepted the save and replaced a newer `2026-12-15` Last contact with `2026-12-11`. **Fix:** Capture and compare both values before committing the pair. `inbox-data.js:400`, `inbox-data.js:829`.

10. **autopilot-w1-train-B10 · blocking · Stop can queue another role after confirming the stop.** The reconciler awaits an action and then continues its loop, which checks only whether the service closed. A controlled test paused Alpha's action, returned `stopped`, then observed Beta queued after the pause was released. **Fix:** Recheck the active run after awaits and before every dispatch. Add a test that stops during an in-flight dispatch. `server/autopilot.mjs:214`, `server/autopilot.mjs:232`, `server/autopilot.mjs:380`.

### Ship later

- **autopilot-w1-train-S1 · ship-later · A late PDF browser is left open.** A delayed launch made `openPdfSession()` return `null`, with zero close calls when the browser arrived. Apply the late-launch cleanup already used by the probe. `server/materials-pdf.mjs:163`, `server/materials-pdf.mjs:328`.
- **autopilot-w1-train-S2 · ship-later · The timer and API disagree during DST fall-back.** At the second 01:30 Central on November 1, 2026, the timer returned `night-2026-10-31` and API resume returned `night-2026-11-01`. A restart then can close a run that still belongs to the current night. Share the wall-clock calculation and test restart in the repeated hour. `desktop/autopilot-timer.mjs:64`, `server/autopilot-plan.mjs:168`, `server/autopilot.mjs:389`.

### Verification

- **Ran independently on the exact head.** `git diff --check` passed. Focused Node batches passed **103/103**, **30/30**, and **12/12**. Repository lint exited **0** with `44 sheet(s), 0 new finding(s), 0 brace error(s)`. Desktop typecheck exited **0**.
- **Judged the exact-head host logs. Independent reruns unverified.** Root `npm test` exited **1** with **9,311 tests, 9,302 passed, 1 failed**. The QA assertion reported `graded` where it expected `not_rescored`. The submission-record case was marked TODO. The integrator reported both on main. Matching base output remains unverified. Repository typecheck and contract checks exited **0**. Desktop tests passed **247/247**. Source release check exited **0**, with **RC-1 through RC-8 passed** and **RC-9 not applicable**. RC-8 exercised a manual prepare run and **Use these documents** with synthetic data. Live Google sign-in, real Sheet writes, the weekday search, and the packaged app remain unverified.

Exit code: rexrun 0 (the Rex session could not be created, so it ran inline; codex pid 97365 exited and the review file was non-empty at /tmp/autopilot-w1-train-review.md). Log: /Users/emilionunezgarcia/.local/state/rexrun/logs/20261211-233449-97312-Sol-review-autopilot-w1-train.log

Apply `${AGENT_RULES:-$HOME/.agents/agent-rules}/blocks/sol-pass.md` (one-round advisory default; accept FIX-THEN-PASS after passing tests; allow round 2 only for privacy, auth, secret, reproducible data-loss or crash blockers; speculative timing windows are ship-later; 2-round max).
````

</details>


## Train 1: the release check (W4), round 2: `autopilot-w4-train`

verdict: BLOCK blocking=1 ship-later=0 nit=0

| Id | Severity | Where | Defect or disposition | Fix asked |
|---|---|---|---|---|
| W4-B4 | blocking | tests/release-check/fence.mjs:131-160; dev-server.mjs:398-423, 3056-3066, 3367-3381 | Packaged dashboard reads reach the owner's live ngrok service. The fence stubs /__proxy/ngrok-tunnels but lets GET /__proxy/discovery-state without a port parameter pass. The dashboard's discovery-state handler calls probeNgrokTunnel, which fetches 127.0.0.1:4040/api/tunnels from the packaged dashboard process (outside Chromium's proxy), exposing live tunnel metadata when ngrok is running. The fence also validates explicit ports with Number while the dashboard resolves them with parseInt and a live-port fallback. | Enforce the check-port allowlist in the packaged dashboard process and give the discovery-state route a fixture response. Verify the real dashboard handler against disposable listeners. |
| W4-B1 | nit | .github/workflows/desktop-mac.yml:60-85, 266-302; ci.yml:178-208 | Disposition: fixed in workflow. Live GitHub environment policy and secret placement unverified. | None required; confirm the desktop-release environment restricts deployment to main in repository settings. |
| W4-B2 | nit | scripts/desktop-release-check.mjs:302-349 | Disposition: fixed. Non-empty foreign --out is refused; cleanup limited to OUT_ENTRIES. | None. |
| W4-B3 | nit | scripts/desktop-release-check.mjs:404-415, 664-689; scripts/lib/runtime-env.mjs:167-189 | Disposition: fixed. Dotenv pointed at an empty file; state paths derived from the temporary HOME. | None. |
| W4-B5 | nit | tests/release-check/fence.mjs:108-129; playwright.config.mjs:30-34; egress-proxy.mjs:84-133 | Disposition: fixed in code; browser execution unverified in the sandbox (loopback EPERM). | Run the Chromium fence test on the M1 or CI to confirm. |
| W4-B6 | nit | scripts/desktop-release-check.mjs:361-392, 456-485; desktop-mac.yml:326-356 | Disposition: fixed. Exit zero, error-free report and final passed per required check enforced; packaged exit code enforced; artifact upload gated on release-check success. | None. |

W4-B4 was fixed after this round in `22e07731` (the browser fence answers `/__proxy/discovery-state` itself; `tests/release-check/proxy-reads.test.mjs` runs the real `dev-server.mjs` under the server fence). The two-round cap for this scope is reached, so it is not re-reviewed; it is reported to the owner with the evidence. One exposure remains and is fixed in wave 5 on train 2: in packaged hold mode the app's window loads the dashboard once before RC-9 installs its fence.


<details><summary>Round 2 review text, verbatim</summary>

````text
verdict: BLOCK blocking=1 ship-later=0 nit=0

Reviewed `ae0c04613bdc4675e811cf69e22dc9fe7a0b4b23`.

| ID | Disposition | Evidence at head |
|---|---|---|
| W4-B1 | Fixed in workflow | Only a dispatch from `refs/heads/main` attaches `desktop-release` and enables signing. The workflow removes signing material before launching the check. The source CI job has no signing secret references. The live GitHub environment policy and secret placement remain unverified. desktop-mac.yml:60-85, cleanup at :266-302, ci.yml:178-208 |
| W4-B2 | Fixed | `prepareOutDir` refuses a non-empty folder without the marker or a prior release-check report. Cleanup in a recognized folder is limited to `OUT_ENTRIES`. scripts/desktop-release-check.mjs:302-349 |
| W4-B3 | Fixed | The source check points both dotenv settings at a newly created empty file. The supervisor uses desktop-mode runtime resolution, which derives the workflow and worker state paths from the temporary HOME. scripts/desktop-release-check.mjs:404-415, temporary HOME at :664-689, scripts/lib/runtime-env.mjs:167-189 |
| W4-B4 | Open | The source stack has a socket allowlist. Packaged dashboard proxy reads can still reach live loopback services, as detailed below. scripts/desktop-release-check.mjs:899-913 |
| W4-B5 | Fixed in code | Routing is context-wide, service workers are blocked, and Chromium's proxy checks the host and port of redirect destinations. Browser execution remains unverified. tests/release-check/fence.mjs:108-129, playwright.config.mjs:30-34, egress-proxy.mjs:84-133 |
| W4-B6 | Fixed | The journey requires exit 0, a report without runner errors, and a final `passed` result for each required check. The packaged process must exit 0 after a valid hold result. All three targeted regression tests passed, and the workflow gates artifact upload on release-check success. scripts/desktop-release-check.mjs:361-392, final result at :456-485, desktop-mac.yml:326-356 |

### Finding

W4-B4 | blocking | Packaged dashboard reads reach the owner's live ngrok service. The fence stubs `/__proxy/ngrok-tunnels`, then lets a `GET /__proxy/discovery-state` without a `port` parameter pass. The dashboard's discovery-state handler calls `probeNgrokTunnel`, which fetches `127.0.0.1:4040/api/tunnels`. That request originates in the packaged dashboard process, outside Chromium's proxy, and can read live tunnel metadata when ngrok is running. The fence also validates explicit ports with `Number` while the dashboard resolves them with `parseInt` and a live-port fallback. Fix: enforce the check-port allowlist in the packaged dashboard process and give the discovery-state route a fixture response. Verify the real dashboard handler against disposable listeners. Refs: tests/release-check/fence.mjs:131-160, dev-server.mjs:398-423, discovery-state handler dev-server.mjs:3056-3066, ngrok request dev-server.mjs:3367-3381.

No new-from-fix blockers found. W4-S1 through W4-S6 were acknowledged and excluded as directed.

### Floor evidence

Sol ran the requested test files in read-only batches, loading committed files from Git objects because another lane had edits in the worktree. `git diff --check` exited 0. No files were edited.

```text
Workflow and GFX workflow                    tests 21  pass 21  fail 0
Smoke hold, no-switch and fence               tests 27  pass 24  fail 3
Release-check driver                         tests 32  pass 19  fail 13
Chromium fence                               tests  1  pass  0  fail 1

Error: EPERM: operation not permitted, mkdtemp
Error: listen EPERM: operation not permitted 127.0.0.1
M1 runner: BLOCKED: cannot reach emilios-macbook-pro-m1-pro
```

The 17 failing cases stopped at temporary-directory creation or loopback binding (sandbox EPERM) and remain unverified. The disposable M1 run could not connect, and the escalation request failed. The packaged journey and live GitHub environment settings were also unverified.

---
Exit code: rexrun 0 (the wrapper ran inline because the Rex session could not be created; codex pid 27172 exited and the review file is 6363 bytes). Review file: /tmp/sol-autopilot-w4-train-r2-review.md. Log: /Users/emilionunezgarcia/.local/state/rexrun/logs/20261211-224035-27111-Sol-review-sol-autopilot-w4-train-r2.log. Stderr (/tmp/sol-autopilot-w4-train-r2.err) holds only sandbox approval-request errors from Sol's attempts at the M1 runner.

Apply `${AGENT_RULES:-$HOME/.agents/agent-rules}/blocks/sol-pass.md` (one-round advisory default; accept FIX-THEN-PASS after passing tests; allow round 2 only for privacy, auth, secret, reproducible data-loss or crash blockers; speculative timing windows are ship-later; 2-round max).
````

</details>
