# W4: Packaged-app release check with screenshots

Program: autopilot-20261211. Workstream W4, "What ships is what you see".
Branch: `feat/autopilot-program`. Status: design, not built.

Words used here:

- **Check ports**: 18580 (dashboard), 18581 (API), 18582 (worker). Never 8080, 3847 or 8644 (the **live ports**).
- **Hold mode**: the app's existing smoke mode, extended to keep its servers up until a driver has finished.
- **Driver**: the Node script that starts the app, runs the browser journey, and writes the report.
- **Source mode**: the same journey against the three servers started from the checkout, with Node standing in for Electron. Fast, but it is not the packaged app.

---

## 1. Outcome

What the owner sees:

1. **A release cannot be drafted from a build that does not render.** When a desktop release is dispatched, the workflow opens the app it just built, loads sample jobs, opens the morning page and a role's dossier, and clicks through the dossier tabs. If any of that is missing, the build job goes red and no draft release is created.
2. **Every draft release carries pictures of itself.** Six screenshots (morning page and dossier, at desktop and phone widths) and a one-page summary are attached to the draft, next to the DMG. The owner looks at them before publishing.
3. **One command before dispatching.** `npm run release-check` runs the same journey against the current checkout in about a minute. `npm run release-check:packaged` runs it against a locally built app.
4. **The check says what it did not look at.** The summary lists what was launched, that the data was sample rows, and what was not covered (Google sign-in, the real Sheet, the updater, the tray, the installer).

The two failures from today are the first two things the check is built to catch:

- the tabbed dossier not rendering because its switches were off, and
- the page talking to a server other than the one the app started.

---

## 2. Current state

All line numbers are in this worktree at `50687454`.

### 2.1 What the release workflow proves today

- `.github/workflows/desktop-mac.yml:238-250` runs the packaged app with `JOBBORED_DESKTOP_SMOKE=1` on ports 18580 to 18582. That is the only runtime check.
- `desktop/main.mjs:362-437` (`runSmoke`) makes a throwaway HOME (`:367`), starts the supervisor, asks `/__proxy/ping`, calls `evaluateSmoke` (`:414`), does `GET /` and checks only for status 200 (`:416-419`), stops, deletes the HOME (`:435`) and exits.
- `desktop/app-config.mjs:85-97` (`evaluateSmoke`) requires every service to be `running` (so an attached foreign server fails), `ping.runtime === "desktop"` and `ping.desktopVersion` equal to the app version.
- No page is rendered. No script runs. `/config.js` is never fetched. `/api/workflow/health` is never asked. No screenshot exists. This is how the invisible dossier shipped.
- `desktop-mac.yml:252-262` uploads only the DMG, zip, blockmap and `latest-mac.yml`. `:293` builds the draft's file list from the same four patterns.
- The workflow runs on pull requests only for `desktop/**`, the workflow file and `scripts/lib/runtime-env.mjs` (`:24-28`). A change to `dawn.js`, `today.js`, `role-case.js` or `dev-server.mjs` does not start it.
- Desktop unit tests (`desktop/test/*.test.mjs`) are not run by any workflow (confirmed: no workflow contains `--prefix desktop` except install and stage).

### 2.2 What turns the tabbed dossier on

Two switches, both now defaulted on for the desktop app by PR #183:

- Page side: `dev-server.mjs:988-992` appends a marker to the served desktop `config.js` that sets `jobBoredRuntime = "desktop"` and `roleWorkflowEnabled = true` when it is undefined. `role-workflow.js:17-31` treats the workflow as enabled only when that is true and the page host is loopback. `role-case-model.js:823-838` builds the workflow view only when `JBRoleWorkflow.enabled()`; `role-case.js:1872-1879` renders the tabbed page only when that view exists, otherwise the old layout.
- Server side: `scripts/lib/runtime-env.mjs:167-191` sets `JOBBORED_WORKFLOW=1` and `JOBBORED_WORKFLOW_DIR`. `server/index.mjs:401-403` and `server/workflow-api.mjs:166-171` mount `/api/workflow/*` only then. When the API is not mounted the tabs still render, with the notice "Workflow API offline" (`role-case.js:1262`).

So "the dossier rendered" needs three facts: the tab markup exists, the API answers `/api/workflow/health`, and the page does not report the workflow as offline.

### 2.3 Hooks that already exist

- Regions: `[data-region="today"]` (`index.html:365`, `today.js:36`), `[data-region="dawn"]` (`index.html:374`, `dawn.js:20`), `[data-region="role"]` (`index.html:478`). The view in front is on `body[data-jb-view]`.
- Today rows: `[data-today-band]`, `[data-today-action="open-role"]` (`today.js:115-116`).
- Dossier: `[data-workflow-stage]`, `nav[aria-label="Dossier sections"]` with `[data-case-tab]` buttons, `[data-case-page]` panels (`role-case.js:1781-1785`). Tab ids: `posting`, `fit`, `drafts`, `application` (only when active), `notes`.
- A signed-in session without Google: `tests/e2e-fixtures/hermetic-harness.mjs:633` (`stageSignedInDisposableAuth`) writes a disposable session and Sheet id into browser storage. `PIPELINE_HEADERS` (`:51`) and `DISPOSABLE_AUTH` (`:31`) are exported. Onboarding is skipped with `CommandCenterUserContent.completeInfraSetup()` and `completeOnboarding()` (`user-content-store.js:1395`, `:1408`), as `tests/e2e-journey/shell-today.spec.mjs` does.
- The supervisor is Electron-free (`desktop/supervisor.mjs:1-5`) and `scripts/desktop-selftest.mjs` already runs the servers in desktop mode from Node.
- Staging excludes `tests/` (`desktop/scripts/stage.mjs:47`) and the Electron package excludes `desktop/scripts/` (`desktop/electron-builder.yml:14-20`), so check code placed there never ships.
- `npm test` picks up any `tests/**/*.test.mjs` (`scripts/run-tests.mjs:6-27`); `.spec.mjs` files are Playwright only.

### 2.4 Findings from a probe run for this spec

I ran the journey below against this checkout (dashboard and API started through `runtime-env.mjs` in desktop mode, throwaway HOME, ports 18790 and 18791, Playwright Chromium). The scratch scripts were deleted afterwards; nothing in the repo changed. **This was the source tree under Node, not the packaged app.**

| Run | Result |
| --- | --- |
| As shipped | Seeded `config.js` has no workflow key; the page reports `roleWorkflowEnabled: true`, runtime `desktop`. Opens on Today. Today and Daily Brief visible. "Open dossier" on a Researching row opens the tabbed dossier with five tabs; each tab shows its panel. Workflow API 200, not offline. No horizontal overflow at 390 px. |
| Page switch forced off | Old dossier layout, zero tabs. This is today's failure, and the tab check fails on it. |
| `JOBBORED_WORKFLOW=0` | `/api/workflow/health` is 404. Tabs render, notice "Workflow API offline". The health and offline checks fail on it. |
| No origin allowance | Tabs render, workflow offline. See 2.5. |

Other things the probe showed:

- **The fixture switch is the wrong data path for this check.** `roleWorkflowFixture: true` makes the app open on Pipeline instead of Today (`flowing-chrome.js:667-671`) and adds `body.jb-workflow-preview`, which hides the Leads view, settings, the account menu and more (`workflow-ui.css:865-871`). Screenshots taken that way are not what the owner sees. The check uses a staged session and a stubbed Sheets API instead, which leaves the app in its normal mode.
- **Preview mode is also wrong.** `JOBBORED_PREVIEW=1` turns off most API routes (`server/index.mjs:344-355`) and all `/__proxy/*` (`dev-server.mjs:3670`). The check never sets it.
- The page calls the API at `http://127.0.0.1:3847` directly. That default is hard-coded in about twenty browser files (`role-workflow.js:22`, `pipeline.js:230`, `role-materials.js:357`, ...), and browser-stored overrides cannot change the API base (`config-overrides.js:33-63`). It also asks `http://127.0.0.1:8644/health`. On a developer Mac those are the owner's live servers.
- On load the page sends `POST /__proxy/start-discovery-worker`. That route acts on the host.
- On load the page makes two Sheets reads (`values/Pipeline!A:ZZ`, `?fields=sheets(...)`) and one Sheets POST (`developerMetadata:search`). Nothing else is written.

### 2.5 Why the API needs one allowance on check ports

With no configured origins, the API trusts a browser origin only if it is `http://localhost:8080` or `http://127.0.0.1:8080` and JobBored's dashboard answers there (`server/security-boundaries.mjs:23-26`, `:105-134`; `server/index.mjs:207-208`, `:304-330`). A page served from port 18580 is refused with 403, so the dossier shows "offline" even though everything is healthy. The dashboard's CSP is not a problem: it already allows any loopback port (`scripts/lib/browser-csp-policy.mjs:37-38`).

---

## 3. Design

### 3.1 Shape

```
driver (scripts/desktop-release-check.mjs)
  1. start the stack on check ports
       packaged: <App>/Contents/MacOS/JobBored in hold mode
       source:   desktop/supervisor.mjs from the checkout, under Node
  2. ask the servers directly (ping identity, workflow health)
  3. run the Playwright journey (tests/release-check/) in Chromium
  4. copy logs, release the hold, confirm ports are free
  5. write report.json, release-check.md and six PNGs; exit 0 or 1
```

Until W3 adds a window, a browser pointed at the app's own servers is exactly what the app shows: today it opens the default browser (`desktop/main.mjs:162`). Slice S5 adds the app's own window once it exists.

Nothing test-only is added to the dashboard, the API or the worker. The only product change is in the Electron shell's existing smoke branch.

### 3.2 Hold mode (the one app change)

Environment, read only when `JOBBORED_DESKTOP_SMOKE=1`:

| Variable | Meaning |
| --- | --- |
| `JOBBORED_SMOKE_HOLD=1` | After the health verdict passes, stay up until released. |
| `JOBBORED_SMOKE_HOLD_SECONDS` | Longest hold. Default 300. Integer 30 to 900; anything else is a `TypeError` and the run fails. |
| `JOBBORED_SMOKE_DASHBOARD_PORT`, `_API_PORT`, `_WORKER_PORT` | Unchanged (`desktop/app-config.mjs:13-17`). |

Behaviour in `runSmoke` when hold is on:

1. Everything up to and including the verdict and `GET /` is unchanged. If the verdict fails, there is no hold: print the result line and exit 1 as today.
2. The children's base environment gains one key, `COMMAND_CENTER_ALLOWED_ORIGINS=http://localhost:<dashboard>,http://127.0.0.1:<dashboard>` (see 2.5). Nothing else is added. Plain smoke (no hold) is byte-for-byte unchanged.
3. Print one line: `JOBBORED_DESKTOP_SMOKE_READY {"ok":true,"version":…,"packaged":…,"appRoot":…,"home":…,"ports":{…},"pids":[…],"holdSeconds":…}`. `pids` is `supervisor.ownedPids()` (`desktop/supervisor.mjs:538-540`).
4. Hold until the first of: stdin ends or closes, `SIGTERM`, `SIGINT`, an app quit request, or the hold time runs out.
5. Take a fresh supervisor snapshot. Any service not `running` adds a failure (a server died while being driven).
6. Stop the supervisor, confirm the ports are free, print `JOBBORED_DESKTOP_SMOKE_RESULT {…}` with two new fields, `held: true` and `holdEndedBy: "stdin" | "signal" | "quit" | "timeout"`, delete the HOME, exit. `timeout` is a failure.

Two details the builder must get right:

- `desktop/main.mjs:445-452` returns early from `before-quit` in smoke mode. In hold mode a quit must go through step 5 and 6 instead, or the detached children are orphaned on the check ports.
- stdin end is the dead-man's switch: if the driver dies, its pipe closes and the app cleans up.

New pure functions in `desktop/app-config.mjs`, unit-tested:

```js
/** @returns {{ hold: boolean, seconds: number }} */
export function resolveSmokeHold(env)
/** @returns {{ COMMAND_CENTER_ALLOWED_ORIGINS: string }} */
export function smokeHoldChildEnv(ports)
```

### 3.3 The driver

`scripts/desktop-release-check.mjs` (not staged, not packaged):

```
node scripts/desktop-release-check.mjs --source              [--out <dir>]
node scripts/desktop-release-check.mjs --app <JobBored.app>  [--out <dir>]
node scripts/desktop-release-check.mjs --app auto            # first desktop/dist/*/JobBored.app
```

Default `--out` is `desktop/dist/release-check/` (already gitignored). The directory is emptied at start so stale pictures cannot pass as new.

Steps:

1. Resolve ports with `resolveSmokePorts` (reused; refuses live ports). If any check port is busy, stop with a message. Kill nothing.
2. Start the stack.
   - Packaged: spawn `<app>/Contents/MacOS/JobBored` with stdin piped and env `JOBBORED_DESKTOP_SMOKE=1`, `JOBBORED_SMOKE_HOLD=1`, the three ports, plus `PATH`, `HOME`, `TMPDIR`, `LANG` only. Wait up to 150 s for the READY line. A RESULT line or an exit before READY is a failure; its JSON goes into the report.
   - Source: make a temp HOME; call `createSupervisor` from `desktop/supervisor.mjs` with `appRoot` = repo root, `execPath` = `process.execPath`, `desktopVersion` = `"0.0.0-source"`, the check ports, `runtimeEnv` = `scripts/lib/runtime-env.mjs`, `baseEnv` = `{ PATH, TMPDIR, ...smokeHoldChildEnv(ports) }`, `restartBudget: { max: 0, windowMs: 1 }`, `timing: { monitorIntervalMs: 0, healthTimeoutMs: 90_000 }`; then `evaluateSmoke`. This is the app's own supervisor with the app's own settings.
3. Ask the servers from Node (no Origin header on the API; the dashboard ping needs `origin: http://localhost:<dashboard>`):
   - `/__proxy/ping`: `runtime === "desktop"` and `desktopVersion` equals the version from step 2.
   - `/api/workflow/health`: 200, `ok === true`, `workflow === "job-bored-workflow.v1"`.
4. Run `npx --no-install playwright test --config tests/release-check/playwright.config.mjs`, passing the dashboard URL, API port, worker port, expected version, mode and out dir in `JOBBORED_RELEASE_CHECK_*` variables.
5. Copy `<home>/.jobbored/logs/` into `<out>/logs/`.
6. Release: close stdin, wait up to 30 s for RESULT. If the app is still alive, `SIGTERM`; after 10 more seconds `SIGKILL` the app pid and the pids from READY, and only those. Confirm the three ports are free. Source mode: `supervisor.stop()`, delete the temp HOME.
7. Write `report.json` and `release-check.md`. Exit 0 only if steps 2, 3, 4 and 6 all passed and exactly the six expected PNGs exist, each over 10 kB.

### 3.4 The journey

Files in `tests/release-check/`: `playwright.config.mjs`, `release-check.spec.mjs`, `fixtures.mjs`, `fence.mjs`, `seams.mjs`.

**Data (`fixtures.mjs`).** Four fictional rows in `PIPELINE_HEADERS` order, with dates relative to today:

| Company | Title | Status | Other | Appears in |
| --- | --- | --- | --- | --- |
| Northwind Studio | Growth Analyst | New | fit 9, found today | Today, "worth a look" |
| Cedar Relay | Revenue Operations Lead | Researching | fit 8 | Today, with "Open dossier" |
| Fieldroom | Customer Analytics Lead | Applied 9 days ago | follow-up due yesterday | Today, "follow-up slipped" |
| Harbor Array | Market Operations Manager | Applied 40 days ago | no reply | Daily Brief, "let these go" |

The session is staged with `stageSignedInDisposableAuth(page, DISPOSABLE_AUTH)`, then `completeInfraSetup()` and `completeOnboarding()`, then a reload.

**Network fence (`fence.mjs`).** One `page.route("**/*")` handler, rules in this order:

| Request | Action |
| --- | --- |
| Check dashboard origin, GET or HEAD | Continue to the real server. **`/config.js` is never replaced**; it must be what the app serves. |
| Check dashboard origin, other methods, path `/__proxy/*`, `/profile*` or `/api/leads/chat` | Answer 503 `{ ok: false, releaseCheck: true }` and record under `hostWritesStubbed`. Same rule as the hermetic harness (`hermetic-harness.mjs:218`): a browser suite never reaches a route that acts on the host. |
| `127.0.0.1:3847` or `localhost:3847` | `route.continue({ url })` with the port changed to the check API. Count under `repointed`. |
| `127.0.0.1:8644` or `localhost:8644` | Same, to the check worker. |
| Port 8080 on loopback | Abort and record under `livePortHits`. This fails the run. |
| Check API or check worker origin | Continue. |
| `sheets.googleapis.com` GET `…/values/Pipeline…` | The header row plus the four rows. |
| `sheets.googleapis.com` GET `…?fields=sheets(…)` | `{ sheets: [Pipeline 100, Blacklist 101, DiscoveryRuns 102] }`. |
| `sheets.googleapis.com` GET, other ranges or `values:batchGet` | Empty values. |
| `sheets.googleapis.com` POST `…/developerMetadata:search` | `{}`. |
| `sheets.googleapis.com`, any other non-GET | Answer 200 `{}` and record under `sheetWrites`. This fails the run: the journey only reads. |
| `accounts.google.com/gsi/client` | A stub script (same shape as the hermetic harness). |
| `www.googleapis.com/oauth2/v3/userinfo` | `{ email: DISPOSABLE_AUTH.userEmail }`. |
| Google Fonts | Empty 200. |
| Anything else | Abort. GET goes under `externalBlocked` (reported, not a failure). Any other method goes under `externalWritesBlocked` and fails the run. |

The last row is also the program's hard rule made mechanical: during the check nothing can leave the machine, and an attempt to send something is a failure.

**Selectors (`seams.mjs`).** Every selector the journey uses lives in this one file, keyed on `data-*` attributes, ARIA names and visible text. No CSS class names, no pixel comparisons. The repaint session can change the look freely.

```js
export const SEAMS = {
  layout: "today+brief",            // W2 changes this to "morning"
  viewAttr: "data-jb-view",         // on <body>
  morningView: "today",
  today: '[data-region="today"]',
  brief: '[data-region="dawn"]',
  morning: '[data-region="morning"]',          // does not exist yet; W2's spec adds it above Today
  morningReady: '[data-region="morning"][data-morning-page-state="ready"]',
  morningSection: (id) => `[data-morning-section="${id}"]`,
  openDossier: '[data-today-action="open-role"]',
  dossier: "[data-workflow-stage]",
  dossierTabs: 'nav[aria-label="Dossier sections"] [data-case-tab]',
  dossierPage: (id) => `[data-case-page="${id}"]`,
  requiredTabs: ["posting", "fit", "drafts", "notes"],
  inbox: null,                      // S6: W2's hooks, [data-morning-item] and [data-morning-action]
};
```

**Checks.** One Playwright test per id, in serial mode on one shared page, so the JSON reporter gives the driver a pass or fail per id. Viewport 1440 x 900 unless stated; `reducedMotion: "reduce"`; wait for `document.fonts.ready` before each screenshot.

| Id | Check | Fails when |
| --- | --- | --- |
| RC-1 | Config as shipped. In the page: `jobBoredRuntime === "desktop"`, `roleWorkflowEnabled === true`, `roleWorkflowFixture !== true`, `JBRoleWorkflow.enabled() === true`. | Today's failure: the page switch is off. |
| RC-2 | Identity. `fetch("/__proxy/ping")` from the page: runtime `desktop`, `desktopVersion` equals the expected version. | The page is talking to some other server. |
| RC-3 | Morning page (after W4-S6a, on W2's page). With no click after load: `body[data-jb-view]` is the morning view; `[data-region="morning"]` reaches `data-morning-page-state="ready"` and its head title is visible; the morning, Today and Daily Brief hosts are visible; each of the six `data-morning-section` roots occurs once on them and all but `ready` (hidden while the inbox is empty) are visible; each sample role is drawn by exactly one `[data-morning-card]`, inside the section `JobBoredToday.data.getOwnership` names and carrying that owner; the interview-tomorrow row has one visible open-dossier control and it opens the dossier; Pipeline and dossier regions are hidden; the "Views" navigation marks Today as current. At 390 x 844: the three hosts still visible and `scrollWidth - clientWidth <= 1`. | A morning section is missing or doubled, a role is drawn twice or by the wrong section, the dossier cannot be opened from the morning page, or the page overflows a phone. |
| RC-4 | Only sample data. `JobBored.getPipelineJobs()` companies are exactly the four fixture names. | The page read something other than the stub. |
| RC-5 | Tabbed dossier. Click `openDossier` on the Cedar Relay row. Exactly one `[data-workflow-stage]` is visible. The tab list contains every id in `requiredTabs`. For each tab present: click it, its panel is not hidden and has text, the tab has `aria-current="page"`, every other panel is hidden. | Today's failure: the old layout renders, or a tab is dead. |
| RC-6 | Workflow service live. A `GET …/api/workflow/roles` response with status 200 was seen; `JBRoleWorkflow.statusFor(job).offline === false`; the dossier does not contain "Workflow API offline". | The API did not mount the workflow, or the page cannot reach it. |
| RC-7 | Clean run. No uncaught page error; no script or stylesheet from the dashboard origin answered 400 or above; `livePortHits`, `sheetWrites` and `externalWritesBlocked` are empty. | A file is missing from the bundle, or the page touched a live port or tried to write. |

Console errors are recorded in the report but do not fail the run (blocked external requests log as errors). The script and stylesheet rule in RC-7 is how a file left out of the bundle is caught without keeping a file list: staging copies only tracked files, so a new untracked script would be missing from the app. **Unverified:** that today's page loads with no such failure. If the builder finds one, report it; do not exclude it.

**Screenshots.** Full page, fixed names so a re-run replaces them:

1. `release-check-01-morning-desktop.png` (1440 wide)
2. `release-check-02-morning-narrow.png` (390 wide)
3. `release-check-03-dossier-posting-desktop.png`
4. `release-check-04-dossier-fit-desktop.png`
5. `release-check-05-dossier-drafts-desktop.png`
6. `release-check-06-dossier-narrow.png`

They are evidence for a person to look at. They are never compared to a baseline.

**Playwright config.** Same shape as `tests/e2e-smoke/playwright.config.mjs`: headless, one worker, 90 s timeout, `retries: process.env.CI ? 1 : 0`, trace kept on failure, reporters `list` and `json` (into the out dir).

### 3.5 Proving the check can fail (canary)

`tests/release-check/canary.mjs`, run by `npm run release-check:canary` in source mode. It runs the journey twice with a deliberate break and passes only if the expected check fails:

| Break | How | Must fail |
| --- | --- | --- |
| `switch-off` | The fence appends `;window.COMMAND_CENTER_CONFIG.roleWorkflowEnabled = false;` to the real `/config.js` response. | RC-1 and RC-5 |
| `api-unmounted` | `JOBBORED_WORKFLOW=0` in the supervisor's base env. | Driver step 3 (workflow health) and RC-6 |

The break is selected by `JOBBORED_RELEASE_CHECK_BREAK`, which only the fence and the source-mode driver read. The packaged path ignores it, and the driver refuses `--app` together with that variable.

### 3.6 Report

`report.json`:

```json
{
  "schema": "jobbored-release-check.v1",
  "ok": true,
  "mode": "packaged",
  "app": { "path": "…/JobBored.app", "version": "1.2.0", "packaged": true },
  "ports": { "dashboard": 18580, "api": 18581, "worker": 18582 },
  "seconds": 41.2,
  "checks": [{ "id": "RC-1", "title": "Config as shipped", "ok": true, "retried": false, "detail": "" }],
  "screenshots": [{ "file": "release-check-01-morning-desktop.png", "bytes": 183211 }],
  "network": { "repointed": 9, "externalBlocked": [], "hostWritesStubbed": [], "sheetWrites": [], "livePortHits": [], "externalWritesBlocked": [] },
  "smoke": { "…": "the app's RESULT line" },
  "notChecked": ["Google sign-in", "…"]
}
```

`release-check.md` is the same in plain words: a pass or fail line, a table of the seven checks, the screenshot list, and the fixed "not checked" list below.

### 3.7 Failure and honesty rules

1. A missing or undersized screenshot is a failure, never a pass with fewer pictures.
2. A check that passed only on retry is marked "passed on second try" in the summary.
3. The summary always states the mode. Source mode says "checkout under Node, not the packaged app" in its first line and its screenshots are never attached to a release.
4. The summary always carries this list: not checked are Google sign-in, reading or writing the real Sheet, discovery runs, the updater, the tray menu, first-run dialogs, the DMG and Gatekeeper, and (until S5) the app's own window. Also stated: API and worker addresses were re-pointed from the default ports to check ports, and one origin allowance was added to the API.
5. The main pass (RC-1 to RC-7) sets no product switch. A unit test reads the driver and every file in `tests/release-check/` and fails if any of them contains `JOBBORED_WORKFLOW_DIR` or `JOBBORED_PREVIEW`, assigns `roleWorkflowEnabled` anywhere except `fence.mjs`'s canary branch, or assigns `roleWorkflowFixture` anywhere except the sample pass added in S6.
6. The driver stops only processes it started: the app it spawned and the pids that app reported.
7. In the workflow, evidence is uploaded whether the check passed or not. The build artifacts are uploaded only if it passed, so `draft-release` cannot run after a failure.
8. Nothing in this workstream submits an application or sends a message. The fence makes any attempt a failure (RC-7).

### 3.8 Workflow changes (`.github/workflows/desktop-mac.yml`)

In `build-mac`:

1. New step after the installs: `npm test --prefix desktop`.
2. Replace "Smoke-test the packaged app" (`:238-250`) with:
   - "Install Playwright Chromium": cache `~/Library/Caches/ms-playwright` keyed on the installed `@playwright/test` version; `npx playwright install chromium` on a miss.
   - "Release check: drive the packaged app" (`timeout-minutes: 15`): find the app as today, then `node scripts/desktop-release-check.mjs --app "$app" --out desktop/dist/release-check`. Hold mode runs the old smoke verdict first, so nothing is lost by replacing the step.
   - "Publish the release-check summary" (`if: ${{ !cancelled() }}`): append `release-check.md` to `$GITHUB_STEP_SUMMARY`.
   - "Upload release-check evidence" (`if: ${{ !cancelled() }}`): artifact `jobbored-release-check-<version>`, 14 days, `desktop/dist/release-check/**` and `tests/release-check/test-results/**`, `if-no-files-found: warn`.
3. "Upload build artifacts" (`:252-262`): add `desktop/dist/release-check/*.png` and `desktop/dist/release-check/release-check.md`.

In `draft-release` (`:285-307`):

4. Add the PNGs and the summary to `files`. Before uploading, count the PNGs and fail unless there are exactly six.
5. Append to the draft notes: "Release check passed. Six screenshots attached; they show sample data only."

The workflow stays out of the required checks, as its header says (`:11-13`).

### 3.9 Commands

Root `package.json`:

```json
"release-check": "node scripts/desktop-release-check.mjs --source",
"release-check:canary": "node tests/release-check/canary.mjs",
"release-check:packaged": "node scripts/desktop-release-check.mjs --app auto"
```

Before dispatching a release, the owner or an agent runs:

```
npm run release-check                      # about a minute; the checkout
npm ci --prefix desktop                    # once
npm run dist:unsigned --prefix desktop     # builds desktop/dist/mac-universal/JobBored.app
npm run release-check:packaged             # the built app
open desktop/dist/release-check            # look at the six pictures
```

Both commands can run while the owner's real app is open: smoke mode takes no single-instance lock (`desktop/main.mjs:85`) and uses other ports.

---

## 4. Slices

All of S1 to S4 ride in the one W4 pull request. S5 and S6 wait on other workstreams.

### S1. Hold mode in the app (small)

Files: `desktop/app-config.mjs`, `desktop/main.mjs`, `desktop/test/app-config.test.mjs`.

Acceptance:

- `npm test --prefix desktop` passes with new tests: `resolveSmokeHold` (off by default, default 300, rejects 29, 901, `abc`); `smokeHoldChildEnv` returns exactly one key with both loopback spellings of the dashboard port.
- `npm run smoke --prefix desktop` prints the same RESULT fields as before and no READY line.
- `JOBBORED_DESKTOP_SMOKE=1 JOBBORED_SMOKE_HOLD=1 npx electron .` in `desktop/` prints READY; `curl -H 'Origin: http://localhost:18680' http://127.0.0.1:18681/api/workflow/health` returns 200 with that origin echoed in `Access-Control-Allow-Origin`; Ctrl-D prints RESULT with `"ok":true,"holdEndedBy":"stdin"`; `lsof -nP -iTCP:18680-18682 -sTCP:LISTEN` is empty afterwards.
- The same with `kill -TERM <pid>` gives `"holdEndedBy":"signal"` and empty ports.
- `JOBBORED_SMOKE_HOLD_SECONDS=30` with no release exits 1 with `"holdEndedBy":"timeout"`.

Depends on: nothing.

### S2. Driver, journey and canary in source mode (medium)

Files: `scripts/desktop-release-check.mjs`, `tests/release-check/playwright.config.mjs`, `release-check.spec.mjs`, `fixtures.mjs`, `fence.mjs`, `seams.mjs`, `canary.mjs`, `driver.test.mjs`, `no-switch.test.mjs`; `package.json` (three scripts).

Acceptance:

- `npm run release-check` exits 0; `desktop/dist/release-check/` holds six PNGs, `report.json` with seven passing checks and `"mode":"source"`, and `release-check.md` whose first line names source mode.
- `npm run release-check:canary` exits 0 and prints which checks failed for each break.
- With a listener on 18580 (`nc -l 18580`), `npm run release-check` exits 1 with a "port in use" message and the listener is still alive.
- `report.json` `network.livePortHits`, `sheetWrites`, `externalWritesBlocked` are empty; `repointed` is above zero.
- `npm test` passes, including `driver.test.mjs` (argument parsing; refusal of live ports; refusal of `--app` with a break; report is not ok when a PNG is missing) and `no-switch.test.mjs` (rule 5 of 3.7).
- `npm run lint:js` passes.
- A reviewer opens the six PNGs: Today and the Daily Brief with the four companies, the dossier with its tab row, and the top bar with all four views (Today, Pipeline, Leads, Dossier).

Depends on: nothing (source mode does not use hold mode).

### S3. Packaged mode, release gate, evidence on the draft (medium)

Files: `scripts/desktop-release-check.mjs` (`--app`), `.github/workflows/desktop-mac.yml`, `docs/DESKTOP-RELEASE.md` (sections 3 and 4: the new step, the six pictures, the local commands), `tests/release-check/driver.test.mjs` (READY and RESULT parsing against recorded lines).

Acceptance:

- Locally: `npm run dist:unsigned --prefix desktop && npm run release-check:packaged` exits 0 with `"mode":"packaged"` and the built app's version; no process is left on 18580 to 18582.
- On the pull request, the "Desktop (macOS)" run shows the release-check step green, the summary on the run page, and an artifact `jobbored-release-check-<version>` with six PNGs.
- A temporary commit that removes the `roleWorkflowEnabled` line from `DESKTOP_RUNTIME_MARKER` (`dev-server.mjs:992`) turns the step red at RC-1 and RC-5; "Upload build artifacts" is skipped; the evidence artifact is still uploaded. Revert the commit before merge and link both runs in the PR.
- `desktop-mac.yml` still has no entry in `ci.yml` or the ruleset.
- **Cannot be shown on a pull request:** the `draft-release` job needs the owner's secrets. After merge, the first dispatched release must show six PNGs and the summary on the draft; the PR description says so.

Depends on: S1, S2.

### S4. The source check on every pull request (small)

Files: `.github/workflows/ci.yml` (new job `release-check-source`, ubuntu, `continue-on-error: true`, same Playwright cache pattern as `e2e-smoke` at `:135-169`, runs `npm run release-check` then `npm run release-check:canary`, uploads `desktop/dist/release-check/**`).

Acceptance: the job appears on the PR, green, with the artifact; it is not in the required list.

Depends on: S2. Subject to open decision 2.

### S5. The app's own window (medium, blocked on W3)

Goal: once the app has a window, the same journey runs inside it, and a seventh picture, `release-check-07-app-window.png`, is added.

Preferred route: in hold mode only, when `JOBBORED_SMOKE_CDP_PORT` is set, the app appends Chromium's `remote-debugging-port` switch before `ready` and opens its normal main window on the check dashboard. The driver connects with `chromium.connectOverCDP("http://127.0.0.1:<port>")` and runs the same spec against that page.

Do a one-hour spike first. **Unverified:** whether Playwright can route and screenshot an Electron 44 window over CDP with this app's fuses (`enableNodeCliInspectArguments: false` at `desktop/electron-builder.yml:71` blocks Node's inspector flags; I believe it does not cover the Chromium switch), and whether the macos-15 runner gives Electron a usable window session.

Fallback if the spike fails: in hold mode the app waits for its window to finish loading, calls `webContents.capturePage()`, writes the PNG to a directory named by `JOBBORED_SMOKE_SHOT_DIR`, and adds `window: { url, title }` to READY. The driver then checks only that the window loaded the check dashboard origin (not the website, not port 8080) and that the picture is not blank. The full journey stays in Chromium.

Files: `desktop/main.mjs`, `desktop/app-config.mjs`, `scripts/desktop-release-check.mjs`, `tests/release-check/*`, workflow PNG count 6 to 7.

Depends on: W3's window, S3.

### S6. Morning page and inbox (small, blocked on W2; second half blocked on W1)

W2's spec (`W2-morning-page.md`, section 5.1) keeps the Today and Daily Brief hosts and adds `[data-region="morning"]` above them, with `data-morning-page-state`, six `data-morning-section` values and inbox hooks `[data-morning-item]` and `[data-morning-action]`. It also moves which rows Today draws, so RC-3's company names and the `openDossier` selector change.

**Whichever of W2 and W4 merges second makes this edit**, in that PR: set `layout: "morning"` in `seams.mjs`; RC-3 waits for `morningReady`, requires the sections W2 lists, and keeps the fixture companies visible somewhere on the page; `openDossier` points at whatever control opens a role from the morning page; add W2's rule that no `data-morning-role` value appears twice. Pictures 1 and 2 then show the merged page; the names do not change.

Inbox, in two steps:

1. **Sample pass (needs only W2).** W2 supplies inbox sample items only when `roleWorkflowFixture` is on, and the config file cannot be changed from the browser. So the inbox is checked in a second browser context on the same running stack, where the fence appends `;window.COMMAND_CENTER_CONFIG.roleWorkflowFixture = true;` to the real `/config.js` response. Nothing is written to the HOME. RC-8: the ready section shows at least one item; Approve on the sample application shows W2's success line and leaves `externalWritesBlocked` empty; Edit opens the tabbed dossier on "Résumé & letter"; closing returns to the morning page. Pictures `release-check-07-inbox-sample.png` and `release-check-08-inbox-edit-sample.png`. The summary labels this pass "sample mode: parts of the top bar are hidden in this mode", because fixture mode hides them (2.4). RC-1 to RC-7 never run in this context.
2. **Real inbox (needs W1).** When W1 can produce a ready item in an empty HOME without network or a model key, RC-8 moves into the main pass and the sample pass is deleted.

W2 also asks for a relaunch check (the "since you last looked" baseline survives a restart). In the browser pass that is a second load in the same context; a true app relaunch belongs with the window in S5.

Depends on: W2, S2. Step 2 depends on W1.

---

## 5. Contracts this workstream exposes

1. **Hold mode protocol.** `JOBBORED_SMOKE_HOLD`, `JOBBORED_SMOKE_HOLD_SECONDS`, the READY line and the two new RESULT fields, as in 3.2. Any workstream may start a packaged stack on check ports this way.
2. **`tests/release-check/seams.mjs`.** The single list of DOM hooks the release depends on. If a hook listed there is renamed without updating the file, the release check fails.
3. **`tests/release-check/fixtures.mjs` and `fence.mjs`.** Sample rows, session staging, the Sheets stub and the network rules. Other workstreams add rows and stub routes here.
4. **Check ids RC-1 to RC-7.** Stable names for reports and reviews. New checks take the next number (RC-8 inbox, RC-9 window).
5. **Commands.** `npm run release-check`, `release-check:canary`, `release-check:packaged`; output in `desktop/dist/release-check/`; `report.json` schema `jobbored-release-check.v1`.
6. **Release rule.** A draft release exists only if the check passed on that exact build, and it carries the pictures and summary.

---

## 6. Contracts it needs from the others

| From | Need | Until then |
| --- | --- | --- |
| W2 | The hooks in its section 5.1, as written there: `body[data-jb-view="today"]` stays the home page; `[data-region="today"]` and `[data-region="dawn"]` stay; `[data-region="morning"][data-morning-page-state]`, `data-morning-section`, `[data-morning-card][data-morning-role]`, `[data-morning-item]`, `[data-morning-action]`. The app opens on that page with no click, in fixture mode too. A control that opens a role's dossier stays reachable from the page. The dossier keeps `[data-workflow-stage]`, `[data-case-tab]`, `[data-case-page]` and the nav's accessible name "Dossier sections". **One addition W2's spec does not list:** if W4 has merged first, W2's PR updates `tests/release-check/seams.mjs` and RC-3 (S6). | `layout: "today+brief"`; the check passes on today's page. |
| W3 | Smoke and hold mode keep working with a window and a Dock icon: no dialogs, no single-instance lock, no updater, launchable from a terminal. In smoke mode the app sets `userData` to a folder inside the throwaway HOME before `ready`, so a staged session never lands in the owner's real profile. The window loads the dashboard at whatever port the supervisor used. A service that is `attached` rather than `running` keeps failing `evaluateSmoke`. If W3 makes ports dynamic, the page must learn the API address from the app (and the API must trust its own dashboard's origin); W4 then deletes its re-pointing rules and the origin allowance. | Browser-only pass (S1 to S4). No window picture. |
| W1 | A way to make one "ready" application in an empty HOME with no network and no model key (a documented sequence of `/api/workflow/actions` calls, or a seed script under `tests/`), shown through W2's inbox hooks. Approving in the check must make no external request. | W2's sample items in the S6 sample pass; before W2, `SEAMS.inbox = null` and RC-8 is absent. |
| Repaint session | Keep the `data-*` hooks and ARIA names in `seams.mjs`. Class names and colours are free. | Nothing to stub. |

---

## 7. Test plan

**Unit (`node --test`)**

- `desktop/test/app-config.test.mjs`: `resolveSmokeHold`, `smokeHoldChildEnv`; the existing smoke-port and `childBaseEnv` tests still pass unchanged.
- `tests/release-check/driver.test.mjs`: argument parsing, port refusal, READY and RESULT line parsing, report assembly, missing or small PNG makes the report not ok, `--app` with a break is refused.
- `tests/release-check/no-switch.test.mjs`: rule 5 of 3.7.

**DOM**

- None new. The hooks in `seams.mjs` are already exercised by `tests/e2e-journey/shell-today.spec.mjs` and `tests/e2e-smoke/case-dossier.spec.mjs`.

**End to end**

- `npm run release-check` (source): seven checks, six pictures.
- `npm run release-check:canary`: both breaks fail on the named checks.

**In the packaged app**

- `npm run release-check:packaged` on an unsigned local build: seven checks, six pictures, ports free afterwards.
- Hold mode by hand (S1 acceptance): release by stdin, by signal, by timeout; no orphaned children each time.
- The PR run of "Desktop (macOS)": green with evidence; red with the temporary break.
- After merge, first signed dispatch: the draft carries six PNGs and the summary (owner checks).

**Not covered by any of this, on purpose**: Google sign-in, the real Sheet, discovery, the updater, the tray, first-run dialogs, the DMG.

---

## 8. Risks and how the design reduces them

| Risk | Reduction |
| --- | --- |
| The check passes against a different server (the stale-server failure). | Check ports must be free before start; `evaluateSmoke` requires `running`, not `attached`; RC-2 checks the version from inside the page; a request to port 8080 fails RC-7. |
| The check itself turns the dossier on, hiding the real state. | It never replaces `/config.js`, never sets a workflow variable, never uses fixture or preview mode. RC-1 reads what the app served. `no-switch.test.mjs` guards the files. |
| The check goes green forever. | The canary breaks the two switches and requires the right checks to fail; it runs on every PR (S4). |
| Check ports are not the shipped ports. Two things differ: the page's API address is re-pointed, and the API gets one origin allowance. A bug only in the default-port wiring would be missed. | Both differences are named in every summary. The defaults are pinned by existing unit tests. W3's port work removes the difference. |
| Sample rows are not the real Sheet; sign-in is skipped. | Stated in every summary. The stub answers the real Sheets endpoints the page calls, so the real read code runs. |
| The page reaches the owner's live servers or host routes when run locally. | Live API and worker addresses are re-pointed; port 8080 is a failure; host-acting routes get a stub answer; HOME is a throwaway. |
| Orphaned servers after a crash or a cancelled job. | stdin dead-man's switch, signal handlers, hold timeout, and a last-resort kill of only the reported pids. Unverified in Electron until S1 is built. |
| Flaky run blocks a release. | One retry on CI, reported as such. Selectors are attributes, not layout. A red run is re-dispatched; there is no skip (open decision 3). |
| Repaint or W2 renames a hook and the release goes red. | Intended. `seams.mjs` is the one place to update, and S4 shows the break on the PR that causes it, not at release time. |
| Pictures on a public release page. | Sample names only; RC-4 proves no other data was on the page. Still an owner choice (open decision 1). |
| macOS runner time. | Chromium install is cached; the old smoke launch is folded into the new step, so there is one launch, not two. Expected added time 2 to 4 minutes (estimate, not measured). |
| Extra files on the release confuse the updater. | Inferred safe: electron-updater reads `latest-mac.yml` and the zip named in it. Confirm on the first draft before publishing. |

Unverified, stated once: nothing here has been run against Electron or a packaged build. The probe in 2.4 used the checkout under Node. Hold-mode stdin and signal handling, Playwright's Chromium on the macos-15 runner, the artifact folder layout seen by `draft-release`, and everything in S5 are to be confirmed while building.

---

## 9. Open decisions for the owner

1. **Where the pictures live.**
   - A. Attach them to the draft in the public feed repo. They become public when the release is published. They show sample data only.
   - B. Keep them as workflow artifacts only (private, gone after 14 days) and put a link in the draft notes.
   - C. Attach to the draft, delete by hand before publishing.
   - Recommendation: A. It is what the program asked for, the data is fictional, and the pictures stay with the release they describe.

2. **How often the packaged app is checked.**
   - A. Packaged check on release dispatch and desktop-path PRs (today's trigger); the fast source check on every PR (S4).
   - B. Also run the packaged check on every PR that touches dashboard files. Each run is a 20 to 40 minute macOS build.
   - C. Packaged check at release only, no per-PR source check.
   - Recommendation: A. Most render breaks show up in the source check within a minute; packaging-only breaks are caught before any draft exists.

3. **Can a failed check be skipped in an emergency?**
   - A. No. To ship past a broken check, fix the check or the app in the PR.
   - B. A `skip_release_check` input on the dispatch form. The draft notes then start with "RELEASE CHECK SKIPPED" and carry no pictures.
   - Recommendation: A for now. The check exists because a release went out unseen; add B only if a real emergency shows the need.

---

## 10. Out of scope

- The app window, Dock icon and doorway removal (W3); the merged morning page (W2); the inbox and overnight drafting (W1).
- Compare-and-set in `sheets-writeback.js`. The journey performs no Sheet writes.
- Pixel baselines or visual diffs.
- Driving dossier actions (pasting a posting, building fit, drafting). It needs a stateful Sheets stub and approved sample sources in the HOME; W1's inbox work is the natural place.
- Real Google sign-in, the real Sheet, discovery runs, the updater, the tray, first-run dialogs, the DMG and Gatekeeper (already covered by the notarization step).
- Making the desktop workflow a required check.
- Windows or Linux builds.
