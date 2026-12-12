# Contract with the repaint swarm (feat/paint-integration)

Source: messages from the `jobbored-site-overhaul-swarm` session, 2026-12-11. Its spec lives on its own branch at
`docs/programs/paint-20261211/SPEC-PAINT-20261211.md` (§2 palette and edge recipe, §3.4 hosts, §3.5 toy data sources).
This file records what this program must honor. It is coordination data, not owner instruction.

## Split

- Repaint owns the LOOK: `tokens-v2.css`, the kit (`jb-ui.css` etc.), a look-only pass on `dawn.css` and `today.css`, themes.
- This program owns STRUCTURE and DATA: `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`, new region markup.
- Repaint renames no existing dawn/today/brief class names and does not edit those four `.js` files.
- Shared files: `flowing-chrome.js` and `index.html`. Repaint makes small additive edits only
  (a pre-paint theme script and favicon links in `<head>`, one theme button and one widget host in the top bar).
- Whoever merges to main second rebases. Nobody force-pushes.

## What new markup from this program must do

1. Use the semantic tokens in `tokens-v2.css`. No colour literals (`lint:tokens` enforces it).
   Themes switch with `data-theme="night"` on `<html>`.
   Fills use `--jb-action` with `--jb-on-action`. `--jb-navy` is foreground only and flips to cream at night.
   Text on mint is `--jb-on-accent`.
2. Use the kit instead of one-off styles: `.jb-btn`, `.jb-chip`, `.jb-card`, `.jb-press`,
   `.jb-empty` (bean + title + one action), and `<jb-bean mood="curious|stoked|proud|sleepy">`.
   These land with the repaint's foundation lane; until then use the existing `.jb-btn` / `.jb-chip`.
3. Keep these hosts if the chrome or the morning page is restructured:
   - `[data-jb-host="theme"]` and `[data-jb-host="momentum"]` in the top bar's right cluster (built in `flowing-chrome.js`).
   - `[data-jb-host="recap"]` as a sibling right after the dawn region in `index.html`, outside the element `dawn.js` replaces.
   - `[data-jb-host="milestone"]` as a fixed layer.
4. Keep these three data sources stable, or tell the repaint swarm before renaming or removing one:
   - the `jb:write:succeeded` event (kind `"pipeline:move"`, `toStage`),
   - `JobBored.getTodayQueue()`,
   - `JobBoredApp.brief.getBriefStats()`.
5. `jb-state-bean.js` decorates the existing Today and Dawn empty/waiting elements by class name.
   If those class names change it stops decorating; nothing breaks. Tell the swarm the new names.

## What this program owes the swarm

- The morning-page spec path (`docs/programs/autopilot-20261211/W2-morning-page.md`) once committed and pushed, before any build lane touches `dawn.*` or `today.*`.
- Notice before renaming anything in item 4 or the class names in item 5.

## Requests from the repaint swarm (2026-12-11, later)

- **One solid primary per button group.** `dawn.js` renders both "Open dossier" and "Draft cover letter" as
  `.brief-btn--primary` in the same group. When a W2 slice next touches that markup (W2-S2 or W2-S4), make the second
  a secondary (`.brief-btn` without `--primary`, or `.jb-btn--secondary` in new markup). Apply the same rule to every
  new button group in `morning*.js` and `inbox*.js`.
- **Icon files are the swarm's:** `desktop/build/icon.svg`, `desktop/build/icon.icns`, and the drawing in
  `desktop/tray-icon.mjs`. W3 does not edit them. W3 keeps calling `briefcaseBitmap()` / `ICON_SIZE`.
- **`role.js`:** the swarm adds a few look-only class lines for empty states. W2-S3 owns the structure; expect a small rebase.
- **Dead rules:** when the trains get close to main, send the swarm the list of rules in `today.css` and `dawn.css`
  that this program no longer uses, so it can remove them.

## What the swarm has landed on its local branch (not pushed yet)

`tokens-v2.css` with the Night shift block; kit classes `.jb-btn` (`--primary` / `--accent` carry the solid shadow),
`.jb-chip`, `.jb-card`, `.jb-press`, `.jb-empty`; `<jb-bean mood>`; hosts placed by `flowing-chrome.js buildPaintHosts()`
and one line in `pipeline.js buildToolbar`; `jb-state-bean.js`; the top-bar brand mark as `<jb-bean>` plus a live-text
wordmark inside the existing brand container. Reference on its branch: `JB-UI.md` and the Visual tokens section of `DESIGN.md`.
Until that branch is on main, builders here use the kit classes that already exist on main.

## STEP program (same swarm, branch `feat/step-integration`): stage-move history

The swarm's `jb-history.js` keeps a dated, Sheet-scoped log of stage moves in the browser. It records only on
`jb:write:succeeded`, never on `jb:write:incident`. STEP merges to main before this program; this program rebases.

- **Keep its edits on rebase:** in `sheets-writeback.js`, inside `emitPipelineMoveSucceeded` plus one export line
  (`window.JobBoredApp.sheetsWrite.jobKeyOf`, read-only); in `flowing-writes.js`, the `moveStage` fallback emit;
  in `pipeline-transition-adapter.js`, `settleSuccess` and `undo`; additive lines in `role-case.js` and
  `role-case-model.js` for "The record" section.
- **Every stage-move emit this program adds must carry the same fields** (W1-S0's three new `flowing-writes.js`
  emits, and any inbox path that moves a role: W1-INT, wave 3). One call supplies them:

  ```js
  var H = window.JobBoredHistory;
  var extra = H && typeof H.moveFields === "function"
    ? H.moveFields({ sheetId, roleKey, fromStage, toStage, undoOf })
    : {};
  // spread `extra` into the jb:write:succeeded detail
  ```

  It adds `sheetId`, `roleKey`, `fromStageKey`, `toStageKey`, `moveId` and, on an Undo, `undoOf`. The existing
  `fromStage` / `toStage` keep their current values. `roleKey` is `jobKeyOf`'s output, the same value as a job
  ref's `key`. Guard the call with the `typeof` check so a missing script cannot break a save.
- `jb-history.js` loads before `jb-momentum.js` in `index.html`.
