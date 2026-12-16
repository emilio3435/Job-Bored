> **Registry reference fixture: `folio`**, a registered family in the Materials v3 template registry ([visual spec §9](../../../../superpowers/specs/2026-09-17-materials-v3-volt-design.md#9-template-registry)).
> Source: unlike the three bake-off takes, this fixture is the renderer's own output. `node scripts/render-materials-fixture.mjs folio` prints [`../render-model.json`](../render-model.json) through `templates/materials/folio/` on the family's fit ladder. The PDFs are that output unchanged; the HTML is the same markup with fonts linked from the repo's `vendor/fonts/fonts.css` and logos read from [`../../assets/logos/`](../../assets/logos/).

# Folio: cream paper, navy ink, gold rules

## The decisions that make this family

1. **Warm paper, one ink, one accent.** The sheet is cream (`#faf4e6`), all text is navy (`#023047`) and gold (`#ffb703`) is the only accent: the short rule under the masthead, section marks, bullets, the wash behind employer names and the section numerals. The `ink` accent swaps the gold for navy so the page survives grayscale printing.
2. **A serif name over a quiet sans body.** The name, tagline, section labels, employer names and role titles are Lora. Body text and bullets are Geist at 9 pt. Dates and the letter's date line are Geist Mono.
3. **Numbered sections with a rule pair.** Every section head carries a gold mark, its label and a numeral at the right margin (`00`, `01`, …) over a gold-then-hairline rule. The numerals and the page folio in the colophon are drawn as vector outlines, not text, so they never enter the text layer, the ATS twin or the packet audit.
4. **Logo marks beside employer names.** A resolved logo sits left of the employer name at its optical size. An employer without one shows its name alone; Folio draws no monograms.
5. **A colophon.** The foot of every page repeats the name, the document word and the site, with the page folio at the right.

The cover letter keeps the masthead and colophon, sets the recipient block as date, addressee and role, and runs the letter at 11 pt.

## Fit

The résumé fits one page after the shared ladder dropped one earlier-role line (`drop_earlier_line`). The letter fits without a step. Both PDFs are one page, tagged, with every font embedded as a static instance (no Type 3 fonts).

## Known gaps

- The serif is Lora. Its upright weights are instanced from the variable font and renamed "Folio Serif" inside the file, as the font's Reserved Font Name requires. Lora ships no bold italic here, so section labels are upright.
- The render model has no slot for a personal wordmark, so the masthead carries the name only.
