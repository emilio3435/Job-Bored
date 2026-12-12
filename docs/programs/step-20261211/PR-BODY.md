## What this is

Three user-facing steps on top of the repaint (#185), asked for as "implement A-C": a dated stage history, an installable dashboard, and a phone pass on the board and the runs log.

## A. Stage history, and what it unlocks

- Every confirmed stage move is now logged with its date in this browser, per Sheet. No Sheet column, no extra write; the log holds only hashed role keys, never titles or companies.
- **Dossier, "The record"** shows a role's dated moves ("Moved to Applied") among the existing entries.
- **Milestone card**: when the history shows this is the earliest such move it has recorded, the card adds "The first one recorded in this browser." It never claims an unqualified "first".
- **Weekly recap** can show a third figure, "moved to a screen or interview", only when the log covers the whole seven-day window.
- Under the hood, the existing `jb:write:succeeded` event gains fields (Sheet id, a stable role key, a move id, and which move an Undo reverses). Nothing existing is renamed and the Sheet write is unchanged.

| Dossier record | Milestone | Recap |
|---|---|---|
| ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/dossier-record-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/milestone-1440.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/recap-1440.png?raw=true) |

## B. Installable, and "Match system" by default

- The dashboard links a web manifest and a home-screen icon (192, 512 and a maskable 512), so browsers offer to install JobBored as an app.
- The Pages asset guard (`scripts/assemble-index.mjs`) now stamps and verifies icon, apple-touch and manifest links like it does scripts and styles.
- With no saved choice, the theme follows the computer's light or dark setting; a saved choice still wins; no flash either way.
- Settings, Appearance gains an "Install JobBored" row that appears only when the browser offers installation.

## C. Phone pass

- **One-thumb moves**: at phone width a card's move control opens a bottom sheet with every stage as a large row.
- The board is **compact by default** at 430px and below (a saved choice wins).
- The **runs log** becomes stacked, labelled rows at 600px and below, with no sideways scroll.

| Move sheet (Paper) | Move sheet (Night) | Board before | Board after | Runs before | Runs after |
|---|---|---|---|---|---|
| ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/move-sheet-390-paper.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/move-sheet-390-night.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/board-390-before.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/board-390-after.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/runs-log-390-before.png?raw=true) | ![](https://github.com/emilio3435/Job-Bored/blob/feat/step-integration/docs/programs/step-20261211/captures/pr/runs-log-390-after.png?raw=true) |

## Verification

Final floor on the M1 Pro (pinned Playwright Chromium), head `e804db57` (includes main through #190):

| Check | Result |
|---|---|
| `npm run lint:repo` | pass |
| `npm run typecheck:repo` | pass |
| `npm test` | 8,981 tests, 8,971 pass, 0 fail (3 skipped, 7 todo) |
| `npm run test:contract:all` | pass |
| `test:e2e-smoke` / `-journey` / `-onboarding` / `-visual` | 33 / 140 / 23 / 148 passed, strict screenshot comparison, no baseline moved |
| `gitleaks` over the branch | no leaks |

Review (Sol, read-only): plan check FIX-THEN-PASS (6 findings folded into the spec before any lane started). Diff review FIX-THEN-PASS with four blockers, all in the history plumbing, all fixed with tests that were red first (`tests/step-F.test.mjs`): a late move could trigger a milestone under the wrong Sheet; two link-less roles with the same title and company shared history; a role promoted to a workflow ID lost its history; an exception while building the new event fields could suppress the existing success event. Nine smaller review items were closed in the same pass. The reviewer confirmed the peer-owned files are untouched and `scripts/assemble-index.mjs` is the only change under `scripts/`.

CI on this head: 19 of 19 checks pass. CI note: on an earlier push two jobs failed and passed on the next run; both are flaky on GitHub's runners independent of this branch: the Scribe visual spec's "no unexpected host requests" check and the materials unit test "service SSE emits blocked shape and Stop retains validated partial ops". Both pass on the M1 and neither touches files changed here.

## Follow-ups (not in this PR)

- An already-open dossier does not refresh its record after a move until it is reopened; the listener lives in `role.js`, owned by the morning-page program.
- Not verified here: a real install prompt in a headed browser profile, and iOS add-to-home-screen.
- On a phone the runs log cannot be re-sorted (the sort headers are a desktop affordance).
- The morning-page program's new stage-move paths need the same event fields (`JobBoredHistory.moveFields`, `historyKeyOf`); the contract is agreed with that session.
- One stash entry tagged `stepF-red-check-deploy` was left on the shared stash stack by a build lane and can be dropped.

Program record: `docs/programs/step-20261211/` (spec, kickoffs, lane reports, both reviews).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_0127i88v3eWMGueQEXqshWs1
