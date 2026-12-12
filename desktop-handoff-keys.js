/* global module */
/* ============================================
   desktop-handoff-keys.js — which browser settings the app copies (W3-S4)

   When the owner copies their setup from the browser into the JobBored app,
   only the localStorage keys listed here as "carry" travel. Every key the
   dashboard reads or writes must be listed in one of the three groups:
   tests/desktop-handoff.test.mjs scans the root scripts and fails on a key
   that is not, so a new stored key forces a decision (spec 3.8.3).

   carry  the owner's setup and preferences, and work not yet saved to the
          Sheet; the app needs them to look like the browser did
   skip   caches, probes, test fixtures, flags and machine state the app
          rebuilds or must not inherit
   never  sign-in. The app signs in through its own window; a browser
          session must never reach it (spec 3.8.2 step 3)

   Prefix entries end in ":" or "." and match any key that starts with them
   (for example per-Sheet keys).
   ============================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.JobBoredHandoffKeys = api;
})(typeof window !== "undefined" ? window : null, function () {
  const NEVER = Object.freeze([
    "command_center_oauth_session",
    "command_center_oauth_runtime",
    "command_center_force_consent_prompt",
  ]);

  const CARRY = Object.freeze([
    // Setup: the Sheet, client and provider settings, discovery transport.
    "command_center_config_overrides",
    "command_center_discovery_transport_setup",
    "settings_profile_auto_refresh",
    "settings_profile_schedule_local",
    "settings_profile_schedule_cloud",
    // Not yet in the Sheet: losing these loses the owner's work.
    "jobbored.favorites.pending",
    "jobBored:writeIncident:v1",
    // Preferences and what the owner has seen.
    "jb_viewedKeys",
    "jb-brief-seen",
    "jb-brief-goals",
    "jb-v2-flowing-recents",
    "jb-theme",
    "jb-board-density",
    "jb_pipelineColumns.v2",
    "jb_pipelineView",
    "jobbored.whatsNext.laterCount",
  ]);

  const CARRY_PREFIXES = Object.freeze([
    // Queued workflow actions the API has not confirmed yet.
    "jobBored:workflowAction:v1:",
    // Per-Sheet: inbox skips, and the repaint's momentum and milestone toys.
    "jobBored:inbox:skip:v1:",
    "jb-toy-momentum:",
    "jb-toy-milestones:",
    // STEP's per-Sheet stage history (jb-history.js): hashed role keys,
    // stage keys and times, no role text; the dossier's record reads it.
    "jb-history:",
  ]);

  const SKIP = Object.freeze([
    // Storage probe.
    "__command_center_ls_test__",
    // Run trackers and caches the app rebuilds.
    "command_center_discovery_run_state",
    "command_center_discovery_run_tracker",
    "jb_ats_scorecard_v1",
    "jb_enrichment_v1",
    // Switches: the app has none (safe default S-2).
    "jb-flowing-flag",
    "discovery_local_simulation_override",
    // The browser's keep-alive install; the app runs its own servers.
    "jb:install-keep-alive:installedAt",
    "jb:install-keep-alive:managedBy",
    // Unscoped toy keys the repaint removes on sight.
    "jb-toy-momentum",
    "jb-toy-milestones",
    "jb-toy-moves",
  ]);

  const SKIP_PREFIXES = Object.freeze([
    // Onboarding's one-shot commit ids, per tab session.
    "jobbored.oneflow.commitId:",
    // Sample-data Sheets for the fixture mode.
    "jobBored:fixtureSheet:",
  ]);

  /**
   * "carry" | "skip" | "never", or null for a key nobody classified.
   * A prefix written as a key (e.g. "jb-toy-momentum:") classifies as its group.
   * @param {string} key
   */
  function classifyKey(key) {
    const k = String(key);
    if (NEVER.indexOf(k) !== -1) return "never";
    if (CARRY.indexOf(k) !== -1) return "carry";
    if (SKIP.indexOf(k) !== -1) return "skip";
    for (const p of CARRY_PREFIXES) if (k.indexOf(p) === 0) return "carry";
    for (const p of SKIP_PREFIXES) if (k.indexOf(p) === 0) return "skip";
    return null;
  }

  /** Only carry keys travel; unknown keys stay in the browser. */
  function shouldCarry(key) {
    return classifyKey(key) === "carry";
  }

  return Object.freeze({
    NEVER,
    CARRY,
    CARRY_PREFIXES,
    SKIP,
    SKIP_PREFIXES,
    classifyKey,
    shouldCarry,
  });
});
