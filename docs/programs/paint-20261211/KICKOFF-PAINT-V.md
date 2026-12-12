# Lane V — fix the three review blockers in the toys, plus four small review items

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, floor) and the review, `docs/programs/paint-20261211/review/DIFF-REVIEW-r1.md`. You are the only lane running. Lane T's report (`reports/LANE-REPORT-T.md`) explains how each toy finds its data.

Goal: close review blockers PAINT-B1, B2 and B3 with tests that fail before the fix and pass after, and close the listed ship-later items, without changing anything else.

## Blockers (each needs a red-then-green test in `tests/paint-V.test.mjs`)

**PAINT-B1 — job details survive sign-out (privacy).** The milestone host sits outside the authenticated dashboard and keeps the role and company on screen after sign-out. Fix for all four toys, not only milestones:
- Milestone card, recap card, momentum strip and tab badge render only while the app is in its authenticated state. Find the existing signal (`body.jb-authed`, the auth events in `auth-session.js`; read it, do not edit it) and observe it.
- When that state ends (sign-out, account switch, session expiry): remove rendered content from every toy host, cancel pending timers and observers' pending work, restore the plain favicon, and clear the live region. Nothing derived from the Sheet may remain in the DOM.
- Local storage written by the toys must be scoped to the Sheet (key by sheet id, or an equivalent stable id the app already exposes) so one account's history never shows under another. Migrate nothing: old unscoped keys are ignored and removed.
- Tests: with a milestone open, ending the authed state empties the host and the live region; the recap and strip are gone; the favicon is plain; a second Sheet id sees none of the first one's history.

**PAINT-B2 — "First interview" can be false.** The toy only sees current statuses, so it cannot know an interview is the first. Do not claim "first":
- Titles become "Phone screen booked", "Interview booked", "Offer in". The body is the role and company, plus one true sentence built only from what is visible now, for example "9 roles applied in this pipeline so far." Drop "That took N applications and M days" unless both numbers are provably derived from data present now and worded as such; when in doubt, leave the sentence out.
- Still one-time per stage kind per Sheet. Ignore Undo events, same-stage events, and moves backwards.
- Tests: a fixture with a role that was interviewed and is now Rejected, then a new role moved to Interviewing, produces no "first" wording; an Undo produces no card; a same-stage event produces no card.

**PAINT-B3 — the recap can report wrong totals.** Remove replies and offers from the recap card and from the saved picture entirely. It shows this week's found and applied only, from `JobBoredApp.brief.getBriefStats()`, and the date range it prints must be the same seven-day window those two numbers cover (seven calendar dates, not eight). Delete the move-log code that existed only to derive replies. Tests: the card and the PNG model contain exactly two figures; the printed range spans seven dates; an Undo or a role seen at two row indices cannot change any figure.

## Ship-later items to close now (small, in files you are already near)
1. `dawn.css` ~line 135: the Paper Brief's lead company label (10px amber) is 2.39:1 on the card; use the amber ink token (`--jb-amber-ink`). Look only.
2. `pipeline.css` ~1859 and `pipeline.js` ~2293: the "+N" chip needs the board's existing touch target size, and its disclosure must close when focus leaves it (Escape elsewhere in the document must not pull focus back to it).
3. `jb-theme.js` ~112: the storage listener must also handle `key === null` (storage cleared) by reapplying the default.
4. `docs/programs/paint-20261211/review/DIFF-REVIEW-PROMPT.md`: remove the extra blank line at end of file.

Not yours: the dashboard manifest and apple-touch links (the Pages asset guard in `scripts/` cannot stamp them; it stays a follow-up).

## Fence
`jb-milestones.js`, `jb-recap.js`, `jb-momentum.js`, `jb-tab-badge.js`, `jb-toys.css`, `jb-theme.js`, `dawn.css` (the one label), `pipeline.css` and `pipeline.js` (the +N chip only), `tests/paint-V.test.mjs`, `tests/paint-T.test.mjs` and `tests/paint-P.test.mjs` where an assertion pins behaviour you deliberately changed, the review prompt file. Never edit `auth-session.js`, `dawn.js`, `dawn-data.js`, `today.js`, `today-data.js`, `flowing-*.js`, `scripts/**`, `server/**`, `integrations/**`.

## User acceptance
- Signing out with a milestone card open leaves no role or company text anywhere on the page, the recap and strip are gone, and the tab icon is plain. Check it in the running app through the hermetic harness, in both themes, at 1440 and 390, and keep the evidence (a short Playwright probe is fine; a DOM check is the right proof here).
- Moving a role to Interviewing shows "Interview booked" with the role and company and no "first".
- The recap shows two numbers and a seven-day range, on the card and in the saved picture.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` for the changed copy.

## Definition of Done
```
npm run lint:repo
npm test -- tests/paint-V.test.mjs tests/paint-T.test.mjs tests/paint-P.test.mjs
~/.agents/m1run --name paint-V-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
git add <paths> && gitleaks protect --staged --redact
```
Heavy runs go to the M1 (the local hook requires it); `final-floor.sh` runs typecheck, the full unit suite, the contract tests and all four browser suites there. Read its result from the m1run log, not from the Rex wrapper's exit status. In report §4 answer each blocker id as fixed with the test name that proves it. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
