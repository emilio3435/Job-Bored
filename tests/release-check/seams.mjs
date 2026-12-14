/**
 * Every DOM hook the release check depends on (W4 3.4, contract 5.2).
 *
 * Attributes, ARIA names and visible text only: no class names, no pixel
 * positions, so the repaint session can change the look freely. When W2 or
 * the repaint session renames a hook listed here, this file is the one place
 * to update, and the release check goes red until it is.
 */
export const SEAMS = Object.freeze({
  layout: "morning", // W4-S6a: W2's morning page (morning + today + brief hosts)
  viewAttr: "data-jb-view", // on <body>
  morningView: "today",
  viewsNav: "Views", // accessible name of the top-bar view switcher
  // W2-S3 dropped the Dossier tab: the dossier opens from a role (openDossier).
  viewNames: Object.freeze(["Today", "Pipeline", "Leads"]),
  today: '[data-region="today"]',
  todayBand: "[data-today-band]",
  brief: '[data-region="dawn"]',
  pipeline: '[data-region="pipeline"]',
  role: '[data-region="role"]',
  morning: '[data-region="morning"]', // W2's host, above Today (W2 5.1)
  morningReady: '[data-region="morning"][data-morning-page-state="ready"]',
  morningHead: '[data-region="morning"] [id="jb-view-morning-title"]', // the page's h1 (the date)
  // The three hosts that make the home page, in page order (W2 5.1).
  homeRegions: Object.freeze(['[data-region="morning"]', '[data-region="today"]', '[data-region="dawn"]']),
  morningSectionAttr: "data-morning-section",
  morningSection: (/** @type {string} */ id) => `[data-morning-section="${id}"]`,
  // Every section W2 lists. "ready" is hidden while the inbox holds nothing,
  // so it must exist but need not be visible; the rest are drawn on samples.
  morningSections: Object.freeze(["changed", "ready", "needs", "fresh", "week", "letgo"]),
  // UX Today take A cut "Let these go": its root stays (the section contract),
  // shown only while it holds rows of its own; let-go decisions are on the
  // approval stage.
  morningVisibleSections: Object.freeze(["changed", "needs", "fresh", "week"]),
  // One role = one card; JobBoredToday.data.getOwnership names the owner.
  morningCard: "[data-morning-card]",
  morningRoleAttr: "data-morning-role",
  morningOwnerAttr: "data-morning-owner",
  // The control that opens a role's dossier from the morning page: the
  // interview-tomorrow row's open action in "Needs you today" (C-13).
  openDossier: '[data-today-action="open-role"]',
  todayKey: "data-today-key",
  dossier: "[data-workflow-stage]",
  dossierNav: "Dossier sections",
  dossierTabs: 'nav[aria-label="Dossier sections"] [data-case-tab]',
  dossierTabAttr: "data-case-tab",
  dossierPage: (/** @type {string} */ id) => `[data-case-page="${id}"]`,
  requiredTabs: Object.freeze(["posting", "fit", "drafts", "notes"]),
  offlineNotice: "Workflow API offline",
  // W4-S6b (RC-8): W2's inbox card and verb hooks in the Ready section.
  inbox: Object.freeze({
    provider: "JobBoredInbox", // window global (PLAN 4.1)
    section: '[data-morning-section="ready"]',
    card: (/** @type {string} */ id) => `[data-morning-card][data-morning-item="${id}"]`,
    action: (/** @type {string} */ id, /** @type {string} */ verb) => `[data-morning-action="${verb}"][data-morning-item="${id}"]`,
    stateAttr: "data-morning-item-state",
    documentsTab: "drafts", // "Résumé & letter", where Edit opens a ready application
  }),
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
