/* ============================================
   Page leaving — is this page going away?

   A page that is being reloaded or navigated away cancels its own fetches.
   A cancelled fetch rejects exactly like an offline one, so code that reacts
   to a failed request (a fallback read, a retry, "start the worker", a
   queue's next item, a rollback) would send that next request on the page's
   way out. A request a leaving page sends still reaches the network, but no
   one is there to see the answer, and test fences that watch the page do not
   see it either.

   Every such site asks `JobBoredPageLeaving.stillHere()` after the failure
   and before the next request, and does nothing when it answers false.

   Why one task: Chromium runs a window's pagehide listeners in the order they
   were added (capture does not change it), and the rejection of a cancelled
   fetch runs between two of them. When another script added its pagehide
   listener before this one, the failure handler runs before the mark below
   is set. `stillHere()` therefore waits one task: by then every pagehide
   listener has run, or the page is gone and the wait never ends, which is
   also "do nothing". On a page that is staying it costs one task, and only
   on a failure path.

   pageshow clears the mark, so a page restored from the back/forward cache
   behaves normally again.

   Classic global, loaded before every page script (index.html), so its
   listener is added first and every script below can use it.
   ============================================ */
(function (root) {
  "use strict";
  if (!root || root.JobBoredPageLeaving) return;

  var leaving = false;
  if (typeof root.addEventListener === "function") {
    root.addEventListener("pagehide", function () {
      leaving = true;
    });
    root.addEventListener("pageshow", function () {
      leaving = false;
    });
  }

  /** True once pagehide has fired, until a pageshow brings the page back. */
  function isLeaving() {
    return leaving;
  }

  /**
   * Resolves true when the page is staying, false when it is leaving. Call it
   * after a request failed and before acting on that failure. Never rejects.
   * @returns {Promise<boolean>}
   */
  function stillHere() {
    if (leaving) return Promise.resolve(false);
    return new Promise(function (resolve) {
      root.setTimeout(function () {
        resolve(!leaving);
      }, 0);
    });
  }

  root.JobBoredPageLeaving = Object.freeze({
    isLeaving: isLeaving,
    stillHere: stillHere,
  });
})(typeof window !== "undefined" ? window : undefined);
