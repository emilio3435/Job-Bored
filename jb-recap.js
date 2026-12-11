// jb-recap.js — Weekly recap card (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Stub committed by lane F0 so index.html loads it once and later
// lanes only fill it in. Mounts into [data-jb-host="recap"], the sibling after the Dawn region.
// Rules for the owner: classic script (no import/export), attach to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.recap = root.JobBoredPaint.recap || { ready: false };
})(typeof window !== "undefined" ? window : this);
