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
- **Another JobBored is a conflict, not a server.** A healthy JobBored with any other fingerprint, or none (a source checkout, an older app, an earlier LaunchAgent), is never attached to or shown. Neither is another app on one of the three ports. The app names it in a dialog (command, folder, version) with **Try again** and **Quit JobBored**, and shows nothing but "Starting JobBored…" until it is gone. Before loading the dashboard, the app also checks that the dashboard's ping carries this build's fingerprint, which closes the gap between the 15-second monitor passes.
- **Never kill what we didn't start.** A foreign process on a port is named (via `/usr/sbin/lsof`, argv only) and left alone. There is no "Stop the other copy" button: whether the app may ever stop another JobBored is open owner decision D-5. Quit and Restart signal only children this app spawned, together with their process groups, which contain only processes those children started.
- **The nightly timer's secret.** At each launch the app makes a random `JOBBORED_AUTOPILOT_TOKEN` (32 bytes, base64url, memory only) and gives it to the API child alone; the dashboard and worker never see it, and an inherited value is dropped. The API requires it on the timer's nightly claim (`X-JobBored-Autopilot-Token`).
- **The fingerprint is not authentication.** It stops the app from showing a stale or different copy. A hostile local process could copy it, but such a process can already do anything as the user.

## The window (`window.mjs`, `nav-policy.mjs`, `preload.cjs`, `ipc.mjs`)

- **Preferences.** `contextIsolation`, `sandbox` and `webSecurity` on; `nodeIntegration`, `webviewTag` and insecure content off; developer tools only in an unpackaged run. Smoke runs use the same settings with an in-memory profile, so the release check exercises the shipped configuration.
- **What it loads.** "Starting JobBored…" (`starting.html`: no script, no links, `default-src 'none'`), then a constant target, and only after the dashboard's ping echoes this build's fingerprint. The check runs before every load, including Reload.
- **Navigation.** Only `http:` on the app origin (compared as a parsed origin, so look-alike hosts and `user@host` tricks fail) stays in the window. Other `http:`/`https:` and `mailto:` links open in the system browser, at most five per ten seconds. Everything else (`file:`, `data:`, `javascript:`, `blob:`, `jobbored:`, unknown schemes) is blocked and only its scheme is logged.
- **No child windows.** `setWindowOpenHandler` always denies; an external link goes to the browser, a same-origin one loads in the window. `<webview>` is refused. The same locks are applied to every webContents the app creates.
- **Permissions.** Everything is denied except `clipboard-sanitized-write` for the app origin (Copy buttons).
- **Google's embedded sign-in script** (`accounts.google.com/gsi/*`) is cancelled in the window's session. Until sign-in moves into the app (W3-S3), the page sends sign-in to the browser and says so.
- **The bridge** (`window.jobboredDesktop`) exists only on the app origin. It holds static app info and `openInBrowser()`, which opens a constant URL. There is no `openExternal` and no `setBadgeCount`, and the page can never pass a URL, path or channel name through it. Every IPC handler checks that the sender is the window's own top frame on the app origin.
- **Page console** warnings and errors are written to `~/.jobbored/logs/desktop.log` (first 500 characters) so a packaged failure can be diagnosed without developer tools.

## LaunchAgent migration (`launchagents.mjs`)

It touches only five exact labels: `ai.jobbored.discovery.keepalive`, `ai.jobbored.discovery.worker`, `ai.jobbored.discovery.tunnel`, `com.jobbored.refresh` and `com.jobbored.expired-cleanup`. Nothing runs without an explicit yes. With a yes, each label is booted out with `launchctl bootout gui/<uid>/<label>` and its plist is moved, not deleted, to `~/.jobbored/launchagents-disabled/`.

## The RunAsNode fuse stays enabled (the tradeoff)

The servers run on Electron's own Node: the app's binary runs again with `ELECTRON_RUN_AS_NODE=1` (SPIKE S1). That saves bundling a second, separately signed Node runtime of about 70 MB. It requires the `RunAsNode` fuse to stay on.

**The cost.** Any local process running as the user can start `JobBored.app/Contents/MacOS/JobBored` as a plain Node interpreter and run arbitrary JavaScript under JobBored's code signature. On macOS, that means it inherits any TCC grants (privacy permissions) the user gave JobBored. This is a known class of issue for Electron apps that keep RunAsNode.

**Why we accept it.**
- JobBored requests no TCC-protected access: no camera, microphone, contacts, full-disk access, automation or accessibility, and no keychain items of its own. Borrowing its signature gains an attacker nothing they don't already have as the same user.
- The attacker must already be able to execute code as the user.
- The remaining fuses are hardened. `NODE_OPTIONS` and `--inspect` are disabled, so the app process can't be hijacked through environment or debugger flags. The app loads only from its integrity-checked `app.asar`, cookie encryption is on, and `file://` has no extra privileges.

**Revisit if** the app ever asks for a TCC permission or stores secrets in the keychain. At that point, either ship a separately signed Node for the children and turn RunAsNode off, or move the servers into Electron `utilityProcess`.

## Hardened runtime entitlements (`entitlements.mac.plist`)

- `cs.allow-jit` and `cs.allow-unsigned-executable-memory` are for V8, in the app and in every Electron-as-Node child, which inherit the entitlements.
- `cs.disable-library-validation` is included until the S2 spike (a signed and notarized build) shows it can be dropped.

## What ships

`scripts/stage.mjs` builds `app-bundle/` from `git ls-files`, so untracked files such as `config.js`, `.env` and uploads can never be included. Production dependencies are installed with `npm ci --omit=dev --ignore-scripts`. A self-check fails the build if any test, doc, coverage file, cache, `.lane-evidence`, screenshot, `.env*`, root `config.js`, or key or token file is present.

All user data is written under `~/.jobbored` (DESK-B). Logs go to `~/.jobbored/logs/` with the directory at mode 0700 and files at 0600.

## Signing and updates

- Local builds are not signed with any identity (`CSC_IDENTITY_AUTO_DISCOVERY=false`). The only signature is the ad-hoc one that Apple Silicon requires after the fuses are flipped (`resetAdHocDarwinSignature`), with no team and no certificate. Developer ID signing and notarization happen only in CI, using secrets Emilio adds (D10).
- Updates come from the GitHub repo `emilio3435/jobbored-desktop`, which is pinned in code in `updater.mjs` as well as in `app-update.yml`. Squirrel.Mac verifies that an update carries the same code signature as the running app, so an unsigned local build cannot install updates. That is expected until builds are signed.
