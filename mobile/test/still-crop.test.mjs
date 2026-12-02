import assert from "node:assert/strict";
import test from "node:test";

import { stillPoint } from "../src/features/editor/stillCrop.ts";

test("a path of one point rests there, and an empty one nowhere", () => {
  assert.deepEqual(stillPoint({ path: [{ at: 2, x: 30, y: 40 }] }, 9), { at: 2, x: 30, y: 40 });
  assert.equal(stillPoint({ path: [] }, 9), undefined);
});

test("the crop rests where it is held the longest", () => {
  const path = [
    { at: 0, x: 100, y: 0 },
    { at: 1, x: 400, y: 10 },
    { at: 7, x: 900, y: 20 },
  ];
  assert.deepEqual(stillPoint({ path }, 8), { at: 0, x: 400, y: 10 });
});

test("the last point lasts until the Scene's end", () => {
  const path = [
    { at: 0, x: 100, y: 5 },
    { at: 2, x: 500, y: 50 },
  ];
  assert.deepEqual(stillPoint({ path }, 10), { at: 0, x: 500, y: 50 });
  assert.deepEqual(stillPoint({ path }, 3), { at: 0, x: 100, y: 5 });
});

test("x and y are each their own median", () => {
  const path = [
    { at: 0, x: 100, y: 90 },
    { at: 1, x: 200, y: 10 },
    { at: 2, x: 300, y: 50 },
  ];
  assert.deepEqual(stillPoint({ path }, 3), { at: 0, x: 200, y: 50 });
});

test("without an end, the points before the last decide", () => {
  const path = [
    { at: 0, x: 100, y: 0 },
    { at: 4, x: 700, y: 0 },
  ];
  assert.deepEqual(stillPoint({ path }), { at: 0, x: 100, y: 0 });
});
