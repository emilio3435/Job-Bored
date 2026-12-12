# PAINT program log

- 2026-12-11 14:23 CT preflight GO (codex login ok, M1 free 4/6, Claude gmail 12% / elioai 4%, Codex 14%, M5 swap 77%). Fleet warning: 3 active sessions in JobBored.
- 2026-12-11 models lock is 14 days old (renew-models --check: all `current` or `manual`); snapshot copied to this folder.
- Peers (same Rex session `JobBored`): `pipeline-generator-job-board` (PR #181/#182/#184) and `jobbored-daily-brief-ideas` (feat/autopilot-program). Contracts in SPEC §0.9, §0.10.
- cmux: no live socket; lanes run in Rex tabs via rexrun (session `agents-paint`).
- Scouts: 2 Sonnet (surface map, brand inventory). Helper: 1 Opus (capture collector + before set).
- §0 answered by Emilio 2026-12-11 (Fresh ink; all toys; fold #181; Draft PR).
- Sol plan check r1 launched (tab "PAINT Sol plan check"), spec sha256 f08dd75d…939f.

Stalls: none yet.

rounds=0 handoffs=0 build_h=0 review_h=? runner_queue_h=0 owner_wait_h=~0.1 ci_h=0 merge_h=0 deploy_h=0 findings raised=0 fixed=0 rejected=0 escaped_defects=0 rework_rounds=0 stalls=none
- 14:56 CT stall(tooling): opus-fe rung (claude-elioai, seat B) login expired and showed API usage billing; F0 relaunched on rung opus (seat A, same model claude-opus-5-5 medium). Seat B needs /login from Emilio.
- 15:10 CT F0 DONE (846d099c + c9f90399 + 4e23dc02). Integrator floor: full unit suite base 8423 tests / F0 8492 tests, failing set identical (2 known reds: "persists and can remove the canonical submission evidence record", "service path validates proposal, stream, commit … stale PDF without loopback"); lint:repo and typecheck:repo green on the merge; gitleaks clean. Merged 3a2e5e31. Night `--jb-edge` deviation (#5A7F93) accepted.
- stall(runner queue): M1 at load 30 with 5/6 slots held by other programs; baseline unit run on M1 abandoned in favour of local runs (suite takes ~80 s locally). Baseline e2e on M1: smoke 32 passed; journey/visual/onboarding pending.
- stall(tooling): Playwright's pinned Chromium cannot be downloaded on this Mac; lanes use tools/paint-pw.config.mjs.
- stall(tooling): Rex renamed the agents-paint session; launcher now pins the session id.
- 15:26–15:28 CT nine surface lanes launched from 75207a3d.
- 15:40 CT lane B DONE and merged. Integrator placed the favicon inline (data URI) plus og/theme-color tags in index.html; local favicon/manifest/apple-touch links left out because the Pages ASSET-1 guard cannot stamp them (follow-up; the stamper lives in scripts/, outside this program's fence).
- 15:56 CT lane O DONE and merged. Full unit suite on the merge: 2 extra failures (tests/jobqa-onboarding-staging.test.mjs: 'LOCALFIX saved setup adoption', 'R2-1 a hosted setup remains adoptable by its recorded owner') that pass 24/24 in isolation; machine load ~20 with eight lanes running. Recorded as load flakes; rerun when quiet.
- 16:30 CT all ten lanes merged (F0, B, O, X, P, L, M, S, T, D). P, L and T each took one integrator polish pass (shadow hierarchy, clipped flags, one-row toolbar, top-bar overflow). Kit shadow hierarchy applied by the integrator (eea0cabb).
- 16:45 CT integrated floor (head 82082d9f): unit 8736 tests / 8728 pass, failing set == base; lint, typecheck green. Browser suites via wrapper, --ignore-snapshots: smoke 32/32, journey 140/140, visual 144/148 (4 fail: scribe-v2 SCRP-U5 focus ring), onboarding 22/23 (your-voice .md upload draft undefined). Both reproduce alone: real merge regressions. Base on the M1 (aa10f055, with snapshots): 32 / 140 / 148 / 23 all pass.
- 16:52 CT lane U launched (regressions + consistency). Ten finished lane sessions closed and worktrees removed (branches kept, reports archived in reports/).
- 17:55 CT Sol diff review r1 on 04d13607: BLOCK blocking=3 ship-later=4 nit=1 (PAINT-B1 privacy: milestone card survives sign-out; B2 false 'first interview'; B3 recap totals). All accepted. Fix lane V launched. Ledger: B1 open, B2 open, B3 open.
- 18:03 CT final floor on the M1 at 04d13607: lint, typecheck, contract exit 0; unit 8766 tests / 8756 pass / 0 fail; e2e smoke 32, journey 140, onboarding 23, visual 148 (17 baselines regenerated, committed).
- 18:35 CT lane V DONE and merged: PAINT-B1, B2, B3 fixed with named tests; 4 ship-later items closed; V's M1 floor at d6c3808b green (unit 8783/8773/0 fail; e2e 32/140/23/148). Per-lane capture sets removed from the tree (before/ and integrated/ kept); the lane sets remain in branch history.
- 18:45 CT strict floor on the M1 at 6ea46965 (no snapshot update): lint, typecheck, contract exit 0; unit 8783 / 8773 pass / 0 fail; e2e smoke 32, journey 140, onboarding 23, visual 148.
- 18:50 CT Sol round 2 on 6ea72e6a: BLOCK blocking=1 ship-later=1. Ledger: PAINT-B1 fixed; PAINT-B2 fixed; PAINT-B3 open (new-from-fix: recap drops date-only entries on the first window day in US time zones). Two-round cap reached; decision card to Emilio.
- 18:55 CT Emilio's decision: defer the recap fix to a later round, ship as is, start the follow-up in the PR right away. PAINT-B3 dispositioned (non-security; ships with the known issue listed in the PR; follow-up lane W on the PR branch).

rounds=2 handoffs=12 build_h=~3.6 review_h=~0.6 runner_queue_h=~0.3 owner_wait_h=~0.2 ci_h=? merge_h=~0.6 deploy_h=0 findings raised=20 fixed=17 rejected=0 escaped_defects=0 rework_rounds=4 stalls=tooling:4,runner_queue:1
- 19:00 CT pushed feat/paint-integration and opened Draft PR #185. Lease job-bored:pr-185 claimed. PR #181 closed by the pipeline session in favour of #185.
- 20:10 CT PR #185 merged into main (ca326282) on Emilio's instruction via the pipeline session. Lane W DONE at 95ff20f0 (M1 floor: unit 8786 / 8776 pass / 0 fail; e2e 32/140/23/148 strict). PAINT-B3 fixed by lane W; shipped as a follow-up PR from fix/paint-recap-dates.
