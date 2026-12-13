# Wave 5 result and Wave 6 orders (the second fix pass)

Written by the program host after wave 5. **This file wins over the earlier wave files where they disagree.**

## 1. Wave 5 result

All three fix lanes passed independent verification (every finding re-broken and re-fixed) and are in the trains.

| Train (branch) | Head |
|---|---|
| `feat/autopilot-w4-release-check` | `2e1c020c` |
| `feat/autopilot-w3-mac-app` | `1ad12bb1` |
| `feat/autopilot-w2-morning-page` | `44bd20e6` |
| `feat/autopilot-w1-approvals-inbox` | `4568dabe` |

Top of the stack: `npm test` 9373 tests, 9365 pass, 1 fail (known red); lint, typecheck, contracts green; release check RC-1 to RC-8
(source) and RC-1 to RC-9 (packaged) pass; canary catches every break. In packaged hold mode the window now waits on its starting page
until the release check has fenced it (the train-1 leftover is closed).

## 2. Sol round 2: see `SOL-ROUND2.md`

- Train 2 (W3): **did not run**. Codex stopped at a hardware-key sign-in wall. Round 2 is still owed; it does not count as used.
- Train 3 (W2): BLOCK, 3 still open (B1, B3, B4); B2, B5, B6 fixed.
- Train 4 (W1): BLOCK, 7 still open (B1, B3, B4, B5, B6, B7, B8); B2, B9, B10 fixed.

Both scopes have used their two rounds. The open findings are privacy and wrong-row defects, so they are fixed, not accepted. Whether a
third Sol round runs on them is the owner's decision.

The lesson from round 2: every wave-5 test covered one action at a time, often against a fake. Sol broke the fixes with two actions in
flight across a reorder, with the real write bridge and adapter, and with an event arriving after sign-out.

## 3. Wave 6 lanes

| Lane | Branch | Starts from | Work |
|---|---|---|---|
| G2 | `feat/autopilot-w2-sol-fixes-2` | train 3 | `autopilot-w2-train-B1`, `B3`, `B4` as Sol's round 2 describes them. |
| G1 | `feat/autopilot-w1-sol-fixes-2` | train 4 | `autopilot-w1-train-B1`, `B3`, `B4`, `B5`, `B8` as round 2 describes them; the caller side of contract r4.1; the strict worker contract test. |
| P | `feat/autopilot-nightly-proof` | new train 4 + `origin/feat/nightly-search-worker` | Evidence only, never a train: the timer against the real worker router, and search-to-prepare. |

Rules: reproduce Sol's round-2 case first, with the real modules it names (the real write bridge, the real adapter, the real provider,
the real router), not a fake of them. Then fix the cause, then add at least two variations (two actions in flight, a reorder, a late
event, the other order of completion).

### Operation ids (W2-B3, W2-B4)

Every write a drawn card starts carries an operation id made at the click, plus the job reference captured when the card was drawn. The
writer and the adapter echo that id on every result, success or failure. The page finds its pending entry by that id, never by index,
field or "the oldest pending". A result whose id is unknown is ignored.

### Sign-out (W2-B1, W1-B5)

Sign-out ends a session. The provider resets (items, run summary, log, incidents, cached results) and refuses to load until someone is
signed in again; an answer or event from the ended session is dropped. The page draws nothing from the inbox while signed out. One test
on train 4 signs out with everything loaded, then fires every refresh event (`jb:inbox:changed`, `jb:workflow:changed`, a late fetch
answer) and finds no role text in the document or in storage this program writes.

### Nightly search (W1-B6, W1-B7)

The worker side is the discovery session's branch (`571e324d`, contracts r3, r4, r4.1). It lands on main on its own review and the
owner's go-ahead; this program does not merge it into a train.
- G1: when the worker at this head has the nightly route, the contract test requires a successful dispatch, relaunch deduplication,
  the refusals (missing token, browser origin, missing Google access), and no credential in logs or run records. When it does not, the
  test asserts the plain fallback. G1 also posts `writtenRows` to `candidates/append` whenever the field is non-empty, on `done` and on
  `failed` (r4.1), and the run log says which.
- P: merges the worker branch on top of the new train 4 on a proof branch and runs that strict test and a search-to-prepare test (a
  role that exists only after the search is prepared the same night, hidden window, fake Google). Train 4's pull request names the
  worker branch as a dependency; after it is on main, train 4 merges main and the strict test runs on the train itself.
