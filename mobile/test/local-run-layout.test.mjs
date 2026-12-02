import assert from "node:assert/strict";
import test from "node:test";

import { cssWidth, placeParts } from "../src/features/editor/runLayout.ts";
import { fontMetricsWidth } from "../src/local/render/fonts.ts";

// A font where every character is 10 wide, spaces too (trailing ones counted, as RN's Text measures).
const width = (text) => [...text].length * 10;

test("a line of one part is centred on x", () => {
  const [only] = placeParts([{ text: "BISA GASI" }], 500, width, 0);
  assert.equal(only.text, "BISA GASI");
  assert.equal(only.x, 500 - 45);
});

test("the parts follow one another with one space between the words", () => {
  // "BISA GASI " + "DOK?": the second part starts where 10 letters have been set.
  const placed = placeParts([{ text: "BISA " }, { text: "GASI " }, { text: "DOK?", fill: "#f90" }], 500, width, 0);
  assert.deepEqual(placed.map((p) => p.text), ["BISA", "GASI", "DOK?"]);
  const left = 500 - 140 / 2;
  assert.deepEqual(placed.map((p) => p.x), [left, left + 50, left + 100]);
  // No part starts before the previous one has ended (4 letters, then a space).
  assert.ok(placed[1].x >= placed[0].x + 40 && placed[2].x >= placed[1].x + 40);
});

test("a part's own leading space moves it, and is not drawn", () => {
  const placed = placeParts([{ text: "Saraf otak" }, { text: " kejepit", fill: "#ff0" }], 0, width, 0);
  assert.equal(placed[1].text, "kejepit");
  assert.equal(placed[1].x - placed[0].x, 11 * 10);
});

test("tracking is added after each letter before a part, and between the letters of the line", () => {
  const placed = placeParts([{ text: "ab " }, { text: "cd" }], 100, width, 2);
  const total = 5 * 10 + 2 * 4; // five letters, four gaps
  assert.equal(placed[0].x, 100 - total / 2);
  assert.equal(placed[1].x, placed[0].x + 3 * 10 + 2 * 3);
});

test("an empty or all-space part draws nothing, and nothing at all gives nothing", () => {
  assert.deepEqual(placeParts([{ text: " " }], 0, width, 0), []);
  assert.deepEqual(placeParts([], 0, width, 0), []);
});

test("a Face's text is as wide at a CSS size as the planner measures it at libass's", () => {
  // em 1000, Windows ascent plus descent 1250: CSS size 40 is libass's 50.
  const metrics = { advances: new Map([[0x41, 600], [0x20, 250], [0x3f, 500]]), units: 1250, em: 1000, ascent: 1000, cap_height: 700, descent: 250 };
  assert.equal(cssWidth(metrics, "A A ", 40), ((600 + 250 + 600 + 250) / 1000) * 40);
  assert.equal(cssWidth(metrics, "A?", 40), fontMetricsWidth(metrics, "A?", 50));
  // A character the Face hasn't got counts libass's size, as the planner counts it.
  assert.equal(cssWidth(metrics, "é", 40), fontMetricsWidth(metrics, "é", 50));
  assert.equal(cssWidth(metrics, "", 40), 0);
});
