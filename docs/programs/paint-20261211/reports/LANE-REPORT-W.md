DONE

## 1. Mission
Follow-up to PR #185: the weekly recap and the milestone sentence count only real dates, by local calendar date, in every time zone. W1 = review PAINT-B3 (recap drops the first printed day in US zones). W2 = milestone counts any non-blank Applied Date.

## 2. Claims that went red first (named)
Before the fix (HEAD 66d7d0c6 code, new tests), every check in `tests/paint-W.test.mjs` was red in all three zones (TZ=America/Chicago, TZ=UTC, TZ=Asia/Tokyo):
- W1 first and last day count, the day before and tomorrow do not
- W1 a late-evening date-time lands on its local date
- W1 the printed range is the seven dates that are counted
- W1 the card and the PNG model agree
- W2 one valid Applied Date plus TBD reports 1 (`2 !== 1`)
- W2 no valid dates leaves the count sentence out (got "Designer at Acme. 1 role applied in this pipeline so far.")
Honest caveat: the four W1 checks were red partly because `weekStats` changed signature. The behavioural red for W1 is the reviewer's probe, re-run against the old file with a brief-like counter (`new Date(str)`, as daily-brief.js does):
```
America/Chicago before: Dec 5 to Dec 11 | found 1 applied 1  after: Dec 5 to Dec 11 | found 2 applied 2
UTC before: Dec 5 to Dec 11 | found 2 applied 2  after: Dec 5 to Dec 11 | found 2 applied 2
Asia/Tokyo before: Dec 5 to Dec 11 | found 2 applied 2  after: Dec 5 to Dec 11 | found 2 applied 2
```

## 3. What shipped, file-and-fence
Commit `95ff20f0` on feat/paint-W (local, not pushed).
- `jb-recap.js`: counts found / applied itself from `JobBored.getPipelineJobs()` with a new `localDay(value)` helper ("YYYY-MM-DD" from local parts; date-only strings built with `new Date(y, m-1, d)`, never `Date.parse`; Date objects and other date strings land on their local date; bare numbers, words and impossible dates are ignored). The window is `startKey..todayKey` inclusive, the same seven dates the card prints. It no longer reads `JobBoredApp.brief.getBriefStats`; the eighth-day workaround is gone. `weekStats(jobs, nowMs)` is the new signature.
- `jb-milestones.js`: same helper (own copy, toys are self-contained); `countsFrom` counts only Applied Dates that parse; zero already leaves the sentence out.
- `tests/paint-W.test.mjs` (new): spawns its body under each of the three TZ values.
- `tests/paint-T.test.mjs`, `tests/paint-V.test.mjs`: only fixtures that pinned the old data source (a `getBriefStats` stub) moved; they now supply dated rows. V's added rows carry no Applied Date so the milestone count assertions stay as pinned.
Lane V behaviour kept: authed-only render, clear on sign-out, Sheet-scoped storage, no "first" wording, exactly two figures (all paint-V tests green).

## 4. Floor results and user-acceptance evidence
`npm run lint:repo` (local): exit 0, `lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)`.
`npm test -- tests/paint-W.test.mjs tests/paint-V.test.mjs tests/paint-T.test.mjs` (local): exit 0
```
  ✔ TZ=America/Chicago
  ✔ TZ=UTC
  ✔ TZ=Asia/Tokyo
ℹ tests 36
ℹ pass 36
ℹ fail 0
```
M1 floor, `m1run --name paint-W-floor --timeout 5400 . HEAD` at 95ff20f0, log `~/.local/state/m1-runs/logs/emilio3435-job-bored-paint-W-floor-95ff20f0c4e8-20261211-195259-3298.log`:
```
NPM_CI_EXIT=0
SERVER_CI_EXIT=0
LINT_EXIT=0
lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
TYPECHECK_EXIT=0
TEST_EXIT=0
ℹ tests 8786 ℹ pass 8776 ℹ fail 0 ℹ skipped 3 ℹ todo 7
CONTRACT_EXIT=0
SUITE_smoke_EXIT=0
  32 passed (45.3s)
SUITE_journey_EXIT=0
  140 passed (6.5m)
SUITE_onboarding_EXIT=0
  23 passed (50.9s)
SUITE_visual_EXIT=0 (update=0)
  148 passed (6.1m)
== finished Fri Dec 11 20:09:00 CST 2026  exit 0  wall 934 s
```
`gitleaks protect --staged --redact` on the five staged paths: `no leaks found`.
Acceptance:
- First and last day of the window both count (Chicago, UTC, Tokyo): met.
- One day before the window and tomorrow do not count: met.
- Late-evening local date-time lands on its local date: met.
- Card and PNG model agree (2 / 2, "Dec 5 to Dec 11"): met.
- Printed range is exactly the counted window: met.
- Milestone: 1 valid date + "TBD" reports 1: met. No valid dates gives no count sentence: met.
No captures: no visual change (same markup, same figures shape); not run.

## 5. Unverified / out of scope noticed / token wishes
- The Brief's own stat tiles (daily-brief.js `getBriefStats`, `countDateFoundInWindow`) still parse date-only cells with `new Date(str)` (UTC midnight) over an eight-date window, so in US zones the Brief's "this week" can now differ from the recap card. Out of fence (daily-brief.js is never-edit here); worth a separate fix.
- `dawn-data.js` `_parseDateMaybe` uses `Date.parse` on card attributes; same family, not checked.
- Harness: `rexrun` returned exit 3 ("tab ended without a recorded exit status") at once while the m1run kept running in the tab; my retry started a duplicate m1run, which I killed (pid 3810). Filed with report-harness-issue. Rex session `agents-paint-W`, tab "paint-W M1 floor".
- m1run left its work folder on the M1 (untracked .paint-floor files): `/Users/emiliong/m1-runs/work/emilio3435-job-bored-95ff20f0c4e8-20261211-195259-3298-77009`.
- Not done: live browser check of the card with a real Sheet in Chicago time.
