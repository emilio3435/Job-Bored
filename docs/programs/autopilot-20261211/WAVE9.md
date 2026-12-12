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
