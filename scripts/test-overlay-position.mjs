import { test } from "node:test";
import assert from "node:assert/strict";
import { fitOverlay } from "../apps/studio-web/src/shared/overlay-position.js";

const viewport = { left: 0, top: 0, right: 1180, bottom: 760 };

test("right-click at the bottom-right stays inside and flips upward", () => {
  const position = fitOverlay({
    viewport,
    anchor: { left: 1171, right: 1171, top: 747, bottom: 747 },
    width: 220, height: 180,
  });
  assert.equal(position.left, 952);
  assert.equal(position.top, 561);
  assert.ok(position.top + 180 < 747);
});

test("composer preferences flip below when there is no room above", () => {
  const position = fitOverlay({
    viewport, anchor: { left: 10, right: 50, top: 18, bottom: 40 },
    width: 220, height: 60, side: "above", align: "end",
  });
  assert.equal(position.left, 8);
  assert.equal(position.top, 46);
});

test("tall menus are bounded by the larger side of the visual viewport", () => {
  const position = fitOverlay({
    viewport: { left: 10, top: 80, right: 700, bottom: 440 },
    anchor: { left: 320, right: 360, top: 375, bottom: 410 },
    width: 500, height: 800,
  });
  assert.deepEqual(position, { left: 192, top: 88, maxHeight: 281 });
});
