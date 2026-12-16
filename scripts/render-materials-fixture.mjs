#!/usr/bin/env node
/**
 * Renders the 3E reference model in one registry family and writes it as that
 * family's reference fixture under docs/materials-v3/mocks/.
 *
 *   node scripts/render-materials-fixture.mjs folio
 *
 * The PDFs are the renderer's own output (fitted on the family's ladder, fonts
 * embedded). The HTML is the same markup in the fixture format: fonts linked
 * from vendor/fonts/fonts.css, then the renderer's own faces for the families
 * the page uses, and logos read from ../../assets/logos/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fitDocument } from "../server/materials-fit.mjs";
import { openPdfSession } from "../server/materials-pdf.mjs";
import { validateRenderModel } from "../server/materials-render.mjs";
import { resolveFamily, templateIdsFor } from "../server/materials-templates.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mocks = join(root, "docs/materials-v3/mocks");
const mock = join(mocks, "3e-ai-marketing-analytics-manager");
const family = resolveFamily(process.argv[2]);
const dest = join(mock, family.id);

/* employerId → [file under assets/logos, alt text, optical shape] */
const LOGOS = /** @type {Record<string, [string, string, "mark"|"wordmark"|"lockup"]>} */ ({
  elio: ["elio.png", "Elio", "mark"],
  "audacy-dsm": ["audacy.svg", "Audacy", "wordmark"],
  prmi: ["prm-apple-touch.png", "Primary Residential Mortgage", "mark"],
});
/** @param {string} file */
const dataUri = (file) =>
  `data:${file.endsWith(".svg") ? "image/svg+xml" : "image/png"};base64,${readFileSync(join(mocks, "assets/logos", file)).toString("base64")}`;

const model = JSON.parse(readFileSync(join(mock, "render-model.json"), "utf8"));
const ids = templateIdsFor(family);
model.template = { ...model.template, family: family.id, version: family.version };
model.documents.resume.templateId = ids.resume;
model.documents.coverLetter.templateId = ids.coverLetter;
for (const section of model.documents.resume.sections) {
  if (section.kind !== "experience") continue;
  for (const entry of section.entries || []) {
    const logo = LOGOS[entry.employerId];
    if (logo) entry.logo = { src: dataUri(logo[0]), alt: logo[1], shape: logo[2], source: "upload" };
  }
}
const valid = validateRenderModel(model);
if (!valid.ok) throw new Error(`The reference model is not valid in ${family.id}: ${JSON.stringify(valid.errors.slice(0, 5))}`);

/* The renderer's own faces, read from the vendored files, so the page sets
   in the same files and weights as the PDF wherever fonts.css differs. */
const FONTS = "../../../../../vendor/fonts";
const rendererFaces = [...readFileSync(join(root, "vendor/fonts/materials/materials-fonts.css"), "utf8").matchAll(/@font-face\s*\{[^}]*\}/g)]
  .map(([rule]) => ({
    name: (/font-family:\s*['"]?([^'";]+)/.exec(rule) || [])[1] || "",
    rule: rule.replace(/url\(materials\//g, `url(${FONTS}/materials/`),
  }));

const session = await openPdfSession();
if (!session) throw new Error("A local Chromium is needed to print the fixture.");
mkdirSync(dest, { recursive: true });
try {
  for (const [doc, name] of /** @type {const} */ ([["resume", "resume"], ["coverLetter", "cover-letter"]])) {
    const fit = await fitDocument(model, doc, { measure: (html, options) => session.measure(html, options) });
    if (!fit.fits) throw new Error(`${family.id} ${name} does not fit one page.`);
    const pdf = await session.pdf(fit.html, join(dest, `${name}.pdf`));
    let page = fit.html;
    for (const [file] of Object.values(LOGOS)) page = page.split(dataUri(file)).join(`../../assets/logos/${file}`);
    page = page.replace(/@font-face\s*\{[^}]*\}\s*/g, "");
    const own = rendererFaces.filter(({ name }) => name && page.includes(name)).map(({ rule }) => rule).join("\n");
    page = page.replace(/<style\b([^>]*)>/, (_all, attrs) => `<link rel="stylesheet" href="${FONTS}/fonts.css" />\n<style${attrs}>${own ? `\n${own}` : ""}`);
    writeFileSync(join(dest, `${name}.html`), page);
    console.log(`${family.id}/${name}: ${pdf.pages} page, steps [${fit.applied.join(", ")}]`);
  }
} finally {
  await session.close();
}
