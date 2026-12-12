/**
 * Saved window bounds (W3-S2, spec 3.5.1). Pure: a saved position is used
 * only when it is sane and still on a display the Mac has now, so a window
 * last seen on an unplugged monitor never opens off screen.
 */

export const DEFAULT_SIZE = Object.freeze({ width: 1280, height: 860 });
export const MIN_SIZE = Object.freeze({ width: 960, height: 600 });
const MAX_SIDE = 20_000;

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 */

/** @param {unknown} n */
function isCoord(n) {
  return typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_SIDE;
}

/**
 * Bounds to open with, or null for the default size centred by macOS.
 * @param {unknown} saved what app-state.json held
 * @param {Rect[]} workAreas each current display's work area
 * @returns {Rect | null}
 */
export function restoreBounds(saved, workAreas) {
  if (!saved || typeof saved !== "object") return null;
  const s = /** @type {Record<string, unknown>} */ (saved);
  if (![s.x, s.y, s.width, s.height].every(isCoord)) return null;
  const rect = {
    x: Math.round(/** @type {number} */ (s.x)),
    y: Math.round(/** @type {number} */ (s.y)),
    width: Math.max(MIN_SIZE.width, Math.round(/** @type {number} */ (s.width))),
    height: Math.max(MIN_SIZE.height, Math.round(/** @type {number} */ (s.height))),
  };
  const area = (Array.isArray(workAreas) ? workAreas : []).find((a) => overlap(rect, a) >= 100 * 100);
  if (!area) return null;
  // Shrink to the display it is on, so the title bar stays reachable.
  rect.width = Math.min(rect.width, Math.max(MIN_SIZE.width, area.width));
  rect.height = Math.min(rect.height, Math.max(MIN_SIZE.height, area.height));
  rect.y = Math.max(rect.y, area.y);
  return rect;
}

/** @param {Rect} a @param {Rect} b */
function overlap(a, b) {
  if (!b || ![b.x, b.y, b.width, b.height].every(isCoord)) return 0;
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}
