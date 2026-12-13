# W1: Overnight agent and approvals inbox

Program: autopilot-20261211. Branch: `feat/autopilot-program`. One pull request for this workstream; slices below are commits inside it.

Status of every claim in this document: **verified** means the designer read the code at the cited line on 2026-12-11; **unverified** means it was not checked and the builder must check it before relying on it.

## 1. Outcome

What the owner sees, in his words:

- In the morning the first thing on the page is one sentence: "3 applications are ready. Approve, edit or skip each one." Under it, one card per role with the company, the title, how well the role fits, and the two documents JobBored wrote.
- **Approve** marks the role as in progress in the Sheet, records his permission, and opens the employer's application page with the résumé and cover letter one click away. JobBored never fills in or submits the form.
- **Edit** hands the role to him: it moves to Researching and the dossier opens on the documents.
- **Skip** hides the card and keeps the documents. Skipped roles are never prepared again unless he restores them.
- Follow-ups that are due, applications that have gone cold, and replies he owes sit in the same list with the same three choices.
- When JobBored could not finish a role, the card says why in one plain sentence and offers one next step. Nothing is shown as ready unless every check passed.
- A "Last run" line opens a readable log: what was looked at, what was prepared, what was skipped and why.
- JobBored works on his best new roles by itself once a night while the Mac app is open. If the Mac was asleep, it catches up when the Mac wakes, and the page shows the work in progress.

Hard rule, enforced in code and tests: nothing is submitted to an employer and no message is sent. The unattended run never writes to the Sheet.

## 2. Current state

All line numbers are in `/Users/emilionunezgarcia/Job-Bored/.claude/worktrees/feat-daily-brief-moves`.

### 2.1 What already exists (verified)

| Piece | Where | What it gives W1 |
|---|---|---|
| Durable job queue | `server/workflow-service.mjs:151-305` | Research, draft, form and audit jobs persist in SQLite, run 4 at a time, and a job found `running` at boot goes back to `queued` (`:294-305`). |
| Replay-safe actions | `server/workflow-service.mjs:319-358`, `server/workflow-state.mjs:51-53` | An action id is accepted once. The same id with the same body is a no-op; with a different body it is `workflow_action_conflict`. |
| Stale-result guard | `server/workflow-service.mjs:81-85`, `:257-259` | A finished job changes the role only if it still owns its reservation. A draft whose dossier changed is `superseded`. |
| Packet identity | `server/workflow-service.mjs:29-31`; `server/workflow-api.mjs:106-112` | The packet folder derives from the action id, and an existing `Packet.json` is returned instead of re-rendering. |
| Packet integrity | `server/workflow-service.mjs:109-131` | A packet counts only with exactly six files whose bytes match their recorded hashes. |
| Research | `server/role-dossier.mjs:169-228` | Reads the employer posting, refuses job-board links (`:6`, `:197`, `:210`), refuses a different role or employer (`:214`), marks closed postings (`:219-227`). The dossier version is a content hash (`:160`), so re-reading an unchanged posting yields the same version. |
| Draft and audit use no LLM | `server/workflow-api.mjs:106-143`; grep for `llm|generateContent|openai|anthropic|gemini|fetch(` across `server/workflow-office*.mjs`, `server/workflow-editorial*.mjs`, `server/role-dossier.mjs`, `server/workflow-applying.mjs` returned nothing | Overnight drafting costs CPU and a Chromium print, not tokens. |
| Approved evidence only | `server/workflow-api.mjs:28-70` | Drafts read `~/.jobbored/profile/editorial-content.json`, `editorial-claims.json`, `JobBored-Office-V3-Style.md`. Missing sources are `approved_evidence_missing` (422). |
| Approval gate | `server/workflow-state.mjs:330-348`; `server/workflow-applying.mjs:514-560`; `server/workflow-service.mjs:332-338` | Approval needs stage Researching, a `ready-for-review` handoff, a verified audit, no active jobs, intact files, and unchanged evidence. The server has no code that submits anything. |
| Handoff | `server/workflow-applying.mjs:440-511` | Says exactly why a role is not ready (`form-blocked`, `waiting-for-draft`, `stale-audit`, `needs-file-selection`) and lists `ownerDecisions`. |
| Dossier switch is on in the app | `dev-server.mjs:988-992`; `scripts/lib/runtime-env.mjs:184-188` | The desktop dashboard sets `roleWorkflowEnabled` true unless the owner set it, and the API mounts the workflow. This was merged in PR #183. |
| Follow-up, reply, let-go rules | `today-data.js:262-330`, `:455-470`, `:409-420`; `dawn-data.js:676-714`; `dawn.js:528-625` | The ranking, the "Done" write (last contact today, follow-up in 7 days) and the cold-application rule already exist. |
| Atomic stage move | `sheets-writeback.js:848-927` | A stage move that involves Researching is one `spreadsheets.batchUpdate` with a receipt marker, replayed through the browser outbox (`role-workflow.js:150-189`, `:229-271`). |
| First-draft input | `role-case.js:1412` | `{ audience: "job", style: "office-v3", dossierVersion }`. |
| Preview fixtures | `role-workflow-fixture.js:1-40`; `server/workflow-preview-fixture.mjs` | A synthetic Sheet and a synthetic employer site, already used by the dossier preview. |

### 2.2 What is missing (verified)

1. **Nothing starts work without a click.** Every workflow action is created by the browser outbox (`role-workflow.js:365-418`). Nothing in `server/` or `desktop/` posts to `/api/workflow/actions`.
2. **Work is locked to stage Researching.** `canDraft` (`server/workflow-state.mjs:167-169`) and `requireResearching` (`:219-223`) refuse a role at New. The stage only becomes Researching through a browser Sheet write.
3. **Research does not lead to a draft, and a draft does not lead to checks.** The owner's clicks make each hop.
4. **No list of what is ready.** `GET /api/workflow/roles` (`server/workflow-api.mjs:194`) returns every role with no "ready", no counts, no skip.
5. **No timer in the Mac app.** `desktop/main.mjs` has no `powerMonitor`, no interval and no scheduler (grep: the only timers are the updater and the supervisor).
6. **The server cannot see the Sheet.** The workflow API never reads it. The worker can, but only with a Google credential file that is still an open owner step (`docs/DISCOVERY-STREAMLINE-PLAN.md:222`).
7. **Sheet writes are check, then write.** `guardUpdates` re-reads the row (`sheets-writeback.js:246-298`), then a second request writes by row number (`:314-333`, `:381-432`). If rows shift between the two, the write lands on another role.
8. **Today's one-tap writes skip that guard entirely.** `flowing-writes.js:553-565` resolves a row from a link map (`:429-459`) and writes with a plain `PUT` (`:252-274`).

### 2.3 Corrections to the mapper's findings

- "Whether roleWorkflowEnabled is set true by the app's served config today" is answered: yes (`dev-server.mjs:992`).
- The Brief's let-go flow is on this branch (`dawn.js:528-625`), so W1 reuses it instead of rebuilding it.
- Pipeline column X "Approval Status" (`schemas/pipeline-row.v1.json`, id `approvalStatus`) belongs to an older apply flow. W1 does not read or write it.

## 3. Design

### 3.1 The five decisions that shape everything

1. **The unattended run never writes to the Sheet.** It prepares roles in local state only. Every Sheet change happens when the owner taps a button, with the page open. This removes the largest risk the brief names (unattended writes) instead of defending against it.
2. **Prepared roles stay New in the Sheet.** The workflow gains one explicit "prepared ahead" mark so research, drafting and checks can run for a New row. Approval and receipts keep requiring stage Researching, so the run cannot approve anything even by mistake.
3. **The server learns about rows from the page, not from Google.** Each time the dashboard loads the Sheet it sends a compact list of rows to the local API. The run works from the latest list. No new credential, and the browser/worker/Sheet boundary stays as it is.
4. **The run is a reconciler, not a script.** It looks at each chosen role's saved state and queues the next missing step with a fixed action id. Running it twice, or crashing halfway, repeats nothing.
5. **The Mac app decides when; the local API decides what.** The timer holds no state. The API claims a night with one database row. There are no claim files and no launchd jobs.

### 3.2 Workflow change: prepare ahead

Files: `server/workflow-state.mjs`, `server/workflow-types.d.mts`, `server/workflow-service.mjs`.

- Add action type `prepare` to `TYPES` (`workflow-state.mjs:19`) and to `ActionType` (`workflow-types.d.mts:3`). Input: `{ runId: string }` (120 characters at most).
- Add `prepare: null | { runId: string, at: string }` to `StoredRole`. `newRole` sets it to `null`.
- New helper `workable(role)`: `role.stage === "Researching" || (role.stage === "New" && Boolean(role.prepare))`.
- `canDraft` and `requireResearching` use `workable(role)`. Their error text is unchanged.
- `case "prepare"`: if the stage is neither New nor Researching, throw `workflow_stage_changed`. Otherwise set `role.prepare` if it is null, and call `beginJob(role, "research", action, now)` only when `role.dossier?.status !== "ready"`.
- `case "transition"`: when the role moves to anything other than Researching, also set `role.prepare = null`. When it moves New to Researching, skip the automatic research if `role.prepare && role.dossier?.status === "ready"`, so approving a prepared role does not throw its documents away.
- `case "dismiss"`: also set `role.prepare = null`.
- `approval`, `receipt` and `recorded` are **not** changed. They still require `role.stage === "Researching"` (`:333`, `:343`) or Applied (`:350`).
- `workflow-service.mjs` returns two more methods: `verifyPacket(sheetId, roleId)` (wraps `verifiedPacket`, `:117`) and `evidenceVersion(sheetId, roleId)` (wraps `operations.activeEvidenceVersion`).

The browser client is not changed for New rows: `role-workflow.js:392-393` keeps refusing the owner's own draft or research clicks until the row is Researching. Only the server-side run prepares New rows.

### 3.3 The run

Files (all new): `server/autopilot-plan.mjs` (pure), `server/autopilot-store.mjs`, `server/autopilot.mjs`, `server/autopilot-api.mjs`. Mounted from `server/index.mjs` right after `workflowService` is created (`:401-403`), only when it is not null. Closed before `workflowService.close()` (`:1536`).

**Rows.** The page sends `PUT /api/autopilot/candidates` after each `jb:data:loaded` (`sheets-read-load.js:399`), when `JBRoleWorkflow.enabled()` and the list changed. One entry per row that has a role id (`role-workflow.js:84-90`): `roleId, title, company, url, stage, fitScore, favorite, dateFound, dismissed, location, source`. At most 2,000 rows. The server replaces the stored list for that Sheet and records when it arrived.

**Which roles qualify.** A row qualifies when all of these hold:

- stage New or Researching, not dismissed;
- its link is `http(s)` and not a job board (reuse the `AGGREGATOR` test from `server/role-dossier.mjs:6`; export it);
- Fit Score is a number at or above the threshold (rows with no score do not qualify);
- the workflow has no current packet with checks already done for it;
- the owner has not skipped it, sent it back to New after work was done, or set the dossier decision to hold or pass;
- none of its job slots is busy with the owner's own action;
- it has not already failed in two earlier runs with the same link.

**Order.** Researching rows first (the owner already chose them), then New rows by Fit Score, highest first. Ties: favorite first, then newest Date Found, then role id.

**Caps per run (defaults; see open decision 5).**

| Limit | Default | Allowed range |
|---|---|---|
| Roles chosen | 8 | 1 to 20 |
| Documents written | 5 | 0 to 10 |
| Fit Score threshold | 7 | 0 to 10 |
| Working time | 30 minutes awake | 5 to 60 |
| Roles in progress at once | 2 | fixed |
| Age of the row list | 72 hours | fixed |

Working time is counted in reconciler ticks, so time the Mac spent asleep does not use it up. The limit of 2 in progress leaves half of the queue's 4 slots for the owner.

**Spend ceiling.** The run makes no LLM call. It may import only the workflow service; a test fails the build if any `server/autopilot*.mjs` file imports `llm-config`, `materials-drafter`, `materials-pipeline` or `materials-outreach`, or calls `/api/applications`. Network use per role is what a manual click already does: the posting fetch, the application-form fetch, and the employer logo lookup (`server/workflow-api.mjs:122`).

**Steps per role.** Every tick (5 seconds while a run is active) the reconciler reads the role and does the first thing that applies:

| Saved state | What the run does | Action id |
|---|---|---|
| No `prepare` mark | `prepare` | `ap.<runId>.<key>.prepare` |
| Research queued or running | wait | |
| Dossier not ready | outcome `needs_you` with the dossier's reason | |
| Dossier ready, no current packet, drafting allowed | `draft` with `{ audience: "job", style: "office-v3", dossierVersion }` | `ap.<runId>.<key>.draft` |
| Draft queued or running | wait | |
| Draft failed | outcome `needs_you` with the job's error | |
| Current packet, no open Applying attempt | `applying` | `ap.<runId>.<key>.check` |
| Form or audit queued or running | wait | |
| Handoff `ready-for-review` | outcome `ready` | |
| Audit verified, form blocked | outcome `documents_ready` | |
| Anything else | outcome `needs_you` with the handoff detail | |

`<key>` is the first 16 hex characters of `sha256(sheetId + "\0" + roleId)`. `runId` is `night-YYYY-MM-DD` or `manual-<uuid>`. Because ids are fixed per run, role and step, a repeated tick, a restart or a second POST re-sends the same ids and the service answers "duplicate".

Other outcomes: `researched` (drafting was off or its cap was reached), `left_alone` (the stage left New/Researching, or the owner's own action holds a job slot), `not_reached` (working time ran out), `failed` (an unexpected error; logged with its code).

If a draft action is refused with `workflow_dossier_changed`, the run re-reads the role and tries once more with id `.draft2`. No other step is retried inside a run.

"Drafting allowed" means: slice S4 is present, the documents cap is not reached, approved evidence exists (`evidenceVersion` is not null), and the PDF engine started (`probePdfBrowser`, `server/materials-pdf.mjs:70`, run once per run before the first draft). When evidence or the PDF engine is missing, the run still researches, writes no documents, and says so in the log.

**Action types the run may send:** `prepare`, `draft`, `applying`. Nothing else. A test asserts that the module never builds `approval`, `receipt`, `recorded`, `transition`, `dismiss`, `decision`, `answers` or `cancelApplying`.

### 3.4 Durable state

File: `<JOBBORED_WORKFLOW_DIR>/autopilot.sqlite`, opened by `server/autopilot-store.mjs` with `node:sqlite`, WAL, file mode 0600 inside the existing 0700 folder. It is a separate file so `workflow-store.mjs` and its schema are untouched. It exists only inside the API process that already holds the workflow owner slot (`workflow-store.mjs:53-64`), so there is one writer.

| Table | Columns | Purpose |
|---|---|---|
| `runs` | `run_id` PK, `slot_key` UNIQUE nullable, `trigger`, `sheet_id`, `state`, `limits` JSON, `selection` JSON, `ticks_used`, `started_at`, `finished_at`, `summary` JSON | One row per run. `slot_key` is the night claim. |
| `run_roles` | `run_id`, `role_id`, `outcome`, `detail`, `finished_at`, PK (`run_id`, `role_id`) | Final outcome per role. Steps are not stored; they are read from the workflow. |
| `events` | `seq` PK autoincrement, `run_id`, `at`, `level`, `role_id`, `code`, `message` | The run log. |
| `candidates` | `sheet_id`, `role_id`, `row` JSON, PK (`sheet_id`, `role_id`) | Latest row list. |
| `meta` | `key` PK, `value` | `latest_sheet_id`, `candidates_at:<sheet>`, `settings`. |
| `decisions` | `sheet_id`, `item_id`, `decision`, `basis`, `decided_at`, PK (`sheet_id`, `item_id`) | Skip and restore for application items; "use these documents" approvals. |

Idempotency rules:

- **One run per night.** `POST /api/autopilot/runs` with `trigger: "nightly"` inserts with the `slot_key`. A second insert for the same key returns the existing run. A key older than the newest claimed key returns `skipped: "older_night"`, so a clock set backwards cannot repeat a night.
- **The night key is fixed when claimed.** Nothing recomputes it later, so a run that crosses midnight stays in its night.
- **A crash resumes.** At boot, a run in state `running` whose `slot_key` is still the current night continues. An older one is closed as `timed_out` with the message "The app closed before this finished." Jobs it had queued still finish in the workflow queue and still appear in the inbox.
- **Nothing is claimed until the API answers.** If the API is down, the timer's POST fails and it asks again a minute later. There is no "released" or "spent" bookkeeping to get wrong.

Settings live in `meta.settings`: `{ nightly: boolean, hour: 0-23, maxRoles, maxDrafts, fitThreshold, activeMinutes }`. Default `nightly` is `false` until the owner turns it on (open decision 1). They are user preferences for unattended behavior, shown in the page; they are not UI feature flags.

### 3.5 Scheduler

File (new): `desktop/autopilot-timer.mjs`, Electron-free, with injected `now`, `fetch`, `setInterval`, a supervisor snapshot reader and a power-event emitter, in the style of `desktop/supervisor.mjs`. Wired in `desktop/main.mjs` after `supervisorReady` (`:331`). Not wired in smoke mode.

- **When it checks:** at startup, every 60 seconds, and on `powerMonitor` `resume` and `unlock-screen`.
- **What "tonight" is:** the local calendar date of (now minus `hour` hours), default hour 2. A run is due once now is past 02:00 and stays due until the next night starts. So a Mac that slept through 02:00 runs when it wakes, whenever that is, and at most once.
- **Only this app's own API:** it posts only when `supervisor.snapshot().api.state === "running"` (a child this app spawned, `desktop/supervisor.mjs:330`). It never posts when the state is `attached` or `conflict`. This is the rule the earlier scheduling review required (finding v2-B1).
- **What it sends:** `POST http://127.0.0.1:<api port>/api/autopilot/runs` with `{ trigger: "nightly", slotKey }`. It keeps the answer for that night in memory and stops asking, except after `skipped: "off"`, where it asks again every 15 minutes.
- **Mac asleep:** nothing runs. JobBored does not wake the Mac (open decision 6).
- **App closed:** nothing runs. The next launch catches up through the startup check.
- **Quit, update or restart mid-run:** the existing `before-quit` path stops the API; the run resumes at the next start (3.4).
- **When a run ends:** the timer polls `GET /api/autopilot/runs/:id` every 15 seconds while a run is active. On a terminal state with one or more ready roles it shows one macOS notification ("3 applications are ready to review.") and adds a line to the tray menu ("Last run: 3 ready, 1 needs you"). Clicking either opens JobBored.
- **Old background helpers:** the run does no search and no Sheet write, so an old launchd job cannot make it double-fire. No launchd file is created or read by this workstream.

The page also has a **Prepare now** button (`POST /api/autopilot/runs` with `trigger: "manual"`), which works under `npm start` with no Mac app.

### 3.6 Inbox data model

There are two layers because only the browser can see the Sheet.

**Server projection** (`server/inbox-model.mjs`, pure): one entry per workflow role that has something to decide, built from `service.list(sheetId)`, the `decisions` table, `service.evidenceVersion` and `service.verifyPacket`.

```
ServerItem {
  itemId: "application:" + roleId
  roleId, title, company, url
  phase: "working" | "researched" | "drafted" | "checked" | "blocked"
  readiness: "application" | "documents" | null
  problem: null | { code, message, step: "research" | "draft" | "check" | "evidence" | "files" }
  origin: "overnight" | "you"          // role.prepare present or not
  runId, preparedAt
  fit: { backed, gaps, total }          // from dossier.matches, dossier.gaps, dossier.requirements
  packet: null | { version, edited: boolean, files: [{ id, kind, format, url }] }
  handoff: null | { status, version, destination, requiredGrants, ownerDecisions }
  approval: null | { version, approvedAt }
  decision: null | { decision, basis, decidedAt }
  intact: boolean                       // all six files still match their hashes
}
```

A role appears when it has a packet, or has a `prepare` mark, and has no receipt and no decision of pass.

**Browser model** (`inbox-data.js`, `window.JBInbox`, pure builder plus a small store): joins server items to live rows and adds the three kinds only the Sheet can produce.

```
InboxItem {
  id, kind: "application" | "follow-up" | "let-go" | "reply"
  state: "working" | "ready" | "edited" | "approved" | "skipped" | "failed"
  group: "ready" | "needsYou" | "working" | "done" | "skipped"
  jobRef            // sheets-writeback jobRefAt(), captured when the model is built
  title, company, headline, detail
  origin, readiness, fit, documents, destination, problem
  actions: { approve, edit, skip, restore?, retry?, undo? }   // each { label, enabled, why }
}
```

Item ids: `application:<roleId>`; `follow-up:<identity>`, `let-go:<identity>`, `reply:<identity>`, where identity is the row key `sheets-writeback.js:61-69` already uses.

**State of an application item**, first match wins:

| State | When |
|---|---|
| not shown | the row is gone, dismissed, or its stage is not New or Researching; or the role has a receipt |
| skipped | a `skipped` decision exists |
| working | a research, draft, form or audit job is queued or running |
| failed | research blocked; draft failed; files no longer intact; packet older than the dossier or than the approved evidence; audit not verified |
| approved | `approval.version === handoff.version`, or an `approved` decision whose basis is the current packet version |
| edited | ready, and `packet.edited` (the packet came from the owner's revision, `role.packet.revision`) |
| ready | current packet and either a `ready-for-review` handoff (`readiness: "application"`) or a verified audit with a blocked form (`readiness: "documents"`) |

**People kinds** come from existing engines, read with a new `includeClaimed` option so the inbox sees rows it will later hide from the other surfaces:

| Kind | Source | State |
|---|---|---|
| follow-up | `JobBoredToday.data.getTodayQueue()` items with reason `follow-up` or `due` | ready |
| reply | same, reason `reply` | ready, group `needsYou` |
| let-go | `JobBoredDawn.data` cold-application list (`dawn-data.js:689`) | ready; no action offered when the row is a duplicate (`:707-709`, the `duplicate` field) |

**Groups.** `ready`: applications ready or edited with `readiness: "application"` and no `ownerDecisions`, follow-ups, let-go. `needsYou`: replies, failed applications, documents-only applications, applications with `ownerDecisions`, Sheet-save incidents (3.10). `working`, `done` (approved this session or today), `skipped`.

**The headline counts only `ready` applications that can be approved in one tap.** Documents-only and failed roles are counted on their own lines, so "3 ready" never includes a role that needs work.

Skips for people kinds mean "not today" and live in `localStorage` (`jobBored:inbox:skip:v1:<sheetId>`, item id to local date). Skips for applications live on the server, because the run must also respect them.

### 3.7 API

All routes are registered only when the workflow service is mounted, so they inherit its rule: loopback host and an explicit state folder (`server/workflow-api.mjs:166-171`). They sit behind the API's existing Host check, origin check and rate limiter (`server/index.mjs:284-399`). Every response sets `Cache-Control: no-store`. Errors use the workflow shape `{ error, code }`.

| Route | Body or query | Answer |
|---|---|---|
| `GET /api/inbox?sheetId=` | | `{ contract: "job-bored-inbox.v1", generatedAt, sheetId, items: ServerItem[], run: { active, last } }` |
| `POST /api/inbox/decisions` | `{ sheetId, itemId, decision: "skipped" \| "restored" \| "approved", basis }` | `{ decision }`. Upsert; `restored` deletes the row. |
| `PUT /api/autopilot/candidates` | `{ sheetId, rows[] }` | `{ stored, receivedAt }` |
| `POST /api/autopilot/runs` | `{ trigger: "nightly", slotKey }` or `{ trigger: "manual", sheetId }` | `201 { run }` created, `200 { run }` existing, or `200 { skipped, reason }` |
| `GET /api/autopilot/runs?limit=` | | `{ runs: RunSummary[] }` newest first |
| `GET /api/autopilot/runs/:id` | | `{ run, roles[], events[] }` |
| `POST /api/autopilot/runs/:id/stop` | | `{ run }`. The run queues nothing more; jobs already queued finish. |
| `GET /api/autopilot/settings` | | `{ settings, bounds }` |
| `PUT /api/autopilot/settings` | partial settings | `{ settings }`; out-of-range values are 400 |
| `GET /api/autopilot/health` | | `{ ok, contract: "job-bored-autopilot.v1", nightly, evidence: "ok" \| "missing", pdfEngine: "ok" \| "unavailable" \| "unchecked", candidatesAt }` |

`skipped` reasons: `off`, `older_night`, `no_rows` (the page never sent a list), `stale_rows` (older than 72 hours), `nothing_to_do`, `already_running`.

A manual run while another run is active returns the active run. One run at a time.

### 3.8 What each button does

All writes go through the verified save in 3.10. Each handler runs inside `JBRoleWorkflow.withLock(sheetId + ":" + roleId)` (`role-workflow.js:331-336`).

**Application, ready for one tap** (`readiness: "application"`, no `ownerDecisions`). Button: "Approve".

1. If the row is New, move it to Researching with `JobBoredPipelineTransitionAdapter.move({ jobKey, jobRef, fromStage: "new", toStage: "researching", source: "inbox", announce: false })` (`pipeline-transition-adapter.js:376`). This is the existing atomic write with a receipt.
2. Wait for the workflow to show stage Researching (`JBRoleWorkflow.sync()`, 10 seconds at most).
3. Send `approval` with `{ version: handoff.version, grants: handoff.requiredGrants }` and the fixed action id `inbox-approve-<first 32 hex of sha256(sheetId, roleId, handoff.version)>`. `JBRoleWorkflow.request` gains an optional `options.actionId` for this (`role-workflow.js:115-118`, `:410`). A double tap is a duplicate, not a second approval.
4. The card becomes `approved` and shows "Open the application" (a link to `handoff.destination`) and the files: "Save résumé (PDF)", "Save cover letter (PDF)", with Word versions under "Other formats". Links use the packet file URLs with `download=1` (`server/workflow-api.mjs:197-207`).
5. In the Mac app, the application page opens by itself through the W3 bridge (section 6). In a browser tab the owner clicks the link, because a browser blocks a window opened after a wait.
6. The card keeps one line: "When you have submitted it, record it in the dossier." Recording the submission stays the dossier's existing flow (`role-workflow.js:420-448`).

If any step is refused, the card becomes `failed` with the server's own sentence (for example "The active résumé or claim ledger changed. Refresh the dossier and draft a current packet.") and nothing is retried silently. If step 1 succeeded and step 3 failed, the role is Researching with its documents intact, and the dossier shows the same reason.

**Application with open questions** (`ownerDecisions` not empty). Button: "Review". Same as Edit, opening the Application prep tab.

**Application, documents only** (`readiness: "documents"`). Button: "Use these documents". Step 1 as above, then `POST /api/inbox/decisions` with `approved` and the packet version as basis, then the same file links and a link to the posting. The card says: "JobBored could not read the application form, so check its questions yourself." No workflow approval is recorded, because the handoff is not ready.

**Edit** (any application). Move the row to Researching if it is New, then open the dossier on Resume & letter (`data-case-tab="drafts"`). From there the existing revision flow applies (`role-case.js:1424-1455`). The card stays in the list as `edited` once new documents exist, and can be approved when their checks pass.

**Skip** (application). `POST /api/inbox/decisions` with `skipped`. No Sheet write. Documents are kept. "Restore" brings it back.

**Follow-up.** Approve is "Done": one verified save that sets Last contact (R) to today and Follow-up Date (P) to today plus 7 days, expecting P to still hold the date the card showed. This is the same pair of writes Today's Done makes (`today-data.js:409-420`). Edit is "Later": pick 2 days or a week; one save to P. Skip hides it for today.

**Reply.** Approve is "I answered": the same pair of writes. Edit is "Open": the dossier. Skip hides it for today.

**Let go.** Approve is "Let it go": first `sheetsWrite.checkRow(ref, { M: "Applied", P: "" })`, then the canonical Passed move through the adapter, with Undo for the rest of the session (the same rule as `dawn.js:528-625`). Edit is "Keep waiting": sets a follow-up 14 days out. Skip hides it for today.

No button sends a message. Drafting follow-up messages is out of scope (section 10).

### 3.9 What the owner sees when something failed

Rules:

1. **Ready means every check passed.** A card is `ready` only when the packet is current for its dossier and for the approved evidence, the six files match their hashes, the audit is `verified` with `ownerWording` recorded, and (for one-tap approve) the form check passed.
2. **Only approved evidence.** If the three profile files are missing, the run writes no documents. It never falls back to the older LLM drafter and never invents a claim. The existing audit checks every claim span against approved evidence (`server/workflow-office.mjs:313`).
3. **The engine's own reason is shown.** Cards show the dossier's `reason`, the job's `error` or the handoff's `detail`, which are already written in plain language.
4. **Stale is failed.** If the posting or the evidence changed after the documents were written, the card says so and offers "Refresh the documents" (Edit). It never offers Approve.
5. **No silent retry.** A failed step is not retried in the same run. A later run retries a role only when the dossier marked the failure retryable, and at most twice per link.
6. **Honest counts.** See the headline rule in 3.6.

Card text per case:

| Case | Sentence | One action |
|---|---|---|
| Job-board link | "This lead points at a job board. Add the employer's own link." | Open role |
| Posting unreadable | the dossier's reason | Open role |
| Different role or employer | the dossier's reason | Open role |
| Posting closed | "The employer lists this posting as closed." | Open role |
| No approved résumé facts | "JobBored has no approved résumé facts to write from, so it wrote nothing." | Open Profile |
| PDF engine did not start | "JobBored could not create the PDF files. Details are in the log." | Try again |
| Fact check not passed | "The fact check found wording it could not back up." | Review |
| Posting or evidence changed | "The posting or your résumé facts changed after these documents were written." | Refresh the documents |
| Files changed on disk | "The saved files changed. Create them again before using them." | Refresh the documents |
| Sheet save refused | the save's own reason (3.10) | Refresh |

### 3.10 Sheet write strategy: verified save

Goal: a save can never silently land on another role's row, and a save that would is undone or reported exactly.

Google Sheets has no "write only if this cell still equals X". What it documents (checked 2026-12-11 against the v4 reference):

- `spreadsheets.values.batchUpdate` skips `null` values, and with `includeValuesInResponse: true` returns "all values in the requested range" after the update.
- `spreadsheets.batchUpdate` applies its requests together or not at all, and with `includeSpreadsheetInResponse`, `responseRanges` and `responseIncludeGridData` returns the spreadsheet "after updates were applied".

So one request can both write a few cells of a row and return that whole row as it stood when the write was committed. The save uses that:

1. **Check** (as today): `resolveTargets` re-reads the row by identity and refuses a missing or duplicated row (`sheets-writeback.js:137-195`).
2. **Compare** (new, optional): the caller may pass `expect`, a map of column to value. If the row read in step 1 differs, the save is refused with code `changed` and "It changed in your Sheet, so nothing was saved."
3. **Write the row, read it back in the same request** (new): send `Pipeline!A<row>:Z<row>` with `null` everywhere except the cells to change, `includeValuesInResponse: true`, `responseValueRenderOption: "FORMATTED_VALUE"`, and the same `valueInputOption` the caller uses today.
4. **Verify** (new): apply `rowMatchesTarget` (`:124-134`) to the returned row. If it is the right role, the save is done, and the returned row replaces the local copy.
5. **If it is the wrong role:** the write landed on another row. Find that role in the loaded data by the identity in the returned row. If exactly one loaded role matches and every tracked cell the save did not touch (M, N, O, P, R, S, W) still equals its loaded value, put the touched cells back with this same verified save, addressed to that role. Then report: "Your Sheet changed while saving. Nothing was changed. Refresh, then try again." If the other role cannot be identified or had changed since it was loaded, do not guess: show a lasting error that names the company and title, the columns and the values written, with "Open the Sheet", and keep it in the inbox's `needsYou` group until dismissed (`localStorage` key `jobBored:writeIncident:v1`).
6. The original save is never retried automatically after step 5.

Where it applies:

- **Guarded value writes**: the guard paths of `updateSheetCell` (`:320-332`) and `updateMultipleCells` (`:397-411`) call the new shared `commitRows`. Callers and their messages do not change. Unguarded writes are untouched.
- **Stage moves** (`applyWorkflowTransition`, `:848-927`; the write is at `:900-904`): add `includeSpreadsheetInResponse: true`, `responseRanges: ["Pipeline!A<row>:Z<row>"]`, `responseIncludeGridData: true`, and verify the returned row's B, C and E cells the same way. On a wrong row, also settle the outbox entry as `rejected` (`role-workflow.js:164-174`) so the workflow never hears of the move, and delete the receipt marker and any role-id marker the request created.
- **New entry points**: `sheetsWrite.commitRow(ref, { set, expect, valueInputOption })` and `sheetsWrite.checkRow(ref, expect)`, both exported at `:1930`.
- **Today's bus writes**: `flowing-writes.js` `writeColumn` (`:553-565`) calls `commitRow` when `JobBoredApp.sheetsWrite` is present, passing `RAW` so stored values keep their current form, and keeps its old path only when the app module is absent.

What this does and does not close, stated plainly:

- Closed: a wrong-row write goes unnoticed. Every guarded save now proves which role it changed.
- Reduced: the gap between check and write is no longer the danger, because the proof comes from the write itself.
- Not closed: prevention. A row shift in the instant between check and write can still hit the wrong row; it is then detected, and undone when that can be proven safe. Whether Google's response is read in the same instant as the write is committed is **unverified** (the reference says "after updates were applied"). Open decision 2 offers a stronger and heavier option.

The run adds no pressure here, because it never writes to the Sheet (3.1).

### 3.11 Privacy and security

- Every new route is on the loopback API only, inside the existing Host, origin and rate checks. Add tests that a request with a foreign `Host` or `Origin` is refused on each new route.
- New data on disk: the row list and run log in `~/.jobbored/workflow/autopilot.sqlite` (0600 in a 0700 folder). It holds titles, companies, links and scores, which the workflow store already holds per role.
- New outbound traffic: none in kind. The run makes the same requests a manual click makes (posting, application form, employer logo), through the same `validateScrapeTarget` and `safeFetch` guards (`server/workflow-applying.mjs:3`, `server/role-dossier.mjs:2`). It makes them without the owner watching, to at most 8 employers a night. No LLM, no analytics, no remote logging.
- The form check only reads the form (`inspectWorkflowForm`, `server/workflow-applying.mjs:221`). It posts nothing.
- No credential is added. No Google token is stored by the server.
- The candidate list accepts only the fields named in 3.3, with length limits, and treats every value as data.

### 3.12 Observability

- **Run log**: the `events` table. One line per decision, in plain words: "Chose 6 of 41 new roles (fit 7 or higher).", "Skipped 3 roles that point at job boards.", "Northwind Studio, Growth Analyst: documents ready.", "Cedar Relay: could not read the posting (the page did not load).", "Stopped after 30 minutes of work; 2 roles not reached."
- **In the page**: a "Last run" line in the inbox header (time, counts), which opens the log for that run and a list of the last 7 runs.
- **In the log files**: each event is also printed as `[autopilot] …`, which the Mac app already captures per service (`desktop/main.mjs:316`). "Open logs" in the menu reaches it.
- **Health**: `GET /api/autopilot/health` (3.7) tells W4 and the owner whether evidence and the PDF engine are available.

### 3.13 Page structure

Files: `index.html`, `inbox-data.js`, `inbox.js`, `inbox.css` (all three new files at the repository root, so `desktop/scripts/stage.mjs:25` bundles them and the dev server's root allowlist serves them).

- `index.html`: add `<section data-region="inbox" id="region-inbox" aria-label="Ready for you"></section>` immediately before the Today region (`:365`). Add `<link rel="stylesheet" href="inbox.css" />` after `today.css` (`:218`). Add `<script src="inbox-data.js" defer></script>` and `<script src="inbox.js" defer></script>` after `pipeline-transition-adapter.js` (`:281`). Both resolve `sheetsWrite` at call time, because `sheets-writeback.js` loads later (`:1490`).
- New class names only, all prefixed `jb-inbox`. `inbox.css` holds layout only (stack, spacing, wrapping) using existing tokens. The repaint session owns the look.
- Stable hooks for tests and W4: `[data-region="inbox"]`, `[data-inbox-count="ready"]`, `[data-inbox-item]` with `data-kind` and `data-state`, `[data-inbox-action="approve|edit|skip|restore|retry|undo"]`, `[data-inbox-run]`, `[data-inbox-prepare-now]`, `[data-inbox-nightly]`.
- Text is plain: "Ready for you", "Needs you", "Working on it", "Done", "Skipped", "Prepare now", "Last run".
- No feature flag. The application kind appears when `JBRoleWorkflow.enabled()` is true, which is the existing condition for the dossier itself. People kinds appear whenever the page has rows.
- First use: one card in the header, "Prepare applications while you are away? JobBored reads the postings for your best new roles and writes a résumé and cover letter for each, using only your approved résumé facts. It never submits anything and never changes your Sheet." Buttons: "Turn on", "Not now". After that a small switch shows the state.

## 4. Slices

Each slice is a commit set that passes its own checks. Run from the repository root unless a command says otherwise. Floor checks for every slice: `npm run lint:repo`, `npm run typecheck:repo`, and the named test files.

### S0. Verified Sheet saves

Outcome: every guarded save proves which role it changed; Today's one-tap writes use the same path.

Files: `sheets-writeback.js`, `flowing-writes.js`, `tests/holes-sheets-fake.mjs`, `role-workflow-fixture.js`, new `tests/sheets-verified-save.test.mjs`, new `tests/flowing-writes-verified-save.test.mjs`.

Work:
1. Add `commitRows`, `commitRow` and `checkRow` as in 3.10. Route the two guard paths and `applyWorkflowTransition` through the verification.
2. Teach both fakes to honor `null` cells, `includeValuesInResponse`, and (for `:batchUpdate`) `includeSpreadsheetInResponse` with `responseRanges`. Add a hook that shifts rows between a read and the next write.
3. Route `flowing-writes.js` `writeColumn` through `commitRow` when the app module is present.

Acceptance:
- `npm test -- tests/sheets-verified-save.test.mjs` passes and covers: right row; row moved before the check (found again); row deleted (refused); duplicate (refused); `expect` mismatch (refused, nothing written); row shifted after the check with the other role provably unchanged (restored, caller gets `ok: false`); same with the other role changed (not restored, incident recorded with company, title, columns and values); stage move on a wrong row (outbox entry rejected, receipt marker removed).
- `npm test -- tests/flowing-writes-verified-save.test.mjs` passes: a follow-up "Done" from Today goes through `commitRow` and is refused when the row is gone.
- Existing files still pass: `tests/role-writeback-bridge.test.mjs`, `tests/dawn-brief-moves.test.mjs`, `tests/holes-board-dawn-today.test.mjs`, `tests/workflow-board.test.mjs`, and every `tests/holes-sheets-*.test.mjs`.
- A reviewer can read one request in the test log that both writes and returns the row.

Depends on: nothing. Size: medium.

### S1. Inbox from work the owner already started

Outcome: roles the owner drafted and prepared by hand appear as "ready" with Approve, Edit and Skip. Useful with no timer and no run.

Files: `server/workflow-service.mjs` (two new methods), new `server/inbox-model.mjs`, new `server/autopilot-store.mjs` (the `decisions` and `meta` tables only), new `server/autopilot-api.mjs` (the two `/api/inbox` routes and `/api/autopilot/health`), `server/index.mjs`, `role-workflow.js` (`options.actionId`), new `inbox-data.js`, new `inbox.js`, new `inbox.css`, `index.html`, new tests `tests/inbox-model.test.mjs`, `tests/inbox-api.test.mjs`, `tests/inbox-data.test.mjs`, `tests/inbox-dom.test.mjs`.

Acceptance:
- `npm test -- tests/inbox-model.test.mjs`: one case per row of the state table in 3.6, including "packet older than evidence is failed, never ready" and "a role with a receipt is not shown".
- `npm test -- tests/inbox-api.test.mjs`: routes are absent when `JOBBORED_WORKFLOW` is unset; a foreign `Host` is refused; a skip survives a service restart; `restored` removes it.
- `npm test -- tests/inbox-dom.test.mjs` (jsdom, with `role-workflow-fixture.js`): with one role at `ready-for-review`, the region shows "1 application is ready", Approve sends exactly one `approval` action whose id starts with `inbox-approve-`, a second click sends none, and the card shows the application link and two file links. With `ownerDecisions` present the button reads "Review". With a blocked form the button reads "Use these documents" and no `approval` is sent.
- With the API stopped, the region shows "JobBored's local helper is not running" and no card.
- Manual check: `npm start`, open `http://localhost:8080`, take one role through Draft and Prepare application in the dossier, return to the first view, and see it as ready.

Depends on: S0 (Approve uses the verified stage move). Size: large.

### S2. Follow-ups, replies and let-go in the same list

Outcome: the three people kinds appear in the inbox with one-tap actions, and no row shows twice on the page.

Files: `inbox-data.js`, `inbox.js`, `today-data.js` (the `includeClaimed` option and a claim check in `getTodayQueue`, `:590-640`), `dawn-data.js` (the same in `buildLetGo`, `:689`), new `tests/inbox-people.test.mjs`, updates to `tests/today-queue.test.mjs` and `tests/dawn-brief-moves.test.mjs`.

Acceptance:
- `npm test -- tests/inbox-people.test.mjs`: a follow-up due today appears once, in the inbox and not in Today; "Done" makes one verified save of R and P; a changed follow-up date in the Sheet refuses the save with "It changed in your Sheet"; let-go refuses when the row now has a follow-up date; a duplicate row offers no action; Skip hides the item until the next local day and writes nothing.
- With `window.JBInbox` absent, `getTodayQueue()` and `buildLetGo()` return exactly what they return today (the existing tests prove it).

Depends on: S0, S1. Touches files W2 is restructuring (section 6). Size: medium.

### S3. Unattended research

Outcome: "Prepare now" researches the best new roles without moving them in the Sheet, and shows a readable log.

Files: `server/workflow-state.mjs`, `server/workflow-types.d.mts`, `server/role-dossier.mjs` (export the job-board test), `server/autopilot-store.mjs` (remaining tables), new `server/autopilot-plan.mjs`, new `server/autopilot.mjs`, `server/autopilot-api.mjs` (remaining routes), `inbox-data.js` (send the row list), `inbox.js` (Prepare now, Last run, log panel, researched cards), new tests `tests/workflow-prepare.test.mjs`, `tests/autopilot-plan.test.mjs`, `tests/autopilot-run.test.mjs`, `tests/autopilot-boundaries.test.mjs`.

In this slice drafting is off, so roles end as `researched`. A researched card says "Researched: 5 of 7 requirements backed by your résumé" and offers "Open" (the Edit action), which moves the role to Researching and opens a dossier that is already built.

Acceptance:
- `npm test -- tests/workflow-prepare.test.mjs`: `prepare` on a New role queues research; `draft` and `applying` are accepted for a prepared New role; `approval` and `receipt` are refused for it; New to Researching on a prepared role with a ready dossier queues no research; any move away from Researching clears the mark; every existing case in `tests/workflow-service.test.mjs` still passes.
- `npm test -- tests/autopilot-plan.test.mjs`: qualification, order and caps, one case per rule in 3.3.
- `npm test -- tests/autopilot-run.test.mjs` (real service, fake operations as in `tests/workflow-service.test.mjs:38-60`): a run researches the chosen roles; posting the same night twice creates one run; closing the service mid-run and opening it again finishes the run with no second research per role (count the operation calls); an older night key is skipped; a row list older than 72 hours is skipped with a log line; the working-time cap stops the run and marks the rest `not_reached`.
- `npm test -- tests/autopilot-boundaries.test.mjs`: no `server/autopilot*.mjs` file imports an LLM or legacy drafting module; after a full fake run the `workflow_actions` table holds only `prepare`, `draft` and `applying` rows; a fake Sheets endpoint received zero requests.

Depends on: S1. Size: large.

### S4. Unattended drafting and checks

Outcome: the run goes on to write the documents and check the application form, so the morning headline can say "N applications are ready".

Files: `server/autopilot.mjs`, `server/autopilot-plan.mjs`, `server/autopilot-api.mjs` (health fields), `inbox.js`, `tests/autopilot-run.test.mjs`, new `tests/autopilot-honesty.test.mjs`.

Acceptance:
- `npm test -- tests/autopilot-run.test.mjs`: the fixture posting ends `ready` with a `ready-for-review` handoff; a role whose form is blocked ends `documents_ready`; the documents cap is respected and later roles end `researched`.
- `npm test -- tests/autopilot-honesty.test.mjs`: with no evidence files the run writes no documents, logs the sentence from 3.9, and creates no failed draft job; with a failing PDF probe the same; a packet whose file was altered on disk is shown as failed; evidence changed after drafting shows as failed and Approve is refused by the server.
- Measured once and recorded in the pull request: wall time for a run of 5 real roles on the owner's Mac, and how many ended in each outcome. These numbers are **unverified** today.

Depends on: S3. Size: medium.

### S5. Nightly timer in the Mac app

Outcome: with the switch on and the app open, one run happens each night, or at the first wake after 02:00.

Files: new `desktop/autopilot-timer.mjs`, `desktop/main.mjs`, new `desktop/test/autopilot-timer.test.mjs`, `inbox.js` (the first-use card and switch), `server/autopilot-api.mjs` (settings routes if not already complete).

Acceptance:
- `npm --prefix desktop test` passes, with cases: due after 02:00; not due before; a wake at 08:15 posts once; a second tick does not post again; API state `attached` or `conflict` never posts; API down then up posts after it is up; `skipped: "off"` is asked again after 15 minutes and not sooner; a clock moved back a day gets `older_night` and stops; the timer does nothing in smoke mode.
- `npm --prefix desktop run typecheck` passes.
- In an unpackaged run (`npm --prefix desktop start`) with the switch on and the hour set to the current hour, one run appears in "Last run" within two minutes and exactly one notification is shown.
- Electron APIs used (`powerMonitor` events, `Notification`) are confirmed against the Electron 44 documentation before coding. **Unverified** here.

Depends on: S3 (S4 for documents). Works with today's menu-bar app; W3 improves where the notification leads (section 6). Size: medium.

### S6. Overnight finds join the same night (only after open decision 3)

Outcome: roles the search found after the owner last opened the page are prepared the same night.

Sketch, not specified further until decided: a worker route that returns New and Researching rows using the worker's Google credential, called by the run before choosing roles, only when the Mac app's own worker is running and its credential is ready (`integrations/browser-use-discovery/src/sheets/credential-readiness.ts`). This is a worker contract change and must update its documentation and `docs/CONTRACT-CHANGELOG.md` together. It depends on the owner's credential step (`docs/DISCOVERY-STREAMLINE-PLAN.md:222`).

Until then, the run prepares roles from the row list the page last sent. Searches still happen the ways they do today: the owner's button, or a scheduled hunt inside the worker (`integrations/browser-use-discovery/src/scheduler/hunt-scheduler.ts`; whether the owner uses hunts is **unverified**).

## 5. Contracts this workstream exposes

**To W2 (morning page).**
- `window.JBInbox.getModel()` returns `{ generatedAt, counts: { ready, needsYou, working, done, skipped, documentsOnly, failed }, groups: { ready, needsYou, working, done, skipped }, run: { active, last }, nightly: { on, asked } }`.
- `window.JBInbox.act(itemId, action)` with `action` one of `approve`, `edit`, `skip`, `restore`, `retry`, `undo`; resolves `{ ok, item, code?, message? }`.
- `window.JBInbox.claims(job)` returns true when the inbox owns that row (a people-kind item exists for it, skipped or not). W2's lists must not show a claimed row.
- Event `jb:inbox:change` on `document`, with `{ counts }`.
- `window.JBInboxView.mount(element, { groups })` renders the given groups into any container. If an element with `data-inbox-host` exists, W1's own region does not render, so the page never shows two inboxes.
- "Open in place": the inbox opens a dossier only through `JobBoredFlowing.openRole.set` (the route `today.js:371-373` uses), so whatever W2 does to show the dossier in place applies to the inbox too.

**To W3 (Mac app).**
- `desktop/autopilot-timer.mjs` exports `createAutopilotTimer({ now, fetch, setInterval, clearInterval, power, apiState, apiPort, onRunFinished, log })` returning `{ start, stop, checkNow }`.
- `onRunFinished({ runId, ready, needsYou, documentsOnly })` is the single place the app reacts to a finished run.
- The run is safe only against this app's own API. W1 reads `supervisor.snapshot().api.state === "running"`.

**To W4 (release check).**
- The DOM hooks in 3.13.
- `GET /api/autopilot/health`.
- Under the existing preview mode (`JOBBORED_PREVIEW=1`, `roleWorkflowFixture`), one `POST /api/autopilot/runs` with `trigger: "manual"` gives a fixed result: "Growth Analyst, Northwind Studio" is prepared from the synthetic employer site, and the other fixture roles fail with "could not read the posting", because the preview site answers 404 for them (`server/workflow-preview-fixture.mjs:33-40`). Whether the first reaches `ready` depends on preview evidence files being configured (`scripts/start-workflow-preview.py:136`); **unverified**.

**Local HTTP contracts:** `job-bored-inbox.v1` and `job-bored-autopilot.v1` as in 3.7. Document both in a new `docs/INTERFACE-AUTOPILOT.md` in slice S3.

## 6. Contracts this workstream needs

| From | What | If it is not there yet |
|---|---|---|
| W2 | A host for the inbox on the morning page, and removal of follow-up, reply and let-go rows from the old lists | W1's own region above Today, and the claim checks from S2. If W2 has already deleted `getTodayQueue` or `buildLetGo`, drop the matching hook and have W2's page call `JBInbox.claims`. |
| W2 | The dossier opening in place | The existing dossier view through `openRole.set`. |
| W3 | `window.jobBoredDesktop.openExternal(url)` for `http(s)` links, so Approve can open the application page by itself | A normal link the owner clicks. |
| W3 | File links to `http://127.0.0.1:3847/api/workflow/roles/.../files/...` open or download from the app window | They already work in a browser tab. |
| W3 | A Dock badge and a window to focus when a run finishes | A notification and a tray line that open the dashboard as today (`desktop/main.mjs:143-163`). |
| W3 | The supervisor keeps a way to tell this app's own API child from an attached one | Today's `state === "running"`. If W3 removes attach, the check stays correct. |
| W3 | `roleWorkflowEnabled` stays on by default in the app | Already true (`dev-server.mjs:992`). If it were off, application cards would be absent and people kinds would still work. |
| W4 | The packaged-app checks listed in section 7 | Run them by hand once before the first release that contains S4. |
| Owner | Approved evidence files in `~/.jobbored/profile` | The run researches and writes no documents, and says why. |
| Owner | A Google credential for the worker (only for S6) | S6 is not built. |

## 7. Test plan

**Unit (Node test runner, `npm test -- <file>`).**
- `tests/workflow-prepare.test.mjs`: the state rules in 3.2.
- `tests/autopilot-plan.test.mjs`: selection, order, caps.
- `tests/inbox-model.test.mjs`: every state in 3.6.
- `tests/autopilot-boundaries.test.mjs`: import and action-type allowlists; zero Sheet requests.
- `desktop/test/autopilot-timer.test.mjs`: the timer cases in S5 with a fake clock.

**Integration (real workflow service in a temp folder, fake operations).**
- `tests/autopilot-run.test.mjs`: one night end to end, twice, with a restart in the middle; count operation calls to prove nothing repeats.
- `tests/autopilot-honesty.test.mjs`: the failure rules in 3.9.
- `tests/inbox-api.test.mjs`: mounting, Host and origin refusal, decisions.

**Sheet writes (in-memory Sheets fake).**
- `tests/sheets-verified-save.test.mjs` and `tests/flowing-writes-verified-save.test.mjs` as in S0.

**DOM (jsdom with the workflow fixture).**
- `tests/inbox-dom.test.mjs`, `tests/inbox-people.test.mjs`: counts, groups, the three buttons per kind, one request per tap, no duplicate rows across Inbox, Today and Brief.

**End to end (Playwright, `npm run test:e2e-journey`).**
- New `tests/e2e-journey/inbox-journey.spec.mjs` in preview mode: open the page, press Prepare now, wait for the Growth Analyst card, open its résumé PDF link (200, `application/pdf`), press Approve, see the role in Researching on the Pipeline view, see the application link. Assert that the synthetic employer site received only GET requests.

**Must be checked in the packaged app (W4 automates; by hand until then).**
1. `GET /api/autopilot/health` answers from the packaged API, with `pdfEngine: "ok"`. Whether the bundle can start Chromium is **unverified**; if it cannot, no documents can be written at night.
2. The inbox region renders in the packaged dashboard with fixture data, and a screenshot is attached to the draft release.
3. `inbox-data.js`, `inbox.js`, `inbox.css` and every `server/autopilot*.mjs` and `server/inbox-model.mjs` are inside `app-bundle` (`desktop/scripts/stage.mjs`).
4. `desktop/autopilot-timer.mjs` is inside the asar (`desktop/electron-builder.yml`, `files: "*.mjs"`).
5. A manual run in the packaged app with a throwaway home folder finishes and writes its log.
6. With a second JobBored already on port 3847, the timer posts nothing (the log says why).
7. One real verified save against a scratch Google Sheet, to confirm the two documented response behaviors in 3.10 on the live service.

**Regression floor before the pull request is marked ready:** `npm run test:repo`, `npm run lint:repo`, `npm run typecheck:repo`, `npm --prefix desktop test`, `npm --prefix desktop run typecheck`.

## 8. Risks and how the design reduces them

| Risk | Reduction |
|---|---|
| Something is sent to an employer without approval | The run can send only three local action types. Approval still needs stage Researching, which only the owner's tap sets. The form check only reads. No code path submits. Tests assert each of these. |
| The run writes to the wrong Sheet row, or to the wrong Sheet | The run never writes to any Sheet. Owner taps use the verified save. |
| A crash or second start duplicates work | Fixed action ids per run, role and step; one database row claims a night; packets are returned, not re-rendered. A test restarts mid-run and counts. |
| Two timers fire one night | There is one timer, it has no state, and the claim is a unique key in one process. No launchd job is involved. |
| A night is lost or repeated around sleep, clock changes or midnight | The night key is fixed at claim time; older keys are refused; nothing is claimed until the API answers; catch-up runs at the first wake. |
| The app drives someone else's servers (a stale checkout on the same port) | The timer posts only to an API child this app spawned. |
| Invented or outdated claims in a document | Drafts come only from approved evidence, are fact-checked claim by claim, and are shown as failed when the evidence or posting changed afterwards. No fallback to the LLM drafter. |
| "Ready" overstates | The headline counts only one-tap-approvable applications. Documents-only and failed roles are counted apart, each with its reason. |
| Cost | No LLM call in the run. At most 8 roles and 5 packets a night, 30 minutes of work, 2 at a time. |
| The run slows the Mac or gets in the owner's way | Two roles at a time out of four slots; the run steps aside (`left_alone`) when the owner acts on a role. |
| Employer sites see automated reads | Same requests as a manual click, at most 8 employers a night, GET only, through the existing target checks. |
| The row list is stale (the owner changed things elsewhere) | The inbox joins every server item to live rows when it renders and hides items whose row left New or Researching. Lists older than 72 hours stop the run. Wasted work is local only. |
| Approve half-finishes (Sheet moved, approval refused) | The role is then Researching with its documents, exactly where the dossier would put it, and the card shows the server's reason. |
| Rows shown twice (Inbox and Today or Brief) | The claim rule in S2, tested from both sides. |
| W1 and W2 edit the same files | W1's edits to `today-data.js` and `dawn-data.js` are one option and one check each, and are absent-safe. Everything else is in new files. |
| The packaged app lacks something the run needs | Health route plus the packaged checks in section 7. This is the failure that started the program. |
| The API is down overnight (restart budget spent, `desktop/supervisor.mjs` 5 in 10 minutes) | Nothing is claimed; the timer keeps asking; the tray already shows the stopped service. The night runs when the API is back. |
| The verified save cannot prevent a wrong-row write, only catch it | Stated plainly in 3.10. The catch is immediate and names the row. Open decision 2. |

## 9. Open decisions for the owner

1. **How does unattended work get turned on?**
   - a. A one-time card in the inbox; nothing runs at night until "Turn on" is tapped. *(recommended)*
   - b. On from the first launch.
   - Why it matters: it reads employer pages without him watching. One tap makes that his choice, and the switch stays visible.

2. **How far should Sheet-save protection go?**
   - a. Verified save: prove the row from the write's own response; undo when provably safe; otherwise name the row. No change to the Sheet's structure. *(recommended)*
   - b. Add a hidden journal tab so every save records the row's previous contents in the same request, allowing an exact undo in every case. Heavier: a new tab in his Sheet and a rewrite of all value writes.
   - c. Leave saves as they are.
   - Why it matters: (a) closes "silent" and most "wrong", not the last instant. (b) closes more at real cost and regression risk in the most sensitive file.

3. **Should JobBored also start the search at night?**
   - a. Not in this workstream. Prepare from rows already in the Sheet; add S6 once the worker's Google access is set up. *(recommended)*
   - b. Pull a nightly search into W1 now. This reopens the scheduling work that failed review three times (stale profile, wrong Sheet, old launchd jobs).
   - Why it matters: until (a)'s S6 or (b) lands, "finds roles overnight" depends on searches he starts or on hunts, and the run prepares what is already there.

4. **What should Approve do to the Sheet?**
   - a. Move New to Researching, which the board shows as Applying while preparation is open. No schema change. *(recommended)*
   - b. Add a new Status value such as "Ready to apply". This changes the Pipeline schema, the worker's stage list and the docs.
   - c. Change nothing in the Sheet until he records the submission.

5. **Caps.** 8 roles, 5 packets, fit 7 or higher, 30 minutes, at 02:00. Confirm or change. *(recommended as listed, then tune from the first week's logs)*

6. **Should JobBored wake the Mac at night?**
   - a. No. Run at the first wake and show progress. *(recommended)*
   - b. Yes, by scheduling a system wake. That is an install-level change outside the app and against the "no launchd" goal.

7. **Does one tap grant every permission the application needs?**
   - a. Yes, when the handoff has no open questions; otherwise the button is "Review". *(recommended)*
   - b. Always open the permission step in the dossier.
   - Why it matters: the dossier asks him to pick profile, answers and attachments separately today (`role-case.js:816`).

## 10. Out of scope

- Submitting applications, filling employer forms, or sending any message.
- Drafting follow-up or reply messages.
- Starting searches on a schedule, and any change to the discovery webhook contract (see decision 3).
- Any launchd job, system wake, or keeping the Mac awake.
- New Pipeline columns or Status values (see decision 4). Column X is untouched.
- The older LLM drafting path (`/api/applications/...`) and its queue.
- The window, Dock icon and server-attach behavior (W3), the morning page layout (W2), the packaged release check (W4), and visual styling (the repaint session).
- Dossier layout changes. One optional copy line for a prepared New role ("JobBored already prepared this role") may be added in `role-case.js:799` if W2 does not own that text by then.
- Recording a submission from the inbox. It stays in the dossier.
- More than one Sheet at a time. The run works on the Sheet the page last sent.

## 11. Unverified items, in one place

- Real time and failure rate of research, drafting and checks on the owner's Mac.
- Whether the packaged app can start Chromium for PDFs.
- Whether `~/.jobbored/profile` holds the three approved evidence files today.
- Whether Google returns the row in the same instant the write is committed (3.10).
- Electron 44 `powerMonitor` and `Notification` details.
- Whether the owner uses hunts, and whether a worker Google credential exists.
- Whether preview mode has evidence configured so the fixture role reaches `ready`.
- Whether the earlier scheduling branches still merge. W1 does not use them.
