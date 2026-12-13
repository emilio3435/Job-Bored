# W3: a real Mac app

Program: autopilot-20261211. Workstream W3 of four (W1 agent inbox, W2 one morning page, W3 Mac app, W4 packaged-app release check).
Branch: `feat/autopilot-program`. Checkout: `/Users/emilionunezgarcia/Job-Bored/.claude/worktrees/feat-daily-brief-moves`.
Target release: desktop 0.2.0 (today's is 0.1.x; `desktop/package.json:4`, CI sets the real version).

How this spec was produced: by reading the code in this checkout on 2026-12-11. Nothing was run. Electron facts marked "(Electron 44 docs)" were checked against the v44 documentation. Google OAuth facts are from Google's published rules as understood at design time and were not re-read online in this session; they are marked "unverified" where the builder must confirm before coding.

Words used below:
- "the app": the packaged `JobBored.app` built from `desktop/`.
- "main": the Electron main process (`desktop/main.mjs`).
- "the page": the dashboard (`index.html` and its scripts) served by `dev-server.mjs`.
- "the three servers": dashboard (8080), API (3847), discovery worker (8644), started by `desktop/supervisor.mjs`.
- "app origin": `http://localhost:8080`, the origin the window loads.
- "foreign server": anything listening on one of the three ports that this build of the app did not start.

---

## 1. Outcome

What the owner sees after 0.2.0:

1. JobBored is in the Dock and in Cmd-Tab like any Mac app. Opening it shows a window within a second ("Starting JobBored…"), then the morning page. No browser tab opens.
2. Closing the window keeps JobBored running (it has overnight work to do). Clicking the Dock icon brings the window back. Cmd-Q quits and stops its servers.
3. Google sign-in happens once: the app opens the sign-in page in the normal browser, the owner approves, the window updates by itself. After that the app stays signed in across restarts.
4. If an old or different copy of JobBored is already running on this Mac, the app says so in plain words, names it, and offers to stop it. It never quietly shows that other copy's screens.
5. The first time the windowed app runs on a Mac that used 0.1.x, it offers to copy the owner's setup (sheet connection, resume, writing samples, settings) out of the browser into the app.
6. The new tabbed dossier is always what the app shows. No setting can turn it off, and the app refuses to start its API if the dossier service did not come up.
7. The menu bar briefcase stays, as a status light only: server states, restart, logs, start at login, updates, quit.
8. The website `jobbored.elioai.app` says "JobBored opens in its own window" and stops handing the browser tab over to `localhost:8080` when the windowed app answers.

---

## 2. Current state (verified by reading)

### 2.1 The app has no window

- `desktop/main.mjs:13` imports `app, dialog, Menu, nativeImage, shell, Tray`. No `BrowserWindow`, `session` or `ipcMain`.
- `runApp` (`main.mjs:276-340`) hides the Dock icon (`:280`), builds the tray (`:298-305`), starts the supervisor (`:329-331`), then opens exactly one target with `shell.openExternal` (`:336-339`, through `openTarget` at `:143-163`).
- `electron-builder.yml:56-58` sets `LSUIElement: true` (menu-bar-only).
- `window-all-closed` is a no-op (`main.mjs:441-443`). `before-quit` stops the supervisor then `app.exit(0)` (`:445-452`).
- `activate` and `second-instance` both open the dashboard in the browser (`main.mjs:90-100`, `:105-111`).
- Login-item starts stay quiet (`main.mjs:336`, `:343-349`).
- There is no application menu. Electron's default menu would appear once a window exists, and that default includes developer tools.

### 2.2 Any healthy JobBored is attached to

- `isHealthyBody` (`supervisor.mjs:56-61`) checks only shape: dashboard `ok === true` and `routes` includes `ping`; API `service === "command-center-job-scraper"`; worker `service === "browser-use-discovery-worker"`. It never compares version, runtime or build.
- `ensure` (`supervisor.mjs:314-327`): healthy means `attach`; a non-answering owner means `conflict`; a free port means spawn. `handleExit` attaches to any healthy replacement (`:423`). The 15 s monitor calls `ensure` again for every service without a child (`:449-472`), so a stale server that appears later is attached to as well.
- `stop()` leaves attached processes running (`supervisor.mjs:519-523`).
- The dashboard ping already carries `version`, `runtime` and `desktopVersion` (`dev-server.mjs:2435-2445`). The worker's `/health` already carries `repoRoot` and `version` (`integrations/browser-use-discovery/src/server.ts:767-770`). The API's `/health` carries neither (`server/index.mjs:357-365`).
- Smoke mode already demands "our own": all three `running` (not `attached`), `runtime === "desktop"`, `desktopVersion === app version` (`app-config.mjs:85-97`). Normal runs do not.
- `SECURITY.md:18-19` states the two rules this spec changes: "Attach before spawn" and "Never kill what we didn't start".

### 2.3 The dossier switches

- Page switch: `role-workflow.js:18` requires `COMMAND_CENTER_CONFIG.roleWorkflowEnabled === true`.
- Server switch: `server/index.mjs:401` and `server/workflow-api.mjs:167-168` require `JOBBORED_WORKFLOW=1` and `JOBBORED_WORKFLOW_DIR`.
- Commit `95c32c95` (today, merged as PR #183) turned both on for the app: `scripts/lib/runtime-env.mjs:184-188` sets the env, and `dev-server.mjs:988-992` appends a marker to the served `config.js` that sets `roleWorkflowEnabled = true` **unless the user's file set it**. `tests/gfx-desk-b-dev-server-desktop.test.mjs:202-205` pins "an explicit off stays off".
- What is still wrong: the page decides from a config value and the server decides from an env value, and nothing checks that they agree. A user config line can still silently bring back the old dossier.

### 2.4 Sign-in only works in a real browser

- `auth-session.js` uses the Google Identity Services token client (`initTokenClient` at `:863` and `:961`, a fresh client per request at `:78-94`). That is a popup flow with no redirect URI, no authorization code and no refresh token.
- The access token lives in `sessionStorage` (`auth-session.js` `persistRuntimeOAuthSession`, about `:235-282`); silent renewal is `prompt: "none"` (`:533-587`), which needs a live Google cookie in the same browser profile.
- The client ID is user-supplied config (`app-config-core.js:165-172`). It is presumably a "Web application" client with `http://localhost:8080` as an authorized JavaScript origin (inferred; the owner's Google Cloud project was not inspected).
- The page already has a seam for a non-GIS token client: `requestOAuthToken` falls back to the shared `tokenClient.requestAccessToken(request)` when `oauthClientIdInUse` is empty (`auth-session.js:81-83`), and `handleTokenResponse` treats an answer without an `asked` op as "the current op" (`:988-990`). Tests already use `setTokenClient` (`:1890`).
- `index.html:191` loads `https://accounts.google.com/gsi/client`.

### 2.5 The owner's setup lives in the browser, not in `~/.jobbored`

This was not in the mapper's findings and it changes the migration design.

- Config overrides (sheet ID, client ID, provider settings) are in `localStorage` under `command_center_config_overrides` (`config-overrides.js:17`, `:103-113`).
- Resume versions, writing samples, settings and generated drafts are in IndexedDB `command-center-user-content` (`user-content-store.js:7-13`, `:23`).
- 42 dashboard scripts read or write `localStorage`, `sessionStorage` or IndexedDB (grep count, root `*.js` only). Examples: the workflow outbox (`role-workflow.js:5`), viewed keys (`jb_viewedKeys`), onboarding progress, scorecard cache.
- All of that is stored by the owner's **browser** for the origin `http://localhost:8080`. A `BrowserWindow` has its own storage and starts empty. There is no export or import feature in the repo (searched).
- Server-side state is unaffected: `~/.jobbored/workflow`, `~/.jobbored/profile`, `~/.jobbored/desktop/config.js`, the worker's env file and the Google Sheet itself.

### 2.6 Ports are assumed in many places

- The API trusts only `http://localhost:8080` and `http://127.0.0.1:8080` as dashboard origins by default (`server/security-boundaries.mjs:23-26`, used at `server/index.mjs:205-208`).
- About 18 page scripts fall back to `http://127.0.0.1:3847` when config is empty (for example `role-workflow.js:22`, `profile-api-base.js:35`, `hosted-api-auth.js:90`). Discovery scripts assume 8644.
- So today a page served on a smoke port (18580) would call the **live** API on 3847. Smoke never loads the page, so nobody has seen this. W4 will hit it on the first run.
- The preview script proves which config keys are enough to move the page to another API: `jobBoredApiUrl`, `jobPostingScrapeUrl`, `atsScoringServerUrl`, `roleWorkflowApiBaseUrl`, plus `COMMAND_CENTER_ALLOWED_ORIGINS` for the API (`scripts/start-workflow-preview.py:112-131`).

### 2.7 Things that already fit a window

- Same origin: local-control auth allows exactly `http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>` (`scripts/lib/local-control-auth.mjs`, `localControlOrigins` about `:135-144`). The Host gate allows loopback names (`server/security-boundaries.mjs`, `checkLoopbackRequestHost` about `:268-280`). A window at `http://localhost:8080` changes no server rule.
- The page sends `frame-ancestors 'none'` and `X-Frame-Options: DENY` (`dev-server.mjs` about `:774-779`), so it must be the window's top-level document, never a `<webview>` or iframe.
- The default landing view is already Today: `flowing-chrome.js:667-671` returns `"today"` unless the hash names a role. Loading `/` lands on the morning page with no new route.
- The page opens no popups of its own: the only `window.open(` in root scripts is inside the bookmarklet string (`capture-bookmarklet.js:195`). External links are `target="_blank"` anchors. Downloads use blob anchors (`today.js:467-472`, `submission-flow.js:217-224`, `settings-profile-tab.js:2299-2302`). Printing uses `window.print()` (`resume-generation.js:1228`).
- Fuses are hardened (`electron-builder.yml:67-78`); `runAsNode` must stay on because the three servers are this binary under `ELECTRON_RUN_AS_NODE=1`.

### 2.8 Tests that pin today's behavior

- `desktop/test/icon-and-launch.test.mjs:29-45`: regexes over the source text of `main.mjs` (startup target line, queueing, `activate`, one conflict warning).
- `desktop/test/supervisor.test.mjs:150` ("a healthy JobBored on every port is attached to"), `:210` (healthy replacement is attached), `:264` (monitor takeover).
- `tests/gfx-be-fuel-ping-contract.test.mjs:64`: a source-mode ping has exactly the keys `ok, routes, runtime, version`.
- `tests/gfx-desk-b-dev-server-desktop.test.mjs:148` (desktop ping body, deep-equal), `:186-190` (runtime marker), `:202-205` (dossier flag).
- `tests/gfx-desk-b-runtime-env.test.mjs` (the frozen env contract).
- CI: `.github/workflows/desktop-mac.yml:240-250` runs the packaged binary with `JOBBORED_DESKTOP_SMOKE=1` on 18580-18582. It never renders a page.

### 2.9 Stale docs to fix while here

- `desktop/SECURITY.md:3` and `desktop/README.md:3` say the app has no windows.
- `desktop/SECURITY.md:9` lists six beats; `protocol.mjs:18` allows eight (`details` and `voice` are missing from the doc).

---

## 3. Design

### 3.1 Decision summary

| Topic | Decision | Why |
|---|---|---|
| What the window loads | The app's own dashboard at `http://localhost:8080/`, as the top-level document | Keeps every existing origin rule; a custom scheme or `file://` would break `/__proxy/*`, `/profile` and the CSP |
| Sign-in | System browser, authorization code with PKCE, loopback redirect handled by main, "Desktop app" OAuth client | The only route Google allows for a desktop app; see 3.6 |
| Token storage | Refresh token encrypted with Electron `safeStorage`, file under `~/.jobbored/desktop/`; access tokens in memory | See 3.6.5; owner decision D2 |
| Foreign servers | Attach only to servers that echo this build's fingerprint; anything else is a conflict | Turns "silently attach to a stale checkout" into a visible state |
| "Stop the other copy" | Offered only for a foreign **JobBored**, only after the owner clicks, SIGTERM to the one listening pid | Owner decision D3; amends `SECURITY.md:19` |
| "Use another port" | **Not offered in the live app** | The window's saved setup is bound to the origin `http://localhost:8080`; another port would show an empty app. See 3.4.5 and D4 |
| Hidden switches | In the app the dossier flag is forced on and the API must report the dossier service as running | The build decides, not config; a mismatch fails loudly |
| Close button | Hides the window; the app keeps running | W1 needs the app alive overnight; standard for apps with background work |
| Tray | Status only | Per brief |
| 0.1.x migration | One-time "copy my setup from my browser" | See 2.5 |

### 3.2 New files in `desktop/`

| File | Role | Electron-free (unit-testable) |
|---|---|---|
| `identity.mjs` | Build fingerprint: read it, compare it, classify a port holder | yes |
| `launch-policy.mjs` | Pure decisions: what startup opens, what `activate` does, what close does, when an update may install | yes |
| `nav-policy.mjs` | Pure URL classifier: app / external / block | yes |
| `window-state.mjs` | Validate and clamp saved window bounds | yes |
| `window.mjs` | `createMainWindow`, navigation locks, permission handlers, session rules | no |
| `app-menu.mjs` | Application menu template | template is pure |
| `preload.cjs` | The bridge exposed to the page (`window.jobboredDesktop`) | no |
| `ipc.mjs` | `ipcMain` handlers with sender checks | handlers take injected deps |
| `google-auth.mjs` | PKCE, loopback listener, code exchange, refresh, revoke, token store | yes (fetch, http server, opener and store injected) |
| `handoff.mjs` | One-time receiver for the browser-to-app setup copy | yes |
| `starting.html` | Static "Starting JobBored…" document. No script, no links | n/a |

`electron-builder.yml` `files` (`:14-20`) lists only `*.mjs`; add `"*.cjs"` and `"starting.html"`.

Why `preload.cjs`: a sandboxed preload cannot be an ES module, and preload scripts ignore `"type": "module"` (Electron 44 docs, "ES Modules in Electron"). `desktop/package.json:9` sets `"type": "module"`, so the preload must use the `.cjs` extension and `require("electron")`.

`main.mjs` keeps wiring only. Moving decisions into the pure modules is what lets the regex tests in `icon-and-launch.test.mjs` be replaced by behavior tests.

### 3.3 Data model

#### 3.3.1 Build fingerprint

- `desktop/scripts/stage.mjs` writes `app-bundle/build-id.json`: `{ "buildId": "<12-char git sha>-<stage time, base36>", "gitSha": "...", "stagedAt": "<ISO time>" }`. The stage self-check fails if the file is missing.
- Fingerprint string: `"<app version>+<buildId>"`. Unpackaged runs without a staged bundle use `"<app version>+src:<absolute appRoot>"`.
- main reads it once at startup (`identity.mjs readBuildFingerprint(appRoot, version)`), logs it, and passes it to the supervisor as `desktopBuild`.
- `scripts/lib/runtime-env.mjs` gains one option, `desktopBuild`, and `desktopBaseEnv` (`:167-191`) sets `JOBBORED_DESKTOP_BUILD` from it. This is an additive change to the frozen contract; update the typedef at the top of the file and `tests/gfx-desk-b-runtime-env.test.mjs`.
- Each server echoes the env value, only when it is set, so source-mode bodies do not change:
  - dashboard ping (`dev-server.mjs buildPingBody`): `desktopBuild`
  - API `/health` shallow body (`server/index.mjs:357-365`): `desktopBuild`
  - worker `/health` (`server.ts:767-770`): `desktopBuild`
- The fingerprint is an identity check against stale copies, not authentication. A hostile local process could copy it; that process can already do anything as the user.

#### 3.3.2 Health additions

| Endpoint | New field | When present |
|---|---|---|
| `GET :8080/__proxy/ping` | `desktopBuild: string` | `JOBBORED_DESKTOP_BUILD` set |
| `GET :8080/__proxy/ping` | `desktopWindow: true` | `JOBBORED_DESKTOP_WINDOW=1` (set by runtime-env from a new `desktopWindow` option; main passes `true`) |
| `GET :3847/health` | `desktopBuild: string` | env set |
| `GET :3847/health` | `workflow: boolean` | always under `JOBBORED_DESKTOP=1`: true when the workflow service mounted (`server/index.mjs:401`) |
| `GET :8644/health` | `desktopBuild: string` | env set |

If `AGENT_CONTRACT.md` or `docs/CONTRACT-CHANGELOG.md` describes any of these bodies, update them in the same commit (a grep for `/health` in `AGENT_CONTRACT.md` found nothing; the builder re-checks the worker's own docs under `integrations/browser-use-discovery/`).

#### 3.3.3 `~/.jobbored/desktop/` files

| File | Mode | Content |
|---|---|---|
| `app-state.json` (exists) | 0600 | Existing `moveOffered`, `launchAgentsOffered`. New: `window: {x,y,width,height}`, `handoff: "offer" \| "later" \| "done" \| "declined"`, `updatePromptedVersion`, `relaunchHidden: true` (one-shot) |
| `config.js` (exists) | as today | Unchanged; seeded once from `config.example.js` |
| `google-oauth-client.json` (new, S3) | 0600 | The Desktop-type client JSON downloaded from Google: `{ "installed": { "client_id", "client_secret", "auth_uri", "token_uri", ... } }` |
| `google-session.json` (new, S3) | 0600 | `{ "v": 1, "clientId", "scope", "email", "enc": "<base64 of safeStorage.encryptString(refresh token)>" }` |

Nothing else moves. `~/.jobbored/workflow`, `~/.jobbored/profile`, logs and the worker env file are untouched by W3.

The window's own browser storage lives in Electron's `userData` folder (`~/Library/Application Support/JobBored`). Smoke mode must not touch it: when `JOBBORED_DESKTOP_SMOKE=1`, call `app.setPath("userData", <throwaway dir>)` before `app.whenReady()` and use an in-memory session partition for the window.

### 3.4 The own-servers rule

#### 3.4.1 Classification (`identity.mjs`)

`classifyHolder(service, status, body, ourBuild)` returns one of:

| Result | Meaning | Supervisor action |
|---|---|---|
| `"own"` | `isHealthyBody` passes **and** `body.desktopBuild === ourBuild` **and** (API only) `body.workflow === true` | attach |
| `"other-jobbored"` | `isHealthyBody` passes but the fingerprint differs or is missing | conflict, kind `other-jobbored` |
| `"own-broken"` | API with our fingerprint but `workflow !== true` | our child: mark `failed` with detail "the dossier service did not start"; someone else's: conflict |
| `"none"` | no healthy JobBored answer | existing path: retry once, then `other-app` conflict if a process holds the port, else spawn |

Apply it everywhere `probe(s).healthy` is used today: `ensure` (`supervisor.mjs:317`, `:322`), the spawn wait loop (`:376`), `handleExit` (`:411`, `:423`), and `checkNow` (`:457`). `probe` returns `{ kind, body }` instead of `{ healthy, body }`.

Consequences, stated plainly:
- A source checkout on 8080 is never attached to. A developer who wants the app shell on top of source servers is not supported; they use the browser as today.
- LaunchAgent-run servers from an old source install are no longer attached to. See 3.4.3 step 1.
- Servers orphaned by a crash of the same build are still attached to (same fingerprint). Servers orphaned by an older build become `other-jobbored`.
- The dashboard's own worker replacement (`supervisor.mjs:406-407`) keeps working only if that replacement inherits `JOBBORED_DESKTOP_BUILD` from the dashboard child's environment. `dev-server.mjs:1437-1441` says desktop env flows to its children through `process.env`. **Unverified**: the builder must confirm the worker respawn path passes the env through, and add a supervisor test for it.

#### 3.4.2 Snapshot shape

`ServiceSnapshot` (`supervisor.mjs:27`) gains optional `conflict: { kind: "other-jobbored" | "other-app", owners: Array<{ pid, command, cwd? }>, version?: string, runtime?: string }`. `detail` stays a ready-to-show sentence:

- other JobBored: `Another copy of JobBored is running from ~/Job-Bored (version 0.1.0)`
- other app: `Port 8080 is in use by python3 (pid 4312)`

#### 3.4.3 What the owner sees (`main.mjs`, native dialogs)

Any conflict on any of the three ports blocks loading the dashboard. Today only a dashboard conflict does (`main.mjs:146`). A foreign API is the same class of failure as a foreign dashboard: the window would show this build's page over another build's data service.

Flow, in order:

1. If `listJobBoredLaunchAgents` (existing, `launchagents.mjs`) returns agents, show the existing "Let the JobBored app run JobBored from now on?" dialog (`main.mjs:251-261`) again, even if it was declined before, then `supervisor.restart()`. Those agents restart themselves, so stopping a pid would not hold.
2. Kind `other-jobbored`:
   - Message: `Another copy of JobBored is already running`
   - Detail: `It is running from <cwd or command> (version <v or "unknown">). JobBored can't show you the right screens while that copy is using its ports. Stopping it does not delete anything.`
   - Buttons: `Stop the other copy`, `Try again`, `Quit JobBored`
3. Kind `other-app`:
   - Message: `Something else is using a port JobBored needs`
   - Detail: `Port <n> is in use by <command> (pid <pid>). Quit that app, then try again. JobBored never stops apps that are not JobBored.`
   - Buttons: `Try again`, `Quit JobBored`
4. `Stop the other copy` (`supervisor.stopForeign(name)`):
   1. Run `lsof` again for that port. Proceed only for pids that are still listening **and** whose port still classifies as `other-jobbored` on a fresh probe.
   2. `process.kill(pid, "SIGTERM")` for each such pid. Never the process group, never SIGKILL.
   3. Wait up to 5 s for the port to be free, then `supervisor.restart()`.
   4. If the port is still held: `It did not stop. Quit it yourself, then try again.` If it is free and then held again by a foreign JobBored within 60 s: `It started again by itself. Something on this Mac is set to keep it running.` Both offer `Try again` and `Quit JobBored` only.
   5. Log pid, command and cwd of everything signalled.
5. While a conflict is open the window shows `starting.html`. One dialog at a time (keep the `conflictWarning` latch, `main.mjs:140`).

The same flow runs when the 15 s monitor finds a conflict later. If the dashboard stops being ours while the window is showing it, main replaces the page with `starting.html` first, then shows the dialog.

One more guard, independent of the monitor: before every `loadURL` of the app origin (startup, View > Reload, a deep link) main fetches the ping and requires `desktopBuild === ourBuild`. On a mismatch it does not load and runs the conflict flow. This closes the up-to-15-second gap.

#### 3.4.4 Stopping at quit

`stop()` keeps its rule: it signals only children this supervisor spawned. Attached same-build orphans are left as they are (unchanged behavior, `supervisor.mjs:519-523`).

#### 3.4.5 Why not "use another port"

The brief asked for it. Honest evaluation:

- The window's saved setup (2.5) is keyed to the origin, and the origin includes the port. On port 18080 the app would open to first-run onboarding with no sheet, no resume and no settings. That looks like data loss and it would split the owner's local state across two origins.
- The hosted doorway pings `http://localhost:8080` (`oneflow-route-local.js:39`). The browser fallback sign-in is registered for 8080.
- The worker's port is baked into the owner's discovery tunnel setup (8644).

So in the live app the port is fixed and the only automated remedy is stopping a foreign JobBored. This is owner decision D4.

What **is** built is port-following for smoke runs, because W4 needs the packaged page to talk to the packaged API on smoke ports (contract C3 in section 5). It is safe there because smoke uses a throwaway profile.

### 3.5 The window

#### 3.5.1 Creation (`window.mjs createMainWindow`)

```
createMainWindow({ appOrigin, bounds, show, smoke, isPackaged, info, deps }) -> BrowserWindow
```

- One window. Default 1280 x 860, minimum 960 x 600, title `JobBored`, standard macOS title bar (no custom chrome, so no CSS coupling with the paint session).
- `show: false`; show on `ready-to-show` unless the launch policy says hidden.
- `webPreferences`: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `webviewTag: false`, `allowRunningInsecureContent: false`, `spellcheck: true`, `preload: <asar>/preload.cjs`, `devTools: !isPackaged`, `additionalArguments: ["--jb-info=<base64 JSON of info>"]`.
- Smoke: `partition: "smoke"` (in-memory), same preferences otherwise. The security settings must be identical in smoke and normal runs, because W4's check is only meaningful if it exercises the real configuration.
- Bounds are saved to `app-state.json` on `close` and on a debounced `resize`/`move`; `window-state.mjs` drops bounds that are not on a current display.

#### 3.5.2 What it loads

1. Immediately: `starting.html` via `loadFile`. It is one static document: the app name, "Starting JobBored…", inline style with the system font and `prefers-color-scheme`, a `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`. No script, no links, no bridge use. (Unverified: `grantFileProtocolExtraPrivileges: false` at `electron-builder.yml:74` should not affect a plain `loadFile`; if it does, load the same markup as a `data:` URL.)
2. When all three servers are `own` (running or attached): `loadURL(target)` where `target` is a constant from `protocol.mjs` (`DASHBOARD_URL` or a `?beat=` target). The app never builds a URL from input.
3. On failure (`failed` state, not conflict): dialog `JobBored couldn't start`, detail = the service's `detail`, buttons `Try again` (calls `supervisor.restart()`), `Show logs`, `Quit JobBored`.

#### 3.5.3 Security model

Applied in `window.mjs` on the window's `webContents`, and again on `app.on("web-contents-created")` so nothing created later escapes.

| Control | Rule |
|---|---|
| Navigation (`will-navigate`, `will-redirect`, `will-frame-navigate`) | `nav-policy.classify(url, appOrigin)`: `"app"` only when the URL parses, protocol is `http:`, and `origin === appOrigin`. `"external"` for other `http:`/`https:` and for `mailto:`. Everything else (`file:`, `data:`, `javascript:`, `blob:`, `jobbored:`, unknown schemes, unparsable) is `"block"`. App: allow. External: `preventDefault()` and `shell.openExternal(url)`. Block: `preventDefault()` and log the scheme only |
| New windows (`setWindowOpenHandler`) | Always `{ action: "deny" }`. If the URL classifies as external, open it in the system browser. If it classifies as app, load it in the main window. No child windows ever |
| External opens | Through one helper with a rate limit (reuse `createLaunchGate` from `protocol.mjs:48`, 5 per 10 s) so a broken page cannot spray browser tabs |
| `<webview>` | `webviewTag: false`, and `will-attach-webview` calls `preventDefault()` |
| Permissions | `setPermissionRequestHandler` and `setPermissionCheckHandler` on the window's session: deny everything except `clipboard-sanitized-write` for the app origin (the page has Copy buttons). Unverified which permission name Electron 44 raises for `navigator.clipboard.writeText`; the builder tests one Copy button in the window and adjusts |
| Google sign-in script | `session.webRequest.onBeforeRequest` cancels `https://accounts.google.com/gsi/*` in the window's session. The window never runs Google's embedded sign-in (see 3.6.1) |
| Downloads | Allowed for `blob:` URLs created by the app origin; Electron's default save dialog. Log the file name only |
| DevTools | Off in packaged builds. Page `console-message` events at warning level or above are appended to `~/.jobbored/logs/desktop.log` (first 500 characters), so a packaged failure can still be diagnosed |
| IPC | Every `ipcMain.handle` checks `event.senderFrame` is the window's main frame and `senderFrame.origin === appOrigin` (Electron 44 security guide: validate by origin, not URL). Otherwise it returns `{ ok: false, reason: "forbidden" }` |
| CSP | Unchanged: the dashboard's own header (`scripts/lib/browser-csp-policy.mjs`, served at `dev-server.mjs` about `:774-810`) applies in the window as it does in a browser. W3 does not loosen it. No `form-action` or `navigate-to` is added, because the navigation lock above covers it without changing browser behavior |
| Fuses, entitlements | Unchanged. `runAsNode` stays on. No new entitlement is needed for loopback HTTP |

What the bridge may never do: expose the refresh token, the client secret, file paths chosen by the page, arbitrary `openExternal`, or arbitrary IPC channels.

#### 3.5.4 The bridge (`preload.cjs`, `window.jobboredDesktop`)

Present only in the app window. Its presence is how the page knows it runs in the app; this replaces guessing from config.

```
window.jobboredDesktop = {
  info: { version, build, platform: "mac", googleClientId: string | null,
          capabilities: { googleSignIn: boolean, handoff: boolean } },   // static per page load
  google: {                                                               // S3
    status(): Promise<{ configured: boolean, signedIn: boolean, email?: string }>,
    getAccessToken({ interactive, forceConsent? }): Promise<
      { ok: true, accessToken, expiresIn, scope } |
      { ok: false, reason: "no_client" | "signed_out" | "cancelled" | "timeout" | "denied" | "scope_missing" | "network" | "busy" }>,
    cancelSignIn(): Promise<void>,
    signOut(): Promise<{ ok: boolean }>,
    chooseClientFile(): Promise<{ ok: boolean, reason?: "cancelled" | "not_desktop_client" | "unreadable" }>,
  },
  handoff: {                                                              // S4
    take(): Promise<{ ok: true, payload } | { ok: false, reason: "none" | "expired" }>,
    done({ localStorageKeys, records }): Promise<void>,
  },
  openInBrowser(): Promise<void>,          // opens DASHBOARD_URL in the system browser; S2 interim, kept for Help menu
  setBadgeCount(n): Promise<void>,         // integer 0-99 on the Dock icon; for W1/W2, optional
}
```

`info` is passed with `additionalArguments` and read from `process.argv` in the preload (Electron 44: available in sandboxed preloads; if it is not, fall back to one `ipcRenderer.sendSync("jb:info")` at preload start). `googleClientId` is needed synchronously by `getOAuthClientId()`; when the client file changes, main reloads the window.

#### 3.5.5 Lifecycle (`launch-policy.mjs`)

| Event | Behavior |
|---|---|
| Normal launch | Show the window at once with `starting.html`, then the target |
| Launch as login item (`wasOpenedAtLogin`, `main.mjs:343-349`) | Start servers, create the window hidden. Dock icon is present. (Owner decision D5) |
| Launch with `relaunchHidden` in `app-state.json` | Same as login item; clear the key |
| `jobbored://open` or `jobbored://open?beat=<id>` | Show and focus the window; load the constant target. Queued until startup settles, as today (`main.mjs:73-76`). `protocol.mjs` is unchanged; no new link shapes are needed because `/` is the morning page |
| `second-instance` | Show and focus the window; honor a link in `argv` as today (`main.mjs:90-94`) |
| `activate` (Dock click) | Show and focus the window (recreate it if it was destroyed) |
| Window close button or Cmd-W | `preventDefault()` and hide, unless `quitting` is true |
| `window-all-closed` | Do nothing (the app keeps running). Replace the comment at `main.mjs:441-443` |
| Cmd-Q, Quit menu, Dock > Quit | Existing `before-quit` path (`main.mjs:445-452`): stop our servers, then exit. The close handler must not veto when `quitting` is true |
| Dock icon | Always present while the app runs. Remove `LSUIElement` (`electron-builder.yml:56-58`) **and** both `app.dock?.hide()` calls (`main.mjs:280`, `:363`) together. In smoke mode call `app.dock?.hide()` again explicitly so CI and local smoke do not flash a Dock icon |

#### 3.5.6 Application menu (`app-menu.mjs`)

Set with `Menu.setApplicationMenu`. Without it text fields lose Copy and Paste shortcuts, and Electron's default menu would expose developer tools.

- **JobBored**: About JobBored, Check for Updates… (or "Restart to Update (x.y.z)"), Start at Login (checkbox), Hide, Hide Others, Quit JobBored
- **File**: Close Window (Cmd-W), Copy Setup from My Browser… (S4; hidden once `handoff` is `done`)
- **Edit**: Undo, Redo, Cut, Copy, Paste, Select All (standard roles)
- **View**: Reload (Cmd-R; runs the own-dashboard guard first), Actual Size, Zoom In, Zoom Out, Enter Full Screen. Toggle Developer Tools only when unpackaged
- **Window**: Minimize, Zoom, Bring All to Front
- **Help**: Show Logs, Open JobBored in My Browser, Restart JobBored's Services

#### 3.5.7 Tray (status only)

Keep `refreshTray` (`main.mjs:176-217`) with these changes: the first item becomes `Show JobBored` (shows the window; no browser). Everything else stays: three status lines, Restart services, Open logs, Start at login, the update item, Quit. `STATE_TEXT.attached` stays "Running". A conflict line reads from the new `detail`.

#### 3.5.8 Updates with a window open

- Unchanged: check at launch and every 6 h, download in the background, install on quit (`updater.mjs:65-81`).
- `installUpdate` (`main.mjs:219-223`) already sets `quitting = true` before `quitAndInstall`, so the close-to-hide handler lets the window close.
- When an update becomes `ready` and the window is visible: one dialog per version (`updatePromptedVersion`), `JobBored <version> is ready`, buttons `Restart now`, `Later`.
- When the window has been hidden for 10 minutes and an update is `ready`: main asks the page `Boolean(window.JobBoredApp && window.JobBoredApp.hasUnsavedWork && window.JobBoredApp.hasUnsavedWork())` with `executeJavaScript` (false when the hook is missing), and asks W1's idle hook (contract N4; default idle). If both allow, it writes `relaunchHidden: true` and installs. (Owner decision D6.)
- Unverified: `quitAndInstall` with a hidden window and our `before-quit` handler has not been exercised. It can only be tested on a signed CI build (`SECURITY.md:52`). The release runbook gains a manual step for it.

### 3.6 Sign-in

#### 3.6.1 Options, evaluated

| Option | What it is | Verdict |
|---|---|---|
| A. System browser + loopback redirect, handled by main | Authorization code with PKCE in the user's real browser; Google redirects to `http://127.0.0.1:<random port>`, where main listens once | **Chosen.** It is the flow Google documents for desktop apps. It gives a refresh token, so the app stays signed in. It does not depend on which port the dashboard uses |
| B. Keep the dashboard in the browser; the window is only a launcher | Zero sign-in work | Rejected as the end state: it is today's app with an extra window, and outcome 1 fails. It survives only as the S2 interim (3.6.6) and as Help > Open JobBored in My Browser |
| C. Let the existing Google popup run inside the Electron window | No new code | Rejected. Google's policy blocks OAuth in embedded user agents (`disallowed_useragent`), and passing as Chrome by changing the user agent breaks that policy. Whether today's Electron 44 window is actually blocked was **not tested**; even if it works today it can stop without notice. The page's own error text already expects this (`auth-session.js` about `:957`) |
| D. Sign in in the browser with the existing Web client, then relay the 1-hour access token to the window through the local server | No new Google client | Rejected. No refresh token, so the window would bounce the owner back to the browser every hour, and nothing could act while the owner is away |

#### 3.6.2 Google client type

- Today's client is (presumably) type "Web application": it works by JavaScript origin, issues short access tokens to a page, and cannot redirect to a random loopback port.
- Option A needs a client of type **"Desktop app"**. For that type Google accepts a loopback redirect on any port without registering it, supports PKCE, and returns a refresh token when `access_type=offline` is requested. Google still issues a `client_secret` for Desktop clients and expects it in the token request; Google's docs say it is not treated as a secret for installed apps. (Unverified in this session: the builder re-reads Google's "OAuth 2.0 for iOS and Desktop Apps" page before coding.)
- The owner creates the Desktop client in the same Google Cloud project, downloads its JSON, and picks that file in the app. This is a one-time task of a few minutes and it is an owner action (D1).
- Consent screen status matters. If the project's consent screen is in "Testing", Google expires refresh tokens after 7 days for scopes like Sheets, and the app would ask the owner to sign in every week. Setting the consent screen to "In production" removes that; for a personal app with one user no Google review is needed, and Google shows an "unverified app" notice once at consent. (Unverified: which status the owner's project has, and the 7-day rule as stated.) The app cannot detect this up front; it can only notice `invalid_grant` on refresh. When that happens within 8 days of sign-in, the sign-in screen adds one sentence: `If Google keeps asking every week, your Google Cloud project is still in Testing mode.`
- The Web client keeps working in a real browser. The two clients coexist.

#### 3.6.3 Flow (`google-auth.mjs`)

Scopes are the same three as today (`auth-session.js:22-26`).

1. `beginSignIn({ loginHint })`:
   - Load `google-oauth-client.json`. No file: `no_client`. A file whose top-level key is `web`: `not_desktop_client`.
   - Create `state` (32 random bytes, base64url) and a PKCE verifier (64 random bytes, base64url) with an S256 challenge.
   - Start an HTTP listener on `127.0.0.1`, port 0. `redirect_uri = http://127.0.0.1:<port>`.
   - Open with `shell.openExternal`: `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri`, `response_type=code`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256`, `access_type=offline`, `prompt=consent` when there is no stored refresh token or `forceConsent` is set (otherwise `prompt=select_account`), and `login_hint` when a previous email is known.
2. The listener answers exactly one request: `GET /` with a matching `state` and either `code` or `error`. Anything else gets 400 and is ignored. It closes after the first valid request or after 5 minutes (`timeout`). Its response is a small static page with no script: `You're signed in. Go back to JobBored.` (or `Sign-in was cancelled. You can close this tab.`). main then shows and focuses the window.
3. Exchange: `POST https://oauth2.googleapis.com/token` with `grant_type=authorization_code`, `code`, `client_id`, `client_secret`, `redirect_uri`, `code_verifier`.
4. Require that the granted `scope` includes the Sheets scope; otherwise `scope_missing` and nothing is stored.
5. Store the refresh token (3.6.5). Keep `{ accessToken, expiresAt }` in memory.
6. `getAccessToken({ interactive: false })`: return the cached token when it has more than 60 s left; otherwise use the refresh grant. `invalid_grant` clears the stored session and returns `signed_out`. Network errors return `network` and keep the session.
7. `signOut()`: `POST https://oauth2.googleapis.com/revoke` with the refresh token (best effort), delete `google-session.json`, clear memory.
8. One sign-in at a time. A second interactive request while one is open closes the first listener and starts over. `cancelSignIn()` closes it.

Logging: reason codes and the email only. Never a token, code, verifier, secret or full URL.

#### 3.6.4 Page side (`auth-session.js`, `app-config-core.js`)

The goal is that every existing piece of the page's sign-in logic (pending ops, 401 retry, proactive refresh, the gate) keeps working and only the token source changes.

- `app-config-core.js getOAuthClientId` (`:165-172`): when `window.jobboredDesktop` exists, return `window.jobboredDesktop.info.googleClientId` (may be `null`) and ignore config.
- `auth-session.js initAuth` (`:883`): when the bridge exists and `info.capabilities.googleSignIn` is true, do not wait for Google's script. Set `tokenClient` to an adapter and leave `oauthClientIdInUse` empty, so `requestOAuthToken` uses the shared-client branch (`:81-83`):

  ```
  requestAccessToken(request):
    interactive = !(request && request.prompt === "none")
    bridge.google.getAccessToken({ interactive, forceConsent: request && request.prompt === "consent" })
      ok            -> handleTokenResponse({ access_token, expires_in, scope, token_type: "Bearer" })
      not ok, silent      -> handleTokenResponse({ error: reason })
      not ok, interactive -> the existing error handler with { type: reason }
  ```

  The builder maps `cancelled` to the existing `popup_closed` handling and writes plain messages for the rest (no "popup" wording in the app).
- `signOut` (`:1213`): in the app call `bridge.google.signOut()` instead of `google.accounts.oauth2.revoke`.
- The access token still goes to `sessionStorage` as today. The refresh token never reaches the page.
- While an interactive sign-in is open the gate shows: title `Finish signing in in your browser`, detail `This window updates by itself when you're done.`, buttons `Open the sign-in page again`, `Cancel`. Reuse the gate's existing `{ title, detail }` option (`sheet-access-setup.js:389-392`). Any new element gets a new class name prefixed `jb-desktop-`; W3 adds no CSS.
- When `info.googleClientId` is `null` the gate (and the onboarding Google beat, `oneflow-beat-google.js`) shows the app's own three steps instead of the Web-client instructions:
  1. `Open Google Cloud and create an OAuth client of type "Desktop app".` (link opens in the browser)
  2. `Download its JSON file.`
  3. `Choose that file here.` Button `Choose file…` calls `bridge.google.chooseClientFile()`, which opens a native file picker in main, validates the file, copies it to `~/.jobbored/desktop/google-oauth-client.json` (0600) and reloads the window.
  The builder reads `oneflow-beat-google.js` and `sheet-access-setup.js` before editing; this spec did not read them in full.

#### 3.6.5 Token handling and the RunAsNode clause

`SECURITY.md:36` says to revisit the RunAsNode tradeoff if the app ever stores secrets in the keychain. This design does, indirectly: `safeStorage` keeps its encryption key in the login keychain ("JobBored Safe Storage") and the encrypted refresh token in a file.

Honest assessment:
- Against another process running as the same user, keychain protection adds little here. With `runAsNode` on and `cs.disable-library-validation` in the entitlements, such a process can run code under JobBored's signature and ask the keychain for the key. A 0600 plaintext file would be equally exposed to that attacker.
- Encryption at rest still helps against the ordinary ways a file leaks: backups, sync tools, a copied home folder, and other tools or agents that read dotfiles.
- The standing credential is larger than today's. Today the worst case is a 1-hour token in one browser tab. After S3 it is a long-lived token for all of the owner's spreadsheets. That is the price of an app that stays signed in and can act overnight.

Design: use `safeStorage`; treat a decrypt failure (for example after a locally rebuilt, differently signed app) as signed out; rewrite the SECURITY.md section to say exactly the above. The alternatives are owner decision D2.

W3 does not hand Google tokens to the three servers. Server-side Sheet access stays on the worker's existing credential paths (`integrations/browser-use-discovery/src/config.ts:345-385`).

#### 3.6.6 Before S3 lands (S2 interim)

`info.capabilities.googleSignIn` is false. In the window, `signIn` calls `bridge.openInBrowser()` and shows `Google sign-in opens in your browser for now. JobBored is open there.` That is 0.1.x behavior plus one click, and it is removed in S3. It is decided by the build's code, not by a config value.

### 3.7 Hidden switches

In the app the build decides its features:

1. `dev-server.mjs` `DESKTOP_RUNTIME_MARKER` (`:988-992`) sets `c.roleWorkflowEnabled = true` unconditionally under `JOBBORED_DESKTOP=1`. An explicit `false` in the user's `config.js` is ignored. Log one line when a user value was overridden. This reverses the "explicit off stays off" branch added today in `95c32c95`; change `tests/gfx-desk-b-dev-server-desktop.test.mjs:202-205` deliberately (owner decision D7).
2. The API reports `workflow: true|false` in `/health` under `JOBBORED_DESKTOP=1`, and the supervisor requires `true` (3.4.1). If the dossier service does not mount, the API shows as failed with a readable reason, the window does not load, and smoke fails. The page and the server can no longer disagree silently.
3. `scripts/lib/runtime-env.mjs:187-188` stops honoring an inherited `JOBBORED_WORKFLOW` / `JOBBORED_WORKFLOW_DIR` in desktop mode. (`childBaseEnv` already strips them, `app-config.mjs:70-78`; this makes the contract say so.) Check `scripts/start-workflow-preview.py:125-131` first: the preview passes its own `JOBBORED_WORKFLOW_DIR` with `JOBBORED_DESKTOP=1` but starts the servers itself, not through runtime-env, so it should be unaffected. Confirm before changing.
4. No new config keys are read by `desktop/`. `info.capabilities` comes from code.

Not done here: deleting the legacy dossier and the flag for source checkouts. See Out of scope.

### 3.8 Copying the setup from the browser (0.1.x migration)

Why: section 2.5. Without it the first windowed launch looks like a fresh install.

#### 3.8.1 When it is offered

On the first windowed launch where `app-state.json` already existed before this version ran (an upgraded install) and `handoff` is unset: after the servers are up and before loading the dashboard, main shows

- Message: `Bring your JobBored setup into the app?`
- Detail: `Until now JobBored ran in your browser, and your sheet connection, resume, writing samples and settings are saved there. The app can copy them over. Nothing leaves this Mac. Your browser copy stays as it is.`
- Buttons: `Copy from my browser`, `Start fresh`, `Decide later`

`Start fresh` sets `handoff: "declined"`. `Decide later` sets `"later"`; File > Copy Setup from My Browser… stays available. New installs never see the dialog.

#### 3.8.2 Mechanics

1. main creates a one-time code (16 random bytes, base64url, 10-minute life) and starts a second loopback listener (`handoff.mjs`, `127.0.0.1`, port 0).
2. main opens the system browser at `http://localhost:8080/desktop-handoff.html#port=<port>&code=<code>` and loads `http://localhost:8080/desktop-handoff.html?mode=wait` in the window (`Waiting for your browser…`, a `Cancel` button, and after 20 s a hint: `Nothing yet? Open this link in the browser you used JobBored in:` with the link as selectable text, plus the same link on `127.0.0.1` in case the owner used that address).
3. In the browser, `desktop-handoff.js` reads:
   - `localStorage` keys on an explicit carry list (`desktop-handoff-keys.js`: exact keys and prefixes). Never the sign-in keys (`command_center_oauth_session`, `command_center_oauth_runtime`, `command_center_force_consent_prompt`).
   - Every record of the four stores of IndexedDB `command-center-user-content`.
   - Values are JSON with tags for `Date`, `ArrayBuffer`, typed arrays and `Blob`/`File` (base64 plus type and name). A record that cannot be encoded is skipped and counted.
4. If there is no `command_center_config_overrides` and the database is empty, the browser page says `Nothing is saved in this browser. If you used JobBored in a different browser, open this link there.` and sends nothing.
5. Otherwise it `POST`s `{ code, localStorage, indexedDB, skipped }` as JSON to `http://127.0.0.1:<port>/handoff`. The listener accepts one POST (and its CORS preflight) only when `Origin` is `http://localhost:8080` or `http://127.0.0.1:8080`, the code matches (constant-time compare), and the body is under 64 MB. It answers with `Access-Control-Allow-Origin` set to that origin, then closes. The payload stays in main's memory. (`connect-src` already allows `http://127.0.0.1:*`.) The browser page then shows `Sent to the JobBored app. You can close this tab.`
6. The window page calls `bridge.handoff.take()`, writes the keys and records into its own storage, and calls `bridge.handoff.done(counts)`. If the window already has a `command_center_config_overrides`, main first asks `Replace what's in the app with your browser's copy?` (`Replace`, `Cancel`).
7. main sets `handoff: "done"`, drops the payload, logs the counts only, and loads `/`. A final dialog reports what was copied, for example `Copied your settings, 1 resume, 4 writing samples and 12 drafts.`, and how many records were skipped, if any.

The payload can contain provider keys and resume text. It travels over loopback only, is held in memory only, and is never written to a log or a file by main.

#### 3.8.3 Keeping the carry list honest

A root test reads every `localStorage.setItem(` / `getItem(` key expression in root `*.js` and fails if a key is neither on the carry list nor on an explicit skip list in `desktop-handoff-keys.js`. A new stored key then forces a decision.

#### 3.8.4 Staging

`desktop-handoff.html`, `desktop-handoff.js` and `desktop-handoff-keys.js` are new tracked root files. The builder confirms `desktop/scripts/stage.mjs` copies them into `app-bundle/` (it stages from `git ls-files` and a script closure) and extends `desktop/test/stage.test.mjs`.

### 3.9 The hosted doorway and the docs

- `oneflow-route-local.js:313`: `Download the app and open it. JobBored opens in its own window, like any Mac app. If you already have it, press Open JobBored.`
- `oneflow-route-local.js:296-302` ("Already have it?"): `Open JobBored brings its window to the front, or opens the copy you started from the JobBored folder.`
- In `detect()` (`oneflow-route-local.js:503-559`): when the ping reports `runtime === "desktop"` and `desktopWindow === true`, do not navigate this tab to `localhost:8080`. Show `JobBored is open on your Mac. You can close this tab.` A 0.1.x app has no `desktopWindow` and keeps the old hand-off, as does a source checkout.
- `local-server.js pingLocalServer` passes `desktopWindow` through next to `desktopVersion`. `localServerHint` (`:447-450`) stays "open the JobBored app".
- `desktop/README.md:3`, `desktop/SECURITY.md:3`: rewrite for a windowed app. `SECURITY.md` gains sections "The window" (3.5.3), "Google sign-in" (3.6.3, 3.6.5), "Stopping another copy" (3.4.3), and corrects the beat list at `:9` to all eight ids.
- `docs/DESKTOP-RELEASE.md`: add the manual update check from 3.5.8 and the first-windowed-launch check from the test plan.

### 3.10 Failure and honesty rules

1. The window never shows a page from a server that did not echo this build's fingerprint.
2. The app never signals a process without the owner's click on a dialog that names it, and never a process that is not a JobBored server.
3. Any state where JobBored cannot work is a sentence on screen with a next step, never a blank window and never a silent fallback to older screens.
4. Tokens, codes, secrets and handed-off content never appear in logs.
5. Nothing in W3 sends anything to an employer or to anyone else. Its only outbound calls are to Google's sign-in and token endpoints, GitHub for updates, and whatever the page already calls.
6. Things this build cannot do yet are stated in the UI text where the owner meets them (the S2 sign-in notice), not hidden.

---

## 4. Slices

Order: S1, S2, S3, S4. S3 and S4 both depend on S2 and can be built in parallel. All four go into the one W3 pull request train. S1 can also ship alone as a 0.1.x patch. The 0.2.0 release should be cut only with S1 through S4 in, because a window that cannot sign in or cannot find the owner's setup repeats today's "it opened and nothing useful happened" (the interim states in S2 are honest, not good).

Run from `desktop/`: `npm test`, `npm run typecheck`. Run from the repo root: `npm test` (which runs `node scripts/run-tests.mjs`). Heavy builds (`npm run dist:unsigned`) go to the M1 through `~/.agents/m1run`. Anything that needs a real window, Dock or dialog is checked on a leased virtual Mac, not on the owner's desktop.

### S1. The app only runs its own servers and its own features

No window yet. Works with the 0.1.x tray app.

Files:
- `desktop/identity.mjs` (new), `desktop/supervisor.mjs`, `desktop/main.mjs` (conflict flow, pass `desktopBuild`), `desktop/app-config.mjs` (`evaluateSmoke` also requires `ping.desktopBuild`)
- `desktop/scripts/stage.mjs` (`build-id.json` and self-check)
- `scripts/lib/runtime-env.mjs` (`desktopBuild`, `desktopWindow` options; desktop-mode workflow env not inherited; for a non-default dashboard port, set `COMMAND_CENTER_ALLOWED_ORIGINS` for the API child to the two loopback dashboard origins unless already set)
- `dev-server.mjs` (`buildPingBody` fields; forced dossier marker; when `JOBBORED_API_PORT` is not 3847, the marker also sets `jobBoredApiUrl`, `jobPostingScrapeUrl`, `atsScoringServerUrl` and `roleWorkflowApiBaseUrl` to `http://127.0.0.1:<api port>` where they are empty)
- `server/index.mjs` (`desktopBuild`, `workflow` in `/health`)
- `integrations/browser-use-discovery/src/server.ts` (`desktopBuild` in `/health`)
- `desktop/SECURITY.md` (supervisor section)
- Tests: `desktop/test/identity.test.mjs` (new), `desktop/test/supervisor.test.mjs`, `desktop/test/app-config.test.mjs`, `desktop/test/stage.test.mjs`, `tests/gfx-desk-b-runtime-env.test.mjs`, `tests/gfx-desk-b-dev-server-desktop.test.mjs`, `tests/dev-server-ping.test.mjs`, plus the API and worker health tests the builder finds by grepping for `command-center-job-scraper` and `browser-use-discovery-worker` under `tests/` and `integrations/browser-use-discovery/tests/`

Acceptance:
1. `desktop/test/supervisor.test.mjs`: the case at `:150` is replaced by two: "a healthy JobBored with our fingerprint is attached to" and "a healthy JobBored with a different or missing fingerprint is a conflict of kind other-jobbored and is never signalled". The cases at `:210` and `:264` use our fingerprint and still pass. New: "a stale JobBored that appears later is not attached to by the monitor".
2. New supervisor tests for `stopForeign`: signals only a pid that still listens and still classifies as other-jobbored; signals nothing for other-app; never sends SIGKILL; reports "came back" when the port is retaken.
3. New: "an API with our fingerprint and `workflow: false` is failed, with the dossier reason".
4. `tests/gfx-be-fuel-ping-contract.test.mjs` passes **unchanged** (source ping keys are still exactly `ok, routes, runtime, version`).
5. Desktop ping test expects `desktopBuild` and `desktopWindow` when their env is set, and neither when it is not.
6. The served desktop `config.js` has `roleWorkflowEnabled === true` even when the user file says `false`.
7. With `JOBBORED_API_PORT=18581` the served desktop `config.js` carries the four API keys pointing at `http://127.0.0.1:18581`; with the default port the served file is byte-identical to today's apart from the dossier line.
8. `cd desktop && npm run smoke` prints `"ok":true` and the result line contains the fingerprint.
9. Manual, on a virtual Mac: start a source checkout (`npm run dev`), open the app. A dialog names the checkout's folder. `Stop the other copy` frees the ports and the app starts its own servers. Tray lines read "Running". Evidence: `~/.jobbored/logs/desktop.log` lines and a screenshot.

Depends on: nothing. W4 depends on items 5, 7 and 8.

### S2. A window, a Dock icon, a normal lifecycle

Files:
- `desktop/window.mjs`, `nav-policy.mjs`, `launch-policy.mjs`, `window-state.mjs`, `app-menu.mjs`, `preload.cjs`, `ipc.mjs`, `starting.html` (all new)
- `desktop/main.mjs` (window wiring, lifecycle, tray item, own-dashboard guard, smoke window check, `userData` override in smoke)
- `desktop/electron-builder.yml` (remove `extendInfo.LSUIElement`; add `*.cjs` and `starting.html` to `files`)
- `desktop/package.json` (description text)
- `desktop/README.md`, `desktop/SECURITY.md`, `docs/DESKTOP-RELEASE.md`
- `auth-session.js` (interim: in the app without `capabilities.googleSignIn`, `signIn` routes to the browser)
- `local-server.js`, `oneflow-route-local.js` (doorway copy and `desktopWindow` behavior)
- Tests: `desktop/test/nav-policy.test.mjs`, `launch-policy.test.mjs`, `window-state.test.mjs`, `app-menu.test.mjs` (new); `desktop/test/icon-and-launch.test.mjs` (the "opening the app" block is replaced by `launch-policy` tests; the icon tests stay; add an assertion that `electron-builder.yml` no longer contains `LSUIElement` and that `main.mjs` contains no `shell.openExternal(DASHBOARD_URL` outside the `openInBrowser` helper); `tests/gfx-be-fuel-local-server.test.mjs`, `tests/gfx-fe-b2b3-local-server-hint.test.mjs`, `tests/gfx-fe-b1-route-local.test.mjs` (the doorway)

Smoke additions (`runSmoke`, `main.mjs:362-437`), after the existing health checks:
1. Create the real window with `createMainWindow({ smoke: true, show: false })`.
2. `loadURL("http://localhost:<smoke dashboard port>/")`, wait for `did-finish-load` (30 s limit).
3. With `executeJavaScript`, read `location.origin`, `document.title`, `document.body.getAttribute("data-jb-view")`, `typeof window.jobboredDesktop`, and `window.COMMAND_CENTER_CONFIG && window.COMMAND_CENTER_CONFIG.roleWorkflowEnabled`.
4. Add `window: { loaded, origin, title, view, bridge, roleWorkflowEnabled, consoleErrors }` to the result line. Fail when the page did not load, the origin is not the smoke origin, the bridge is missing, or `roleWorkflowEnabled !== true`.
5. If `JOBBORED_SMOKE_ARTIFACTS_DIR` is an absolute path, write `window.png` there from `webContents.capturePage()`. (Unverified: capturing a hidden window on macOS may return an empty image; if so, show the window off-screen during smoke.)
6. Call an optional hook `uiCheck({ win, ports, result, artifactsDir })` exported from a module W4 owns (contract C4). Missing hook: skip.

Acceptance:
1. `nav-policy` tests: app origin allowed; `http://localhost:8081/`, `http://127.0.0.1:8080/` (different origin string), `https://example.com`, `mailto:` are external; `file:`, `javascript:`, `data:`, `blob:`, `jobbored:`, `about:blank`, an empty string and garbage are blocked; a URL with credentials or a look-alike host (`http://localhost:8080@evil.test/`, `http://localhost.evil.test:8080/`) is not "app".
2. `launch-policy` tests cover every row of 3.5.5, including: close hides unless quitting; login launch is hidden; a queued link wins over the default target; startup opens exactly one target.
3. `desktop/test/protocol.test.mjs` passes unchanged.
4. `npm run smoke` (unpackaged) and the CI packaged smoke both print `"window":{"loaded":true,...,"bridge":"object","roleWorkflowEnabled":true}`.
5. `grep -n "LSUIElement" desktop/electron-builder.yml` prints nothing; `grep -n "dock?.hide" desktop/main.mjs` shows only the smoke path.
6. Manual, on a virtual Mac with an unsigned build (`npm run dist:unsigned`): launch shows a window within about a second; Dock icon and Cmd-Tab entry exist; red button hides and Dock click restores; Cmd-Q stops the three servers (ports free); a job-posting link opens in the browser and the window stays on JobBored; Cmd-C/Cmd-V work in a text field; a Copy button works; a `.ics` download shows a save dialog; printing a resume shows the print dialog; View has no developer tools item.
7. Manual: with a foreign dashboard started after the app is running (kill our dashboard child, start a source one), the window returns to "Starting JobBored…" and the conflict dialog appears within 20 s.
8. Hosted doorway DOM test: with a ping body containing `desktopWindow: true`, `detect()` does not assign `window.location` to `localhost:8080` and renders the "open on your Mac" sentence; without it the old hand-off happens.

Depends on: S1. Exposes C1 (partly), C4, C5 to W2 and W4.

### S3. Sign in to Google from the app

Files:
- `desktop/google-auth.mjs` (new), `desktop/ipc.mjs`, `desktop/preload.cjs`, `desktop/main.mjs` (wire `safeStorage`, file picker, reload on client change, `capabilities.googleSignIn: true`)
- `auth-session.js`, `app-config-core.js`, `sheet-access-setup.js`, `oneflow-beat-google.js`
- `desktop/SECURITY.md` (sign-in and RunAsNode sections)
- Tests: `desktop/test/google-auth.test.mjs` (new), `tests/desktop-auth-bridge.test.mjs` (new, DOM-level with a fake bridge, following the loader pattern existing auth tests use)

Acceptance:
1. `google-auth` unit tests with a fake fetch, fake listener, fake opener and fake store: the auth URL carries every parameter in 3.6.3 and never the secret; a callback with a wrong `state` is ignored and the wait continues; a second callback is rejected; timeout closes the listener; a `web` client file is refused; a missing Sheets scope stores nothing; refresh returns a cached token until 60 s before expiry; `invalid_grant` clears the store; a network error keeps it; sign-out revokes and deletes; a store that fails to decrypt reads as signed out.
2. A log-capture test: after a full fake sign-in the log contains no token, code, verifier or secret.
3. `ipc` tests: a call from a frame whose origin is not the app origin, or from a subframe, returns `forbidden`.
4. DOM test with a fake bridge: `initAuth` builds no Google client; `signIn()` resolves `{ ok: true }` after the bridge answers and the gate closes; a silent restore with a signed-in bridge loads data without any gate; `signed_out` shows "Your Google session ended"; `signOut()` calls the bridge.
5. DOM test without a bridge: `auth-session.js` behaves exactly as before (existing auth tests pass unchanged).
6. Manual, on a virtual Mac, with the owner present for the Google step (`tm-pool need`): choose the client file; sign in through the browser; the window updates by itself; quit and reopen the app, it is signed in with no browser round-trip; sign out, the gate returns and `google-session.json` is gone. `google-session.json` and `google-oauth-client.json` are mode 0600. `grep -c "ya29\|1//" ~/.jobbored/logs/desktop.log` prints 0.

Depends on: S2. Owner input needed before the manual check: D1 (create the Desktop client) and D2.

### S4. Bring the 0.1.x setup into the app

Files:
- `desktop/handoff.mjs` (new), `desktop/ipc.mjs`, `desktop/preload.cjs`, `desktop/main.mjs`, `desktop/app-menu.mjs`
- `desktop-handoff.html`, `desktop-handoff.js`, `desktop-handoff-keys.js` (new, repo root)
- `desktop/scripts/stage.mjs` / `desktop/test/stage.test.mjs` if the new files are not picked up automatically
- Tests: `desktop/test/handoff.test.mjs` (new), `tests/desktop-handoff.test.mjs` (new: encode/decode round-trip, key classification)

Acceptance:
1. `handoff` unit tests: wrong code, wrong `Origin`, second POST, oversize body and a POST after expiry are all refused; a valid POST is delivered once by `take()` and then gone.
2. Round-trip test: a fixture with strings, nested objects, a `Date`, an `ArrayBuffer` and a `File` survives export and import unchanged; an unencodable value is skipped and counted.
3. Key classification test (3.8.3) passes and fails when a new unclassified key is added (prove by adding one in the test).
4. The sign-in keys are never in an export (asserted).
5. Manual, on a virtual Mac: use 0.1.x in a browser (connect a sheet, add a resume and a writing sample); install the S4 build over it; the dialog appears once; `Copy from my browser` ends with the window showing the same sheet, resume and writing sample; relaunch does not ask again. Run it once more in a browser with no JobBored data: the browser page says nothing is saved there and the window keeps waiting with the link hint.

Depends on: S2. Independent of S3.

---

## 5. Contracts this workstream exposes

| Id | Contract | For | Slice |
|---|---|---|---|
| C1 | `window.jobboredDesktop` (shape in 3.5.4). It exists only in the app window. Page code must feature-test it (`if (window.jobboredDesktop)`) and work without it in a browser | W1, W2 | S2, S3, S4 |
| C2 | Health fields in 3.3.2: `desktopBuild`, `desktopWindow`, API `workflow` | W4 | S1 |
| C3 | In the app, the page follows the app's ports: on non-default ports the served `config.js` points the four API keys at the app's API and the API accepts the dashboard's origin. A smoke run never calls the live ports | W4 | S1 |
| C4 | Smoke hook: `JOBBORED_DESKTOP_SMOKE=1` creates the real window (same security settings as production, in-memory profile, throwaway `HOME` and `userData`), loads the smoke dashboard, adds `window: {...}` to the `JOBBORED_DESKTOP_SMOKE_RESULT` line, writes `window.png` to `JOBBORED_SMOKE_ARTIFACTS_DIR`, then calls W4's optional `uiCheck({ win, ports, result, artifactsDir })` from `desktop/smoke-ui.mjs` if that file exists. `uiCheck` may push strings to `result.failures` and write more files | W4 | S2 |
| C5 | The app always loads `http://localhost:8080/` (or a `?beat=` target). There is no separate "morning page" URL | W2 | S2 |
| C6 | Lifecycle facts: the app keeps running with its window closed; it quits only on Quit; a login-item start is hidden; the three servers stop when the app quits | W1 | S2 |
| C7 | `jobboredDesktop.setBadgeCount(n)`: an integer 0-99 on the Dock icon, 0 clears it. Built only if W1 or W2 says it will call it | W1, W2 | S2 |
| C8 | In the app the tabbed dossier is always on (`roleWorkflowEnabled === true` in served config, API `workflow: true`). Nobody needs to set a flag for the packaged app | W1, W2, W4 | S1 |
| C9 | Navigation rule: the window never opens child windows. A same-origin link navigates the one window; any other link opens in the browser | W1, W2 | S2 |

## 6. Contracts it needs from the others

| Id | Need | From | Stub until it exists |
|---|---|---|---|
| N1 | `/` with no hash renders the morning page, and `document.body` carries `data-jb-view` with a stable value when it is ready | W2 | Today's behavior: `flowing-chrome.js:667-671` lands on `today`. The smoke check only requires that the attribute is present |
| N2 | The dossier opens in place, without `window.open` or a new tab | W2 | Already true today (no page `window.open` calls); C9 would send a new-tab dossier to the browser, which is visibly wrong and easy to catch |
| N3 | Fixture data, dossier driving, screenshots attached to the draft release, and the CI step that sets `JOBBORED_SMOKE_ARTIFACTS_DIR` and uploads it | W4 | S2's own check: the page loads in the packaged window with the bridge and the dossier switch on, and `window.png` is written |
| N4 | "Background work is running" signal, so a quiet update or a quit does not interrupt overnight drafting: a file `~/.jobbored/desktop/busy.json` `{ "until": "<ISO time>", "reason": "..." }` written by whoever runs the work | W1 | File missing or `until` in the past means idle |
| N5 | Optional `window.JobBoredApp.hasUnsavedWork()` returning a boolean | W1, W2 | Missing means false |
| N6 | Styling for new markup classes prefixed `jb-desktop-` (the sign-in steps, the waiting notice, `desktop-handoff.html`) | Paint session (`feat/paint-integration`) | Semantic markup that reuses existing gate classes; usable unstyled |
| N7 | If W1 revives `origin/feat/desktop-daily-timer`, it rebases onto the split `main.mjs` (that branch adds 89 lines to `main.mjs` and a `desktop/daily-discovery.mjs`) | W1 | W3 lands the `main.mjs` split in S2 first and announces it |

W3 is not blocked by any of these.

---

## 7. Test plan

### Unit (`desktop/test`, `node --test`, no Electron, no real ports)

- `identity.test.mjs`: fingerprint read (staged, unstaged, missing file), every row of the classification table.
- `supervisor.test.mjs`: S1 acceptance 1-3; fingerprint re-checked in `ensure`, spawn wait, `handleExit` and `checkNow`; worker replacement with inherited fingerprint is attached.
- `nav-policy.test.mjs`, `launch-policy.test.mjs`, `window-state.test.mjs`, `app-menu.test.mjs` (packaged template has no devtools role).
- `google-auth.test.mjs`, `handoff.test.mjs`.
- `ipc` sender validation.
- `stage.test.mjs`: `build-id.json` exists; `preload.cjs`, `starting.html` and the handoff files are where the packaged app expects them.
- `updater.test.mjs`: unchanged; add the "may install quietly" decision to `launch-policy` tests (hidden 10 min, not busy, no unsaved work).

### Unit and DOM (repo `tests/`)

- Ping and runtime-env tests as listed in S1.
- `tests/desktop-auth-bridge.test.mjs`: S3 acceptance 4-5.
- `tests/desktop-handoff.test.mjs`: S4 acceptance 2-4.
- Doorway test: S2 acceptance 8.
- Dossier flag forced on in desktop config; source-mode served config unchanged.

### End to end (automated)

- `npm run smoke` locally and the packaged smoke in `.github/workflows/desktop-mac.yml:240-250`: all three servers `running`, fingerprint match, window loaded on the smoke origin, bridge present, dossier switch on, ports freed.
- W4 extends this through C4. W3 does not add fixtures.

### Must be checked in the packaged app (manual, on a leased virtual Mac; record the VM and evidence in the task checkpoint)

1. Unsigned build: S2 acceptance 6 and 7; S1 acceptance 9.
2. Sign-in round trip with the owner: S3 acceptance 6.
3. Setup copy from a real browser profile: S4 acceptance 5.
4. Signed CI draft build only (cannot be done locally): update from published 0.1.x to the 0.2.0 draft. Check that the update installs with the window open and with it hidden, that the app relaunches, that the Dock icon appears after the update, that "Start at login" is still ticked, and that `~/.jobbored` content is intact.
5. A local rebuild after signing in: the app reads as signed out (decrypt failure) and signs in again cleanly. Note whether macOS shows a keychain prompt.

### Not covered, said plainly

- Whether Google blocks its popup inside this Electron build was not tested and is not needed.
- GitHub's macOS runner hosting a window and producing a non-empty capture is unverified until the first CI run.

---

## 8. Risks and how the design reduces them

| Risk | Reduction |
|---|---|
| The window looks like a fresh install because the owner's setup is in the browser | S4, offered on first windowed launch; release 0.2.0 only with S4 in |
| Google sign-in inside an embedded window is refused or later breaks | The window never runs Google's sign-in; it uses the system browser flow Google documents for desktop apps |
| Weekly re-sign-in because the Google project is in Testing mode | Named in D1 as an owner step; the gate explains it when the pattern shows |
| A long-lived Sheets credential now sits on disk | Encrypted with a keychain-held key, 0600, never given to the page or the servers; honest write-up in SECURITY.md; D2 offers a memory-only option |
| The fingerprint rule locks the owner out when an old copy is running | The dialog names the copy and offers to stop it; LaunchAgents are re-offered for migration; same-build orphans are still adopted |
| Stopping the wrong process | Only a pid that still listens on our port and just answered as JobBored; one pid, SIGTERM only; always after a click; everything logged |
| A non-JobBored app on 8080, 3847 or 8644 blocks the whole app | Stated in the dialog with the app's name and pid. This is stricter than today (today only a dashboard conflict blocks). Accepted for honesty; revisit if it bites |
| The worker replacement path does not inherit the fingerprint and becomes a false conflict | Called out as unverified in 3.4.1 with a required test |
| Page links or downloads behave differently in Electron | Navigation policy is a pure, tested function; manual checklist covers links, copy, download and print |
| Refactoring `main.mjs` breaks startup rules pinned by regex tests | Rules move to `launch-policy.mjs` with behavior tests before the regex tests are removed |
| Update with a window open leaves the app half-quit | `quitting` is set before `quitAndInstall`; explicit manual check on a signed build |
| An always-running login-item app never updates | One prompt when visible; quiet install when hidden and idle (D6) |
| Smoke run on the owner's Mac touches the real profile or live servers | Throwaway `HOME` and `userData`, in-memory partition, C3 port-following, existing refusal of live ports (`app-config.mjs:9`, `:43`) |
| Collision with the paint session | No `.css` edits; new classes only, prefixed `jb-desktop-`; standard title bar |
| Collision with a revived daily-timer branch in `main.mjs` | N7; W3's split lands first |
| Existing users are surprised by a Dock icon and a window after the update | Login-item starts stay hidden; the first normal launch shows the setup-copy dialog that explains the change |
| `desktopWindow`-aware doorway meets a 0.1.x app | The field is absent there, so the old hand-off still happens |

---

## 9. Open decisions for the owner

**D1. Sign-in route and the Google step it needs.**
Options: (a) system-browser sign-in with a new "Desktop app" OAuth client that you create once, and your Google project's consent screen set to "In production"; (b) keep signing in and working in the browser, with the app window as a launcher only; (c) allow Google's popup inside the app window.
Recommendation: (a). It is the only option that gives an app that opens straight to the morning page and stays signed in. It costs you a few minutes in Google Cloud once.

**D2. Where the long-lived Google token lives.**
Options: (a) on disk, encrypted with a key in your login keychain; (b) in memory only, so you sign in through the browser after every app restart or update; (c) first rebuild how the app runs its servers so nothing else can borrow its identity, then (a).
Recommendation: (a) now, and schedule (c) as its own piece of work. (b) is the safe fallback if you would rather not keep the token at all.

**D3. May the app stop another copy of JobBored when you click "Stop the other copy"?**
Options: (a) yes, only a JobBored server, only after your click; (b) never, the app only tells you what to quit.
Recommendation: (a). It changes the current written rule "never kill what we didn't start" to "never without asking, and never anything that is not JobBored".

**D4. "Use another port" when something else holds a port.**
Options: (a) do not offer it; (b) offer it for the API and worker only; (c) invest in moving the browser-held setup to `~/.jobbored` so the dashboard port can change freely.
Recommendation: (a) for this release. Your setup is tied to the address `localhost:8080`; on another port the app would open empty. (c) is the real fix and is larger than this workstream.

**D5. What the app does when it starts at login.**
Options: (a) starts quietly, Dock icon only, window on click; (b) opens the window.
Recommendation: (a).

**D6. Updates while the app is running.**
Options: (a) ask once when the window is open, and install quietly when the window has been closed for 10 minutes and nothing is in progress; (b) only ever install when you quit or click "Restart to update".
Recommendation: (a). An app that starts at login is rarely quit, so (b) can leave you on an old version for weeks.

**D7. Remove the config line that can turn the new dossier off in the app.**
This reverses the "an explicit off stays off" behavior added this morning in `95c32c95`.
Options: (a) remove it in the app; (b) keep it.
Recommendation: (a). It is exactly the kind of hidden switch that caused today's problem.

---

## 10. Out of scope

- The morning page itself, its layout and the inbox (W2, W1).
- Overnight scheduling and any background job runner (W1). W3 only promises the app stays alive.
- Fixture data, dossier driving and screenshots on the draft release (W4). W3 provides the hook.
- Any `.css` change, theme or token work (paint session).
- Deleting the legacy dossier and the `roleWorkflowEnabled` flag for source checkouts, and turning the workflow service on by default in `npm run dev`. Needed for "dev mirrors prod"; proposed to W2, which already reworks how the dossier opens.
- Moving browser-held setup into `~/.jobbored` (the real fix behind D4).
- Turning the RunAsNode fuse off, shipping a separate Node, or moving the servers to `utilityProcess` (D2 option c).
- Narrowing the Google scope from all spreadsheets to app-created files.
- Giving the three servers a Google token from the app.
- Changing the default ports, or the ports a source checkout uses.
- Windows and Linux builds, the Mac App Store sandbox, multiple windows, notifications.
- The compare-and-set fix in `sheets-writeback.js` (named in the program notes; not a W3 file).
- `protocol.mjs` link shapes: unchanged.
