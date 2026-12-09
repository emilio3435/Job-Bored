import { readResolvedMarks } from "./brand-logos.mjs";
import { companyKey } from "./materials-monogram.mjs";

/** Use locally uploaded marks that match the organization printed on the résumé.
 * @param {import("./materials-render.mjs").RenderModel} model
 * @param {{ templateRoot?: string }} [options]
 */
export async function applyWorkflowEditorialMarks(model, options = {}) {
  const entries = (model.documents.resume?.sections || []).flatMap((section) => section.entries || []);
  const missing = entries.filter((entry) => !entry.logo || entry.logo.source === "monogram");
  if (!missing.length) return;
  const marks = await readResolvedMarks(options);
  for (const entry of missing) {
    const name = companyKey(entry.org);
    const matches = marks.filter((mark) => mark.source === "upload" && companyKey(mark.label) === name);
    if (matches.length === 1) {
      const { src, alt, shape, source } = matches[0];
      entry.logo = { src, alt, shape, source };
    }
  }
}
