DONE

## 1. Mission
Lane B of STEP-20261211: JobBored can be installed from the browser and opens in the theme the person's computer uses. Commit `d7aefc37` on `feat/step-B` (base `55c6906d`). Not pushed.

## 2. Claims that went red first (named)
`tests/step-B.test.mjs`: 26 tests. Red run saved at `docs/programs/step-20261211/captures/B/red-step-B.txt` (22 fail, 4 pass before any product edit).
- B1 guard: "stamps each local link…", "reports a missing and a drifted <rel> asset" ×3, "reports an unstamped local <rel> reference" ×3, "a changed manifest changes its digest", "the real repo builds a site whose apple-touch icon and manifest carry digests and verify": all red.
- B2 head: "links both, keeps the inline data: tab icon": red.
- B3 manifest: Paper colours, "ships PNG icons at 192 and 512 and a separate maskable 512", maskable safe circle: red. "names the app and opens standalone" and "starts and scopes at the site root…" were already true (green in the red run).
- B4 theme: "jb-theme.js reports 'system'…" and the three pre-paint tests: red. "a stored choice wins" was already true (guard against regression).
- B5 install row: all 5 red. The first ("shows nothing when the browser never fires…") was red only because the test's fake element had no `style`; it guards the negative case.
- "leaves the inline data: tab icon byte-identical" was green before (a guard).

## 3. What shipped, file-and-fence
- `scripts/assemble-index.mjs` (§0.2): `linkIsInstallAsset`: local `rel="icon" | "apple-touch-icon" | "manifest"` links are stamped by digest and checked by `verifySiteAssets` like stylesheets. A `data:` icon is not local and stays byte-identical.
- `tests/pages-deploy-contract.test.mjs`: the unclassifiable fixture now expects 3 problems (the unstamped local favicon is reported) instead of 2.
- `index.html` (head only): apple-touch-icon and manifest links; the pre-paint snippet follows the system when nothing is stored. `privacy.html` and `terms.html`: the same pre-paint change only.
- `jb-theme.js`: `get()` returns `"system"` when nothing (or an unknown value) is stored; a stored choice wins.
- `assets/brand/site.webmanifest`: id/start_url/scope `../../` (the site root on Pages and localhost), standalone, theme and background `#FFFDF6` (`--jb-paper`), icons 192/512 any plus `icon-maskable-512.png`. New `app-tile-maskable.svg`, `icon-192.png`, `icon-maskable-512.png`; README rows. `tools/paint-brand-export.mjs` has two new jobs (run with `--no-icns`; the existing PNGs re-rendered byte-identical).
- `settings-jb-v2-tab.js`: the Install row lives inside the Appearance block (`#settingsInstallRow`). It shows only after `beforeinstallprompt`, which is preventDefault'ed so there is no browser mini-infobar. It has the label "Install JobBored", the hint "Opens in its own window, from your dock or home screen." and one button, "Install app" (kit `.jb-btn--secondary --sm`). After `prompt()` or `appinstalled` the row is removed.
- `settings-tabs.css`: only the new `.settings-install-row*` block, tokens only, with a hairline divider. The button keeps the group's one solid shadow.
- `tests/paint-F0.test.mjs`: when nothing is stored, `get()` is "system", and the pre-paint case `[null, dark]` now expects night.
- `docs/programs/step-20261211/probes/step-B-probe.mjs`: the browser probe.

## 4. Floor results and user-acceptance evidence
Local, at d7aefc37 (pre-commit tree identical):
```
npm run lint:repo -> exit 0; lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
npm test -- tests/pages-deploy-contract.test.mjs tests/paint-F0.test.mjs tests/paint-B.test.mjs   EXIT=0 tests 104 pass 104 fail 0
npm test -- tests/paint-X.test.mjs tests/index-html-size.test.mjs tests/index-html-cold-start.test.mjs   EXIT=0 tests 26 pass 26 fail 0
npm test -- tests/beaudit-p-static-allowlist.test.mjs tests/legal-pages.test.mjs tests/paint-U.test.mjs   EXIT=0 tests 37 pass 37 fail 0
npm test -- tests/step-B.test.mjs   EXIT=0 tests 26 pass 26 fail 0
PAINT_PW_CONFIG=tests/e2e-smoke/playwright.config.mjs npx playwright test --config tools/paint-pw.config.mjs --ignore-snapshots tests/e2e-smoke/boot-smoke.spec.mjs
  6 passed (7.3s)
gitleaks protect --staged --redact -> no leaks found
```
Local `npm run typecheck:repo` was refused by the machine's m1-first guard, so it was checked by the M1 run below.

M1 run (started before the integrator note; not retried). Log `~/.local/state/m1-runs/logs/emilio3435-job-bored-step-B-floor-d7aefc3785c0-20261211-203434-71395.log`. Lines logged by 20:48 CST:
```
NPM_CI_EXIT=0
SERVER_CI_EXIT=0
LINT_EXIT=0
TYPECHECK_EXIT=0
TEST_EXIT=0      ℹ tests 8812 ℹ pass 8802 ℹ fail 0 ℹ skipped 3 ℹ todo 7
CONTRACT_EXIT=0
SUITE_smoke_EXIT=0       32 passed
SUITE_journey_EXIT=0     140 passed
SUITE_onboarding_EXIT=0  23 passed
```
The visual suite and `FLOOR_FAILED=` were not yet logged when this report was written. That run belongs to the integrator.

Captures: Chromium 159.0.8154.6 headless shell, widths 1440 and 390. `captures/B/before` is at base 55c6906d. `captures/B/paper` and `captures/B/night` are at the head tree. Paper vs before: 18 of 20 are byte-identical. `login-gate-1440` differs only in the rotating "Did you know?" tip, which is not this lane's. `settings-fit-profile-1440` is byte-different but has 0 differing pixels. The headless capture never fires `beforeinstallprompt`, so the row appears only in the probe shots. Probe: `captures/B/probe/` (`probe.json` plus PNGs).

Acceptance:
- Build site with digests and verify: **met**. The step-B test builds the real repo with `buildSite`: apple-touch and manifest hrefs carry `?v=`, `verifySiteAssets` returns [], and an edited manifest is reported as drifted. A per-rel test covers missing, drifted and unstamped assets.
- Manifest in Chromium: **met**. `Page.getAppManifest` on /, /privacy.html and /terms.html returned errors [], name JobBored, display standalone, and icons 192 any, 512 any, 512 maskable (plus svg and 180). No manifest console errors.
- No-flash first paint: **met**. With nothing stored, OS dark gave night (`--jb-paper` #0E2A38) at the first frame and OS light gave paper (#FFFDF6), at both 1440 and 390. Stored paper on dark gave paper, and stored night on light gave night. Shots are `probe/first-paint-*`.
- Install row: **met**. There is no row before the event. After a simulated `beforeinstallprompt` (defaultPrevented true) the row sits inside Appearance with no x-overflow. Clicking calls `prompt()` once and removes the row. A re-offer shows it again, and `appinstalled` removes it. Probe shots: `probe/install-row-{paper,night}-{1440,390}.png` (I looked: hairline divider, one shadowed button, readable in Night).
- Fresh ink polish: **met**. Tokens only, nested hairline, the kit button, the label one step under the group title; Paper and Night were checked.

## 5. Unverified / out of scope noticed / token wishes
- **The M1 floor is the integrator's** (integrator note). My in-flight run had 9 steps at exit 0. The strict visual suite was still running, and its log path is above.
- Screenshot baselines: no baselined view should move. Strict specs run in light, and with nothing stored the theme now follows the system, which is light in those specs. The Install row never appears without `beforeinstallprompt`.
- Not verified: a real install prompt in a headed Chrome (needs a real browser profile and HTTPS or localhost engagement), and iOS add-to-home-screen with the apple-touch icon.
- Adjacent: the login-gate "Did you know?" tip rotates between capture runs, so its shot is nondeterministic. Not this lane's file.
- No token wishes.
