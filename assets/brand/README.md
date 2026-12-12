# JobBored brand kit

This folder is the source of truth for the JobBored mark. Every file is a vector drawn from the canonical shapes in `jb-bean.js`; the PNGs are rendered from these SVGs by `node tools/paint-brand-export.mjs` (which also rebuilds `desktop/build/icon.icns`). Edit an SVG, then run the script.

| File | Use |
|---|---|
| `bean-curious.svg`, `bean-stoked.svg`, `bean-proud.svg`, `bean-sleepy.svg` | The mark, one per mood |
| `lockup-stacked-light.svg` / `-dark.svg` | Bean over wordmark. Root `jobbored.svg` is the light one |
| `lockup-horizontal-light.svg` / `-dark.svg` | Bean beside wordmark, for bars and headers |
| `favicon.svg`, `favicon-32.png` | Browser tab: the face tile |
| `favicon-16.svg`, `favicon-16.png` | Browser tab at 16 px: the two-dot tile |
| `app-tile.svg` → `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` | Home screen and web manifest |
| `app-tile-maskable.svg` → `icon-maskable-512.png` | Web manifest maskable icon (face inside the safe circle) |
| `site.webmanifest` | Web app manifest |
| `og-image.svg` → `og-image.png` (1200x630) | Link previews |

In the app, use `<jb-bean mood="…">` instead of an image. It follows Night shift; these files use fixed Paper colours.

## One model

There is one bean: the same oval body, stem, highlight, outline and line weight everywhere. Copy its paths from `jb-bean.js`; never redraw, restyle, rotate or add a new pose. The face tile and the two-dot tile are the bean's face at small sizes, not separate logos.

## Moods

- **Curious**: setup, guidance, empty screens, and the logo itself.
- **Stoked**: a reply or an interview.
- **Proud**: an offer, or a finished week.
- **Sleepy**: nothing due, quiet waiting.

Use one bean per view. A mood says something true about the moment; when nothing happened, use curious or sleepy.

## Wordmark

`Job` in Geist 800 at -0.03em, `Bored` in Caveat 700, set tight as one word. It spells `JobBored`, and the final `d` stays clean: no swash, tail or flourish. In HTML it is live text (`.jb-wordmark`); in these files it is outlined so it renders without the web fonts.

## Colours

| Role | Paper | On navy / Night |
|---|---|---|
| Body | Mint `#59CB89` | Mint `#59CB89` |
| Outline, face, `Job` | Navy `#003851` | Cream `#FFFDF6` for `Job`; the bean keeps its navy line |
| Stem, `Bored` | Green ink `#1B6E48` | Mint `#59CB89` |
| Eye whites | Cream `#FFFDF6` | Cream `#FFFDF6` |
| Blush | Amber `#EF8F26` at 45% | same |
| Ground | Paper `#FFFDF6` | Navy `#003851` or Night `#0E2A38` |

## Clear space

Keep clear space around a lockup equal to the height of the bean's eye (about a tenth of the bean's height) on every side. The smallest sizes: the bean at 24 px, the horizontal lockup at 120 px wide, the face tile at 32 px. Below 24 px use the two-dot tile.

## Don't

- Don't redraw, stretch, outline differently or recolour the bean outside the table above.
- Don't add props, poses or a second mascot to the logo. Spot illustrations are not logo variants.
- Don't set the wordmark in other fonts, add effects, or separate `Job` and `Bored`.
- Don't put the light lockup on navy or the dark lockup on paper.
- Don't use the old raster kit (`assets/jobbored-brand-mascot-kit/`) for new work.
