/**
 * How many of a role's non-preferred requirements the approved résumé facts back, from a stored dossier.
 * Shared by the inbox item (inbox-model.mjs) and the run log (autopilot.mjs). Pure.
 * @typedef {{ backed: number, gaps: number, total: number }} Fit
 * @typedef {{
 *   requirements?: { id?: string, kind?: string }[],
 *   matches?: { requirementId?: string }[],
 *   gaps?: { requirementId?: string }[],
 *   coverage?: { total: number, backed: number, unbacked: number } | null,
 * }} FitSource
 */

/** @param {number} backed @param {number} gaps @param {number} total @returns {Fit | null} */
function whole(backed, gaps, total) {
  const counts = [backed, gaps, total];
  return counts.every((value) => Number.isInteger(value) && value >= 0) && total > 0 && backed + gaps === total
    ? { backed, gaps, total } : null;
}

/**
 * The fit, or null when it is not known. A dossier with `coverage` carries the true counts. One stored before
 * `coverage` existed has only the display lists, cut to three and mixed with notes: they are used only when the
 * matches plus the gaps that name a requirement add up to every non-preferred requirement, since a cut list
 * always adds up to less.
 * @param {FitSource | null | undefined} dossier
 * @returns {Fit | null}
 */
export function fitFromDossier(dossier) {
  if (!dossier) return null;
  const coverage = dossier.coverage;
  if (coverage) return whole(coverage.backed, coverage.unbacked, coverage.total);
  const total = (dossier.requirements ?? []).filter((entry) => entry.kind !== "preferred").length;
  const backed = (dossier.matches ?? []).length;
  const gaps = (dossier.gaps ?? []).filter((entry) => typeof entry?.requirementId === "string" && entry.requirementId).length;
  return whole(backed, gaps, total);
}
