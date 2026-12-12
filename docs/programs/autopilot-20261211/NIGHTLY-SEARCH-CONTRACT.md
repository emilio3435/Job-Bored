# Nightly search: contract between the Mac app's timer and the discovery worker

Decision D-2 (confirmed 2026-12-11): on weekday mornings the search runs overnight and its results are prepared
before the owner wakes. The discovery session builds the worker side in `integrations/browser-use-discovery/**`.
This program builds the caller (slice W1-S6: `desktop/autopilot-timer.mjs` and the run's first step) and edits nothing in the worker.

## Sequence for one night

1. The Mac app's timer fires at 02:00 local on Monday to Friday, if the owner turned nightly work on. It never wakes the Mac; after sleep it catches up once.
2. Timer → worker: `POST /runs` (below). It then polls `GET /runs/:id` every 30 s, for at most 40 minutes.
3. When the search is `done` (or `failed`, or the wait ran out), timer → API: `POST /api/workflow/autopilot/runs` (the existing prepare run: research and documents for roles in the Sheet that qualify, new ones included). A failed search never blocks the prepare run; the run log says what happened.
4. Morning: the inbox shows what is ready. The run log names the search result in plain words.

## Worker endpoints (loopback only)

### `POST /runs`

Request body:

```json
{ "trigger": "nightly", "night": "2026-12-14", "sheetId": "<spreadsheet id>", "maxLeads": 30 }
```

- `night` is the caller's local calendar date. The worker does no time-zone or weekday logic.
- **Idempotent per `sheetId` + `night`:** a second POST for the same pair returns the first run, with `"reused": true`. It never starts a second search.
- `maxLeads` is a ceiling; the worker's own daily cap still applies, whichever is lower.

Response `200`:

```json
{ "runId": "<id>", "state": "queued", "reused": false }
```

Refusals, each with `{ "error": "<plain sentence>", "code": "<code>" }`:
`401 token_required` (missing or wrong token), `403 origin_not_allowed` (request carries an Origin), `409 google_access_missing`
(the worker cannot write the Sheet: no run is created), `409 busy` (a manual run is in progress; include its `runId`), `422 invalid_request`.

### `GET /runs/:id`

```json
{
  "runId": "<id>", "trigger": "nightly", "night": "2026-12-14",
  "state": "queued | running | done | failed",
  "found": 0, "written": 0,
  "startedAt": "<ISO or null>", "finishedAt": "<ISO or null>",
  "message": "<one plain sentence the owner can read in the run log>"
}
```

`found` = roles the search surfaced; `written` = new Pipeline rows. `message` is required on `failed`.

### `GET /health` (addition)

Add `"googleAccess": "ok" | "missing" | "expired"`. The app's turn-on card reads it and says plainly when the nightly search cannot write to the Sheet.

## Who may call

- Only a request with **no `Origin` header** and a valid **`X-JobBored-Autopilot-Token`** header may `POST /runs` with `trigger: "nightly"`. A browser page always sends an Origin on POST, so a web page can never start a night.
- The token is `JOBBORED_AUTOPILOT_TOKEN` in the worker's environment. The Mac app generates it per launch and passes it to its own children (this program adds the worker child in wave 4). When the variable is unset, nightly `POST /runs` answers `401`.
- `GET /runs/:id` and `GET /health` follow the worker's existing rules.

## Rules both sides keep

- The worker writes the Sheet with its own Google access. This program's unattended code never holds a Sheet write token.
- No paid model call is added by the nightly trigger beyond what a manual "Find jobs" run already makes; if a run's cost differs, the worker says so in `message`.
- The search never contacts an employer beyond reading public postings.
- New rows carry what manual runs write today (fit score, link, title, company, the optional Summary in column AD). The prepare run reads them like any other row.

## Tests each side owes

- Worker: same `sheetId` + `night` twice returns one run; a POST with an Origin is refused; a POST without the token is refused; `google_access_missing` creates no run; a failed search reports `failed` with a message.
- Caller: weekday filter (no run on Saturday or Sunday mornings); one search per night across sleep and relaunch; a failed or slow search still leads to the prepare run; the token header is sent; nothing is posted when the worker is not this build's own (`snapshot().worker.own`).
