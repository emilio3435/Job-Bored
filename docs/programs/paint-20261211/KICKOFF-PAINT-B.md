# Lane B — the vector brand system and the static pages

Read `docs/programs/paint-20261211/KICKOFF-PAINT-_SHARED.md` (ground rules, method, silent traps, floor) and `SPEC-PAINT-20261211.md` in the same folder: §0, §2, §3 and your row in §4. §0 overrides this file. Eight other lanes are running on disjoint files. F0 has landed; `jb-bean.js` holds the canonical drawing and is read-only for you.

Goal: Turn the bean into a complete vector brand kit drawn from `jb-bean.js`'s canonical shapes, wire it everywhere the product shows its own brand outside the app screens, and repaint the legal pages.

Success means:
- `assets/brand/` holds: the mark (four moods) as standalone SVGs, the face-tile favicon as SVG plus 32px and 16px variants (the 16px one is the two-dot version), an `apple-touch-icon` PNG (180), a 512 PNG, a `site.webmanifest`, the wordmark lockups (horizontal and stacked, light and dark) as SVG, an Open Graph image (1200x630 PNG), and a one-page `README.md` with the rules (one model, moods and when to use them, colours, clear space, don'ts).
- PNGs are rendered from the SVGs by a small script you commit (`tools/paint-brand-export.mjs`, Playwright screenshot of the SVG; no new dependency), so they can be regenerated.
- `jobbored.svg` at the repo root is the new stacked lockup. `desktop/build/icon.svg` is the new app icon (navy tile, bean rising from the bottom edge, top highlight) and `icon.icns` is regenerated from it with `sips`/`iconutil`; `desktop/tray-icon.mjs` keeps its template-image behaviour, with the drawing updated only if it reads better at menu-bar size.
- `privacy.html`, `terms.html` and `css/legal.css` follow Fresh ink in both themes, with the live wordmark and a small `<jb-bean>`.
- The exact `<head>` tags for favicon, manifest, apple-touch and og/twitter meta are written in report §5 for the integrator to place in `index.html` (and you place them yourself in `privacy.html` and `terms.html`).
- README hero image and brand references point at the new assets; the old raster kit stays in place, with a note in its README that `assets/brand/` is the source of truth.
- `tests/paint-B.test.mjs` exists and covers: every asset in the list exists and parses as SVG/PNG of the stated size; the favicon SVG contains the canonical eye and smile shapes; legal pages link `jb-theme.js` and have zero colour literals in `css/legal.css`. Each claim went red before it went green.
- Floor (below) pasted in LANE-REPORT §4. Report first line `DONE` | `BLOCKED: <why>`.

Stop when: the fence is exhausted, the floor is pasted and you have looked at the final captures, or you are blocked.

## User acceptance
- A person sees the new face tile in the browser tab of the legal pages at 16 and 32 px and can tell it is the bean.
- The four mood SVGs open standalone and look like the direction board's "Four moods, one bean".
- The OG image reads at thumbnail size: mark, wordmark, one short line.
- Legal pages read well in Paper and Night at 1440 and 390.
- Reference: `direction/direction-board.dc.html`, section "The mark".
- Design, polish and copy: follow `~/.agents/agent-rules/blocks/ui-polish.md` (polish always; the copy pass for any new text you ship).

Collector: this lane, with `node tools/paint-capture.mjs --only <ids>` (your ids: legal-privacy, legal-terms; `--list` prints every id; `today` is the full flowing page, `dawn` a region crop), writing to `docs/programs/paint-20261211/captures/B/before|paper|night/`. Before writing `DONE`, look at every final PNG against the lines above.

## Fence (yours alone)
- `assets/brand/**` (new; the four `bean-<mood>.svg` files are F0's and are your starting shapes, do not redraw them)
- `tools/paint-brand-export.mjs` (new)
- `jobbored.svg`
- `desktop/build/icon.svg`, `desktop/build/icon.icns`, `desktop/tray-icon.mjs` (drawing only)
- `privacy.html`, `terms.html` (markup, brand tags; F0's pre-paint snippet and script tags stay as they are), `css/legal.css`
- `README.md` (brand images and brand paragraph only)
- `assets/jobbored-brand-mascot-kit/README.md`
- `tests/paint-B.test.mjs`, and `desktop/test/icon-and-launch.test.mjs` / `tests/legal-pages.test.mjs` only where a pinned value genuinely moved

Out of fence (leave unchanged): `index.html`, `jb-bean.js`, everything under `desktop/` except the three files above (the Daily Brief session is planning Mac-window work there).

## Consumes
F0: `jb-bean.js` (canonical shapes), tokens, `jb-theme.js` pre-paint snippet.

## Non-negotiables
- One mascot model. Do not redraw the bean differently; copy the canonical paths.
- The wordmark spells `JobBored`, clean `d`, no flourish.
- No company logos code (`company-logo.js`, `server/brand-logos.mjs`) is touched.

## Definition of Done
```
npm run lint:repo
npm run typecheck:repo
npm test -- $(grep -lE 'legal|favicon|jobbored\.svg|tray-icon|icon\.svg|pages-deploy|static-allowlist' tests/*.test.mjs | tr '\n' ' ') tests/paint-B.test.mjs
~/.agents/m1run --name paint-B . HEAD -- 'npm ci && npm test'
node --test desktop/test/icon-and-launch.test.mjs
node tools/paint-capture.mjs --only <ids> --out docs/programs/paint-20261211/captures/B/paper
node tools/paint-capture.mjs --only <ids> --theme night --out docs/programs/paint-20261211/captures/B/night
git add <your fence paths> && gitleaks protect --staged --redact
```
All green (or reds listed as not yours with the failing test name), pasted in §4, first line `DONE`. Commit locally, never push.

Deliver what was asked, at the scope intended. Fix only what the kickoff names; note adjacent issues in the report instead of fixing them. Keep replies and written files short.
