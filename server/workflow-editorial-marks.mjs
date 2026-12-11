import { readResolvedMarks } from "./brand-logos.mjs";
import { companyDomainHint, companyKey } from "./materials-monogram.mjs";

/** Use locally uploaded marks that match the organization printed on the résumé.
 * @param {import("./materials-render.mjs").RenderModel} model
 * @param {{ templateRoot?: string }} [options]
 */
export async function applyWorkflowEditorialMarks(model, options = {}) {
  const entries = (model.documents.resume?.sections || []).flatMap((section) => section.entries || []);
  const missing = entries.filter((entry) => !entry.logo || entry.logo.source === "monogram");
  if (!missing.length) return;
  const marks = await readResolvedMarks(options);
  /* Two printed employers that share a name but are written differently
     ("Acme (acme.example.org)", "Acme (other-acme.example.org)") get no
     upload, and a name with a website uses only an upload saved for it. */
  /** @type {Map<string, Set<string>>} */
  const written = new Map();
  for (const entry of entries) {
    const key = companyKey(entry.org);
    written.set(key, (written.get(key) || new Set()).add(String(entry.org || "").trim().toLowerCase()));
  }
  const site = (/** @type {unknown} */ value) => String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  for (const entry of missing) {
    const name = companyKey(entry.org);
    if ((written.get(name)?.size || 0) > 1) continue;
    const hint = site(companyDomainHint(entry.org));
    const matches = marks.filter((mark) => mark.source === "upload" && companyKey(mark.label) === name && (!hint || site(mark.domain) === hint));
    if (matches.length === 1) {
      const { src, alt, shape, source } = matches[0];
      entry.logo = { src, alt, shape, source };
    }
  }
}
