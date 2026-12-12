DONE

## 1. Mission
Lane B (PAINT): a vector brand kit drawn from `jb-bean.js`'s canonical shapes, wired into the static pages, a new Mac app icon, and the legal pages repainted in Fresh ink. Base `75207a3d`, head `8461fc60` on `feat/paint-B` (local only, not pushed).

## 2. Claims that went red first (named)
`tests/paint-B.test.mjs` was run before any asset existed: all 11 tests failed (`ships every SVG…`, `ships every PNG at its stated pixel size`, `draws the favicon with the canonical face tile…`, `draws every lockup, the root logo and the app icon from the one bean`, `outlines the wordmark…`, `writes a web manifest whose icons exist`, `documents the rules…`, `renders PNGs from a committed export script`, `privacy.html …`, `terms.html …`, `css/legal.css carries zero colour literals`). Note: the base `legal.css` already had zero literals; that test went red on its second claim (the card uses `var(--jb-edge)`), and went red again during the build on a `transparent` literal I'd added, which I then removed. One test bug was fixed along the way: the lockup filter also matched `favicon.svg`. All 11 are green now.

## 3. What shipped, file-and-fence
- `assets/brand/` (new, all in fence): `favicon.svg` (= board `fav`), `favicon-16.svg` (= board `fav16`, two dots), `favicon-32.png`, `favicon-16.png`, `app-tile.svg` → `apple-touch-icon.png` (180) and `icon-512.png` (maskable), `site.webmanifest`, `lockup-stacked-light|dark.svg`, `lockup-horizontal-light|dark.svg`, `og-image.svg` → `og-image.png` (1200x630), `README.md` (one model, moods, wordmark, colours, clear space, don'ts). F0's four `bean-*.svg` were left unchanged and are the mark.
- The wordmark is outlined from the vendored Geist (wght 800, -0.03em) and Caveat (wght 700) with fontTools and HarfBuzz, installed in a scratch venv; nothing was added to the repo. This lets it render in `<img>`, on GitHub and in previews without the web fonts.
- `tools/paint-brand-export.mjs` renders every PNG from its SVG (Playwright, using the newest cached headless shell). On macOS it also rebuilds `desktop/build/icon.icns` (16–1024, ic07/ic10 present) with `sips` + `iconutil`.
- `jobbored.svg`: the stacked light lockup. `desktop/build/icon.svg`: navy tile, top highlight, the bean rising from the bottom edge. `icon.icns` was regenerated. `desktop/tray-icon.mjs` is unchanged: at 18 pt a template-image bean silhouette did not read better than the briefcase, and `main.mjs` imports `briefcaseBitmap` by name.
- `privacy.html`, `terms.html`: brand head tags (below) and a header with `<jb-bean mood="curious" size="30" decorative>` and the live `.jb-wordmark`. F0's pre-paint snippet and script tags are byte-identical.
- `css/legal.css`: Fresh ink on paper-2 desk, one edged reading card (`--jb-edge`, `--jb-shadow-rest`, radius-lg), Caveat h1, Lora reading text, pill nav with the current page inked, mint underlines. Zero colour literals; the 600px breakpoint follows `--jb-bp-sm`.
- `README.md`: `<picture>` hero (stacked light/dark) and a docs link to `assets/brand/`. `assets/jobbored-brand-mascot-kit/README.md`: a "Superseded" note pointing at `assets/brand/`.
- `tests/paint-B.test.mjs` (new). No existing test changed.

## 4. Floor results and user-acceptance evidence
```
$ npm run lint:repo
> command-center@0.3.0 lint:tokens
> node tools/lint-tokens.mjs

lint:tokens ok: 42 sheet(s), 0 new finding(s), 0 brace error(s)
$ npm run typecheck:repo   (exit 0)

> command-center@0.3.0 typecheck:server
> tsc --noEmit --project server/tsconfig.json
$ npm test -- tests/beaudit-p-static-allowlist.test.mjs tests/brand-logos-endpoint.test.mjs tests/flowing-chrome-brand.test.mjs tests/gfx-be-core-fit-profile-sync.test.mjs tests/holes-board-company-cap.test.mjs tests/holes-board-company-logo.test.mjs tests/job-scraper-ats-api.test.mjs tests/legal-pages.test.mjs tests/materials-lean-adversarial.test.mjs tests/materials-lean.test.mjs tests/materials-logos.test.mjs tests/materials-tailoring.test.mjs tests/materials-text-layer.test.mjs tests/pages-deploy-contract.test.mjs tests/paint-B.test.mjs tests/submission-record-audit.test.mjs tests/paint-B.test.mjs   (exit 0)
ℹ tests 290
ℹ pass 289
ℹ fail 0
ℹ todo 1
  (the 1 "✖" line is the known base todo "persists and can remove the canonical submission evidence record")
$ node --test desktop/test/icon-and-launch.test.mjs   (exit 0)
ℹ tests 6
ℹ pass 6
ℹ fail 0
$ node --test tests/paint-B.test.mjs
ℹ tests 11
ℹ pass 11
ℹ fail 0
$ npm test   (full suite, local; exit 1 on the two known base failures only)
ℹ tests 8503 · pass 8495 · fail 1 · todo 7
✖ service path validates proposal, stream, commit, restore and stale PDF without loopback   (known, not mine)
✖ persists and can remove the canonical submission evidence record   (known todo, not mine)
$ gitleaks protect --staged --redact
INF no leaks found   (exit 0)
```
Captures (1440 and 390; ids `legal-privacy`, `legal-terms`):
- before: `docs/programs/paint-20261211/captures/B/before/`
- paper: `…/captures/B/paper/` {"head":"75207a3dbac5c9c37e0c0b6db771f12b75a35c9a","theme":null,"widths":[1440,390],"browser":"chromium 153.0.8010.12"}
- night: `…/captures/B/night/` {"head":"75207a3dbac5c9c37e0c0b6db771f12b75a35c9a","theme":"night","widths":[1440,390],"browser":"chromium 153.0.8010.12"}
The manifests record base `75207a3d` as head because the captures were taken on the working tree before the commit. The committed tree is the one captured.

User acceptance:
- **Face tile in the tab at 16 and 32 px reads as the bean: met.** I viewed `favicon-16.png` and `favicon-32.png` at 1:1 and at 6x. The 32 px file shows the eyes and smile on a mint tile; the 16 px file is the two-dot tile. Headless capture cannot show a real browser tab, so this was checked on the rendered files.
- **The four mood SVGs open standalone and match "Four moods, one bean": met.** They are F0's files, rendered side by side and matching the board.
- **The OG image reads at thumbnail size (mark, wordmark, one line): met.** I viewed `og-image.png` at 1200x630. The bean, the large wordmark and "Your job search, run from your own Google Sheet." sit on an inked card.
- **Legal pages read well in Paper and Night at 1440 and 390: met.** I opened all 8 PNGs. Both themes show the inked card, legible Lora body, and a cream wordmark with mint "Bored" in Night; nothing is broken in Night.

## 5. Unverified / out of scope noticed / token wishes
**For the integrator: put these in `index.html` `<head>`**, replacing the inline data-URI `<link rel="icon">` (around line 329). Lane T's `jb-tab-badge.js` draws over the favicon, so tell T that the plain favicon is now `assets/brand/favicon.svg`:
```html
    <link rel="icon" href="assets/brand/favicon.svg" type="image/svg+xml" />
    <link rel="icon" href="assets/brand/favicon-32.png" sizes="32x32" type="image/png" />
    <link rel="icon" href="assets/brand/favicon-16.png" sizes="16x16" type="image/png" />
    <link rel="apple-touch-icon" href="assets/brand/apple-touch-icon.png" />
    <link rel="manifest" href="assets/brand/site.webmanifest" />
    <meta name="theme-color" content="#FFFDF6" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#0E2A38" media="(prefers-color-scheme: dark)" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="JobBored" />
    <meta property="og:title" content="JobBored" />
    <meta property="og:description" content="Your job search, run from your own Google Sheet." />
    <meta property="og:url" content="https://jobbored.elioai.app/" />
    <meta property="og:image" content="https://jobbored.elioai.app/assets/brand/og-image.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="The JobBored bean beside the JobBored wordmark: Your job search, run from your own Google Sheet." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="https://jobbored.elioai.app/assets/brand/og-image.png" />
```
- `theme-color` follows the OS scheme, not an in-app Night choice. A `jb:themechange` listener could update it; that belongs to F0/T, so I left it.
- `.gitignore` has `*.png`, so the brand PNGs were committed with `git add -f`. Anyone who regenerates them must do the same.
- The legal pages have no theme switch; they follow the stored theme only. A compact `<jb-theme-switch>` there would be a small follow-up.
- `welcome.js` (dead) still loads `jobbored.svg` at 168x168. The new file is 260x182, which only matters if welcome.js comes back.
- No Playwright hermetic specs were named for this lane, so none were run. No snapshot specs touch these files.
- Token wishes: none.
