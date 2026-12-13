# Wave 9 orders: make CI green on draft PR #188

Written by the program host. **This file wins over the earlier wave files where they disagree.**

CI on PR #188 (head `3b8183a5`, run `48983054963` and desktop run `48983054910`) passed unit tests, discovery tests, lint, contracts,
audits, the secret scan, e2e-smoke and most e2e shards. It failed five jobs. None were caught locally because no lane ran the
Playwright suites CI runs. From this wave on, the integrator runs every CI job's local equivalent before pushing.

## C1: `server-image-smoke` (both Dockerfiles), branch `feat/autopilot-ci-fix-smoke`

`GET /health?deep=1` no longer launches the PDF browser (finding W1-B1), so the smoke step's `checks.playwright.ok` is false.

Keep every health GET launching nothing. Add `POST /health/probe` for a hosted server without the workflow service: behind the API
token gate, refused with `403 origin_not_allowed` when the request carries any `Origin`, single-flight, reusing a check newer than 30
seconds; it answers the same body as `GET /health?deep=1`. The CI smoke step calls the POST, then asserts the GET reports the checked
result. Tests: zero launches from any GET; one launch for two concurrent POSTs; a POST with an Origin and a POST without the token
(when one is configured) launch nothing.

## C2: release check RC-8 on CI, branch `feat/autopilot-ci-fix-rc8`

`release-check-source` (Linux) and `build-mac` (macOS, packaged) fail RC-8 with "the run left the sample role needs_you: The fact
check found wording it could not back up". The same sample passes on this Mac.

Find why (time zone, locale, date, Node build, installed browser, environment). Fix the cause. Do not loosen the fact check and do not
make RC-8 accept a failed role. If the product's drafting is not deterministic for the sample, that is the bug.

## C3: Playwright suites, branch `feat/autopilot-ci-fix-e2e`

- `e2e-journey (3/3)`: three tests in `tests/e2e-journey/shell-today.spec.mjs` (lines 127, 251, 279).
- `e2e-visual (2/3)`: `tests/e2e-visual/materials-w2.spec.mjs:453`, the Download menu at 1440 and 390 (`.case__docst` "drafted" not found).

Reproduce locally, find the commit that broke each (they passed when written), and decide per test: a product regression is fixed in
the product; a test whose page no longer signs in the way the product now requires gets a proper signed-in setup. No sign-out, account
or Sheet gate from waves 5 to 8 is weakened; their tests stay unchanged and green.

## Integrator

Merge the three into train 4 (trains 1 to 3 merge as usual). On the top run: the floor; every Playwright suite CI runs (read
`.github/workflows/ci.yml` and `desktop-mac.yml`, run each job's commands, all shards); the release check, canary and packaged check.
Push. CI on PR #188 then re-runs.

## C4 (added after the second CI run): the PDF browser stays offline, branch `feat/autopilot-ci-fix-pdf-offline`

The new sample test (C2) ran fully on the CI unit runner and found something real: while JobBored printed the sample PDFs, the installed
Google Chrome sent its own background requests (network time at `clients2.google.com`, `www.gstatic.com`, `www.google.com`,
`accounts.google.com`). The refusing proxy recorded and refused about fifty. None carries a document, but the app says nothing leaves
this computer, and the release check reports "0 outside sends". On a Mac, Chrome ignores the proxy environment variables, so neither the
release check nor this test can see the same requests there: the Mac result was blind, not clean.

Order: the browser JobBored starts to print a PDF must not be able to reach anything but this computer, whichever browser it is
(configured path, Playwright's build, installed Chrome, Chromium, Edge or Brave), on macOS and Linux. Build a wall, not a list of quiet
flags: the proof must show attempts failing closed, not just none being observed. Prove it with evidence that does not depend on a proxy
the browser may ignore (Chrome's own network log is one such source). The sample test keeps its "no subprocess sent a request outside"
assertion unchanged. Printing a PDF, the hosted images' PDF check and the fact check keep working.

## C5 (added after the third CI run, head `f204cd96`): the wall on the Linux runners, branch `feat/autopilot-ci-fix-wall-linux`

Run `49003265803`: 19 jobs pass, two fail.

1. `release-check-source`: the new canary break `pdf-wall-off` was not caught the way the canary expects. RC-8 failed with `[RC-8:fence]`
   (the refusing proxy saw the attempt), not `[RC-8:pdf-egress]`. On this Mac it is caught by `[RC-8:pdf-egress]`. The check must not
   depend on which browser prints or on a browser's background chatter: RC-8 should prove positively that the PDF browser ran with the
   wall (from the browser's own network log), and the canary must be caught for that reason on macOS and Linux.
2. `e2e-visual (3/3)`: `tests/e2e-visual/scribe-v2.spec.mjs:564` (cover letter, 375, Chat compare) failed twice and seven other scribe-v2
   tests failed once and passed on retry. They passed on the two runs before the wall. Find out whether the wall slows or breaks the
   PDF browser on Linux (reproduce in a Linux container with the browser the CI job installs), fix the cause, and do not add retries
   or longer timeouts.

### C5 as built (train 4 head `73191f4a`)

- Cause of both failures (confirmed on Linux): a page that is reloaded while the Profile tab checks the local worker reads the cancelled
  check as "worker stopped" and asks to start the worker on its way out. Playwright's routes never see that request. It is the unexpected
  `POST /__proxy/start-discovery-worker` in scribe-v2, and in the release check it made the dev server probe port 8644, which tripped the fence.
  It predates the wall: CI retries hid it on `6d80cfb7` (6 flaky) and on an unrelated branch (7 flaky).
- `181dc9d1` + `04a98850`, `settings-profile-tab.js`: a mark set on `pagehide` and cleared on `pageshow`; the start request waits one task and
  checks the mark again, because Chromium runs window `pagehide` listeners in the order they were added, capture or not (measured), and a
  cancelled fetch's rejection runs between two listeners. Stress harness with an earlier listener: 3 of 12 leaks with the mark alone, 0 of 48 with the wait.
- `6be77927`: the release check's hook sends each new PDF browser one probe to its own listener on 127.0.0.1; RC-8 requires each launch's own
  network log to show the wall's proxy settings, every request routed to the dead proxy, the resolver answering not-found, and the probe never
  arriving. The canary needs the tag `[RC-8:pdf-egress]` and the reason "ran without the wall". Ten wall variants (one part removed at a time,
  Linux and Mac) were all caught. The product's wall is unchanged.
- `85368e7e`: the driver keeps every failure reason of a check (it cut the combined text at 900 characters).
- `73191f4a`: the e2e jobs upload traces from `test-results/` at the repository root, where Playwright writes them.
- Main `90bc9911` (#192, the worker's `google_sheet_forbidden` code) is merged in.
- Checks on this Mac at the merged head: npm test 9699 / 9688 pass / 0 fail; desktop 359/359; lint, typecheck, contracts 0; release check RC-1..8,
  canary 5/5; packaged RC-1..9, canary 1/1; e2e-smoke 33, e2e-journey 155, e2e-visual 146 pass + the two Mac-only Leads baselines.
  On Linux (arm64 container, verifier): release check and canary pass, e2e-visual 62/45/41, e2e-journey 108/0/47, e2e-smoke 33.
- Not verified: Safari or iOS `pagehide` behaviour; the WebRTC flags from the net log (the offline proof test covers them).

## C6 (after the fifth CI run, head `73191f4a`): two more intermittent failures, both traced to real behaviour

Run `49019775793`: 18 jobs pass. `release-check-source` failed with `[RC-7:server-egress] ... "who":"browser" ... CONNECT docs.google.com:443`;
`test-shard (unit)` failed `tests/autopilot-w1-owner-records.test.mjs:274` (owner tag `s:<uuid>` where the address hash was expected).
Two lanes, each with a verifier, one repair round and a second verifier; the parent closed what the second verifiers still found.

### As built (train 4 head `f9dc7014`)

**A leaving page sends nothing further.**
- Cause (confirmed, harness on Mac and Linux): a reload cancels the signed-in Sheet read; `sheets-read-load.js` read that as a failure and fell
  back to the public gviz and CSV reads on `docs.google.com` from the page on its way out. Before: 8 to 21 requests started by a leaving page in
  30 reloads; after: 0, with and without an earlier `pagehide` listener.
- New `page-leaving.js`, the first page script in `index.html`: `JobBoredPageLeaving.stillHere()` (mark on `pagehide`, cleared on `pageshow`,
  one-task wait). `settings-profile-tab.js` uses it instead of its private copy. It ships in the packaged app.
- Sites that now ask it after a failed request: the Sheet read fallbacks, the relay (a request without its token), enrichment (the paid model lanes),
  the workflow outbox, materials, Sheet rollbacks, "Set it up for me", the discovery run's steps and probes, the discovery drawer,
  manual "Add manually" (a row append), the userinfo failure path in `auth-session.js` (it deleted saved records), and the hunts flush
  (`hunts-store.js`, the next run's `retry-write` with the Google token; found by the second verifier, fixed by the parent, `f9dc7014`).

**The account tag around a refresh or a reload.**
- The CI failure was the test's timing (25 of 300 under load before, 0 of 300 after).
- Real race found and fixed: a silent refresh before Google had named the account kept the same session tag, so a queued move was posted with the
  refreshed token and kept for whichever account that token belonged to. An earlier token's records are now set aside unread until a naming decides.
- First verifier: that fix deleted a same-account move queued during an hour when userinfo was down. Repaired (`4a52c323`).
- Second verifier (ATK1r) and the commit security review: a reload adopted a set-aside record whose own answer from Google was still on its way.
  Fixed by the parent (`355f81b3`): only a token whose own question is closed is kept for a reload. Cost, chosen on the safe side: the same
  account can lose a move queued in that window if it reloads before Google answers.

**Checks on this Mac at `f9dc7014`:** npm test 9763 / 9752 pass / 0 fail; desktop 359/359; lint, typecheck, contracts 0; release check RC-1..8,
canary 5/5; dist; packaged RC-1..9, canary 1/1; e2e-smoke 33, e2e-journey 155, e2e-visual 146 pass + the two Mac-only Leads baselines; gitleaks clean.
Linux (verifiers, 1.5 CPUs, before the parent's two small fixes): release check and canary 3 of 3, e2e 33 / 155 / 148.

**Not verified:** Safari, WebKit and Electron `pagehide` order; the cost of the one-task wait in a background tab (timers can be slowed to about a
second there, on failure paths only); the discovery drawer, probes and manual-entry sites in a real browser (vm tests only); the release-check
flake itself could not be reproduced through the release check (the leak counts come from the harness).

**For the owner:**
1. Should a signed-in session fall back to the public Sheet read at all? On a link-shared Sheet the page then looks signed in while every write
   fails. The lanes and verifiers recommend: no fallback when signed in, show the real error. Left as is.
2. The ATK1r trade-off above (lose a same-account move in a narrow window, never adopt one that may be another account's).
3. A dismiss on a leaving page can leave the Sheet marked without its Blacklist row, as when a tab is closed mid-write. Reconcile on next load?
4. A scheduled browser run stopped by a reload still records "last fired", so the next one waits a full interval (older behaviour).

**Open, older than this change:** two tabs on one account: the second tab's naming deletes the first tab's session-tagged move while the first
tab is in an unconfirmed window (ATK7; same-account loss, no cross-account exposure).

### C6 closing: the sixth and seventh CI runs

- Run `49042978980` on `f9dc7014`: 20 jobs pass; `build-mac` failed its packaged release check, RC-7, on an uncaught page error recorded in
  RC-4: `Cannot read properties of undefined (reading 'host')` at `sheets-writeback.js:11`. Cause (reproduced by delaying `bridge-registry.js`
  800 ms): the inbox redraws on an account event, and when the script that wires the app's host has not run yet, `listWriteIncidents()` asked a
  host that was not there. Older than this wave; a slow runner showed it. Fix `69b389d5`: `hasWriteAccess()` answers no until the host is
  wired; `tests/sheets-writeback-before-host.test.mjs` fails without it. 1 error before, 0 after at 300, 800 and 2500 ms.
  Not checked: slow loads of scripts other than `bridge-registry.js` and `app.js`.
- Run on `69b389d5`: **all 21 jobs pass** (draft-release skipped, as on every pull request). PR #188 is mergeable and clean, still a draft.
- Checks on this Mac at `69b389d5`: npm test 9765 / 9754 pass / 0 fail; desktop 359/359; lint, typecheck, contracts 0; release check RC-1..8,
  canary 5/5; dist; packaged RC-1..9, canary 1/1; e2e-smoke 33, e2e-journey 155, e2e-visual 146 pass + the two Mac-only Leads baselines.
