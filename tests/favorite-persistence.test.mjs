/* ============================================================
   favorite-persistence.test.mjs
   ------------------------------------------------------------
   Locks down the user-facing contract for the favorite toggle:

     "Clicking a favorite star in the kanban must persist across
      a page refresh, even when the Sheet write fails or the
      OAuth session has expired."

   The legacy behavior bailed out of toggleFavorite when
   accessToken was missing and rolled back the optimistic flip
   when the Sheet write returned non-OK. Either path produced a
   chip that visibly flipped back to ☆, which read to users as
   "the favorites button doesn't work."

   The fix layers a localStorage-backed pending-favorites cache:

     - toggleFavorite mutates pipelineData and writes to the
       cache BEFORE any network or auth check, so the optimistic
       UI always reflects intent.
     - The Sheet write is attempted when accessToken is set, and
       the cache entry is cleared only when the write succeeds.
     - On the next dashboard load, applyFavoriteCache layers the
       cache into freshly-parsed jobs, so the favorite survives a
       refresh regardless of how the Sheet write went.

   These are static-analysis tests against the app shell and its
   compatibility forwarders — they don't spin up a browser. The
   point is to prevent the rollback regression from creeping back in.
   ============================================================ */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const appCompatJs = readFileSync(join(repoRoot, "app-compat.js"), "utf8");
const sheetsWriteJs = readFileSync(join(repoRoot, "sheets-writeback.js"), "utf8");
const sheetsReadJs = readFileSync(join(repoRoot, "sheets-read-load.js"), "utf8");

function sliceToggleFavorite() {
  const start = sheetsWriteJs.indexOf("async function toggleFavorite");
  assert.ok(start >= 0, "toggleFavorite must exist in sheets-writeback.js");
  const end = sheetsWriteJs.indexOf("async function dismissJob", start);
  assert.ok(end > start, "dismissJob must follow toggleFavorite in source order");
  return sheetsWriteJs.slice(start, end);
}

describe("favorite toggle persists across refresh", () => {
  it("declares a versioned localStorage key for pending favorites", () => {
    assert.match(
      sheetsReadJs,
      /const\s+PENDING_FAVORITES_STORAGE_KEY\s*=\s*"jobbored\.favorites\.pending"/,
      "PENDING_FAVORITES_STORAGE_KEY must exist under a clearly-namespaced " +
        "non-secret-shaped localStorage path",
    );
  });

  it("exposes a stable cache-key derivation from job link with a synthetic fallback", () => {
    assert.match(
      sheetsReadJs,
      /function\s+favoriteCacheKeyForJob\s*\(/,
      "favoriteCacheKeyForJob must exist",
    );
    // job.link is the primary key (stable across sheet row reordering); the
    // synthetic key keeps link-less manually-added rows persistable.
    assert.match(sheetsReadJs, /const\s+link\s*=\s*job\.link[\s\S]*?return\s+link/);
    assert.match(sheetsReadJs, /return\s+`synthetic::\$\{company\}::\$\{title\}`/);
  });

  it("layers cached favorites into freshly-parsed pipelineData after CSV parse", () => {
    assert.match(
      appCompatJs,
      /function\s+applyFavoriteCache\s*\(/,
      "applyFavoriteCache wrapper must exist in app-compat.js",
    );
    assert.match(
      sheetsReadJs,
      /function\s+applyFavoriteCache\s*\(/,
      "applyFavoriteCache implementation must exist in sheets-read-load.js",
    );
    assert.match(
      sheetsReadJs,
      // The workflow may read role identities between the parse and the
      // cache layers; the caches still apply, in this order, before the
      // parsed rows become the live pipelineData.
      /parsePipelineCSV\(pipelineRows\);(?:(?!setPipelineData)[\s\S])*?\n\s*h\.applyEnrichmentCache\(pipelineData\);\s*\n\s*applyFavoriteCache\(pipelineData\);\s*\n\s*h\.setPipelineData\(pipelineData\);/,
    );
  });

  it("toggleFavorite writes to the cache BEFORE any auth or network check", () => {
    const fn = sliceToggleFavorite();
    // The local mutation + cache write happen up front.
    assert.match(fn, /job\.favorite\s*=\s*next;/);
    assert.match(fn, /if\s*\(cacheKey\)\s*read\.setPendingFavorite\(cacheKey,\s*next(?:,\s*sid)?\);/);
    const cacheWriteIdx = fn.search(/setPendingFavorite\(cacheKey,\s*next(?:,\s*sid)?\)/);
    const authCheckIdx = fn.search(/if\s*\(!hasWriteAccess\(\)\)/);
    assert.ok(
      cacheWriteIdx >= 0 && authCheckIdx > cacheWriteIdx,
      "favorite cache must be written before the auth gate so the user's " +
        "intent survives even when the sign-in modal short-circuits the flow",
    );
  });

  it("toggleFavorite never rolls back the optimistic flip on failure", () => {
    const fn = sliceToggleFavorite();
    // The pre-fix code path had `job.favorite = !next;` inside the failure
    // branch — guarding the chip from flipping back is the whole point of
    // this fix. The cache absorbs the failure instead.
    assert.doesNotMatch(
      fn,
      /job\.favorite\s*=\s*!next/,
      "toggleFavorite must not roll back the optimistic flip; the local " +
        "cache absorbs Sheet-write failures so the user's pick survives refresh",
    );
  });

  it("clears the cache entry only when the Sheet write actually succeeded", () => {
    const fn = sliceToggleFavorite();
    // The success branch is the only place that calls clearPendingFavorite.
    assert.match(fn, /if\s*\(ok\)\s*\{[\s\S]*?read\.clearPendingFavorite\(cacheKey(?:,\s*sid)?\)/);
    // The failure branch leaves the cache entry in place.
    const failBranch = fn.slice(fn.indexOf("if (ok)"));
    assert.doesNotMatch(
      failBranch.slice(failBranch.indexOf("return true;") + "return true;".length),
      /clearPendingFavorite/,
      "the failure path must leave the cache entry intact so a subsequent " +
        "refresh still surfaces the user's intent",
    );
  });
});
