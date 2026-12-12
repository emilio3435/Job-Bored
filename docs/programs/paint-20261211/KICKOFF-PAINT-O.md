# Lane O — the first-run experience

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running in their own worktrees on disjoint files (SPEC §4). F0 has landed; its files are read-only for you.

Goal: Repaint the way in: the login gate, the eight-beat one-flow onboarding with its demo board, the discovery and go-live setup wizards, the fit profile wizard, and the finishing celebration.

Success means:
- Every stylesheet in the fence has zero colour literals (`node tools/lint-tokens.mjs` reports none for those files), or each survivor is listed with its reason in report §5.
- Every object in these surfaces follows the SPEC §2.3 recipe and the edge budget; legacy button families in these files look identical to `.jb-btn`.
- Every empty, loading and error state in these surfaces uses `.jb-empty` with the right `<jb-bean>` mood and names one next step.
- `tests/paint-O.test.mjs` exists and covers: zero colour literals in the fenced sheets; the key object selectors consume `--jb-edge`/`--jb-shadow-*`; each empty state renders `.jb-empty`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees each surface below in Paper and in Night shift at 1440 and 390, with nothing unreadable, no leftover light patch in Night, no clipped text and no sideways scroll that was not there before.
- The login gate is the first impression: the curious bean large, the live wordmark, one clear primary button, the "Did you know?" tip as a hairline note. In Night it is a calm dark page, not a dark page with a white card.
- Each onboarding beat has one progress system, one primary action with the pop shadow, and the bean in the mood that fits the beat (curious while setting up, stoked at the payoff, proud in the celebration).
- The demo board cards match the real board's card recipe (read lane P's kickoff for it; you restyle `.oneflow-demo__*` to the same tokens, you do not share code).
- Empty state, error state and long content (a 90-character job title, a company with no logo) still read well.
- Reference: `direction/direction-board.dc.html`, sections "Edges and parts" and "On the page"; `captures/before/` for what it replaces.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: login-gate, demo-board, onboarding- (prefix), fit-profile; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/O/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `css/login-gate.css`
- `css/oneflow.css`
- `css/discovery-setup-wizard.css`
- `css/onboarding-celebration.css`
- `css/profile-identity.css`, `css/profile-voice.css`
- `fit-profile.css`, `css/fit-profile-overlay.css`
- the login-gate and celebration markup in `index.html` (mascot image to `<jb-bean>` only)
- `discovery-wizard-ui.js` (~2305) and `go-live-wizard-ui.js` (~955): swap the mascot image URL to `assets/brand/bean-<mood>.svg` (F0's files); the `<img>` is created by `discovery-wizard-shell.js` from that URL, and that contract stays
- `onboarding-celebration.js` (mascot swap only)
- `oneflow-demo-board.js` (look only)
- `tests/paint-O.test.mjs`

Out of fence (leave unchanged): Everything else, including the shared files in the shared kickoff.

Visible layout faults already on this surface, yours to fix as part of the paint: at 1440 the "Fit profile setup" title is clipped at the top of the fit profile wizard.

From F0's hand-off: F0's audit: `--text-inverse` is used three times each in `css/login-gate.css` and `css/oneflow.css`; check each is on a fill that still contrasts in Night. In the Night capture of the login gate today, the "Did you know?" heading is dark on dark and the raster mascot shows scan artifacts: both are yours.

## Consumes
F0 on the integration branch: tokens, kit, `<jb-bean>`, `.jb-empty`, hosts, `--theme night` captures.

## Non-negotiables
- No renamed or removed class, id, `data-*` hook or element (§0.7).
- Layout, hierarchy and copy stay; you change paint, edges, states and motion.
- This fence has the most colour literals in the repo (about 370). Burn them file by file and commit per file.
- `.discovery-setup-*` rules live in both `css/oneflow.css` and `css/discovery-setup-wizard.css`; keep them consistent.
- `discovery-wizard-ui.js` is shared ground with the pipeline session: your edit there is the one mascot image swap and nothing else (§0.10).
- The celebration stays one burst, about 2.5 seconds, non-blocking.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'login-gate|oneflow|discovery-setup-wizard|onboarding-celebration|profile-identity|profile-voice|fit-profile|go-live-wizard|discovery-wizard' tests/*.test.mjs | tr '\n' ' ') tests/paint-O.test.mjs
npx playwright test --config tests/e2e-onboarding/playwright.config.mjs --ignore-snapshots  &&  npx playwright test --config tests/e2e-visual/playwright.config.mjs --ignore-snapshots s0-structure finale-burst fuel-and-polish
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/O/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/O/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
