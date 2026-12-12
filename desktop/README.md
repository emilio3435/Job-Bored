# JobBored for Mac

A Mac app that runs JobBored's three local servers from its own read-only bundle and shows the dashboard (`http://localhost:8080/`, the morning page) in its own window. It is in the Dock and Cmd-Tab like any Mac app: closing the window hides it and JobBored keeps running, a Dock click brings it back, and Cmd-Q stops the servers. A login-item start is quiet (Dock icon, no window). The menu-bar icon is status only. It registers `jobbored://` for the hosted page's **Open JobBored** button. Security notes are in [SECURITY.md](SECURITY.md); the release process is in `docs/DESKTOP-RELEASE.md`.

```
cd desktop
npm ci
npm test               # node --test test/*.test.mjs (no Electron, no real ports)
npm run typecheck
npm run stage          # runtime files + production deps -> app-bundle/, then a self-check
npm start              # unpackaged; runs from app-bundle/ if staged, else the repo
npm run smoke          # JOBBORED_DESKTOP_SMOKE=1: alternate ports, throwaway HOME, hidden window, exit 0/1
npm run dist:unsigned  # stage + unsigned universal DMG and zip in dist/
```

Smoke mode binds `JOBBORED_SMOKE_DASHBOARD_PORT`, `JOBBORED_SMOKE_API_PORT` and `JOBBORED_SMOKE_WORKER_PORT` (default 18680–18682) and refuses 8080, 8644 and 3847. It creates the real window hidden (same security settings, in-memory profile, never shown), loads the smoke dashboard in it, and prints one `JOBBORED_DESKTOP_SMOKE_RESULT {json}` line whose `window` field reads `{ loaded, origin, title, view, bridge, roleWorkflowEnabled }`. The run fails when the window did not load, shows another origin, has no bridge, or has the tabbed dossier off.

| File | Role |
|---|---|
| `main.mjs` | Electron shell: wiring only (single-instance lock, `open-url`, window, tray, menu, login item, first-run offers, smoke mode) |
| `window.mjs` | creates the one window; navigation, new-window, permission and session locks |
| `nav-policy.mjs` | which URLs stay in the window, open in the browser, or are blocked |
| `launch-policy.mjs` | lifecycle decisions: startup target, close hides, Dock click shows, quiet login start |
| `window-state.mjs` | saved window bounds, dropped when off screen |
| `app-menu.mjs` | application menu template (no developer tools when packaged) |
| `preload.cjs` | the bridge `window.jobboredDesktop` (app origin only) |
| `ipc.mjs` | the bridge's main-process side; answers only the window's own page |
| `starting.html` | static "Starting JobBored…" page, no script |
| `supervisor.mjs` | spawn, attach or conflict, restart with backoff, stop only its own children |
| `protocol.mjs` | the `jobbored://` allowlist |
| `launchagents.mjs` | the opt-in migration of five exact LaunchAgent labels |
| `updater.mjs` | electron-updater with the `emilio3435/jobbored-desktop` feed |
| `scripts/stage.mjs` | builds `app-bundle/` and runs its self-check |
