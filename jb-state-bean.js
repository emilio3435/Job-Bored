// jb-state-bean.js — Bean in Today / Dawn empty and waiting states (PAINT, owner: lane S; SPEC §3.5)
// ------------------------------------------------------------
// Stub committed by lane F0 so index.html loads it once and later
// lanes only fill it in. Decorates Today and Dawn states without editing today.js / dawn.js.
// Rules for the owner: classic script (no import/export), attach to
// window, off-by-failure (a thrown error must not break the page), no
// network, no Sheet writes.
(function (root) {
  "use strict";
  if (!root) return;
  root.JobBoredPaint = root.JobBoredPaint || {};
  root.JobBoredPaint.stateBean = root.JobBoredPaint.stateBean || { ready: false };
})(typeof window !== "undefined" ? window : this);
