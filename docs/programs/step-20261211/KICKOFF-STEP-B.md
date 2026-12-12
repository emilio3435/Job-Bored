# Lane B — an installable dashboard and a system-following theme

Read `docs/programs/step-20261211/SPEC-STEP-20261211.md` in full (§0 is locked and overrides this file; section B is your work and your fence) and `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, traps, floor, commit rules: they apply here with this program's paths). Two other lanes are running on disjoint files, and the pipeline session is building in `pipeline.js`'s card template and the discovery run UI on its own branch (§0.5).

Goal: JobBored can be installed from the browser and opens in the theme the person's computer uses.

First action: create `.lane-evidence/LANE-REPORT-B.md` with first line `PENDING` and the five headings. Then `npm ci` if `node_modules` is missing.

Success means: section B of the spec is built inside its fence; `tests/step-B.test.mjs` holds a test for every claim below, each red before it was green; the floor is pasted in report §4.

## User acceptance
- `node scripts/assemble-index.mjs --build-site <tmp>` succeeds with the new links, the built HTML carries digests on the apple-touch icon and manifest hrefs, and `verifySiteAssets` passes; changing the manifest changes its digest.
- In Chromium against the hermetic app the manifest loads without a console error and reports name, icons (192, 512, maskable) and standalone display (DevTools protocol `Page.getAppManifest` or an equivalent check); the same on the legal pages.
- With no stored theme and the OS set to dark, the first paint is Night with no flash; set to light, Paper. A stored choice wins in both. Check at 1440 and 390.
- The Install row appears only when the browser fires `beforeinstallprompt` (simulate the event in a test), its button calls `prompt()`, and the row is gone after `appinstalled`. Copy: a label and a button that names the action.
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md`; the look is Fresh ink (`JB-UI.md`, `DESIGN.md`), one solid shadow per group, both themes.

Collector: this lane, `node tools/paint-capture.mjs --only <ids> --out docs/programs/step-20261211/captures/B/<before|paper|night> [--theme night]` (ids: login-gate, today, settings-, legal-; `--list` prints them). Capture before your first edit and after your last; add a short Playwright probe where a screenshot cannot prove the claim. Look at the final shots. Commit the capture folder with `git add --force`.

## Fence
As written in spec section B. Out of fence: everything in §0.5 and the other two lanes' files.

## Definition of Done
```
npm run lint:repo
npm test -- <three files at a time from this list; the local hook refuses bigger runs>
#   tests/pages-deploy-contract.test.mjs tests/paint-F0.test.mjs tests/paint-B.test.mjs
#   tests/paint-X.test.mjs tests/index-html-size.test.mjs tests/index-html-cold-start.test.mjs
#   tests/beaudit-p-static-allowlist.test.mjs tests/legal-pages.test.mjs tests/paint-U.test.mjs
npm test -- tests/step-B.test.mjs
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots boot-smoke
git add <your fence paths> && gitleaks protect --staged --redact && git commit ...      # commit FIRST: the M1 run checks out HEAD
~/.agents/m1run --name step-B-floor --timeout 5400 . HEAD -- 'bash docs/programs/paint-20261211/final-floor.sh'
```
The M1 floor runs lint, typecheck, the full unit suite, the contract tests and all four browser suites with strict screenshot comparison; read its result from the m1run log (the Rex wrapper may return early) and judge every logged `*_EXIT=` line and the final `FLOOR_FAILED=` line, not only the job's exit code. A screenshot comparison that fails because your lane changed that view is expected: name it in report §5 and do not update baselines. Report first line `DONE` | `BLOCKED: <why>`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
