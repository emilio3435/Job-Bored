# Lane T — the toys: momentum, milestones, weekly recap, tab badge

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running on disjoint files. F0 has landed stub files and hosts for you; lane S paints the top bar around your host.

Goal: Build the four self-contained delight features in SPEC §3.5 inside the stub files F0 left, mounting into the named hosts.

Success means:
- Momentum: `jb-momentum.js` records active days locally from the existing `jb:write:succeeded` event (`flowing-writes.js` ~530; moves arrive with `kind: "pipeline:move"` and `toStage`, see `pipeline-transition-adapter.js` ~325) and renders days in a row plus this week's seven dots in `[data-jb-host="momentum"]`; hidden until there is at least one active day.
- Milestones: `jb-milestones.js` shows a one-time card with the proud bean the first time any role reaches phone screen, interview or offer (`jb:write:succeeded`, `kind: "pipeline:move"`, `toStage`), with a true sentence built from real counts; remembered locally; dismissible; polite live region; never blocks a click.
- Recap: `jb-recap.js` renders a weekly card in `[data-jb-host="recap"]` with a working "Save as picture" button that downloads a PNG. It always shows this week's **found** and **applied** from `JobBoredApp.brief.getBriefStats()` (rolling week). It adds replies or offers only when dated observations give a true weekly figure (for example the timestamps your own milestones recorded, or `JobBoredDawn.data.getDawnViewModel()` with a prior snapshot); otherwise it leaves them out. Never show an all-time or invented number as weekly. No found/applied data: render nothing.
- Tab badge: `jb-tab-badge.js` shows on the favicon the count of dated Today-queue items due today or earlier (`JobBored.getTodayQueue()`, `items[].dueMs`; undated entries do not count) and restores the plain icon at zero.
- Every toy reads data only (existing globals, events, or the rendered DOM), writes only to `localStorage` under a `jb-toy-` prefix, makes no network call, and is wrapped so an exception cannot break the page.
- How each toy finds its data is written in a short header comment and in report §3, so the Daily Brief session can keep it working when the morning page is rebuilt.
- `tests/paint-T.test.mjs` exists and covers: streak maths (consecutive local days, week dots, silent reset); milestone fires once per stage kind; recap hides without numbers; badge count equals the due-today count; a thrown error inside a toy does not propagate. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- With the hermetic board loaded, moving a card to another stage makes today count as active and the strip shows it; simulate a stored 5-day history and the strip reads "5 days in a row" with five filled dots.
- Moving a role to Interviewing for the first time shows the milestone card once; reloading and repeating shows nothing.
- "Save as picture" produces a PNG that opens and matches the card.
- With items due today the tab icon shows the count; clearing them restores the plain icon.
- All four read well in Paper and Night at 1440 and 390, and none shifts the layout when it appears.
- Copy: sentence case, no guilt, no exclamation marks, numbers are real. A broken streak says nothing.
- Reference: `direction/direction-board.dc.html`, section "Toys and conveniences", items 1, 2, 5 and 6.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: today, dawn, pipeline; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/T/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `jb-toys.css`
- `jb-momentum.js`
- `jb-milestones.js`
- `jb-recap.js`
- `jb-tab-badge.js`
- `tests/paint-T.test.mjs`

Out of fence (leave unchanged): Every existing app file. You do not add event emitters to other files; if no usable signal exists for a toy, say so in report §5 with the smallest hook you would need and build the rest.

From F0's hand-off: The milestone host has no `aria-live`; the polite announcement is yours. Every host is `display:none` while empty, so render nothing until you have something true to show.

## Consumes
F0: hosts, stub files already linked, `<jb-bean>`, kit, tokens.

## Non-negotiables
- No Sheet write, no new column, no network.
- No edits to `dawn*.js`, `today*.js`, `pipeline.js`, `flowing-*.js`.
- Each animation respects reduced motion.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'jb-toys|jb-momentum|jb-milestones|jb-recap|jb-tab-badge' tests/*.test.mjs | tr '\n' ' ') tests/paint-T.test.mjs
npx playwright test --config tests/e2e-smoke/playwright.config.mjs --ignore-snapshots boot-smoke board-apply
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/T/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/T/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
