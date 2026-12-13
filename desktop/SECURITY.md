# JobBored for Mac: security notes

The desktop app runs JobBored's three local servers from a read-only copy inside the app and shows `http://localhost:8080/` in one window of its own. The window loads only that origin (and a static "Starting JobBored…" page); it loads no remote content.

## jobbored:// links (`protocol.mjs`)

Any web page can fire a `jobbored://` link, so the handler trusts none of it.

- It accepts exactly two strings: `jobbored://open` and `jobbored://open?beat=<id>`, where `<id>` is one of `google`, `ai`, `resume`, `details`, `voice`, `fit`, `discovery`, `payoff`. Nothing is decoded or normalised, so encodings, whitespace, credentials, fragments, extra or duplicate parameters, and case variants all fail the comparison.
- `returnTo` is never accepted (GFX R4). A beat is only a re-entry hint; the dashboard still enforces its own prerequisites.
- The target URL is picked from a table of constants, never built from the input, and is only ever loaded into the app window, after the fingerprint check below. No shell, spawn or file API ever sees link content.
- Launches are limited to one per 2 seconds. The raw URL is never logged; only a reason code or the accepted beat is.

## Supervising the servers (`supervisor.mjs`)

- Children are spawned with `spawn(cmd, args, { cwd, env })` from the spec in `scripts/lib/runtime-env.mjs`, which is the frozen contract. They are never spawned with `shell: true`.
- Children start from a curated environment (`app-config.mjs` `childBaseEnv`): a system PATH plus locale and user name. The app's own environment (API keys, `NODE_OPTIONS`, `DYLD_*`) is not passed on.
- **Only our own servers (`identity.mjs`).** Each child gets this build's fingerprint (`JOBBORED_DESKTOP_BUILD`: the app version plus the staged bundle's `build-id.json`, or the app folder for an unstaged run) and echoes it in its health answer. A port is attached to only when its server echoes exactly that fingerprint, and the API must also report the dossier (workflow) service mounted. A same-build server left behind by a crash is still attached to.
- **Another JobBored is a conflict, not a server.** A healthy JobBored with any other fingerprint, or none (a source checkout, an older app, an earlier LaunchAgent), is never attached to or shown. Neither is another app on one of the three ports. The app names it in a dialog (command, folder, version) with **Try again** and **Quit JobBored** (and, for another JobBored only, **Close the other copy**), and shows nothing but "Starting JobBored…" until it is gone. Before loading the dashboard, the app also checks that the dashboard's ping carries this build's fingerprint, which closes the gap between the 15-second monitor passes.
- **Never kill what we didn't start, unless the owner says so for another JobBored.** A foreign process on a port is named (via `/usr/sbin/lsof`, argv only) and left alone. Quit and Restart signal only children this app spawned, together with their process groups, which contain only processes those children started. See "Stopping another copy" below for the one exception.
- **The nightly timer's secret.** At each launch the app makes a random `JOBBORED_AUTOPILOT_TOKEN` (32 bytes, base64url, memory only) and gives it to the API child and the discovery worker child; the dashboard never sees it, and an inherited value is dropped. The API requires it on the timer's nightly claim, and the worker on a nightly search (`POST /runs` with `trigger: "nightly"`), both as `X-JobBored-Autopilot-Token`.
- **The fingerprint is not authentication.** It stops the app from showing a stale or different copy. A hostile local process could copy it, but such a process can already do anything as the user.

## The window (`window.mjs`, `nav-policy.mjs`, `preload.cjs`, `ipc.mjs`)

- **Preferences.** `contextIsolation`, `sandbox` and `webSecurity` on; `nodeIntegration`, `webviewTag` and insecure content off; developer tools only in an unpackaged run. Smoke runs use the same settings with an in-memory profile, so the release check exercises the shipped configuration.
- **What it loads.** "Starting JobBored…" (`starting.html`: no script, no links, `default-src 'none'`), then a constant target, and only after the dashboard's ping echoes this build's fingerprint. The check runs before every load, including Reload.
- **Navigation.** Only `http:` on the app origin (compared as a parsed origin, so look-alike hosts and `user@host` tricks fail) stays in the window. Other `http:`/`https:` and `mailto:` links open in the system browser, at most five per ten seconds. Everything else (`file:`, `data:`, `javascript:`, `blob:`, `jobbored:`, unknown schemes) is blocked and only its scheme is logged.
- **No child windows.** `setWindowOpenHandler` always denies; an external link goes to the browser, a same-origin one loads in the window. `<webview>` is refused. The same locks are applied to every webContents the app creates.
- **Permissions.** Everything is denied except `clipboard-sanitized-write` for the app origin (Copy buttons).
- **Google's embedded sign-in script** (`accounts.google.com/gsi/*`) is cancelled in the window's session. Sign-in runs in the owner's own browser instead (below). A smoke window also cancels every Google address, so its sample token never leaves the Mac.
- **The bridge** (`window.jobboredDesktop`) exists only on the app origin. It holds static app info, `openInBrowser()` (a constant URL), `google.*` and `handoff.*` (below). There is no `openExternal` and no `setBadgeCount`, and the page can never pass a URL, path or channel name through it: the sign-in request carries two booleans and nothing else is read. Every IPC handler checks that the sender is the window's own top frame on the app origin.
- **Page console** warnings and errors are written to `~/.jobbored/logs/desktop.log` (first 500 characters) so a packaged failure can be diagnosed without developer tools.

## Google sign-in (`google-auth.mjs`)

Read against Google's pages on 2026-12-11: "OAuth 2.0 for Mobile & Desktop Apps" and "Using OAuth 2.0 to Access Google APIs".

- **The flow.** Google's documented flow for desktop apps: the authorization code with PKCE (S256, a 64-byte verifier) and a 32-byte `state`, in the owner's own browser. The redirect goes to a listener the app opens on `127.0.0.1` at a port the system picks; it answers one GET to `/` with the matching `state` (anything else gets 400 and is ignored), replies with a static page with no script, and closes after that one use, on Cancel, or after 5 minutes.
- **The client.** The owner creates a Google OAuth client of type "Desktop app" and chooses its downloaded file in the app. A "Web application" file is refused. The app keeps only the client ID and secret, re-serialized to `~/.jobbored/desktop/google-oauth-client.json` (0600). Google treats a Desktop client as a public client whose secret cannot stay secret and makes it optional in the token request; the app sends it when the file has one and still never logs it or shows it to the page.
- **What the page gets.** An access token and its expiry, nothing more. The refresh token, the client secret, the code and the verifier stay in the main process. The page keeps its access token in `sessionStorage`, as in a browser.
- **Where the sign-in lives (decision D-4, confirmed).** `createSessionStore` in `google-auth.mjs` writes `~/.jobbored/desktop/google-session.json` (0600) encrypted with Electron `safeStorage`, whose key is in the login keychain ("JobBored Safe Storage"); the first save or read may make macOS ask for keychain access. A file that will not decrypt or parse (a differently signed rebuild, a corrupted file) reads as signed out and is removed; it never stops the app. When `safeStorage` is not available, or refuses to encrypt (for example the owner denies the keychain prompt), the sign-in is held in memory for that run instead and lasts until the app quits. The sign-in status the page shows says which one is in use (`keptIn`, `keptNote`).
- **The main process's token (`mintGoogleAccessToken`).** For work the window does not drive (the nightly search), the main process refreshes with the kept sign-in and gets a fresh access token, or null when nobody is signed in or the refresh failed. It never opens the browser and logs a reason code only. The refresh token never leaves the main process.
- **Refresh and sign-out.** A cached access token is handed out until 60 s before it expires, then the refresh grant runs. `invalid_grant` forgets the sign-in; a network error keeps it. Sign-out revokes the refresh token at Google (best effort) and forgets it.
- **Testing mode.** Google expires refresh tokens after 7 days when the project's consent screen is External and in "Testing" (unless only name, email and profile are asked; Sheets is not). When a refresh is refused within 8 days of sign-in, the page adds one sentence saying so. The owner fixes it by setting the consent screen to "In production".
- **Logs** carry reason codes and the store kind only: never a token, code, verifier, secret, `state` or URL.
- **Smoke sign-in.** In a smoke run only (`JOBBORED_DESKTOP_SMOKE=1`), the bridge says signed in and hands out a fixed sample token that no Google API accepts, so the release check can reach the morning page in the real window. `chooseGoogleBackend` is the one place that picks it; a unit test proves any other environment gets the real flow.

## Stopping another copy (`supervisor.mjs` `stopForeign`, decision D-5)

- **On (decision D-5, confirmed).** A dialog for another JobBored (and only that kind) asks "Another JobBored is open. Close it and use this one?" with **Close the other copy**, **Try again** and **Quit JobBored**. Another app on a port gets Try again and Quit only. Escape and the window's close button choose Quit, never the stop. `resolveConflicts` in `conflict-flow.mjs` is the one place that calls `stopForeign`, and only after that click.
- **Only after the click, only what it identifies then.** `stopForeign` probes the port again and proceeds only if it still answers as a JobBored with another build's fingerprint. It signals only the pids `lsof` lists as listening on that port at that moment, never this app's own children, never pid 1 or itself.
- **Gently.** One `SIGTERM` per pid. Never a process group, never `SIGKILL`. It waits up to 5 s for the port to be free, then restarts its own servers. If the port is still held: "It did not stop. Quit it yourself, then try again." If the copy is back by the time the app restarts: "It started again by itself." Neither is signalled again without another click.
- **Logged.** The pid, command and folder of everything signalled.

## Copying the setup from the browser (`handoff.mjs`, `desktop-handoff*.js`)

Until 0.2.0 the owner's setup (sheet connection, provider settings, resume, writing samples, drafts) lived in the browser's storage for `http://localhost:8080`. The app's window has its own, empty storage. The copy works like this:

- **A one-time receiver.** Main opens a listener on `127.0.0.1` at a port the system picks, with a one-time code (16 random bytes) that lives 10 minutes. It accepts one `POST /handoff` with the code (compared in constant time), from the dashboard's origin only (`http://localhost:8080` or `http://127.0.0.1:8080`), under 64 MB, then closes. `GET /hello` answers only the right code. The payload is held in memory, taken by the window once, and dropped.
- **Nothing is sent without a click (defect W3-3).** The browser page shows what it found and sends only when the owner clicks **Send to the JobBored app**.
- **The destination is bound by the app, not by the link (Sol F13).** Any web page can open the setup page with a link that names its own port and code. So the page never trusts the link alone: it asks the server it was loaded from (`GET /__desktop/handoff/pending`, same-origin only) which receiver the app is waiting on. Main writes that record (`handoff-pending.json`, 0600, next to the served `config.js`: the port, a SHA-256 of the code and the expiry, never the code) before it opens the link, and removes it when the copy ends, on cancel, at quit and at every launch. The page sends only if the link's code hashes to the record's hash and the link's port is the record's port, and only after the receiver answers the hello. A receiver the app did not announce gets nothing, not even the hello (tested).
- **What travels.** Only `localStorage` keys listed as "carry" in `desktop-handoff-keys.js`, and the records of the four stores of `command-center-user-content`. The sign-in keys never travel; the window refuses them on import too. A test fails when the dashboard uses a `localStorage` key that is not classified.
- **What is logged.** Counts and reason codes only, never content, the code or the payload.

## LaunchAgent migration (`launchagents.mjs`)

It touches only five exact labels: `ai.jobbored.discovery.keepalive`, `ai.jobbored.discovery.worker`, `ai.jobbored.discovery.tunnel`, `com.jobbored.refresh` and `com.jobbored.expired-cleanup`. Nothing runs without an explicit yes. With a yes, each label is booted out with `launchctl bootout gui/<uid>/<label>` and its plist is moved, not deleted, to `~/.jobbored/launchagents-disabled/`.

## The RunAsNode fuse stays enabled (the tradeoff)

The servers run on Electron's own Node: the app's binary runs again with `ELECTRON_RUN_AS_NODE=1` (SPIKE S1). That saves bundling a second, separately signed Node runtime of about 70 MB. It requires the `RunAsNode` fuse to stay on.

**The cost.** Any local process running as the user can start `JobBored.app/Contents/MacOS/JobBored` as a plain Node interpreter and run arbitrary JavaScript under JobBored's code signature. On macOS, that means it inherits any TCC grants (privacy permissions) the user gave JobBored. This is a known class of issue for Electron apps that keep RunAsNode.

**Why we accept it.**
- JobBored requests no TCC-protected access: no camera, microphone, contacts, full-disk access, automation or accessibility. Borrowing its signature gains an attacker little they don't already have as the same user.
- The attacker must already be able to execute code as the user.
- The remaining fuses are hardened. `NODE_OPTIONS` and `--inspect` are disabled, so the app process can't be hijacked through environment or debugger flags. The app loads only from its integrity-checked `app.asar`, cookie encryption is on, and `file://` has no extra privileges.

**The Google sign-in changes the stakes (W3-S3).** After sign-in the app holds a long-lived Google credential for all of the owner's spreadsheets, where a browser tab held a 1-hour token. With the shipped memory store it exists only inside the running app. With the keychain store (D-4), honestly:
- Against another process running as the same user, keychain protection adds little. With RunAsNode on and `cs.disable-library-validation` in the entitlements, such a process can run code under JobBored's signature and ask the keychain for the key. A 0600 plaintext file would be equally exposed to that attacker.
- Encryption at rest still helps against the ordinary ways a file leaks: backups, sync tools, a copied home folder, and other tools or agents that read dotfiles.
- That standing credential is the price of an app that stays signed in and can act overnight.

**Revisit if** the app ever asks for a TCC permission, or the keychain store is turned on and the credential needs protection from same-user processes. At that point, either ship a separately signed Node for the children and turn RunAsNode off, or move the servers into Electron `utilityProcess`.

## Hardened runtime entitlements (`entitlements.mac.plist`)

- `cs.allow-jit` and `cs.allow-unsigned-executable-memory` are for V8, in the app and in every Electron-as-Node child, which inherit the entitlements.
- `cs.disable-library-validation` is included until the S2 spike (a signed and notarized build) shows it can be dropped.

## What ships

`scripts/stage.mjs` builds `app-bundle/` from `git ls-files`, so untracked files such as `config.js`, `.env` and uploads can never be included. Production dependencies are installed with `npm ci --omit=dev --ignore-scripts`. A self-check fails the build if any test, doc, coverage file, cache, `.lane-evidence`, screenshot, `.env*`, root `config.js`, or key or token file is present.

All user data is written under `~/.jobbored` (DESK-B). Logs go to `~/.jobbored/logs/` with the directory at mode 0700 and files at 0600.

## Signing and updates

- Local builds are not signed with any identity (`CSC_IDENTITY_AUTO_DISCOVERY=false`). The only signature is the ad-hoc one that Apple Silicon requires after the fuses are flipped (`resetAdHocDarwinSignature`), with no team and no certificate. Developer ID signing and notarization happen only in CI, using secrets Emilio adds (D10).
- Updates come from the GitHub repo `emilio3435/jobbored-desktop`, which is pinned in code in `updater.mjs` as well as in `app-update.yml`. Squirrel.Mac verifies that an update carries the same code signature as the running app, so an unsigned local build cannot install updates. That is expected until builds are signed.
