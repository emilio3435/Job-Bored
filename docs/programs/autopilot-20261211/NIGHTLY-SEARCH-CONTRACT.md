# Nightly search: contract between the Mac app's timer and the discovery worker

Decision D-2 (confirmed 2026-12-11): on weekday mornings the search runs overnight and its results are prepared
before the owner wakes. The discovery session builds the worker side in `integrations/browser-use-discovery/**`.
This program builds the caller (slice W1-S6: `desktop/autopilot-timer.mjs` and the run's first step) and edits nothing in the worker.

## Sequence for one night

1. The Mac app's timer fires at 02:00 local on Monday to Friday, if the owner turned nightly work on. It never wakes the Mac; after sleep it catches up once.
2. Timer → worker: `POST /runs` (below), carrying a short-lived Google access token the app's main process mints from the owner's kept sign-in (see "Google access"). It then polls `GET /runs/:id` every 30 s, for at most 40 minutes.
3. When the search is `done` (or `failed`, or the wait ran out), timer → API: `POST /api/workflow/autopilot/runs` (the existing prepare run: research and documents for roles in the Sheet that qualify, new ones included). A failed search never blocks the prepare run; the run log says what happened.
4. Morning: the inbox shows what is ready. The run log names the search result in plain words.

## Worker endpoints (loopback only)

### `POST /runs`

Request body:

```json
{ "trigger": "nightly", "night": "2026-12-14", "sheetId": "<spreadsheet id>", "maxLeads": 30, "googleAccessToken": "<raw OAuth access token>" }
```

- `night` is the caller's local calendar date. The worker does no time-zone or weekday logic.
- **Idempotent per `sheetId` + `night`:** a second POST for the same pair returns the first run, with `"reused": true`. It never starts a second search.
- `maxLeads` is a ceiling; the worker's own daily cap still applies, whichever is lower.

Response `200` (`state` is usually `running` straight away):

```json
{ "runId": "<id>", "state": "running", "reused": false }
```

Refusals, each with `{ "error": "<plain sentence>", "code": "<code>" }`:
`401 token_required` (missing or wrong app token), `403 origin_not_allowed` (request carries an Origin), `403 loopback_only`
(the worker runs hosted, the Host is a tunnel host, or forwarding headers are present), `409 google_access_missing`
(the request carries no Google access token: no run is created), `409 busy` (a manual run is in progress; include its `runId`;
a re-POST for the same night during its own run returns `reused: true`, not busy), `422 invalid_request`.

### `GET /runs/:id`

```json
{
  "runId": "<id>", "trigger": "scheduled", "kind": "nightly", "night": "2026-12-14",
  "state": "queued | running | done | failed",
  "found": 0, "written": 0,
  "startedAt": "<ISO or null>", "finishedAt": "<ISO or null>",
  "message": "<one plain sentence the owner can read in the run log>"
}
```

`trigger` stays within run-status.v1 (`"manual" | "scheduled"`): a nightly run is `"scheduled"` and adds `kind: "nightly"` and `night`.
The caller matches on `runId` (or `kind` + `night`), never on `trigger`.
`found` = qualified candidates; `written` = rows appended to Pipeline. `message` is required on `failed`
(for an expired or rejected Google token: "Google sign-in expired. Open JobBored and sign in again.").

## Google access

The worker holds **no** Google credential of its own on a Mac install, and this contract keeps it that way.

- The Mac app's main process keeps the owner's sign-in (decision D-4: encrypted on disk with a key in the login keychain).
  The refresh token never leaves the main process.
- For each nightly `POST /runs` the timer asks the sign-in store for a fresh **access token** (about one hour of life) and
  sends it the same way the dashboard sends its token on a manual run today: the JSON body key **`googleAccessToken`**
  (a raw OAuth access token, no "Bearer " prefix, trimmed, at most 4096 characters; `DiscoveryWebhookRequest` in
  `integrations/browser-use-discovery/src/contracts.ts`). The worker strips it from the request before the run record
  is saved and builds a per-request Sheets writer from it, so its Sheet code path is unchanged.
- The worker uses the token for that run only, keeps it in memory only, and never logs it or writes it to a run record.
- No token in the request → `409 google_access_missing`, no run. Google rejects the token mid-run → the run ends `failed`
  with the sign-in message above; rows already written stay.
- `/health` needs **no** `googleAccess` field: the worker cannot know. The app's turn-on card reads sign-in state from the
  app itself and says plainly when nightly search cannot run because nobody is signed in.
- A search that outlives its token fails honestly; this contract adds no token refresh call.

## Who may call

- Only a request with **no `Origin` header** and a valid **`X-JobBored-Autopilot-Token`** header may `POST /runs` with `trigger: "nightly"`. A browser page always sends an Origin on POST, so a web page can never start a night.
- The token is `JOBBORED_AUTOPILOT_TOKEN` in the worker's environment. The Mac app generates it per launch and passes it to its own children (this program adds the worker child in wave 4). When the variable is unset, nightly `POST /runs` answers `401`.
- `GET /runs/:id` and `GET /health` follow the worker's existing rules (superseded by r5 below: the contract fields and rows go only to a direct loopback caller with the app token).

## Rules both sides keep

- The worker writes the Sheet with the per-run access token above. The unattended prepare run (the API's research and
  drafting) still never holds a Sheet token and never writes the Sheet.
- The night uses the worker's saved per-Sheet search settings (`worker-config.json`), not the dashboard's live profile.
- `maxLeads` maps to the per-run cap, whichever is lower; there is no per-day counter, so a manual run the same day has its own cap.
- No paid model call is added by the nightly trigger beyond what a manual "Find jobs" run already makes; if a run's cost differs, the worker says so in `message`.
- The search never contacts an employer beyond reading public postings.
- New rows carry what manual runs write today (fit score, link, title, company, the optional Summary in column AD). The prepare run reads them like any other row.

## Tests each side owes

- Worker: same `sheetId` + `night` twice returns one run (also across a worker restart); a POST with an Origin is refused; a POST without the app token is refused; a POST without a Google token gets `google_access_missing` and creates no run; a rejected Google token ends the run `failed` with the sign-in message; the Google token appears in no log line and no run record.
- Caller: weekday filter (no run on Saturday or Sunday mornings); one search per night across sleep and relaunch; a failed or slow search still leads to the prepare run; the app token header is sent; the Google access token is minted in the main process, sent once, and never logged; with nobody signed in no search is posted and the run log says so; nothing is posted when the worker is not this build's own (`snapshot().worker.own`).

## Worker as built (discovery session, branch `feat/nightly-search-worker` at `f21140c4`, 2026-12-11)

Built against this contract at `4df5d394`; pushed, no pull request, not Sol-reviewed yet, no live run against a real Google token.
What the caller (slice W1-S6) must handle:

- **Gate order:** Origin present → `403 origin_not_allowed`; hosted / non-loopback / tunnel Host / forwarding headers → `403 loopback_only`;
  app token → `401 token_required`; body → `422 invalid_request`; same night → `reused: true` (checked before Google and busy);
  no `googleAccessToken` → `409 google_access_missing`; any active run → `409 busy` with that run's `runId` (the `runId` can be
  missing in the first instant of a run's preflight: treat a busy without one as "try again in 30 s").
- **A night that cannot start** (no saved roles or keywords for the Sheet in `worker-config.json`, or the inner webhook refuses)
  is saved as ONE failed run with a reason, and `POST` answers `{ runId, state: "failed", reused: false }`. The night is
  idempotent, so fixing the settings does not rerun that night. The run log must say so and point at "Find jobs" for a manual run.
- **Google rejects the token mid-run:** stored status `write_failed`; `GET` reports `state: "failed"` with the sign-in message.
  Rows already written stay; `written` can read 0 after a partial append.
- `startedAt` is absent (not null) on a queued run. `POST` normally answers `running`.
- `maxLeads` is optional, a whole number from 1 to 1000.
- `kind` and `night` survive a worker restart.

## r4 (2026-12-12): the run reports the rows it wrote

Reason: the app's prepare run only knows the rows the page last sent, so the same night's run would not see what the search just added
(reviewer finding `autopilot-w1-train-B7`).

- A finished run's `GET /runs/:id` includes `"writtenRows"`: at most 200 rows, each
  `{ "title", "company", "link", "location", "source", "salary", "fitScore", "status", "dateFound", "summary" }` with the values exactly
  as written to the Sheet (strings; `fitScore` a number or null; missing values as empty strings). Order: as appended.
  Absent or empty when nothing was written.
- The caller posts those rows to its own API (`POST /api/workflow/autopilot/candidates/append`) before starting the prepare run.
- No Google token, no Sheet id beyond what the run already carries, and no other personal data in the response.
- Worker test owed: a run that appended N rows returns exactly those N in `writtenRows`; a failed run returns none.

### r4 as built (worker `eed39254`) and one extension (r4.1)

- Built: only a finished nightly run (`state: "done"`) carries `writtenRows`: what Google accepted for the append, in append order,
  capped at 200; `fitScore` a number or null; `summary` without the writer's leading apostrophe. Manual runs carry none; runs recorded
  before this commit report `[]`.
- **r4.1 (asked of the worker 2026-12-12):** a nightly run that ends `failed` after some rows were accepted also carries those rows in
  `writtenRows`. They are in the Sheet, so the prepare run should see them the same night.
- **Caller follow-up (this program, after wave 5):** the timer posts `writtenRows` to `candidates/append` whenever the field is non-empty,
  on `done` and on `failed`, and the run log says which.

## r5 as built by the worker (`a2ae775e`, 2026-12-12): its Sol round-1 fixes

Reported by the discovery session; this program's proof branch re-runs against it.

- **Refusals:** a request with an `Origin` and a tunnel or unlisted `Host` gets `403 origin_not_allowed`; with no `Origin`, those hosts
  get `403 loopback_only`. `/webhook` rejects idempotency keys starting with `nightly_` or `nightly:` with `400`.
- **Run ids:** nightly runs are `nightly_<sha256(sheetId, night)>`, a server-only namespace. The caller takes `runId` from the `POST
  /runs` answer and never computes it.
- **`GET /runs/:id`:** the contract fields (`state`, `found`, `written`, `finishedAt`, `kind`, `night`), `writtenRows` and
  `uncertainRows` go only to a direct loopback caller with a valid `X-JobBored-Autopilot-Token`. Anyone else gets the plain run status.
- **`uncertainRows`** (new): same row shape as `writtenRows`; rows from an append whose answer was lost and that a re-read found in the
  Sheet. Not counted in `written`, not listed in `writtenRows`. For nightly runs `written = max(appended, writtenRows.length)`.
- A zero-lead night whose DiscoveryRuns write got a 401 ends `failed` with the sign-in message.
- **Launch proof:** `/health` with `x-jobbored-launch-challenge: <nonce>` answers `launchProof`, base64url, nonce
  `^[A-Za-z0-9_-]{22,128}$`, token trimmed, only to a direct loopback caller. The label is the worker's own; see r5.1.

### Caller follow-ups (this program)

- The timer posts `uncertainRows` to `candidates/append` together with `writtenRows` (they are in the Sheet), and the run log says how
  many of each.
- The supervisor checks the worker's launch proof (`proofKey.worker`), so a worker left by an earlier launch that still holds this
  launch's token can be attached as this app's own; a worker that cannot prove it stays "not this app's" for the nightly path.

### r5.1 (2026-12-12): the worker's launch proof has its own label

A security review found that the API and the worker answering the same proof (same key, same label) makes each an oracle for the
other: a foreign local process on one port can relay the app's challenge to the real service on the other port and be accepted,
and an accepted worker receives the Google access token.

- The worker answers `launchProof = HMAC-SHA256(JOBBORED_AUTOPILOT_TOKEN, "jobbored-worker-launch-proof:" + nonce)`, base64url.
  The API keeps `"jobbored-launch-proof:"`. Nothing else changes.
- The app checks an attached worker only with the worker label, and the API only with the API label. A worker that answers with the
  API label (as `a2ae775e` does) is not accepted. Asked of the discovery session; until its branch changes, an attached worker is
  never treated as this app's own.

### r5.1 as built (worker `ba6f0602`, app branch `feat/autopilot-w1-worker-r5` @ `846c0721`)

- The worker signs with `"jobbored-worker-launch-proof:"`; a worker test asserts its answer never equals the API-label proof.
- The app checks the worker only with that label. Proven on the evidence branch (`feat/autopilot-nightly-proof` @ `c4b678a2`) against
  the real worker `/health`: accepted with the right token; not accepted with another token; a relayed API-label answer is not accepted.
- `uncertainRows` is capped at 200 by the worker; the timer posts written and uncertain rows together, de-duplicated by the append
  route's identity, in chunks of at most 200.
- Same evidence branch: strict contract test, search-to-prepare, the r4.1 failed-run case and an `uncertainRows` case through the real
  worker all pass; no token in any log line or stored record.

## r6 as built by the worker (`e2555efd`, 2026-12-12): its Sol round-2 fixes

All additive, and only on the token-gated nightly `GET /runs/:id`:

- `errorCode: "google_signin_expired"`, set next to the sign-in message whenever Google refused the token.
- `writeUnconfirmed: true` with `unconfirmedRowCount` (at most 200): present only when true; informational; `state` does not change.
  A confirming read failed, so some rows may be in the Sheet without being listed.
- `POST /runs` replay answers the same `state` as the GET.
- No provider error text is kept anywhere; messages are structured summaries.
- A lost append that the confirming read finds present ends the write successfully (`uncertainRows [X]`), not `write_failed`.
- `written` keeps the acknowledged count across retries, above the 200 cap.

### Caller follow-ups (this program)

- The timer keys its "sign in again" sentence on `errorCode === "google_signin_expired"` (and keeps its existing reading of a failed
  run without the code, for older workers).
- On `writeUnconfirmed` the timer still hands over `writtenRows` and `uncertainRows`, does not retry and does not fail the night; the
  run log adds one plain sentence with the count. It never copies the worker's message text into the owner's run log.

### r6 as built on the caller side, and r6.1 (2026-12-12)

- The timer never copies the worker's `message` into the owner's run log, a log line or a stored record, on any path. It writes its own
  sentences. One exception for workers without the code: a message that is exactly the contract's sign-in sentence is recognised (not copied).
- `writeUnconfirmed` only arrives on a failed run (the worker sets it on the throwing path). The run log then reads "Nightly search did
  not finish. N roles may have been saved to your Sheet without confirmation; JobBored will pick them up the next time it reads your Sheet."
- **r6.1, `errorCode: "google_sheet_forbidden"`** (worker branch `fix/nightly-sheet-forbidden` @ `09ef33f2`, not on main yet): an HTTP 403
  from Google. The timer says "Nightly search did not finish: JobBored cannot write to this Sheet. Check that this Google account can
  edit it." Until that worker change lands, a 403 arrives as `google_signin_expired`.
