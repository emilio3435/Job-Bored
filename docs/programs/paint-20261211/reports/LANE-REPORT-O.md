DONE

# LANE-REPORT-O — PAINT lane O (first-run experience)

Branch feat/paint-O · base 75207a3d · head bd867998 · not pushed.

## §1 Mission
Repaint the login gate, the eight-beat one-flow onboarding and its demo board, the discovery and go-live setup wizards, the fit profile wizard and the celebration in Fresh ink (SPEC §2.3), Paper and Night, with zero colour literals in the fenced sheets. Mid-lane I folded in the integrator's shadow-hierarchy note (2026-12-11): the dark `--jb-shadow-pop` is only for the one main action in a group, secondaries rest, tabs and icon buttons carry the edge alone, and cards rest with selection shown as a fill.

## §2 Red before green
tests/paint-O.test.mjs, run against the base with a scratch worktree (test file copied in):
- Base 75207a3d: 17 of 19 failed. The two that passed are "css/profile-identity.css has no colour literal" and "css/profile-voice.css has no colour literal", because those sheets were already literal-free. Red claims: the six other sheets had literals; inverse ink or navy was used as a fill; the login gate had no kit primary; the wizard chassis, one-flow, fit profile/details/voice/celebration did not consume the recipe; the fit profile head was not on the content column (the clipped title); the login gate and celebration had no <jb-bean>; the wizards used a raster mascot URL; the demo board had no .jb-empty; the demo mark was a CSS-drawn tile. Output: .lane-evidence/paint-O-red-first.txt.
- Shadow-hierarchy claims against fb37292a (before the hierarchy pass): 5 of 22 failed (wizard buttons pop, fit/voice buttons pop, pop outside primaries, selected cards pop, tab and icon button shadows).
- Head: 22 of 22 pass.

## §3 Shipped, per file
- css/login-gate.css: 25 literals to 0. Calm mesh (mint and amber washes, no animation). Live wordmark (Job + Caveat Bored). "Did you know?" is a hairline note with a mint rule, and its heading is navy, which flips to cream in Night. Login with Google is the one kit primary (pop). OAuth secondary, connect and copy-origin are rest secondaries.
- index.html: the login-gate raster <picture> becomes `<jb-bean mood="curious" size="176">`. The wordmark spans were added inside the existing eyebrow `<p>`. The celebration `<img>` becomes `<jb-bean mood="proud" size="148" decorative>`. No class, id or data hook was removed.
- css/discovery-setup-wizard.css: 137 literals to 0. The modal is edge plus float. Option, path and summary cards are edge plus rest; selected is mint-soft, with no heavier shadow. Buttons use the kit recipe; only the primary pops. The frame is a hairline paper-2 group. The `.discovery-setup-*` rules stay consistent with oneflow.css.
- css/oneflow.css: 22 literals to 0. Spine shell: edge plus float. Inputs are inked wells. AI and template cards are edge plus rest. Demo cards: edge, 4px stage rail, rest, press. Demo invite: edge plus float; "Make it mine" is the one pop. The demo mark is a `<jb-bean>`. The bare (no sample) frame centres a .jb-empty above the ask. The native file button is a kit secondary.
- css/profile-identity.css, css/profile-voice.css: inputs are inked wells. Retry and voice buttons rest. The remove icon button is edge-only. The voice tabs are edge-only when selected. The destructive confirm is red text on paper. "Copy the prompt" is secondary inside the flow, so the beat keeps one primary.
- fit-profile.css: 92 literals to 0. The clipped "Fit profile setup" title is fixed: the head now shares the 720px content column. `.fp-btn` rests and `.fp-btn--primary` pops. Prefill and template cards rest; selected is a mint-soft fill.
- css/fit-profile-overlay.css: 15 literals to 0. The empty banner is a warn-tint hairline with a rest secondary CTA.
- css/onboarding-celebration.css: modal scrim token. The card is edge plus float. The CTA is the kit primary. One burst, about 2.5s, non-blocking (finale-burst spec green).
- discovery-wizard-ui.js, go-live-wizard-ui.js: mascotSrc becomes assets/brand/bean-curious.svg. That is the only change.
- oneflow-demo-board.js: the mark appends a decorative <jb-bean>. buildAskOnly adds the .jb-empty (sleepy bean, title, body naming the next step). Look only; the hooks are unchanged.
- onboarding-celebration.js: unchanged. The mascot swap lives in index.html.
- tests/go-live-wizard.test.mjs: pinned /pose-/ in mascotSrc. It now pins the bean-<mood>.svg path, because the pinned value genuinely moved (commit 08540c65 says so).
- tests/discovery-wizard-shell.test.mjs: pinned the literal rgba(251, 246, 235, 0.92). It now pins the `--jb-paper-2` frame token that literal became (commit 08540c65).
- tests/paint-O.test.mjs: new, 22 claims.
- Captures: captures/O/{before,before-night,paper,night}, committed with -f.

Commits (oldest last):
```
bd867998 docs(paint-O): before and after captures, Paper and Night
6d5b4226 test(paint-O): pin the shadow hierarchy
38dd9a31 style(paint-O): fit profile banner keeps pop for the one main action
cebaebaf style(paint-O): fit profile wizard keeps pop for the one main action
02e11bcc style(paint-O): details beat keeps pop for the one main action
ceee7b99 style(paint-O): voice beat keeps pop for the one main action
74cb9781 style(paint-O): one-flow beats and demo board keeps pop for the one main action
cedd53fc style(paint-O): setup wizards keeps pop for the one main action
98216574 style(paint-O): login gate keeps pop for the one main action
fb37292a test(paint-O): pin zero literals, the Fresh ink recipe, the bean and .jb-empty
45fac09c style(paint-O): resume beat file picker as a kit button
ce276434 style(paint-O): details and voice beats on the Fresh ink recipe
ea9ffe36 style(paint-O): demo board mark is the bean; empty state uses .jb-empty
08540c65 style(paint-O): setup wizards show the vector curious bean
34a901e4 style(paint-O): the celebration with the proud bean, one floating card
8a5314de style(paint-O): fit-profile banner and tuning group on tokens
5c8f76b9 style(paint-O): fit profile wizard on tokens, title no longer clipped
3e513069 style(paint-O): one-flow beats and demo board in Fresh ink
ab8e7e6e style(paint-O): wizard chassis in Fresh ink, zero colour literals
c145a2c9 style(paint-O): login gate in Fresh ink, both themes
```

## §4 Floor (actual output)
Base 75207a3d, head bd867998. Widths 1440 and 390. Themes Paper and Night. Node v24.13.0.

`npm run lint:repo` → exit 0
```
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm run typecheck:repo` → exit 0 (tsc browser-use-discovery and server; node --check on all listed files).

DoD unit list: `npm test -- <grep list> tests/paint-O.test.mjs`, exit 0. It ran before the shadow-hierarchy pass; the full suite below ran after it.
```
ℹ tests 2123
ℹ suites 542
ℹ pass 2117
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 6
ℹ duration_ms 9661.050667
```
Full `npm test` (after the hierarchy pass), exit 1, only the two named base failures:
```
ℹ tests 8514
ℹ pass 8506
ℹ fail 1
ℹ todo 7
✖ failing tests:
✖ persists and can remove the canonical submission evidence record (2.852375ms) # blocked on the canonical-ownership gate; no legal Sheet column or IndexedDB store
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback (924.210583ms)
```
("persists and can remove the canonical submission evidence record" is the known base failure and is marked todo.)

Playwright, via `PAINT_PW_CONFIG=<cfg> npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots`:
- e2e-onboarding (all), exit 0: `23 passed (40.2s)`
- e2e-visual s0-structure finale-burst fuel-and-polish, exit 0: `23 passed (27.6s)`
These started at 21:46, about a minute before the hierarchy CSS edits. They assert behaviour and layout, not shadows, and run with --ignore-snapshots.

Captures:
```
22/22 shots ok -> /Users/emilionunezgarcia/Job-Bored/.claude/worktrees/paint-O/docs/programs/paint-20261211/captures/O/paper/manifest.json (* = core)
22/22 shots ok -> /Users/emilionunezgarcia/Job-Bored/.claude/worktrees/paint-O/docs/programs/paint-20261211/captures/O/night/manifest.json (* = core)
```
gitleaks: `gitleaks protect --staged --redact` found no leaks. `gitleaks detect --log-opts=75207a3d..HEAD` scanned 20 commits with no leaks.

I looked at all 44 final PNGs (22 Paper, 22 Night).

Acceptance:
- Each surface reads in Paper and Night at 1440 and 390, with no light patches in Night, no clipped text and no new sideways scroll: met. The s0-structure "never scroll sideways" check and the your-details and your-voice "fit a phone" checks are green.
- Login gate has a large curious bean, a live wordmark, one clear primary, a "Did you know?" hairline note and a calm dark page in Night: met.
- Each beat has one progress system, one primary with the pop shadow, and a bean mood that fits the beat: met. The spine is the single progress system and each beat footer has one pop primary. The login gate is curious, the celebration proud, the demo empty state sleepy, and the wizards curious.
- Demo cards match lane P's card recipe (edge, rest, press, stage rail): met on this side. I can't see lane P's final branch from here.
- The clipped "Fit profile setup" title at 1440: met.
- F0 hand-off on `--text-inverse` (3× each in login-gate.css and oneflow.css): met; there are 0 left, pinned by the test.
- F0 hand-off on the Night "Did you know?" heading being dark on dark: met (cream on navy).
- F0 hand-off on raster mascot scan artifacts: met; it is now the vector `<jb-bean>`.
- Shadow hierarchy (integrator note): met and pinned. Pop appears only on the gate's Google and OAuth primaries, the wizard primary, `.fp-btn--primary`, the demo "Make it mine" and the celebration CTA.
- Badges and flags straddling a card edge: none in the fence. The kickers are inline, and the only negative offset is the confetti inside its own clip.
- Empty, loading and error states use .jb-empty plus <jb-bean> and name one next step: partly met. See §5.

## §5 Notes and hand-offs
- Out-of-fence empty states. `.oneflow-payoff__empty` and `.fp-brand-logos__empty` markup is built in JS outside this fence (oneflow-beat-payoff.js, fit-profile-wizard.js). They are styled on tokens here, but no <jb-bean> was added. The login-gate loading and error copy is likewise driven by out-of-fence JS; the gate's bean is always present. Only the demo board's empty state is a full .jb-empty.
- The celebration confetti colours are hex literals inside onboarding-celebration.js (JS, not a fenced sheet, and outside the mascot-only fence). They want `--jb-*` reads via getComputedStyle in a later lane.
- Kit alignment: the integrator will move the .jb-btn base and the pressable .jb-chip to rest. My selectors already follow that, so nothing here should fight it.
- Hover on rest secondaries still lifts to `--jb-shadow-lift`, which matches the kit's current press recipe. If the integrator's kit pass changes the secondary hover, these selectors should follow it.
- The raster mascot files stay in assets/chrome; tests/flowing-chrome-brand.test.mjs pins them.
- Token wish: a `--jb-shadow-none` or edge-only alias would make "no offset" read intentional in diffs.
- Heavy runs were gated by the host load cap and the run queue. Unit batches ran three files at a time until the queue gave a slot; the final full and Playwright runs above are single uninterrupted runs.
