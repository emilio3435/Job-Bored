BLOCKED: the M1 floor cannot run from this lane. `m1run` fails to send the commit to the M1 ("Please make sure you have the correct access rights and the repository exists. BLOCKED: could not send commit 762df654a3f9 to the M1"). It failed the same way in HEAD mode and WORKTREE mode, and the rexrun tab exits 3 with an empty log. All of lane A's own claims are green locally; the full unit suite, typecheck:repo and the four browser suites are M1-only by local policy, so they have not run.

## 1. Mission
Spec §A: a dated, Sheet-scoped stage history kept in this browser (`jb-history.js`), the additive move contract at every confirmed stage move, and three readers: the dossier's record, the milestone "first" line and the recap's third figure.

## 2. Claims that went red first (named)
`tests/step-A.test.mjs`, 22 tests. Run against the base sources (scratch worktree at 55c6906d, `STEP_A_SRC=<base> node --test tests/step-A.test.mjs`), 21 failed:
A-H1…A-H8 (history: one dated entry, Undo, reload/second Sheet/no names stored, signed out, missing keys, cap + firsts + coverage, coversSince/movedInto forward-only, newMoveId/moveFields), A-C1…A-C4 (adapter success + Undo undoOf, flowing-writes fallback, sheets-writeback emit + jobKeyOf export, never from jb:write:incident), A-D1, A-D3 (dossier), A-M1…A-M4 (milestone), A-R1…A-R3 (recap, incl. Chicago/UTC/Tokyo).
A-D2 ("no recorded moves: the record is exactly as before") passes on base by design: it guards against regressions rather than proving new behaviour.

## 3. What shipped, file-and-fence
Commit 762df654 on feat/step-A (local, not pushed). No existing test or fixture changed.
- `jb-history.js`: the log. `localStorage["jb-history:<sheetId>"]`, newest 2,000 entries, `firsts` for phone-screen/interviewing/offer kept outside the cap, `droppedThrough` and `latest`. Stores hashed role keys only (no titles or companies). Records only from `jb:write:succeeded` and only with a live session. Readers return only the open Sheet's log. API on `window.JobBoredHistory`: `startedAt`, `coversSince`, `forRole`, `firstInto`, `movedInto` (forward moves only, distinct roles), plus `moveFields` and `stageKey`.
- **moveId derivation, for the Daily Brief session: `jb-history.js` → `window.JobBoredHistory.newMoveId()`.** `moveFields({sheetId, roleKey, fromStage, toStage, undoOf})` in the same file calls it and returns every added field.
- **roleKey = `sheets-writeback.js` `jobKeyOf`**, now exposed read-only as `window.JobBoredApp.sheetsWrite.jobKeyOf` (one export line). The adapter uses `jobRef.key`/`jobRef.sid` (pinned before any await), and flowing-writes calls `sheetsWrite.jobKeyOf`. Keys match byte for byte.
- Added event fields: `sheetId`, `roleKey`, `fromStageKey`, `toStageKey`, `moveId`, `undoOf`. The emit sites are `pipeline-transition-adapter.js` (settleSuccess, undo), `flowing-writes.js` (moveStage fallback) and `sheets-writeback.js` (`emitPipelineMoveSucceeded` only, plus the export line). Canonical stages go in new `*StageKey` fields: the existing `fromStage`/`toStage` keep their values (including the fallback path's missing `fromStage`), so current listeners like role-materials' auto-draft trigger behave as before.
- `role-case-model.js`: `collectDeps` reads `forRole(jobKeyOf(rawJob))`, and `buildRecord` adds "Moved to <Stage>" with the local date, sorted among the existing entries. `role-case.js` and `role-case.css` are unchanged.
- `jb-milestones.js`: the title stays neutral. "The first one recorded in this browser." is added only when `firstInto(kind).moveId === detail.moveId` and no other row is at or past that stage.
- `jb-recap.js`: third figure "moved to a screen or interview", shown only when `coversSince(local midnight of the first date)`. The card and the picture share `model(stats())`, and the SVG columns size to their labels.
- `jb-toys.css`: style for the note line, the third label's width, and top-aligned stats.
- `docs/programs/step-20261211/captures/A/`: before, paper, night, probe, and `probe-history.mjs`.

## 4. Floor results and user-acceptance evidence
Base 55c6906d, head 762df654. Captures: chromium headless shell 1255, TZ America/Chicago, fixed clock 2026-12-11T15:00Z, 1440 and 390, Paper and Night.

```
npm run lint:repo        -> eslint clean; lint:skills OK; lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
npm test -- tests/pipeline-transition-adapter.test.mjs tests/paint-V.test.mjs tests/paint-W.test.mjs   -> tests 30 pass 30 fail 0
npm test -- tests/paint-T.test.mjs tests/role-case-render.test.mjs tests/role-case-a11y.test.mjs        -> tests 118 pass 118 fail 0
npm test -- tests/role-case-interactions.test.mjs tests/paint-D.test.mjs tests/holes-board-toast.test.mjs -> tests 56 pass 56 fail 0
npm test -- tests/step-A.test.mjs  -> tests 22 pass 22 fail 0
extra: role-case-model, drawer-crm-sync, flowing-writes-stage-resolve -> 93/93; 39 more test files that reference the changed files, in triples -> 630/630, 0 fail
node --check on all 7 changed JS files -> ok
gitleaks protect --staged --redact -> no leaks found
npm run typecheck:repo -> NOT RUN locally (hook: "m1-first … heavy run")
Playwright case-dossier dossier-layout board-apply -> NOT RUN locally (hook: m1-first)
~/.agents/m1run --name step-A-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
  -> "Please make sure you have the correct access rights and the repository exists. BLOCKED: could not send commit 762df654a3f9 to the M1" [exit 3]
  WORKTREE mode -> same, "could not send commit 3537ee1fd99f" [exit 3]
```

Playwright probe (`captures/A/probe/probe-results.json`): a real adapter move in the hermetic app at 1440/390 × Paper/Night:
- Move writes one dated entry: **met**. `{"ok":true,"entries":1,"day":"2026-12-11","to":"applied"}`; contract `{"sheetId":true,"roleKey":true,"from":"researching","to":"applied","moveId":true}`. Undo removes it: **met** (`before 2, after 1`). Reload keeps it: **met** (1). A second Sheet id sees none: **met** (0). Signed out leaves nothing rendered: **met** (`forRole 0, recap 0, milestone 0`).
- The dossier shows "Moved to Applied" with today's date, in date order: **met**. Shots: `probe/record-{paper,night}-{1440,390}.png`; labels `Found 2026-12-06 · Moved to Applied 2026-12-11 · Follow-up due 2026-12-13 · Applied Not yet`. A role with no recorded moves shows the record exactly as before: **met** (`paper|night/dossier-*.png` match `before*/`; A-D2).
- Milestone: **met as the spec words it** (§A.2 overrides the kickoff wording). The title stays "Interview booked"; the line "The first one recorded in this browser." shows only in the proven case. Proven by A-M1…A-M4. The look is checked in `probe/milestone-*.png`; the fixture has an Offer row, so that shot is a direct `show()` call, not a live trigger.
- Recap: **met as the spec words it**. The figure is labelled "moved to a screen or interview", not "replies". A log begun today shows two figures (`["5 found","1 applied"]`, every shot); a log that covers the window shows three (`probe/recap-*.png`, with startedAt seeded 8 days back). Card and picture share one model (A-R1). Window edge checked under TZ America/Chicago, UTC and Asia/Tokyo (A-R3).
- Design: Fresh ink, both themes, looked at every final PNG. The record entries use the existing `.case__ev` styling.

## 5. Unverified / out of scope noticed / token wishes
- Unverified until the M1 floor runs: full unit suite, typecheck:repo, contract tests, the four browser suites with strict screenshots. No baselined view should move: the stats rules are a no-op for two equal-height figures, and no history exists in the fixtures.
- Harness issue filed (`report-harness-issue --kind blocked-env`): m1run cannot send commits from this lane. Filed.
- Kickoff vs spec: the kickoff's acceptance lines say "First interview booked" and "replies". Spec §A (which governs) says to keep the title neutral, add the browser-scoped line, and not call the figure replies. Built to the spec.
- `sheetId` sources differ: emitters use the write target's sid (`sheetsWrite` sheetId(): fixture, active, then configured), while readers use `JobBored.getSheetId()` (the toys' rule). They are equal in normal use; they would diverge only if `getActiveSheetId` differs from SHEET_ID.
- The hermetic Sheet stub in `paint-capture` does not persist writes, so after a reload the probe's row is back at Researching ("Applied, Not yet" next to "Moved to Applied"). This is a fixture limit, not app behaviour.
- The milestone body hyphenates "ap-plied" at 1440 (existing `hyphens` behaviour, not mine).
- Token wishes: none.
