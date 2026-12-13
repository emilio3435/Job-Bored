# Wave 1 result and Wave 2 orders

Written by the program host after wave 1. **This file wins over PLAN.md and the specs where they disagree.**
Labels: **confirmed** = run or read by the host; **reported** = a lane's claim with evidence in its report.

## 1. Wave 1 result

All seven slices are merged into the four stacked trains (pushed, no pull requests yet).

| Train (branch) | Head | Holds |
|---|---|---|
| `feat/autopilot-w4-release-check` | `de53d410` | W4-S1 hold mode, W4-S2 driver + journey + canary |
| `feat/autopilot-w3-mac-app` | `21b11a1a` | train 1 + W3-S1 own servers, build fingerprint, dossier forced on |
| `feat/autopilot-w2-morning-page` | `d6fa87b5` | train 2 + W2-S1 ownership function, W2-S3 home + dossier in place |
| `feat/autopilot-w1-approvals-inbox` | `5ee853d4` | train 3 + W1-SRV-A inbox server + unattended run, W1-S0 verified saves |

- Floor on the top of the stack: `npm test` 8589 tests, 8581 pass, 1 fail (the known `materials-edit-api` red) (confirmed, this Mac).
  Lint, typecheck, contracts and desktop tests (88/88) green on the M1 before the last two merges (reported).
- `npm run release-check` passes RC-1 to RC-7 in source mode on trains 3 and 4 (reported).
- **Open:** `npm run release-check:canary` catches 2 of 3 breaks on train 2 and above. The `api-unmounted` break no longer
  breaks anything because W3-S1 ignores an inherited `JOBBORED_WORKFLOW=0`. This is conflict C-9: slice W4-S2b, below.
- W1-S0 was held by the acceptance check only for editing two unowned test files. The host verified the reason
  (their base versions fail 4 of 5 against the new write protocol; the edits change only the fetch stubs) and merged it.

## 2. Sol's plan review (one round): FIX-THEN-PASS, 13 blocking

| Id | Applies to | Disposition |
|---|---|---|
| F1 | W1-S0 | Fixed in W1-S0: a save needs Link + Title + Company to match, and ambiguous matches are refused (reported, tested). |
| F2 | Today producers | **Open, moved to wave 3 (W1-INT).** Done and Mark answered must capture `jobRef` when the card is drawn and send ONE combined `fields` intent. It needs W1's `flowing-writes.js`, which sits above W2's train, so it is a W1 guest edit in `today.js` / `today-data.js` after W2-S2 lands. |
| F3, F4, F5 | W1-SRV-A | Fixed in W1-SRV-A: its own loopback-only origin rule; routes under `/api/workflow/`; bounded replay of interrupted read-only work (reported, tested). |
| F6, F7 | W4-S2 | Fixed in W4-S2: server-side egress fence with a third canary break; every check is an independent test (reported). |
| F8 | W3-S1 + W4 | Half fixed: `createSupervisor` derives the fingerprint from `appRoot` when none is passed. **W4-S2b in this wave finishes it.** |
| F9 | W3-S1 | Fixed: desktop-managed workflow traffic is bound to the verified API origin (reported, tested). |
| F10 | W1-PROV | **This wave.** One lock owner for Approve and Edit; a test through the real adapter and request path. |
| F11 | plan | **Accepted.** The packaged "Prepare now" button check moves to wave 3 (first wave with the registered provider, visible controls and a signed-in window). Wave 2 keeps a server-level draft test. |
| F12 | W1-SRV-B | **This wave.** The unattended boundary test runs the REAL research, draft, form and audit operations with synthetic evidence and posting responses, asserts a packet was produced, and proves the boundary rejects unexpected egress, resolver launches, Sheet traffic and submission or messaging actions. |
| F13 | W3-S4 | Wave 3. The setup handoff binds the destination to a pending handoff issued by the verified app through a channel independent of the link fragment. |
| F14 | W1-S0 | Fixed in the W1-S0 repair (reported, tested): a lost reply is delivered only when the receipt's row holds the role and the change. |
| F15 | W4-S1 | Fixed. |
| F16 | W2-S1 | Fixed in W2-S1: `readyKeys` accepts `"skipped"`, and the result carries an `urgent` map. W2-S5 must draw the urgent line exactly once. |
| F17 | W4 docs | Fixed in code (`SEAMS.viewNames` is Today, Pipeline, Leads). W4-S3 updates the W4 spec's screenshot criterion text. |
| F18 | plan | Nit. The integration branch head is `254bd8cd` plus docs commits. |

## 3. Contract changes since PLAN.md (binding)

1. **Inbox and run routes** are `/api/workflow/inbox`, `/api/workflow/inbox/decisions` and `/api/workflow/autopilot/*`
   (not `/api/inbox`, `/api/autopilot`). Reference: `docs/INTERFACE-AUTOPILOT.md` on the W1 train.
2. **Three tabs:** Today, Pipeline, Leads. No Dossier tab. A role opens as a full-page takeover; while open,
   `body[data-jb-view="role"][data-jb-view-origin]` holds. To open a dossier tab from elsewhere:
   `document.dispatchEvent(new CustomEvent("jb:role:action", { detail: { action: "show-tab", tab: "drafts", jobKey } }))` after `openRole.set(jobKey)`.
3. **Ownership:** `JobBoredToday.data.getOwnership({ jobs?, now?, readyKeys? })`; `readyKeys` values are `true` or `"skipped"`; the result has an `urgent` map.
4. **Inbox shape validator:** `tests/fixtures/inbox-contract.mjs` exports `assertInboxProvider(...)`. W1-PROV's tests must call it on the real provider.
5. **Verified saves:** `sheetsWrite.commitRow`, `checkRow`, `listWriteIncidents`, `putBackWriteIncident`, `dismissWriteIncident`, event `jb:write:incident`, localStorage key `jobBored:writeIncident:v1`.
6. **Supervisor:** `snapshot()` has `own: boolean` per service; `createSupervisor` derives the build fingerprint from `appRoot`.
7. **Timer token:** W3 generates `JOBBORED_AUTOPILOT_TOKEN` and passes it to the API child; the wave-3 timer sends it as `X-JobBored-Autopilot-Token`. **W3-S2 adds the pass-through in `scripts/lib/runtime-env.mjs` this wave.**
8. **Hold mode:** `desktop/smoke-hold.mjs` (`resolveSmokeHold`, `smokeHoldChildEnv`, `READY_PREFIX`); `JOBBORED_SMOKE_HOLD` values other than unset, `''`, `0`, `1` throw.

## 4. Wave 2 lanes

Each lane starts from its train's head, works in its own worktree, pushes its own branch, and opens no pull request.

| Lane | Branch | Starts from | Work |
|---|---|---|---|
| W4-A | `feat/autopilot-w4-s3-s4-release-gate` | train 1 | **W4-S3** packaged mode + release gate + evidence on the draft (adds `tests/release-check/**` and `scripts/desktop-release-check.mjs` to the workflow's PR paths: defect W4-2), then **W4-S4** source check on every PR. Update the W4 spec's screenshot criterion to three tabs (F17). |
| W4-B | `feat/autopilot-w4-s2b-own-servers` | train 2, after merging lane W4-A's branch into it | **W4-S2b** (conflicts C-9, C-10, C-11, Sol F8): the `api-unmounted` break is injected through a source-mode-only wrapper around `runtimeEnv` and its expected failure becomes "the API did not start: dossier service missing"; the driver checks `desktopBuild`; delete `smokeHoldChildEnv` use and the 3847 re-point rule, and make a request to 3847 a failure. `npm run release-check:canary` must report all breaks caught. |
| W3 | `feat/autopilot-w3-s2-window` | train 2 | **W3-S2** window, Dock, lifecycle, doorway, with RESULT/READY `window: { loaded, origin, title, view, bridge, roleWorkflowEnabled }` (PLAN 4.4), defect W3-6's DOM test, and contract change 7 above. In smoke mode the window is created hidden (`show: false`); no visible window may open on this Mac. |
| W2 | `feat/autopilot-w2-s2-s4-morning` | train 3 | **W2-S2** renderers read ownership, then **W2-S4** the morning region (head and "What changed") with the inbox host and `<div data-morning-slot="inbox-controls">`. Riders **R-1** and **R-2** (`RIDERS.md`). The repaint swarm's one-solid-primary rule (`REPAINT-CONTRACT.md`). |
| W1-B | `feat/autopilot-w1-srv-b-drafting` | train 4 | **W1-SRV-B** drafting, checks, PDF browser lookup (safe default S-5), health; unattended drafts use local logos only (S-6); Sol F12; defect W1-5's server test. |
| W1-P | `feat/autopilot-w1-prov-provider` | train 4 | **W1-PROV** `inbox-data.js` as the one provider of `window.JobBoredInbox` (PLAN 4.1), `role-workflow.js` action id, `inbox-controls.js` + `inbox.css` run controls and Sheet-save incident list; Sol F10; decision D-1 is unanswered, so the application button reads "Review" and opens Application prep. Not registered in `index.html` yet (that is W1-INT, wave 3). |

Integration order: train 1 += W4-A. Train 2 = merge train 1, += W3, += W4-B. Train 3 = merge train 2, += W2. Train 4 = merge train 3, += W1-B, += W1-P.

## 5. For the repaint swarm (dead rules after W2-S3)

- `flowing-chrome.css:157-160` `.page-nav__pill .page-nav__pill-num`, and `:497-499` (same rule at 600px).
- `workflow-ui.css:869` `body.jb-workflow-preview .page-nav__pill-num`; `:870` `body.jb-workflow-preview:not([data-jb-view="role"]) [data-region-target="role"]`.
- Stale comments: `flowing-chrome.css:110` and `:491`.
- `flowing-chrome.css:821` onward (`.jb-shelf`, the Dossier view's empty shelf) is now reachable only for a deep link to a missing role.
- New hooks to style: `.page-nav__pill--secondary` / `[data-nav-rank]` (the quieter Pipeline and Leads tabs).
