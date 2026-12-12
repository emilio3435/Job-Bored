# PAINT — shared ground rules (every lane)

You implement one fence of the JobBored repaint. Your first filesystem action is the report (below); then read `docs/programs/paint-20261211/SPEC-PAINT-20261211.md` in full. Its §0 locked decisions override task and implementation choices in every kickoff; they never override the boundaries in this file. The look to match is `docs/programs/paint-20261211/direction/direction-board.dc.html` ("Fresh ink", both themes): read its `<style>` block and markup, and reuse its recipe and its bean drawing rather than inventing a look. The current app is in `docs/programs/paint-20261211/captures/before/`.

You are operating autonomously while Emilio is away. Complete the authorized kickoff work end to end without pausing to check in or offer continuation on routine, reversible steps. Diagnose and work through ordinary obstacles (errors, retries, alternate tools); stop only when a hard blocker, missing input, or required approval prevents progress. A step that fails the same way twice is a blocker: write `BLOCKED: <why>` as the first line of your report and stop.

This is a productive program. Paint, polish and build the named features. Leave out keyboard shortcuts, edge-case bugs, timing fixes and refactors that change nothing a person sees; list them in report §5 instead of fixing them.

Repo worktree only. Commit locally on your branch. Publication (push, PR, merge, GitHub Pages deploy, desktop release) is Emilio's; the publish guard denies it. Spawn no subagents. Change a test or fixture only when the thing it pins genuinely moved, and say so in the commit body.

## First action

Create `.lane-evidence/LANE-REPORT-<lane>.md`, first line `PENDING`, with five headings each `PENDING`:
1. Mission · 2. Claims that went red first (named) · 3. What shipped, file-and-fence · 4. Floor results and user-acceptance evidence (paste, do not paraphrase) · 5. Unverified / out of scope noticed / token wishes.
Update it by writing a temp file and renaming it into place. A lane is not done until section 4 holds real command output and the capture paths (base and head commits, widths, themes), with one line per acceptance line saying met or not met. A DOM check alone does not satisfy a visual claim: open the PNGs and look.

Then run `npm ci` in your worktree (Node 24) if `node_modules` is missing.

## What the foundation lane (F0) left you

Read `JB-UI.md` (kit recipe, `.jb-card`, `.jb-press`, `.jb-empty`, `<jb-bean>`, theme API, hosts) and the "Visual tokens" section of `DESIGN.md` before you write CSS. `jb-ui.demo.html` shows every kit part in both themes.

- New token names you may use: `--jb-edge`, `--jb-edge-w`, `--jb-shade`, `--jb-gloss`, `--jb-shadow-rest|pop|lift|pressed|float|inset`, `--jb-press-shift`, `--jb-navy-fill`, `--jb-amber-ink`, `--jb-bean-line`, `--jb-bean-eye`. Radii are now 4/8/12/18.
- Final values that differ from the first spec draft: `--jb-ink-3` is `#546C7C`; the Night `--jb-edge` is a lighter teal, `#5A7F93` (a near-black outline was invisible on the dark page). The solid shadow stays dark through `--jb-shade`.
- **Navy has two jobs.** `--jb-navy` (and the legacy `--navy`) is a foreground colour and flips to cream in Night. A fill must use `--jb-action` with `--jb-on-action`. Wherever your files use navy as a background with inverse text, the control is readable in Night but cream instead of mint: move it to the action pair. Text on mint, amber or any accent fill is `--jb-on-accent`, never `--jb-ink-inverse`.
- Hosts are `display:none` while empty. The compact top-bar theme control is a Paper/Night toggle; the full three-way `<jb-theme-switch>` (with "Match system") is for Settings.
- **Playwright here cannot download its pinned Chromium.** Run every hermetic suite through the wrapper: `PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots [filters]` (swap the config path for `e2e-journey`, `e2e-visual`, `e2e-onboarding`). Wherever your kickoff says `npx playwright test --config <path>`, use this form.

## The method (surface lanes)

Follow SPEC §3.3 in order: before-captures, literals to tokens, the §2.3 edge recipe, bean and `.jb-empty` for empty/loading/error states, Paper and Night captures at 1440 and 390, polish. Work surface by surface inside your fence and commit after each surface is green, so a quota stop loses little.

## Silent traps (SPEC §8 has the full list)

- **Night shows what Paper hides.** A leftover colour literal, a hard-coded `white`, or `color: var(--jb-ink-inverse)` on a fill that flips only shows as a broken patch in Night. Capture Night for every surface and look.
- **No renames.** Class names, ids, `data-*` hooks and custom-element names stay exactly as they are (§0.7). About 59 unit tests read CSS and markup as text.
- **Not your files.** `tokens-v2.css`, `style.css`, the six kit files (`jb-ui.css`, `jb-ui.js`, `jb-type.css`, `jb-deco.css`, `jb-a11y.css`, `jb-v2.css`), `jb-bean.js`, `jb-theme.js`, `assets/brand/bean-*.svg`, the hosts F0 placed, `package.json`, `tools/lint-tokens.baseline.json`, any `*-snapshots/` folder, and `index.html` outside the markup your kickoff names. Need a token? Define a local custom property under your region root that aliases semantic tokens, and list the wish in report §5. Need an `index.html` or `package.json` line? Write the exact line in report §5 for the integrator.
- **Never edit** `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`, `integrations/**`, `schemas/**`, `scripts/**`, `server/**`, `dev-server.mjs`, `setup-doctor.js`, `templates/materials/**`, `visual-themes.js` (§0.9, §0.10).
- **Cascade.** Type rules use `:where(body.jb-v2)` (zero specificity) on purpose; many surface sheets are scoped `body.jb-v2 …`. Scope your rules under your region root. Do not reorder stylesheet links. Do not add `!important` to win a fight; find the rule you are losing to.
- **Text on mint is dark**, never white. In Night the primary action is mint: use `--jb-action` / `--jb-on-action`.
- **Edge budget.** One edged level deep; nested groups and list rows use hairlines (SPEC §2.3). A screen where everything has an outline and a shadow reads as noise.
- **Quota stop.** When you receive a `commit-and-stop` nudge, commit green work, write the report, and stop within five minutes.

## Floor (every lane)

```
npm run lint:repo
npm run typecheck:repo
npm test -- <the test files your kickoff names> tests/paint-<lane>.test.mjs
```
then, once, before `DONE`, the full unit suite: `npm test` (about 80 seconds here). Two tests fail on the base and are not yours: "persists and can remove the canonical submission evidence record" and "service path validates proposal, stream, commit … and stale PDF without loopback". Any other failure is yours to explain. Then the hermetic Playwright specs your kickoff names, then your captures, then stage your fence (`git add <paths>`) and run `gitleaks protect --staged --redact`.

`npm run lint:tokens` passes when your files' literal counts only go down; do **not** run `--update-baseline` and do not commit the baseline. Run Playwright with `--ignore-snapshots`: screenshot baselines change with the repaint and the integrator regenerates them once. Do not update snapshots; list the specs that have them in report §5. You may update an existing test that pins your fenced files, but only the assertions whose pinned value genuinely moved. A suite red for a reason you did not cause: paste it in report §5 with the failing test name and continue; the integrator decides. Known reds before this program: `tests/e2e-visual/scribe-v2.spec.mjs`, and the unit test "service SSE emits blocked shape…". Your first line stays `DONE` when your own claims are green.

## Captures

`node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/<lane>/<before|paper|night> [--theme night]`. `--list` prints every surface id; `--only` takes ids or prefixes ending in `-`. It uses the newest headless Chromium on the machine and records the browser version in the manifest: compare before and after only when that field matches. The clock is fixed and each shot is a fresh context; the dossier's fit-gauge arc can differ by a few antialiased pixels between runs. PNGs are gitignored: add your capture folder with `git add -f`. Run it before your first edit and after your last one. Commit the PNGs and manifests with your work. Before writing `DONE`, look at every final PNG against your acceptance lines.

## Harness issues

If the task or environment itself is broken (missing expected file, stale instruction, a tool that fails silently), record it without stopping:

```bash
~/.agents/report-harness-issue --kind <missing-file|bad-credential|silent-tool-failure|stale-instruction|blocked-env|other> --lane <lane> --summary "<short symptom, no secrets>"
```

Never include secret values or private file contents. Leave build caches (`node_modules/`, `test-results/`) in place.

## Commit

Conventional commits, path-spec'd to your fence. Never `git add -A`. Never add `.lane-evidence/`, `LANE-REPORT-*`, `test-results/`, `node_modules/`, `config.js` or `index.assembled.html`.

## Stop

Fence exhausted, floor pasted, captures looked at, report first line `DONE`, commits on your branch. Blocked: first line `BLOCKED: <why>`, and stop.
