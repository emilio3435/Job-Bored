# Desktop release runbook (macOS)

`.github/workflows/desktop-mac.yml` builds a universal `JobBored.app` (DMG + zip). On a pull request that touches `desktop/**`, the workflow file, `scripts/lib/runtime-env.mjs`, `scripts/desktop-release-check.mjs`, `tests/release-check/**` or `tests/e2e-fixtures/hermetic-harness.mjs` (the journey's sign-in), it builds **unsigned** and runs the release check on the built app. On a manual run with the secrets below, it signs, notarizes, staples, and uploads a **draft** release to `emilio3435/jobbored-desktop`. The update payload gate checks the packaged app version, zip checksum and size, and zip blockmap before upload. Nothing is ever published automatically: you publish the draft yourself.

It is **not a required check**. It is not in `ci.yml`'s list or the `main` ruleset; keep it that way, because it only runs on desktop paths and signing is manual.

## 1. Secrets (add them yourself)

In this repo: **Settings → Environments → New environment**, name it `desktop-release`, set **Deployment branches and tags** to *Selected branches* with the single rule `main`, then add the secrets below as **environment secrets** there (not repository secrets). If any of them already exist as repository secrets, delete those copies: a repository secret is readable by any workflow job, and the environment is what keeps pull-request jobs away from them. No agent handles these.

| Secret | Value |
|---|---|
| `MAC_CSC_LINK` | `base64 -i DeveloperID_Application.p12 \| pbcopy`: the base64 of your **Developer ID Application** certificate + private key, exported from Keychain Access as `.p12` |
| `MAC_CSC_KEY_PASSWORD` | the password you set on that `.p12` export |
| `APPLE_API_KEY` | the full text of the App Store Connect API key `AuthKey_XXXXXXXXXX.p8` (App Store Connect → Users and Access → Integrations → Keys; role *Developer*) |
| `APPLE_API_KEY_ID` | that key's ID (the `XXXXXXXXXX`) |
| `APPLE_API_ISSUER` | the Issuer ID shown above the keys list |
| `APPLE_TEAM_ID` | your 10-character Team ID (developer.apple.com → Membership) |
| `DESKTOP_RELEASES_TOKEN` | a **fine-grained PAT**, resource owner `emilio3435`, repository access *only* `jobbored-desktop`, permission **Contents: Read and write**. Nothing else. |

Signing turns on only when `MAC_CSC_LINK` is non-empty **and** the run is a manual dispatch **from `main`**; only that run attaches the `desktop-release` environment, and a dispatch from any other branch builds unsigned. The workflow never prints these: the `.p12` and `.p8` are written under `$RUNNER_TEMP` with mode 600 and removed, with the temporary keychain, right after notarization and before the release check launches the app and a browser (and again in an `always()` step at the end).

## 2. Create the feed repo (once)

1. Create a **public** repo `emilio3435/jobbored-desktop` with a README, so it has a default branch for release tags.
2. Leave it empty otherwise; it only holds releases.

Public matters: electron-updater reads its releases without a token.

## 3. Run a release

1. **Actions → Desktop (macOS) → Run workflow**, branch `main`, `version` such as `1.0.0` (semver, no leading `v`).
2. `build-mac` (about 20–40 min): desktop unit tests → stage → stage exclusion check → sign → notarize the app → sign, notarize and staple the DMG → `codesign`/`spctl` verification → **release check** on ports 18580–18582 → artifacts.
3. `draft-release` creates a **new** draft `desktop-v<version>` in the feed repo, with the DMG, the zip, its `.zip.blockmap`, `latest-mac.yml`, the **seven release-check screenshots** and `release-check.md`; its notes name the commit it was built from ("Build commit: ..."). It refuses to run unless exactly seven screenshots are in the build artifact. It never changes an existing release for the tag: a published one means bump the version; an existing draft is left as it is, so one draft always holds one build. To rebuild the same version, delete that draft by hand in the feed repo, then run again.

Without the secrets, the same run builds unsigned, runs the release check, uploads workflow artifacts, and skips `draft-release`.

### The release check (the gate)

The step "Release check: drive the packaged app" opens the app it just built and looks at it before anything is uploaded:

1. It launches `JobBored.app` in smoke **hold mode**: the app starts its dashboard, API and worker on ports 18580–18582 with a throwaway home folder, runs the old smoke verdict (every server running, the right version, the page served), prints a READY line and keeps its servers up.
2. It asks the servers who they are (`/__proxy/ping`) and whether the dossier service is mounted (`/api/workflow/health`).
3. It drives the app's own pages in Chromium with five fictional sample jobs (Google and the Sheet are stubbed; nothing is written): the morning page, a role's tabbed dossier and its tabs, at desktop and phone widths. Seven checks, RC-1 to RC-7: config as shipped, identity, morning page, only sample data, tabbed dossier, dossier service live, clean run (no live port, no Sheet write, nothing sent).
   Then **RC-9** runs inside the app's own hidden window: in hold mode only, the app opens a debugging port on 18583 (`JOBBORED_SMOKE_CDP_PORT`), the check connects to the window, fences it and reloads it, and requires that the window shows the check dashboard, that `window.jobboredDesktop` is there with `info.capabilities.googleSignIn === true`, that the app's smoke sign-in gets the page past the sign-in gate, and that the morning page renders with the sample jobs. The app's smoke session blocks every Google address, so inside the window the Sheet's sample rows are answered by the page's own `fetch`. A normal launch never opens the port.
4. It lets go of the app (closes its input), waits for the app to stop its servers and confirms the ports are free.

If any of that fails, the step goes red, **"Upload build artifacts" is skipped, and so no draft release can be created**. The summary and the evidence are published either way:

- The run page's summary shows `release-check.md`: pass or fail, the table of checks, the screenshot list, how the run differs from the shipped app, and what was not checked.
- The artifact `jobbored-release-check-<version>` (14 days) holds `report.json`, `release-check.md`, the seven screenshots, the app's and the servers' logs and Playwright's traces for any failed check.

The seven screenshots, all sample data:

| File | Shows |
|---|---|
| `release-check-01-morning-desktop.png` | the morning page (Today and the Daily Brief) at 1440 px |
| `release-check-02-morning-narrow.png` | the same at 390 px |
| `release-check-03-dossier-posting-desktop.png` | a role's dossier, Posting tab |
| `release-check-04-dossier-fit-desktop.png` | the dossier, Fit tab |
| `release-check-05-dossier-drafts-desktop.png` | the dossier, Drafts tab |
| `release-check-06-dossier-narrow.png` | the dossier at 390 px |
| `release-check-07-app-window.png` | the morning page inside the app's own window (RC-9) |

Not checked by this step (it says so in every summary): Google sign-in, the real Sheet, discovery runs, the updater, the tray menu, first-run dialogs, the DMG and Gatekeeper (the notarization step covers those). The real Google sign-in stays unchecked: the window uses the app's smoke sign-in. Server-side outbound traffic is fenced only in the source check: the packaged app hands its servers a stripped environment.

There is no skip switch. To ship past a red check, fix the check or the app.

### Before you dispatch: run it locally

Both commands use ports 18580–18582 (the packaged one also 18583, for the window) and a throwaway home folder, so they can run while your own JobBored is open. Neither touches `~/.jobbored`.

```
npm run release-check                      # the checkout, under Node (about a minute)
npm ci --prefix desktop                    # once
npm run dist:unsigned --prefix desktop     # builds desktop/dist/mac-universal/JobBored.app
npm run release-check:packaged             # the built app, in hold mode
open desktop/dist/release-check            # look at the seven pictures and release-check.md
```

`npm run release-check:canary` proves the check can fail: it breaks the dossier switch, unmounts the dossier service and makes a server reach out, and passes only if each break is caught by the right check. The source check has no app window, so it reports RC-9 as "not applicable", never as passed, and takes six pictures. `npm run release-check:canary:packaged` breaks RC-9 on the built app: it points the window at the dashboard under another host name, where the app withholds `window.jobboredDesktop`, and passes only if RC-9 fails on the missing bridge.

The source check (`npm run release-check` and the canary) also runs on every pull request as the advisory CI job `release-check-source`. It is fast but it runs the checkout, not the packaged app, so it cannot see a file missing from the bundle: the packaged check above is the gate.

## 4. Check the draft

1. Open `https://github.com/emilio3435/jobbored-desktop/releases`; the draft is visible only to you. Its notes end with "Release check passed. Seven screenshots attached; they show sample data only." **Look at the seven `release-check-*.png` files** and `release-check.md` before going further: they are the build you are about to publish. They become public with the release (fictional sample data only).
2. Download the DMG, open it and drag the app to Applications. It should open **without** a Gatekeeper warning. To double-check: `spctl -a -vvv -t exec /Applications/JobBored.app` should print `source=Notarized Developer ID`.
3. Confirm `latest-mac.yml`'s `version` matches, and that the zip is listed in it.

## 5. Publish (the moment users get the update)

Edit the draft → leave **Set as a pre-release** unchecked, check **Set as the latest release** → **Publish release**. Installed apps pick it up on their next check (launch, then every 6 h) and show "Restart to update" in the tray.

**How electron-updater finds it:** the packaged app carries `app-update.yml` (from the `publish` block in `desktop/electron-builder.yml`: GitHub provider, `emilio3435/jobbored-desktop`). It asks GitHub for the **latest non-draft, non-prerelease** release, downloads `latest-mac.yml` from that release's assets, compares `version` with its own, then downloads the zip and checks its `sha512`. Drafts are invisible to it, so publishing is the switch. To roll back, unpublish (convert to draft) or delete the bad release; users already updated stay on it until a newer version ships.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Notarization **Invalid/Rejected** | The step prints the `notarytool log`. Usual causes: a binary without hardened runtime or a secure timestamp (every nested binary must be signed by electron-builder, so check `mac.binaries` for native modules), or an expired or wrong certificate type (must be *Developer ID Application*, not *Apple Development*). |
| "JobBored is damaged / can't be opened" (quarantined) | The build was unsigned or not stapled. Use the signed draft. For a local unsigned test build only: `xattr -dr com.apple.quarantine /Applications/JobBored.app`. |
| `stapler staple` fails (error 65 / no ticket) | Notarization had not propagated yet, or the file changed after submission. Re-run the job; if it persists, run `xcrun notarytool history` with the API key and confirm the submission is *Accepted*. |
| `spctl` rejects the DMG | The DMG is not signed (`dmg.sign=true` is passed by the workflow) or not stapled. The app itself can still be fine; check with `spctl -a -t exec` on the app. |
| App crashes at launch only when signed | Hardened runtime blocks JIT or loading the Electron-as-Node children. The entitlements need `cs.allow-jit`, `cs.allow-unsigned-executable-memory`, and **`cs.disable-library-validation`**. The last is needed while native modules or child binaries are not signed by the same team; drop it once spike S2 proves it unnecessary, since it widens what the process will load. |
| Release check red | Open the run's summary for the failing check and its reason, then the `jobbored-release-check-<version>` artifact for screenshots, `report.json` and `logs/`. "port 18580 is in use" means another check holds the ports: re-run. Reproduce locally with `npm run dist:unsigned --prefix desktop && npm run release-check:packaged`. |
| `draft-release` fails "expected 6 release-check screenshots" | The build artifact lost the pictures (an edit to "Upload build artifacts" paths). Restore `desktop/dist/release-check/*.png` and `release-check.md` there. |
| `draft-release` fails "a draft desktop-v... already exists" | An earlier run already made a draft for this version. Check its "Build commit" line; if you want this build instead, delete that draft in `jobbored-desktop` and re-run. The job never replaces a draft's files, because a publish in between would let it replace a public release's files. |
| `draft-release` 403/404 | `DESKTOP_RELEASES_TOKEN` is missing, expired, or not scoped to `jobbored-desktop` with Contents write; or the feed repo has no default branch. |

## 6. Manual checks for the windowed app (W3-S2, W3-S3, W3-S4)

The release check drives the app's hidden smoke window. These checks need a real, visible window and a person, so they run by hand on a leased virtual Mac (never on your own desktop) before you publish. Record the VM name and what you saw in the task checkpoint.

### First windowed launch

Use an unsigned local build (`npm run dist:unsigned --prefix desktop`) or the signed draft.

1. Launch JobBored. A window appears within about a second showing "Starting JobBored…", then the dashboard. The Dock icon and a Cmd-Tab entry exist.
2. Close the window with the red button: the app keeps running (Dock icon stays). Click the Dock icon: the same window comes back.
3. Click a job-posting link: it opens in the browser and the window stays on JobBored.
4. In a text field, Cmd-C and Cmd-V work. A Copy button works. A `.ics` download shows a save dialog. Printing a resume shows the print dialog.
5. The View menu has no developer tools item.
6. Cmd-Q: the three servers stop (`lsof -nP -iTCP:8080 -iTCP:3847 -iTCP:8644 -sTCP:LISTEN` prints nothing).
7. Another copy: start a source checkout's dashboard on 8080 while the app is running (quit the app's dashboard child first). Within 20 s the window goes back to "Starting JobBored…" and a dialog asks "Another JobBored is open. Close it and use this one?", naming the other copy's folder and version, with **Close the other copy**, **Try again** and **Quit JobBored** (decision D-5).
8. Decline first: press Escape. JobBored quits and the source checkout's dashboard is still answering on 8080. Open the app again and choose Try again: the dialog comes back and the other copy is still running.
9. Choose **Close the other copy**: the source checkout's dashboard stops (its terminal shows it exit), and within about 5 s the window shows this app's own dashboard. `~/.jobbored/logs/desktop.log` names the pid, command and folder that were signalled.
10. Another app on the port: run `python3 -m http.server 8080` with the app's dashboard child quit. The dialog says "Something else is using a port JobBored needs" with Try again and Quit only; nothing offers to close it, and the Python server is still running after either choice.

### Sign-in

Needs the owner's Google "Desktop app" client (decision D-3) and the owner at the keyboard for Google's page.

1. On the sign-in step, choose "Choose file…" and pick the client file downloaded from Google Cloud Console. The window reloads with the client in place.
2. Sign in: the system browser opens Google's page; after you allow access, the window updates by itself.
3. The first time the sign-in is saved, macOS may ask to let JobBored use "JobBored Safe Storage" in your login keychain. Choose Always Allow. The Google step then says "Your sign-in is kept on this Mac, locked with your login keychain." (decision D-4).
4. Quit and reopen the app: you are still signed in, with no browser round trip and no second keychain prompt. `~/.jobbored/desktop/google-session.json` exists and contains no `ya29` or `1//`.
5. Keychain refused: sign out, sign in again and choose Deny at the keychain prompt (or try on a build whose keychain item was deleted). Sign-in still works for this run, and the Google step says "Your Mac's keychain was not available, so your sign-in lasts until you quit JobBored." Quit and reopen: you are asked to sign in again, and the app opens normally.
6. Corrupted file: quit the app, open `~/.jobbored/desktop/google-session.json` in a text editor, replace its contents with a few random characters and save. Reopen: the app opens normally and shows you as signed out; the file is gone.
7. Sign out: the sign-in gate returns, and `~/.jobbored/desktop/google-session.json` is gone.
8. `stat -f %Lp ~/.jobbored/desktop/google-oauth-client.json` prints `600` (and so does `google-session.json` while signed in). `grep -c "ya29\|1//" ~/.jobbored/logs/desktop.log` prints `0`.

### Copying the setup from the browser

1. Before installing this build, use JobBored 0.1.x in a browser: connect a sheet, add a resume and a writing sample.
2. Install and open this build. The dialog "Bring your JobBored setup into the app?" appears once. Choose "Copy from my browser".
3. The window shows "Waiting for your browser…"; the browser opens a page that lists what it found and a "Send to the JobBored app" button. Nothing is sent before you click it.
4. Click it. The browser page says "Sent to the JobBored app. You can close this tab." The window shows the same sheet, resume and writing sample, and a dialog says what was copied.
5. Quit and reopen: the dialog does not appear again. File › Copy Setup from My Browser… still works.
6. Repeat in a browser with no JobBored data: the browser page says nothing is saved there, sends nothing, and the window keeps waiting with the link hint after 20 s.

### Updates with the window open and hidden

Signed CI draft builds only: an unsigned build cannot update itself. Install the published 0.1.x first, then publish the draft to a test feed or install over it as described in section 5.

1. Window open: when the update is downloaded, choose JobBored › Restart to Update. The app quits, installs and relaunches with its window and Dock icon.
2. Window hidden (closed with the red button): choose Restart to Update from the menu bar icon, or quit with Cmd-Q. The update installs on quit and the app relaunches; nothing installs while you are not looking (safe default S-8).
3. After either path: "Start at Login" is still ticked, and `~/.jobbored` still holds your workflow, profile and desktop files.
