/**
 * Every DOM hook the release check depends on (W4 3.4, contract 5.2).
 *
 * Attributes, ARIA names and visible text only: no class names, no pixel
 * positions, so the repaint session can change the look freely. When W2 or
 * the repaint session renames a hook listed here, this file is the one place
 * to update, and the release check goes red until it is.
 */
export const SEAMS = Object.freeze({
  layout: "today+brief", // W2 changes this to "morning" (W4-S6a)
  viewAttr: "data-jb-view", // on <body>
  morningView: "today",
  viewsNav: "Views", // accessible name of the top-bar view switcher
  viewNames: Object.freeze(["Today", "Pipeline", "Leads", "Dossier"]),
  today: '[data-region="today"]',
  todayBand: "[data-today-band]",
  brief: '[data-region="dawn"]',
  pipeline: '[data-region="pipeline"]',
  role: '[data-region="role"]',
  morning: '[data-region="morning"]', // W2's host; absent until W2-S4
  morningReady: '[data-region="morning"][data-morning-page-state="ready"]',
  morningSection: (/** @type {string} */ id) => `[data-morning-section="${id}"]`,
  openDossier: '[data-today-action="open-role"]',
  todayKey: "data-today-key",
  dossier: "[data-workflow-stage]",
  dossierNav: "Dossier sections",
  dossierTabs: 'nav[aria-label="Dossier sections"] [data-case-tab]',
  dossierTabAttr: "data-case-tab",
  dossierPage: (/** @type {string} */ id) => `[data-case-page="${id}"]`,
  requiredTabs: Object.freeze(["posting", "fit", "drafts", "notes"]),
  offlineNotice: "Workflow API offline",
  inbox: null, // W4-S6: W2's [data-morning-item] and [data-morning-action]
  // RC-9 (W4-S5): the sign-in / setup gate that covers the page until the
  // page holds a token and its rows; the bridge the app window exposes.
  signInGate: "#sheetAccessGateScreen",
  signInGateMode: "data-gate-mode",
  bridge: "jobboredDesktop",
});

/**
 * The head of the morning page: W2's morning host once SEAMS.layout is
 * "morning" (W4-S6a), until then the Today region it sits above.
 */
export const morningHead = () => (SEAMS.layout === "morning" ? SEAMS.morningReady : SEAMS.today);
