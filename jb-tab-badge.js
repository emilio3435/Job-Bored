// jb-tab-badge.js — Tab badge (favicon count) (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Stub committed by lane F0 so index.html loads it once and later
// lanes only fill it in. Draws the favicon with the count of dated Today items due.
// Rules for the owner: classic script (no import/export), attach to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.tabBadge = root.JobBoredPaint.tabBadge || { ready: false };
})(typeof window !== "undefined" ? window : this);
