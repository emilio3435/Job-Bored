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
