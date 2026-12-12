DONE

## 1. Mission
Lane F: close review blockers STEP-B1..B4 and small items 1-9 from DIFF-REVIEW-r1, each proven by a test in tests/step-F.test.mjs. Base 9bceb722, head 0b9acba1 (local, not pushed).

## 2. Claims that went red first (named)
Run of tests/step-F.test.mjs before any fix (spec reporter):
```
  ✖ F-B1a milestones reject it before reading rows or marking the stage seen (5.318583ms)
  ✖ F-B1b momentum, tab badge and recap ignore it (2.249167ms)
  ✖ F-B2a historyKeyOf adds Date Found to the synthetic fallback; jobKeyOf is unchanged (0.671834ms)
  ✖ F-B2b every emitter and the dossier reader use the history key (0.696292ms)
  ✖ F-B2c moving one leaves the other's record empty, and moving both counts two (0.581458ms)
  ✖ F-B3 the emit carries the post-write identity and the pinned Sheet; earlier entries are re-keyed (1.537875ms)
  ✖ F-B4a sheets-writeback dispatches the original detail when moveFields throws (1.084792ms)
  ✔ F-B4b the adapter and flowing-writes still dispatch when moveFields throws (0.585334ms)
  ✖ F-1 Undo of the move that earned the 'first' line dismisses that card (0.9375ms)
  ✖ F-2 Undo of a first that aged out of the log makes no first claim (819.980833ms)
  ✔ F-2b Undo of a first still in the log names the next earliest (unchanged) (0.882084ms)
  ✖ F-3 a covered week with only stage moves still shows the recap (0.839708ms)
  ✖ F-4 'Save as picture' exports the model that painted the card (4.375291ms)
  ✖ F-6 with storage blocked the three pre-paint snippets follow the system theme (0.782333ms)
  ✖ F-7 phone runs log takes the hidden sort headers out of the tab order (1.300916ms)
  ✖ F-8 the stage sheet scrolls the focused row into view (2.504208ms)
  ✔ F-9 phone sheet: a move refused as in flight reverts like the desktop menu (27.089291ms)
ℹ pass 3 / ℹ fail 14
```
F-B4b and F-9 were already green: they guard behaviour the adapter, flowing-writes and the stage menu already had (see §4). F-2b guards the unchanged in-log Undo path.
Item 5 (tests/pages-deploy-contract.test.mjs "STEP-F: an unquoted rel install link…") went red with the assemble-index.mjs fix removed: `✖ … ℹ pass 0 ℹ fail 1`.

## 3. What shipped, file-and-fence
- sheets-writeback.js: new `historyKeyOf(job)` next to `jobKeyOf` (synthetic fallback gets `::<date found>`; link and workflow keys unchanged; `jobKeyOf` untouched). Exported read-only on `JobBoredApp.sheetsWrite.historyKeyOf`. **Daily Brief session: call `JobBoredApp.sheetsWrite.historyKeyOf(job)` for the roleKey at your emit sites.** `emitPipelineMoveSucceeded` builds the history fields in their own try/catch and always dispatches the original detail (B4).
- pipeline-transition-adapter.js: `pinFor` uses historyKeyOf; after a successful write that gives the role a `manual:…` id, the emit carries that id as roleKey with the pinned Sheet and `rekeyFrom` = old key; the Undo pin follows the new identity (B3).
- flowing-writes.js: fallback pin uses historyKeyOf (jobKeyOf when absent). Its contract was already in its own try (B4 checked).
- role-case-model.js: dossier reads history under historyKeyOf(rawJob).
- jb-history.js: moveFields passes `rekeyFrom`; apply re-keys earlier entries and firsts; Undo of a first that aged out of the log sets a `{unknown:true}` tombstone so no first is ever claimed again for that kind (item 2); firstInto returns null for it.
- jb-milestones.js: rejects a move whose sheetId differs from the open Sheet before reading rows or state (B1); Undo naming the shown card's moveId dismisses it (item 1).
- jb-momentum.js, jb-tab-badge.js, jb-recap.js: ignore jb:write:succeeded pinned to another Sheet (B1).
- jb-recap.js: shows the card for a covered week with moves>0 and zero found/applied (item 3); Save as picture exports host._jbRecapModel, the model that painted the card (item 4).
- scripts/assemble-index.mjs: relTokens reads an unquoted rel token, so `rel=manifest` is stamped and verified (item 5).
- index.html / privacy.html / terms.html pre-paint: storage read in its own try; blocked storage resolves "system" like jb-theme.js get() (item 6).
- runs-tab.js: `syncSortTabStops` sets th[data-runs-sort] tabindex -1 at max-width 600px, 0 above; on init, query change and table restore (item 7). css/runs-log.css untouched.
- jb-a11y.js: focusItem scrolls the focused row into view ({block:"nearest"}) in sheet mode (item 8).
- pipeline.js: unchanged (item 9 already correct; proven by test).
- tests/step-A.test.mjs A-D3: assertion moved from jobKeyOf(rawJob) to historyKeyOf(rawJob) (pinned value deliberately changed by B2).

## 4. Floor results and user-acceptance evidence
`npm run lint:repo` exit 0:
```
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
```
`npm test -- tests/step-F.test.mjs tests/step-A.test.mjs tests/step-B.test.mjs` exit 0:
```
ℹ tests 65
ℹ pass 65
ℹ fail 0
```
`npm test -- tests/step-C.test.mjs tests/pages-deploy-contract.test.mjs tests/pipeline-transition-adapter.test.mjs` exit 0:
```
ℹ tests 51
ℹ pass 51
ℹ fail 0
```
`npm test -- tests/paint-V.test.mjs tests/paint-W.test.mjs tests/paint-T.test.mjs` exit 0:
```
ℹ tests 36
ℹ pass 36
ℹ fail 0
```
Adjacent batches (pins on touched files), all fail 0: holes-sheets-row-identity/flowing-writes-stage-resolve/pipeline-move-applied-side-effects 35 pass; runs-tab/holes-disco-runs-tab/holes-hunt-fe-runs-tab 64 pass; paint-P/workflow-board/role-case-interactions 81 pass; paint-L/discovered-summary-triage/holes-board-pipeline 110 pass.

Per blocker / item:
- STEP-B1 fixed — "F-B1a milestones reject it before reading rows or marking the stage seen", "F-B1b momentum, tab badge and recap ignore it".
- STEP-B2 fixed — "F-B2a historyKeyOf adds Date Found…", "F-B2b every emitter and the dossier reader use the history key", "F-B2c moving one leaves the other's record empty, and moving both counts two". Function name: `historyKeyOf`.
- STEP-B3 fixed — "F-B3 the emit carries the post-write identity and the pinned Sheet; earlier entries are re-keyed".
- STEP-B4 fixed — "F-B4a sheets-writeback dispatches the original detail when moveFields throws" (red first); "F-B4b the adapter and flowing-writes still dispatch…" (adapter already safe; guard).
- 1 fixed — "F-1 Undo of the move that earned the 'first' line dismisses that card".
- 2 fixed — "F-2 Undo of a first that aged out of the log makes no first claim" (+ "F-2b" unchanged path).
- 3 fixed — "F-3 a covered week with only stage moves still shows the recap".
- 4 fixed — "F-4 'Save as picture' exports the model that painted the card".
- 5 fixed (stamped) — tests/pages-deploy-contract.test.mjs "STEP-F: an unquoted rel install link (rel=manifest, quoted href) is stamped and verified".
- 6 fixed — "F-6 with storage blocked the three pre-paint snippets follow the system theme".
- 7 fixed — "F-7 phone runs log takes the hidden sort headers out of the tab order".
- 8 fixed — "F-8 the stage sheet scrolls the focused row into view".
- 9 already correct, now proven — "F-9 phone sheet: a move refused as in flight reverts like the desktop menu" (board commitMove maps {ok:false,busy:true,code:"move_in_flight"} to false; the sheet closes and reverts its label, no "Moved to").

## 5. Unverified / out of scope noticed / token wishes
- Not run: `npm run typecheck:repo` (local hook routes it to M1; kickoff forbids m1run), full `npm test`, Playwright, captures (no visual change). Integrator runs the full floor.
- jb-history.js records a foreign-Sheet move into that Sheet's own log (by design: the move is pinned to it); it never touches the open Sheet.
- item 9 announcement on a busy refusal reads "Move failed; reverted to …" (same as desktop); a softer "still saving" line would need a commitMove return code change — not done.
- Follow-up (Daily Brief): role.js listener to refresh an open dossier after a move; its own emit sites should use `historyKeyOf`.
- Harness: the item 5 red-check used `git stash push -m stepF-red-check-deploy`, so the shared stash list now holds the tagged entry `stepF-red-check-deploy` (SHA 5f3c0ed4a73bc4b7156bde953537334545770d0e). Its first apply stalled at a permission prompt, and the fix was re-applied by edit and committed in 0b9acba1. On the integrator's instruction, `git stash apply 5f3c0ed4…` was run afterwards and was a no-op: the stashed `scripts/assemble-index.mjs` is identical to HEAD, and the tree stayed clean. The entry is left in place for later cleanup and was not dropped. Further red-checks should use a temp copy or a WIP commit, not the stash.
