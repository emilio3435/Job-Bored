# Lane F — close the four review blockers in the stage history, plus the small review items

Read `docs/programs/step-20261211/SPEC-STEP-20261211.md` (§0 locked; this spec's fences govern), the review `docs/programs/step-20261211/review/DIFF-REVIEW-r1.md`, and the three lane reports in `docs/programs/step-20261211/reports/`. You are the only lane running. Reporting and commit rules: `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md`. The branch now also contains main's #187 (Discovered summary line, Keep/Skip triage, a per-role in-flight move guard, a stale-Undo refusal).

First action: `.lane-evidence/LANE-REPORT-F.md`, first line `PENDING`, five headings. `npm ci` if `node_modules` is missing.

Goal: every blocker below is fixed with a test in `tests/step-F.test.mjs` that is red before the fix and green after, and the listed small items are closed, with nothing else changed.

## Blockers
- **STEP-B1 — a late move can trigger a milestone in the wrong Sheet.** `jb-milestones.js` ~300: reject an event whose `sheetId` differs from the open Sheet before reading rows or touching milestone state. Apply the same guard in every reader of the event you find (momentum, tab badge, recap, history).
- **STEP-B2 — link-less roles can share history.** `sheets-writeback.js` ~61 (`jobKeyOf`): two roles with the same title and company but different Date Found get one synthetic key. For the *history* key used by emitters and readers, include Date Found in the fallback. Do not change the Sheet row locator or what `jobKeyOf` returns to its existing callers: add a separate history-key function next to it (exported read-only the same way), use it at every emit site and in every reader (`role-case-model.js`, `jb-milestones.js`, `jb-recap.js`, `jb-history.js`), and tell the report its name: the Daily Brief session will call it at its own emit sites.
- **STEP-B3 — assigning a Workflow ID hides the role's move.** `pipeline-transition-adapter.js` ~356 and `sheets-writeback.js` ~775: a successful write can promote a link-less role to a `manual:…` identity, but the emit uses the old synthetic key, so the dossier (which reads under the live key) finds nothing. Emit the post-write identity with the pinned Sheet, and have the history re-key earlier entries from the old key to the new one when that happens.
- **STEP-B4 — an exception while building the new fields suppresses the existing success event.** `sheets-writeback.js` ~1720, and check the adapter and `flowing-writes.js` emits the same way: build the added fields inside their own try/catch and always dispatch the original detail after a successful write.

## Small items to close in the same pass
1. Undo of the move that earned "The first one recorded in this browser." dismisses that milestone card (`jb-milestones.js`).
2. Undo also clears a matching entry in the history's `firsts` record even when the move has aged out of the capped log; if the next earliest cannot be established, make no first claim (`jb-history.js` ~166).
3. A week with stage moves but zero found and zero applied still shows the recap when the moves are covered (`jb-recap.js` ~144).
4. "Save as picture" exports the model that painted the card, not a fresh recompute (`jb-recap.js` ~232).
5. The asset guard handles an unquoted `rel` token (for example `rel=manifest` with a quoted `href`): stamp it, or reject that form with a clear error (`scripts/assemble-index.mjs` ~94, with a test in `tests/pages-deploy-contract.test.mjs`).
6. When storage is blocked, the three pre-paint snippets resolve the system theme the same way the runtime does (`index.html:13`, `privacy.html`, `terms.html`).
7. Phone runs log: the visually hidden sort header must not leave invisible Tab stops; take those cells out of the tab order at 600px and below (`css/runs-log.css` ~310 or the cells' attributes in `runs-tab.js`).
8. Stage sheet: scroll the focused row into view in sheet mode (`jb-a11y.js` ~882).
9. Phone "Move to" sheet and #187's in-flight guard: when the move callback returns `{ ok: false, busy: true, code: "move_in_flight" }`, the sheet treats it as a refusal exactly as the desktop menu does (label reverts, sheet closes or stays consistent, no false success). Prove it with a test.

Not yours (recorded as a follow-up): refreshing an already-open dossier's record after a move needs a listener in `role.js`, which belongs to the Daily Brief session.

## Fence
`jb-history.js`, `jb-milestones.js`, `jb-recap.js`, `jb-momentum.js`, `jb-tab-badge.js`, `pipeline-transition-adapter.js`, `flowing-writes.js`, `sheets-writeback.js` (the history-key function, its export line, and the emit sites only), `role-case-model.js` (the key it reads history under), `scripts/assemble-index.mjs`, `index.html` / `privacy.html` / `terms.html` (pre-paint snippet only), `css/runs-log.css`, `runs-tab.js` (cell attributes only), `jb-a11y.js`, `pipeline.js` (`attachStageMenu` only), `tests/step-F.test.mjs`, and existing tests only where an assertion pins behaviour you deliberately changed. Never edit `role.js`, `dawn*.js`, `today*.js`, `daily-brief.js`, `auth-session.js`, `flowing-chrome.js`, or the card template functions in `pipeline.js`.

## Definition of Done
```
npm run lint:repo
npm test -- tests/step-F.test.mjs tests/step-A.test.mjs tests/step-B.test.mjs
npm test -- tests/step-C.test.mjs tests/pages-deploy-contract.test.mjs tests/pipeline-transition-adapter.test.mjs
npm test -- tests/paint-V.test.mjs tests/paint-W.test.mjs tests/paint-T.test.mjs
git add <paths> && gitleaks protect --staged --redact && git commit ...
```
Run at most three test files per command (the local hook refuses more). Do **not** run `m1run`: the lane cannot reach the M1; the integrator runs the full floor on your commit. In report §4 answer each blocker id and each numbered item as fixed, with the test name that proves it. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
