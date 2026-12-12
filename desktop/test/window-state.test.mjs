// W3-S2 (spec 3.5.1): saved bounds are used only when sane and on screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MIN_SIZE, restoreBounds } from "../window-state.mjs";

const MAIN = { x: 0, y: 25, width: 1512, height: 920 };
const RIGHT = { x: 1512, y: 0, width: 1920, height: 1055 };

test("bounds on a current display are kept", () => {
  assert.deepEqual(restoreBounds({ x: 100, y: 100, width: 1200, height: 800 }, [MAIN]), { x: 100, y: 100, width: 1200, height: 800 });
  assert.deepEqual(restoreBounds({ x: 1600, y: 50, width: 1280, height: 860 }, [MAIN, RIGHT]), { x: 1600, y: 50, width: 1280, height: 860 });
});

test("bounds on an unplugged display are dropped", () => {
  assert.equal(restoreBounds({ x: 1600, y: 50, width: 1280, height: 860 }, [MAIN]), null);
});

test("garbage is dropped", () => {
  for (const bad of [null, "x", {}, { x: 1, y: 2, width: "w", height: 3 }, { x: NaN, y: 0, width: 1000, height: 700 }, { x: 1e9, y: 0, width: 1000, height: 700 }]) {
    assert.equal(restoreBounds(bad, [MAIN]), null);
  }
});

test("too small grows to the minimum; too large shrinks to the display; above the menu bar comes down", () => {
  const r = /** @type {any} */ (restoreBounds({ x: 10, y: 0, width: 100, height: 100 }, [MAIN]));
  assert.equal(r.width, MIN_SIZE.width);
  assert.equal(r.height, MIN_SIZE.height);
  assert.equal(r.y, MAIN.y);
  const big = /** @type {any} */ (restoreBounds({ x: 0, y: 30, width: 5000, height: 5000 }, [MAIN]));
  assert.equal(big.width, MAIN.width);
  assert.equal(big.height, MAIN.height);
});
