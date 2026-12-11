// jb-momentum.js — Momentum strip (PAINT, owner: lane T; SPEC §3.5)
// ------------------------------------------------------------
// Stub committed by lane F0 so index.html loads it once and later
// lanes only fill it in. Mounts into [data-jb-host="momentum"] in the top bar.
// Rules for the owner: classic script (no import/export), attach to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.momentum = root.JobBoredPaint.momentum || { ready: false };
})(typeof window !== "undefined" ? window : this);
