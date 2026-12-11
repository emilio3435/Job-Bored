// jb-milestones.js — Milestone moments (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Stub committed by lane F0 so index.html loads it once and later
// lanes only fill it in. Mounts into the fixed [data-jb-host="milestone"] layer.
// Rules for the owner: classic script (no import/export), attach to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.milestones = root.JobBoredPaint.milestones || { ready: false };
})(typeof window !== "undefined" ? window : this);
