# Local contracts: approvals inbox and unattended run

Contracts `job-bored-inbox.v1` and `job-bored-autopilot.v1`. Local API only (`server/index.mjs`, loopback), mounted from inside `registerWorkflowApi` (`server/workflow-api.mjs`), so they exist only when `JOBBORED_WORKFLOW=1` and `JOBBORED_WORKFLOW_DIR` is an absolute folder.

Built in slices W1-SRV-A (inbox, run, research), W1-SRV-B (drafting, checks, PDF browser lookup) and W1-S5 (the nightly timer in the Mac app) of program autopilot-20261211.

## Paths

The routes live under `/api/workflow/` rather than `/api/inbox` and `/api/autopilot` (the W1 spec's names). The fixture preview (`JOBBORED_PREVIEW=1`) admits only `/api/workflow/*` plus a short read list, and `server/index.mjs` belongs to W3, so this keeps the preview journey working without a change there.

| Route | Body or query | Answer |
|---|---|---|
| `GET /api/workflow/inbox?sheetId=` | | `{ contract: "job-bored-inbox.v1", generatedAt, sheetId, items: ServerItem[], run: { active, last } }` |
| `POST /api/workflow/inbox/decisions` | `{ sheetId, itemId: "application:<roleId>", decision: "skipped" \| "restored" \| "approved", basis }` | `{ decision }`; `restored` deletes and answers `{ decision: null }`; `approved` needs `basis` (the packet version) |
| `PUT /api/workflow/preferences` | `{ template, chosenAt }`: the template family the owner saved in the page and the ISO time they chose it (`""` when not known). The newest `chosenAt` wins; a request without one only counts while nothing is saved | `{ template }`, the family now saved. Any draft whose request names no template prints in it. With none saved, or only an undated `editorial`, drafts a move or the unattended run starts print in `folio` |
| `PUT /api/workflow/autopilot/candidates` | `{ sheetId, rows[] }`, at most 2,000 rows | `{ stored, receivedAt }` |
| `POST /api/workflow/autopilot/candidates/append` | `{ sheetId, rows[] }`, at most 200 rows as the nightly search wrote them (`title, company, link, location, source, salary, fitScore, status, dateFound, summary`). No `Origin`; the app's timer token is required. A row whose link names a role already stored is kept as stored, never duplicated or overwritten | `{ appended, kept }` |
| `POST /api/workflow/autopilot/runs` | `{ trigger: "nightly", slotKey: "night-YYYY-MM-DD", sheetId? }` (the timer names the Sheet it searched; default the Sheet the page last sent rows for) or `{ trigger: "manual", sheetId }` | `201 { run }` created, `200 { run }` existing, or `200 { skipped, reason }` |
| `GET /api/workflow/autopilot/runs?limit=&sheetId=` | 1 to 50, default 7. A page (any request with an `Origin`) must name `sheetId` and sees only that Sheet's runs | `{ runs: RunSummary[] }`, newest first |
| `GET /api/workflow/autopilot/runs/:id?sheetId=` | A page must name `sheetId`; a run of another Sheet answers 404 | `{ run, roles[], events[] }` |
| `POST /api/workflow/autopilot/runs/:id/stop` | | `{ run }`. Nothing more is queued; work already queued finishes |
| `GET /api/workflow/autopilot/settings` | | `{ settings, defaults, bounds }` |
| `PUT /api/workflow/autopilot/settings` | partial settings | `{ settings }`; out-of-range or unknown keys are 400, never clamped |
| `GET /api/workflow/autopilot/health` | Launches nothing: reports the last PDF browser check (from a run or a probe). `?probe=1` and the app's timer token change nothing | `{ ok, contract: "job-bored-autopilot.v1", nightly, evidence: "ok" \| "missing", pdfEngine: "ok" \| "unavailable" \| "unchecked", pdfBrowser: null \| { name, source: "configured" \| "playwright" \| "installed" }, pdfCheckedAt, pdfDetail? (only when unavailable), drafting: true, candidatesAt }` |
| `POST /api/workflow/autopilot/health/probe` | No body. Launches and closes the PDF browser now (a second or two). At most one check runs at a time (a second request waits for the running one); a check that finished less than 30 seconds ago is returned instead of launching again | Same as `GET .../health` |

Errors use the workflow shape `{ error, code }` (plus the API's shared envelope). Every answer sets `Cache-Control: no-store`.

`skipped` values: `off`, `older_night`, `no_rows`, `stale_rows` (older than 72 hours), `nothing_to_do`, `already_running`. A skipped request claims nothing.

## Who may call

- The API's shared checks run first: Host allowlist (DNS rebinding), the shared CORS policy, the token gate on a non-loopback listener, the rate limiter.
- On top of those, these routes answer a browser page only when its `Origin` is `http(s)://localhost`, `127.0.0.1` or `[::1]` on any port. A configured remote origin, `*`, `null` or a malformed origin gets `403 { code: "origin_not_allowed" }` with no `Access-Control-Allow-Origin`. A request with no `Origin` (the Mac app's main process, curl) is not a page and is let in.
- The PDF browser check launches a process, so a GET never starts it: a cross-site `<img>` or `<script>` tag sends a no-cors GET with no `Origin`, which the rule above lets in. The check runs only on `POST .../health/probe` (a cross-site form POST carries its `Origin` and is refused). A host without the workflow service (the hosted image) has `POST /health/probe` instead: behind the API token, refused with any `Origin`, and sharing the same one-at-a-time, 30-second-reuse rule (`server/probe-gate.mjs`); see DEPLOY-SCRAPER.md.
- `trigger: "nightly"` is refused (`403 autopilot_nightly_refused`) whenever an `Origin` is present: only the app's timer claims a night. When `JOBBORED_AUTOPILOT_TOKEN` is set in the API's environment, the claim must also carry it in `X-JobBored-Autopilot-Token`. The desktop app (W3, `scripts/lib/runtime-env.mjs`) has to pass the same value to the API child and the timer for this to bind; until then the no-Origin rule is the only check.

## Nightly timer (Mac app)

`desktop/autopilot-timer.mjs`, wired in `desktop/main.mjs` after the supervisor is ready; never in a smoke run.

- Checks at startup, every 60 seconds while the app is open, and on macOS `resume` and `unlock-screen`. It never wakes the Mac: no power assertion, no launchd job. App closed or Mac asleep: nothing runs.
- Asks only when `supervisor.snapshot().api.own === true` (this build's own API child, or a same-build server it attached to); never another copy or another app on the port.
- Reads `GET .../autopilot/settings` each check. With `nightly: false` it posts nothing.
- The night is read from the local wall clock: before `hour` (default 2) it is still the previous date's night. So the night starts at 02:00 on both daylight-saving nights (03:00 on the spring night, when 02:00 does not exist), and a Mac that slept through 02:00 runs once at its first check after waking.
- Posts `{ trigger: "nightly", slotKey }` with `X-JobBored-Autopilot-Token` (the per-launch token the API child was given). Any answer with a run, or `skipped` `older_night`, `no_rows`, `stale_rows`, `nothing_to_do`, settles that night: no further asks until the next one. `skipped: "off"` is asked again after 15 minutes; `already_running`, a network error or a non-2xx answer claim nothing and are asked again at the next check.
- A run it saw working is read every 15 seconds. When it ends, the app sets the Dock badge to the roles waiting for approval (ready plus documents ready; 0 clears it) and shows one notification; clicking it shows the window. A night that had already ended before this launch is not announced again.
- No nightly search (decision D-2): the run prepares roles already in the Sheet.

## Settings

`{ nightly, hour, maxRoles, maxDrafts, fitThreshold, activeMinutes }`. Defaults (safe default S-1): `nightly: false`, `hour: 2`, `maxRoles: 8`, `maxDrafts: 5`, `fitThreshold: 7`, `activeMinutes: 30`. Ranges: hour 0-23, roles 1-20, drafts 0-10, fit 0-10, minutes 5-60. These are the owner's preferences for unattended work, shown in the page; they are not feature flags.

## What a run does

- Works only on rows the page last sent for one Sheet. It does not search, never writes to the Sheet, makes no paid model call, and sends only `prepare`, `draft` and `applying` to the workflow (`assertRunAction` in `server/autopilot-plan.mjs` refuses anything else before it reaches the service). Approval, receipts and stage moves stay the owner's.
- Qualifying rows: New or Researching, not dismissed, an `http(s)` employer link that is not a job board, Fit Score at or above the threshold, not skipped by the owner, not sent back to New after work, no hold or pass decision, no owner job running, not failed in two earlier runs at the same link, not refused by research for a reason only the owner can fix, and not already done. Done means checked documents for the current posting (a current packet with an Applying attempt whose checks finished). When this run cannot write documents (see Drafting), a ready dossier also counts as done, so the run is not filled with roles it cannot move.
- Order: Researching first, then Fit Score, favorite, newest Date Found, role id. At most `maxRoles`, two in progress at once.
- Action ids are `ap.<runId>.<first 16 hex of sha256(sheetId NUL roleId)>.<step>`, step `prepare`, `draft`, `draft2` or `check`. `runId` is the night key or `manual-<uuid>`.
- Steps per role, first that applies: no prepare mark (or research not ready and not this run's) → `prepare`; research running → wait; dossier not ready → `needs_you` with its reason; no packet for the current dossier → `draft` with `{ audience: "job", style: "office-v3", dossierVersion }` when drafting is allowed and the documents cap is not reached, else `researched`; draft running → wait; this run's draft failed → `needs_you` with the job's error; current packet with no open Applying attempt → `applying` (id `.check`: the read-only form check and the fact check); checks running → wait; handoff `ready-for-review` → `ready`; fact check verified but form not → `documents_ready`; anything else → `needs_you`. A draft refused with `workflow_dossier_changed`, or lost to a newer dossier, is tried once more as `.draft2`; nothing else is retried within a run.
- Working time is counted in 5-second ticks, so sleep does not use it up.
- Restart: a run in its own night (or a manual run under 24 hours old) resumes; an older one closes as `timed_out` ("The app closed before this finished."). Completed research is never repeated. Research the app was killed during is started again at most once more; after a second interruption it is failed with "JobBored closed twice while this was running."
- A later run prepares a role again when its last read failed in a retryable way; after two failed runs at the same link it is left for the owner.

Outcomes per role: `ready`, `documents_ready`, `researched`, `needs_you`, `left_alone`, `not_reached`, `failed`. The run summary counts `ready`, `documentsReady` and `drafted` (= ready + documents ready). Each is also a plain-language line in the run log (`events`) and on stdout as `[autopilot] …`.

## Drafting

Decided once per run, before the run is claimed (and again after a restart): drafting is allowed when `maxDrafts` is above 0, approved evidence exists (`evidence: "ok"`), and the PDF browser starts. Otherwise the run still researches, writes no documents, creates no draft job, and logs why: "JobBored has no approved résumé facts to write from, so it wrote nothing.", "JobBored could not create the PDF files. Details are in the log." (with the browser's own detail on the next line), or "Install Google Chrome so JobBored can create PDF files." The documents cap counts drafts this run started, read from the workflow, so a restart cannot reset it.

**PDF browser (safe default S-5, `server/materials-pdf.mjs`).** `JOBBORED_CHROMIUM_PATH` is used as given. Otherwise Playwright's own build is tried first, so a Mac that prints today keeps printing exactly as before; when it cannot start (the Mac app ships none), the first installed Google Chrome, Chromium or Microsoft Edge is used (`/Applications` and `~/Applications` on a Mac, the usual paths on Linux and Windows), always headless. With none, nothing is printed and the answer is the install sentence above. `probePdfBrowser()` answers `{ ok, browser: { name, source } }` or `{ ok: false, missing?: true, detail }`.

**Logos (safe default S-6).** A draft whose action id starts with `ap.` uses only logos already saved on this Mac (the cache under the logo folder and uploaded marks). It makes no Google, Clearbit or Wikidata lookup and never starts the logo resolver. The owner's own drafts keep the full lookup.

## ServerItem

```
{
  itemId: "application:" + roleId, roleId, title, company, url,
  state: "working" | "ready" | "failed" | "approved" | "skipped",
  phase: "working" | "researched" | "drafted" | "checked" | "blocked",
  readiness: "application" | "documents" | null,     // only checked packets; never a researched role
  problem: null | { code, message, step: "research" | "draft" | "check" | "evidence" | "files" },
  origin: "overnight" | "you", runId, preparedAt,
  fit: null | { backed, gaps, total },
  packet: null | { version, edited, files: [{ id, kind, format, url }] },
  handoff: null | { status, version, destination, requiredGrants, ownerDecisions },
  approval: null | { version, approvedAt },
  decision: null | { decision, basis, decidedAt },
  intact
}
```

A role is listed when it has documents or the run prepared it, its workflow stage is New or Researching, it has no receipt and no pass decision. Stale documents (older than the dossier or the approved evidence), changed files and unfinished checks are `failed`, never `ready`.

## Storage

`<JOBBORED_WORKFLOW_DIR>/autopilot.sqlite` (0600, WAL), next to `workflow.sqlite`, opened only by the API process that owns the workflow folder. Tables: `runs`, `run_roles`, `events`, `candidates`, `meta` (settings, latest Sheet, when rows arrived), `decisions`.
