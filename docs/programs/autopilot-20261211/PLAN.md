# Autopilot program: integration plan

Program: autopilot-20261211. Integration branch: `feat/autopilot-program` (at `50687454`).
Written 2026-12-11 by the adversarial integrator, after reading the four specs in full and the code each spec leans on.

**Where this plan and a spec disagree, this plan wins.** Sections 4 and 5 list every change to the specs. Builders read their spec plus sections 3 to 5 here.

Labels used: **confirmed** = read in the code today; **inferred** = follows from what was read, not run; **unknown** = not checked.

---

## 1. Goal / Success means / Stop when

**Goal.** Ship the four owner-approved workstreams as one Mac release (desktop 0.2.0): JobBored prepares applications while the owner is away (W1), shows one morning page (W2), runs as a normal Mac app (W3), and cannot be released unless the packaged app is seen to render (W4).

**Success means.**
- Nothing is submitted to an employer and no message is sent without the owner's tap. The unattended run never writes to the Sheet and makes no paid model call. Tests prove both by behaviour, not by reading import lists.
- The page shows one inbox, fed by one data source, drawn by one renderer. Every role appears once.
- The app opens a window on its own servers only. It never shows another copy's screens.
- A draft release exists only when the packaged app passed RC-1 to RC-9 on that exact build, and the draft carries the screenshots.
- Each wave ends with the floor green on the integrated branch (`npm test`, `npm run lint:repo`, `npm run typecheck:repo`, `npm run test:contract:all`, `npm --prefix desktop test`, the two Playwright suites) and the packaged check for that wave (section 8).

**Stop when.** All four trains are merged in the order in section 2, the release check is green on a signed build, and the owner has looked at the screenshots; or a decision in section 6 blocks the next wave and its interim default is not acceptable.

---

## 2. Waves

Four trains, one draft pull request each, stacked in this order so each can be reviewed alone: **W4, then W3, then W2, then W1**. Slices are built in separate git worktrees and merged into their train. At the end of each wave the lower trains are merged forward into the upper ones, and `feat/autopilot-program` is the top of the stack, where the wave is proven. No desktop release is dispatched before wave 4.

Slice ids are `<workstream>-<spec slice>`. Slices added by this plan are marked *(new)*.

| Wave | Slices (each line is one worktree) | Why here |
|---|---|---|
| **1. Start now** | **W4-S1** hold mode, in new `desktop/smoke-hold.mjs`; merges first<br>**W4-S2** driver, journey, canary (source mode)<br>**W3-S1** own servers, build fingerprint, dossier forced on, port-following. Without the "Stop the other copy" button<br>**W2-S1** ownership function, plus `tests/fixtures/inbox-contract.mjs` *(new)*<br>**W2-S3** home, secondary tabs, dossier in place<br>**W1-S0** verified Sheet saves<br>**W1-SRV-A** *(new: server halves of spec S1 and S3)* `prepare`, inbox projection, run, store, routes, mounted from `server/workflow-api.mjs` | No owner decision and no other workstream needed. File sets are disjoint except three lines of `desktop/main.mjs`, handled by merge order (W4-S1 before W3-S1) |
| **2.** | **W4-S3** packaged mode and release gate, **W4-S4** source check on every PR, **W4-S2b** *(new)* adapt to W3-S1<br>**W3-S2** window, Dock, lifecycle, doorway<br>**W2-S2** renderers read ownership, then **W2-S4** morning region (same worktree, in order)<br>**W1-SRV-B** *(spec S4 server half)* drafting, checks, PDF browser lookup, health<br>**W1-PROV** *(new)* `inbox-data.js` as the one provider, `role-workflow.js` action id, run controls panel | Needs wave 1: W4-S2b and W3-S2 need W3-S1; W2-S2 needs W2-S1 and W2-S3; W1-PROV needs the contract file and W1-S0 |
| **3.** | **W2-S5** Ready section, then **W2-S6** states, narrow, journey spec<br>**W1-INT** *(new)* register the provider in `index.html`, follow-ups and let-go through the provider (spec S2 without the `today-data.js` / `dawn-data.js` edits)<br>**W1-S5** nightly timer<br>**W3-S3** Google sign-in, then **W3-S4** setup copy (same worktree, in order)<br>**W4-S6a** seams for the morning page | Needs wave 2: the morning host (W2-S4), the provider (W1-PROV), the split `main.mjs` (W3-S2) |
| **4. Release** | **W4-S5** window pass (RC-9), **W4-S6b** inbox in the main pass (RC-8)<br>Owner steps from section 6, manual checks on a virtual Mac, signed dispatch, owner reviews the screenshots | Needs everything. This is the only wave that produces a release |
| Not scheduled | **W1-S6** overnight search | Blocked on decision D-2 and the worker's Google credential |

Parallel safety, wave 1: the seven worktrees touch no common file except `desktop/main.mjs` (W4-S1: `runSmoke` and the smoke branch of `before-quit` only; W3-S1: `runApp`, the conflict flow, and one new argument to `createSupervisor`). W4-S1 is a few hours of work and merges first; W3-S1 rebases on it.

Riders: a commit rides the train whose merge makes it necessary. W4-S2b and W4-S5 ride W3's train. W4-S6a rides W2's. W4-S6b and W1-S5's `main.mjs` wiring ride W1's. The W4 lane writes every commit under `tests/release-check/`.

---

## 3. File ownership

One owner per shared file. A guest edit is allowed only in the scope and wave shown.

| File | Owner | Guest edits |
|---|---|---|
| `index.html` | W2 | W1-INT: script and link tags only (wave 3) |
| `package.json` | W4 (wave 1: three scripts) | W2-S4, W2-S5, W1-INT, W3-S4: one `node --check` entry each, appended |
| `today-data.js`, `dawn-data.js`, `today.js`, `dawn.js` | W2 | none. W1's claim hooks are dropped (conflict C-3) |
| `flowing-chrome.js`, `role-case.js` | W2 | none. W1's optional copy line in `role-case.js` is dropped |
| `sheets-writeback.js`, `flowing-writes.js`, `tests/holes-sheets-fake.mjs`, `role-workflow-fixture.js`, `role-workflow.js` | W1 | none |
| `server/workflow-api.mjs`, `workflow-state.mjs`, `workflow-service.mjs`, `workflow-types.d.mts`, `role-dossier.mjs`, `materials-pdf.mjs` | W1 | none |
| `server/index.mjs` | W3 (`/health` fields) | none. W1 mounts its routes inside `registerWorkflowApi` |
| `dev-server.mjs`, `scripts/lib/runtime-env.mjs` | W3 | none |
| `desktop/main.mjs` | W3 | W4-S1 (smoke branch only, wave 1, merges first); W1-S5 (timer wiring, after W3-S2) |
| `desktop/app-config.mjs`, `desktop/test/app-config.test.mjs` | W3 | none. Hold-mode functions live in `desktop/smoke-hold.mjs` (W4) |
| `desktop/supervisor.mjs`, `desktop/scripts/stage.mjs`, `desktop/electron-builder.yml`, `desktop/SECURITY.md`, `desktop/README.md` | W3 | none |
| `auth-session.js`, `app-config-core.js`, `sheet-access-setup.js`, `oneflow-beat-google.js`, `local-server.js`, `oneflow-route-local.js` | W3 | none |
| `integrations/browser-use-discovery/src/server.ts` | W3 | none while W1-S6 is unscheduled |
| `.github/workflows/desktop-mac.yml`, `.github/workflows/ci.yml` | W4 | none |
| `docs/DESKTOP-RELEASE.md` | W4 | W3-S2: one new section at the end, after W4-S3 |
| `tests/release-check/**`, `scripts/desktop-release-check.mjs` | W4 | none (W4 lane writes the riders) |
| `tests/e2e-journey/shell-today.spec.mjs`, `tests/dawn-brief-moves.test.mjs`, `tests/today-queue*.test.mjs`, `tests/holes-board-dawn-today.test.mjs` | W2 | none. W1-S0 must leave them passing unedited |
| `tests/fixtures/inbox-contract.mjs` | W2 | none. W1 imports it |
| `desktop-handoff-keys.js` | W3 | W1, W2: classify any new `localStorage` key they add after W3-S4 lands |
| `today.css`, `dawn.css`, `flowing-chrome.css`, `jb-v2-legacy-hide.css`, `workflow-ui.css` | Repaint session | **none from this program** (defect W2-5) |
| New files | Their workstream: `morning*.js`, `morning.css` (W2); `inbox-data.js`, `inbox-controls.js`, `inbox.css`, `server/autopilot*.mjs`, `server/inbox-model.mjs`, `desktop/autopilot-timer.mjs` (W1); `desktop/*` window files, `desktop-handoff*` (W3); `desktop/smoke-hold.mjs` (W4) | |

---

## 4. Contracts between workstreams

These replace the matching sections of the specs.

### 4.1 The inbox (W1 provides, W2 draws)

One global, W2's name and shape, extended with what W1 produces. W1's `window.JBInbox`, `window.JBInboxView`, the `[data-region="inbox"]` region, `data-inbox-host` and the `data-inbox-item` / `data-inbox-action` hooks are **not built**.

```
window.JobBoredInbox = {
  version: 1,
  getState(): {                                   // synchronous
    status: "unavailable" | "loading" | "ready" | "failed",
    reason?, updatedAt?,
    applications: "ok" | "unavailable" | "failed", // the local helper's part; people kinds work without it
    lastRun?: { status, startedAt?, finishedAt?, found, researched, drafted, message? },
    items: InboxItem[]
  },
  refresh(): Promise<void>,
  act(itemId, verb, payload?): Promise<{ ok, reason?, message?, undo? }>
}
InboxItem = {
  id, kind: "application" | "follow-up" | "let-go",
  state: "ready" | "working" | "failed" | "approved" | "skipped",
  sheetId, roleId, jobRef?, title, company, summary, detail?, failure?, createdAt,
  verbs: Array<"approve" | "edit" | "skip" | "retry" | "restore">,
  approveLabel?,          // "Approve", "Done", "Let it go", "Use these documents", "Review"
  approveEffect,          // required sentence, written by W1, shown next to the button
  editTab?: "drafts" | "application",
  sends: false,
  facts?: {               // data the provider holds, beside its sentences (never parsed from them)
    requirements?: { backed, gaps, total },          // application; whole numbers, backed + gaps === total, left out when total is 0
    form?: "checked" | "unreadable" | "not-checked", // application
    documents?: boolean,                             // application; true when the résumé and cover letter exist (the helper holds a packet)
    nextFollowUp?: "YYYY-MM-DD",                     // follow-up; the local day its approveEffect names
    daysSinceApplied?: n                             // let-go
  }
}
document event "jb:inbox:changed"
```

- `facts` was added by UX Today take A so the stage can draw requirement pips, the form notice, the next follow-up date and days since applied. It extends the contract; `summary`, `detail` and `approveEffect` are unchanged and stay the accessible text and the fallback.

- Shape validator: `tests/fixtures/inbox-contract.mjs` (W2, wave 1). W2's fixture provider and W1's real provider both pass it in their own tests.
- **Replies stay in "Needs you today".** W1 does not produce a `reply` kind.
- Follow-ups and let-go are inbox items when the provider lists them. Ownership is W2's `getOwnership({ readyKeys })` and nothing else. If the provider lists nothing (helper down, script missing), those rows fall back to their Sheet-only sections by themselves.
- A skipped item stays listed with state `skipped` so its row is not drawn twice; W2 draws skipped items as a closed "Skipped (n)" list with Restore.
- W2 draws the cards. W1 draws only the run controls (Prepare now, Last run and its log, the nightly switch, Sheet-save incidents) from `inbox-controls.js` into `<div data-morning-slot="inbox-controls">`, which W2-S4 places in the Ready section. Hooks `data-inbox-run`, `data-inbox-prepare-now`, `data-inbox-nightly` stay.
- W2's fixture provider registers only when `roleWorkflowFixture === true` **and** `jobBoredRuntime !== "desktop"`. In the desktop app, a missing provider is drawn as failed ("Approvals did not load"), never hidden.

### 4.2 Sheet writes (W1 provides)

- `sheetsWrite.commitRow(ref, { set, expect, valueInputOption })` and `checkRow(ref, expect)` as in W1 3.10, with the change in defect W1-6 (no automatic undo).
- Bus intents may carry `detail.jobRef`; `flowing-writes.js` prefers it over the index. W2's Pass uses `jb:pipeline:move` with `jobRef` (that path already forwards it, confirmed `flowing-writes.js:479-498`).

### 4.3 The app shell (W3 provides)

- Bridge name is `window.jobboredDesktop`. It has no `openExternal`, no `setBadgeCount`. W1 uses ordinary links (`target="_blank"`); the window's navigation rule sends them to the browser. The Dock badge is set in the main process from W1's `onRunFinished`.
- `supervisor.snapshot()` gains `own: boolean` per service (this build's child, or an attached server with this build's fingerprint). W1's timer posts when `api.own === true`, not only when `state === "running"`.
- W3's N4 (`busy.json`), N5 (`hasUnsavedWork`) and C4's `uiCheck` / `desktop/smoke-ui.mjs` hook are **not built**. Updates install on quit or on the owner's click only (safe default S-8).
- Port-following (C3) covers the worker too: on non-default ports the served `config.js` points the worker URL at the app's worker, or W3 states plainly that it does not and W4 keeps its 8644 rule.

### 4.4 The release check (W4 provides)

- Hold mode is the one way to drive the packaged app: `JOBBORED_DESKTOP_SMOKE=1`, `JOBBORED_SMOKE_HOLD=1`, READY and RESULT lines as in W4 3.2. Check ports are 18580 to 18582, set explicitly by the driver.
- One name for app-written captures: `JOBBORED_SMOKE_ARTIFACTS_DIR`. One name for the debugging port: `JOBBORED_SMOKE_CDP_PORT`, read only in hold mode.
- After W3-S2, READY and RESULT carry W3's `window: { loaded, origin, title, view, bridge, roleWorkflowEnabled }`.
- **Smoke sign-in.** In smoke mode only, W3's bridge answers `google.status()` as signed in and `getAccessToken()` with a fixed sample token, so W4's journey can reach the morning page inside the real window through the same bridge path the owner uses. A unit test proves it is unreachable when smoke mode is off. Sheets stays stubbed by W4's fence.
- Checks: RC-1 to RC-7 as specified; **RC-8** inbox (provider registered, one card produced by a real draft in the packaged stack, Edit opens the tabbed dossier); **RC-9** window (journey runs in the app window, origin is the check dashboard, `info.capabilities.googleSignIn === true`).
- `seams.mjs` is the list of hooks W2 and the repaint session keep. Inbox hooks are W2's `data-morning-*` only.

---

## 5. Conflicts and spec defects to fix before building

### 5.1 Cross-workstream conflicts

| Id | Between | Problem | Resolution |
|---|---|---|---|
| C-1 | W1, W2 | Two inbox APIs (`JBInbox` / `jb:inbox:change` vs `JobBoredInbox` / `jb:inbox:changed`), two card renderers, two regions. W1's "one inbox" switch (`data-inbox-host`) is not in W2's spec. Shipped as written: two inboxes, or none, with every test green | 4.1 |
| C-2 | W1, W2 | W2's card text says "Approving only marks a draft as approved". W1's Approve moves the Sheet row, records permissions, and for people kinds writes dates or closes the role | The fixed line becomes "Nothing here is sent to an employer." Each card shows W1's `approveEffect` |
| C-3 | W1, W2 | W1-S2 adds claim checks to `today-data.js` and `dawn-data.js` while W2 rewrites both. Two ownership mechanisms | W2's `getOwnership` only |
| C-4 | W1, W2 | With let-go owned by the inbox, W2's "Let these go" section would say "nothing is cold" above a cold role | When the provider holds let-go or follow-up items, that section or band shows "N in Ready for your approval" or hides |
| C-5 | W1, W3 | W1 needs `jobBoredDesktop.openExternal(url)`. W3's bridge is `jobboredDesktop` and forbids arbitrary opens | 4.3. Approve does not open the employer page by itself (S-4) |
| C-6 | W1, W3 | Timer posts only when the API is `running`. W3 attaches to a same-build orphan as `attached`, so after a crash the nightly run silently never fires | `own` flag, 4.3 |
| C-7 | W1, W3, W4 | Three workstreams edit `desktop/main.mjs`; W1 and W3 both edit `server/index.mjs`; W3 and W4 both edit `desktop/app-config.mjs` and its test | Section 3 |
| C-8 | W3, W4 | Two designs for checking the window: W3's `uiCheck` hook and `window.png`; W4's hold mode, external driver and debugging port. Both rewrite `runSmoke` | W4's protocol, 4.4 |
| C-9 | W3, W4 | W3-S1 stops honouring an inherited `JOBBORED_WORKFLOW` and fails an API without the dossier service. W4's canary break 2 sets `JOBBORED_WORKFLOW=0` in the base env and expects RC-6 to fail (confirmed `runtime-env.mjs:187`) | W4-S2b: the break is injected through a source-mode-only wrapper around `runtimeEnv`, and the expected failure moves to "the API did not start: dossier service missing" |
| C-10 | W3, W4 | W3-S1 requires this build's fingerprint everywhere. W4's source driver passes none | W4-S2b passes `readBuildFingerprint(...)`; driver step 3 also checks `desktopBuild` |
| C-11 | W3, W4 | W3's port-following and W4's re-pointing plus origin allowance do the same job. W4's acceptance "`repointed` above zero" turns false when W3-S1 lands | W4-S2b: delete `smokeHoldChildEnv` and the 3847 rule; a request to 3847 becomes a failure |
| C-12 | W3, W4 | In the window, sign-in goes through the bridge. W4's staged browser session cannot get past the gate there, so the check would never see the morning page in the real window | Smoke sign-in, 4.4 |
| C-13 | W2, W4 | RC-5 opens the dossier from Cedar Relay, a Researching row that Today stops drawing at W2-S2. The Dossier tab W4's reviewer looks for is removed at W2-S3 | W4-S2 adds a fifth sample row with an interview tomorrow and opens the dossier from it. A prep row keeps its open action before and after W2, and the inbox never takes it (confirmed `today-data.js:456-457`; a follow-up row's button is "Done", not open). W4-S6a covers the rest |
| C-14 | W1, W2, W4 | W4's inbox sample pass turns on fixture mode, where W1's real provider also registers and shows nothing | 4.1 registration rule; W4-S6b replaces the sample pass in W1's train |
| C-15 | W1, W4 | W1 asks W4 to see `pdfEngine: "ok"` in the packaged app. Hold mode runs with a throwaway HOME and a stripped env, so the PDF browser can never be found there (confirmed `main.mjs:367`, `app-config.mjs:70-78`, `materials-pdf.mjs:50-55`) | Defect W1-2 |
| C-16 | W2, repaint | W2 edits five existing CSS files the repaint session owns | Defect W2-5 |
| C-17 | W3 | W3-S3 and W3-S4 are called parallel but both edit `ipc.mjs`, `preload.cjs`, `main.mjs` | One worktree, S3 then S4 |
| C-18 | W3-S4, W1, W2 | W3's key-classification test fails on any unlisted `localStorage` key. W1 adds two keys, W2's baseline keys must be carried | Section 3; carry `jb-brief-seen`, `jb-brief-goals` |

### 5.2 W1 defects

| Id | Severity | Defect | Fix |
|---|---|---|---|
| W1-1 | high | One-tap Approve sends `grants: handoff.requiredGrants`. Those grants are the owner's permission for a computer-use helper to enter his profile, answers and files on the employer's site (confirmed `role-applying.js:139-160`, `workflow-applying.mjs:419-430`). The spec treats it as a formality | Decision D-1. Until answered the button is "Review" and opens Application prep |
| W1-2 | high | The app ships `playwright-core` and no browser, and sets no browser path (confirmed `server/package.json`, no match in `desktop/` or `runtime-env.mjs`). Documents are written only on a Mac that happens to hold Playwright's cache (inferred: the owner's does). "N applications are ready" can be dead in the shipped app with every test green | W1-SRV-B: `materials-pdf.mjs` looks for an installed Chrome, Chromium or Edge when no path is set (S-5). Health reports which browser was found. RC-8 makes a real PDF in the packaged stack |
| W1-3 | medium | "No LLM call" is true today only because research passes `directSource: true`, which skips the SerpApi and Gemini lanes in `job-scraper-core.mjs` (confirmed `:1485`, `:1551`, `:1709`). The spec's proof grepped four files and missed that path. Its boundary test checks import lists of files that import nothing | The test runs a full fake night with `fetch` replaced and fails on any host other than the sample employer; a second test pins `directSource: true` in `buildRoleDossier` |
| W1-4 | medium | A draft looks up employer logos by sending company names to Google, Clearbit and Wikidata (confirmed `logo_resolver.py:134-139`, `:694`). Unattended, that is the owner's target list going to third parties each night. The spec says "no new traffic in kind" | Unattended drafts use only logos already saved on this Mac (S-6). The turn-on card says what is read |
| W1-5 | medium | No test covers the one path that matters end to end: the run prepares a New role, the owner approves, the approval is accepted. The move to Researching changes the role snapshot; whether `handoff.version` survives it is unknown | Server test in W1-SRV-B: prepared New role, transition, approval with the earlier handoff version is accepted |
| W1-6 | medium | "Undo when provably safe" is not provable. The write's response shows the row after the write, so the wrong row's previous values come from the page's possibly stale copy; the undo can overwrite a newer value | No automatic undo. The incident names the row, the cells and the last values the page saw, and offers "Put back" as the owner's tap |
| W1-7 | medium | "Google Sheets cannot prevent a wrong-row write" may be too strong. Rows can carry developer metadata that moves with the row (the code already does this for manual roles, `sheets-writeback.js:740`), and the API has writes addressed by that metadata (inferred from the API reference, not run) | One-hour spike at the start of W1-S0 against a scratch Sheet. If it works, saves are addressed by row identity and the verify step stays as a second check |
| W1-8 | medium | Slices are not independent as written: S1 needs a renderer, S2 edits W2's files, the server mount edits W3's file | Section 2 split (SRV-A, SRV-B, PROV, INT) |
| W1-9 | low | The spec promises "finds roles overnight" in the program text but does not build it | Decision D-2. The turn-on card and the run log say the run works on roles already in the Sheet |

### 5.3 W2 defects

| Id | Severity | Defect | Fix |
|---|---|---|---|
| W2-1 | high | With no provider the Ready section is hidden. In the packaged app a missing or broken provider is then invisible and every W2 test (all run against a fixture provider) stays green. This is today's failure in a new place | 4.1: failed, not hidden, in the desktop app; RC-8 asserts the real provider |
| W2-2 | medium | Rule 8 says Pass writes to the job reference captured at draw time, but it dispatches `jb:role:writeback { field: "passed" }`, and that path drops the reference (confirmed `flowing-writes.js:626`, `:695`) | 4.2 |
| W2-3 | medium | `InboxItem` cannot carry what W1 produces (skipped, documents-only, review, restore) | 4.1 |
| W2-4 | medium | D3 removes the one-tap "Start researching" from the home page | Kept as a fifth action (S-7). A removal is the owner's call |
| W2-5 | medium | S2, S3 and S4 edit `today.css`, `dawn.css`, `flowing-chrome.css`, `jb-v2-legacy-hide.css`, `workflow-ui.css`, against the agreed split | All new rules, including the show and hide rules for the morning host, go in `morning.css`. Dead rules are left and listed for the repaint session |
| W2-6 | low | The fixture provider ships in the product | Accepted (the workflow fixture already ships); bounded by the 4.1 registration rule |
| W2-7 | low | No test was run; "passes unedited" is a prediction, and four test files were not read | Each slice runs the full floor before merge; the builder reads those four files first |

### 5.4 W3 defects

| Id | Severity | Defect | Fix |
|---|---|---|---|
| W3-1 | high | Shipping the window without sign-in and setup copy repeats today's failure, and the spec guards it only with a sentence | RC-9 fails the release unless `capabilities.googleSignIn === true`. No dispatch before wave 4 |
| W3-2 | medium | C3 says a smoke run never calls live ports, but the page hard-codes the worker on 8644 (confirmed: `discovery-shared-helpers.js:243` and six more files) and C3 moves only four API keys | 4.3 |
| W3-3 | medium | The setup-copy page reads all saved settings (they can hold provider keys and résumé text) and posts them to whatever loopback port the link names, on load, with no click. Any web page can send the browser to that link | The browser page shows what it found and sends only after the owner clicks "Send to the JobBored app"; it first checks the receiver answers a hello with the one-time code |
| W3-4 | medium | S1 folds two owner choices into a wave-1 slice: stopping another copy (D3) and forcing the dossier on (D7) | S1 ships without the Stop button (D-5). Forced-on is taken from the approved brief (S-2) |
| W3-5 | medium | The S2 smoke additions pass on a signed-out page: loaded, bridge present, flag true. They do not show the morning page or the dossier | RC-9 |
| W3-6 | low | The window blocks Google's script; whether `initAuth` then waits forever in the S2 interim is not covered | DOM test in W3-S2: with the bridge present and the script absent, the gate shows the browser notice within one tick |
| W3-7 | low | Google's Desktop-client rules and the 7-day Testing-mode expiry were not re-read | Builder confirms against Google's page before W3-S3 code; recorded in the PR |

### 5.5 W4 defects

| Id | Severity | Defect | Fix |
|---|---|---|---|
| W4-1 | high | Until S5 the gate drives Chromium, not the app window. After W3-S2 a release could pass while the window fails | No dispatch before wave 4; RC-9 required once a window exists |
| W4-2 | medium | The workflow's pull-request paths do not include `tests/release-check/**` or `scripts/desktop-release-check.mjs` (confirmed `desktop-mac.yml:24-28`). A later seams edit never runs the packaged check until release day | W4-S3 adds both paths |
| W4-3 | medium | Hold mode is specified inside `main.mjs` and `app-config.mjs`, which W3 rewrites in the same wave | `desktop/smoke-hold.mjs` plus its own test file; `main.mjs` gets one call |
| W4-4 | low | "Check ports" are 18580 to 18582, but `resolveSmokePorts` defaults to 18680 to 18682 (confirmed `app-config.mjs:10`). The "port in use" acceptance listens on 18580 | The driver sets the three ports explicitly |
| W4-5 | low | The per-PR source check is advisory and cannot see files missing from the bundle | Stated in the summary. The packaged check is the gate |

---

## 6. Decisions only the owner can make

| Id | Question | Options | Recommendation | Blocks | Until answered |
|---|---|---|---|---|---|
| D-1 | What does one tap on Approve allow for an application? | (a) It records every permission the form needs (profile, answers, files) when there are no open questions. (b) It never records permissions; it opens Application prep, where you tick them | (a), with the card saying exactly that: "Approve lets a helper you start fill in this form with your profile, answers and files. It stops before Submit." | One-tap Approve for applications (W1-PROV, W2-S5 text) | The button reads "Review" and opens Application prep |
| D-2 | Should JobBored also start the search at night? | (a) Not now; add it once the worker has its own Google access. (b) Build a nightly search now. (c) Never | (a). The scheduling work failed review three times on stale profile, wrong Sheet and old launchd jobs | W1-S6 only | The run prepares roles already in the Sheet and says so |
| D-3 | Create a "Desktop app" Google sign-in client and set the Google project to "In production" | An owner task of a few minutes in Google Cloud | Do it during wave 3 | The W3-S3 sign-in check and the 0.2.0 release | Code is built and tested with fakes |
| D-4 | Where does the long-lived Google sign-in live? | (a) On disk, encrypted with a key in your login keychain. (b) In memory only; sign in again after each restart | (a). It is a standing key to all your spreadsheets; (b) is the fallback if you would rather not keep one | W3-S3 completion and 0.2.0 | Built behind one store interface; (b) is wired |
| D-5 | May the app stop another running copy of JobBored when you click "Stop the other copy"? | (a) Yes: only a JobBored server, only after your click. (b) Never; it only names what to quit | (a). It changes the written rule "never kill what we didn't start" | The Stop button only | The dialog names the other copy and offers Try again and Quit |

---

## 7. Safe defaults taken (no answer needed)

| Id | Default | From |
|---|---|---|
| S-1 | Nightly work is off until "Turn on" is tapped. Caps: 8 roles, 5 document sets, fit 7 or higher, 30 minutes, at 02:00. The Mac is never woken | W1 decisions 1, 5, 6 |
| S-2 | In the app the tabbed dossier cannot be switched off by a config line. This reverses this morning's "explicit off stays off" (`95c32c95`) | Approved brief: "no hidden switches"; W3 D7 |
| S-3 | Approve moves the row from New to Researching. No new Status value, no schema change | W1 decision 4 |
| S-4 | Approve never opens the employer's page by itself. The card shows a link | Conflict C-5 |
| S-5 | The app writes PDFs with an installed Chrome, Chromium or Edge. With none, it writes no documents and says "Install Google Chrome so JobBored can create PDF files." Bundling a browser (about 150 MB more) is left for later | Defect W1-2 |
| S-6 | Unattended drafts do no third-party logo lookups | Defect W1-4 |
| S-7 | "Start researching" stays as a one-tap action on fresh roles | W2 D3; defect W2-4 |
| S-8 | Updates install on quit or on your click. No quiet install while the app is hidden | W3 D6 |
| S-9 | Sheet saves are verified from the write's own response. No hidden journal tab. No automatic undo | W1 decision 2; defect W1-6 |
| S-10 | The dossier opens as a full-page takeover; the home tab is called "Today"; "What changed" shows counts that jump; a role with a ready draft and a reply shows once, in Ready, with the reply line; "since you last looked" stays per device | W2 D1, D2, D4, D5, D6 |
| S-11 | No "use another port"; a login start is quiet (Dock icon, no window) | W3 D4, D5 |
| S-12 | Screenshots are attached to the draft release (sample data only). Packaged check on release and desktop-path PRs; source check on every PR. No skip switch | W4 decisions 1, 2, 3 |
| S-13 | One release, 0.2.0, after wave 4. No interim 0.1.x | W3 section 4 |
| S-14 | Follow-ups and let-go move into the inbox; replies stay in "Needs you today" | Approved brief; 4.1 |

---

## 8. Verification: how each wave is proven in the packaged app

Heavy builds and Playwright runs go to the M1 (`~/.agents/m1run`). Anything with a window, Dock or dialog runs on a leased virtual Mac, never the owner's desktop. Evidence (command, output, screenshots) goes in the task checkpoint.

| Wave | Automated | Packaged app | By hand |
|---|---|---|---|
| 1 | Floor. `npm run release-check` and `release-check:canary` (source). New unit tests per slice | `npm run dist:unsigned --prefix desktop`, then the existing smoke: RESULT `ok: true` with the build fingerprint. Hold mode: READY, release by stdin, by signal, by timeout; ports 18580 to 18582 empty each time | Virtual Mac: with a source checkout running, the app names it and does not show its screens |
| 2 | Floor. Source check green on the integrated branch | First gate run: `npm run release-check:packaged` on the unsigned build, RC-1 to RC-7, six screenshots reviewed by a person. PR run of "Desktop (macOS)" green; a temporary commit that removes the dossier line turns it red and skips the artifact upload; both runs linked | Virtual Mac: W3-S2 checklist (window, Dock, close hides, Cmd-Q frees ports, links open in the browser, a résumé PDF link downloads). One "Prepare now" in the packaged app with a normal HOME: health shows the PDF browser found, one real role gets documents |
| 3 | Floor. Contract test: W1's provider and W2's fixture both pass `inbox-contract.mjs`. `morning-page.spec.mjs` | Packaged check on the morning page with seams set to `morning`; no `data-morning-role` appears twice | Virtual Mac with the owner for the Google step: sign in, quit, reopen signed in. Setup copy from a browser that used 0.1.x. Timer: hour set to now, one run, one notification. Relaunch: "since earlier today", not "in the last day" |
| 4 | Floor on the top of the stack | RC-1 to RC-9. RC-8: the driver writes sample evidence into the check HOME, posts a pasted posting, and the packaged stack writes real documents that show as a card. RC-9: the journey runs in the app window. Then the signed dispatch: draft carries the screenshots and summary | Update from published 0.1.x to the draft on a virtual Mac. Owner looks at the screenshots, then publishes |

Not proven in the packaged app, said plainly: a form check that succeeds and the one-tap approval after it (both need a live employer page; they are covered by server tests with fake operations and the preview-mode journey), real Google sign-in inside CI, and writes to the real Sheet.
