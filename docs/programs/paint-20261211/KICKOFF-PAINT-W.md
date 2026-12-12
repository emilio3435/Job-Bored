# Lane W — follow-up on PR #185: make the recap and the milestone sentence count correctly

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, floor) and the round 2 review, `docs/programs/paint-20261211/review/DIFF-REVIEW-r2.md`. Draft PR #185 is open for this branch; the owner shipped it with these two known issues and asked for the fix as an immediate follow-up. You commit locally; the integrator verifies and pushes.

Goal: the weekly recap card and the milestone card state only numbers that are true for the rows in the Sheet, in every time zone.

## The two defects

**W1 (review id PAINT-B3) — the recap drops entries on the first day of its window in US time zones.** `jb-recap.js` around line 75 filters rows against the seven-date window. Sheet dates arrive as date-only strings (for example `2026-12-05`). Parsing them with `new Date("2026-12-05")` gives UTC midnight, which is the previous evening in America/Chicago, so the first printed day is excluded. The reviewer's probe: entries dated Dec 5 and Dec 11 with the range printed as "Dec 5 to Dec 11" produced 1 found / 1 applied instead of 2 / 2, on the card and in the saved picture.
- Fix the cause: treat a date-only value as a local calendar date (compare `YYYY-MM-DD` keys built from local date parts; never pass a date-only string through `Date.parse`). Handle the other shapes the app already accepts for these columns (look at how `daily-brief.js` and `dawn-data.js` read "Date Found" and "Applied Date", read only) and ignore values that are not dates.
- The window is seven local calendar dates ending today, inclusive, and the printed range is exactly that window.
- Tests in `tests/paint-W.test.mjs`, run under at least `TZ=America/Chicago`, `TZ=UTC` and `TZ=Asia/Tokyo` (spawn the test body with the env var, or stub the offset; the repo has no jsdom): entries on the first and last day of the window both count; an entry one day before the window does not; an entry dated tomorrow does not; a date-time string late in the evening local time lands on its local date; the card model and the PNG model agree.

**W2 — the milestone card's "N roles applied in this pipeline so far" counts any non-blank Applied Date.** `jb-milestones.js` around line 107. A cell such as `TBD` is counted. Count only cells that parse as a real date with the same helper as W1 (share one small date helper between the two files only if both already load it; otherwise keep a copy in each, they are self-contained by design). If the count is zero, leave the sentence out.
- Tests: one valid date plus one `TBD` reports 1; no valid dates gives a card with no count sentence.

## Fence
`jb-recap.js`, `jb-milestones.js`, `tests/paint-W.test.mjs`, and `tests/paint-V.test.mjs` / `tests/paint-T.test.mjs` only where an assertion pins the behaviour you fix. Read anything else; edit nothing else. In particular never edit `daily-brief.js`, `dawn*.js`, `today*.js`, `auth-session.js`.

## Non-negotiables
- Everything lane V added stays: toys render only with a live session, clear on sign-out, Sheet-scoped storage, no "first" wording, exactly two figures on the recap.
- No network, no Sheet writes, a thrown error cannot break the page.

## Definition of Done
```
npm run lint:repo
npm test -- tests/paint-W.test.mjs tests/paint-V.test.mjs tests/paint-T.test.mjs
~/.agents/m1run --name paint-W-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
git add <paths> && gitleaks protect --staged --redact
```
Read the M1 result from the m1run log. In report §2 name each test that was red before the fix. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
