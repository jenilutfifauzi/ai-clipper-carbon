import assert from "node:assert/strict";
import test from "node:test";

import { colourSpans, cssWidth, letterXs, lineOf } from "../src/features/editor/runLayout.ts";
import { fontMetricsWidth } from "../src/local/render/fonts.ts";

// A font where every character is 10 wide, spaces too (trailing ones counted, as RN's Text measures).
const width = (text) => [...text].length * 10;

test("the line is the parts joined, without the spaces at its ends", () => {
  assert.equal(lineOf([{ text: "BISA " }, { text: "GASI " }, { text: "DOK? " }]), "BISA GASI DOK?");
  assert.equal(lineOf([{ text: " " }]), "");
});

test("a part without a colour of its own has no span", () => {
  assert.deepEqual(colourSpans([{ text: "BISA " }, { text: "GASI" }], 500, width, 0), []);
});

test("a coloured word's span reaches to the middle of the space on each side", () => {
  // "AB CD EF": 80 wide, from 460 to 540; CD is 490 to 510, a space of 10 on each side.
  const [span] = colourSpans([{ text: "AB " }, { text: "CD ", fill: "#f90" }, { text: "EF" }], 500, width, 0);
  assert.equal(span.index, 1);
  assert.equal(span.x0, 485);
  assert.equal(span.x1, 515);
});

test("a span at an end of the line reaches well past it, for the outline", () => {
  const [first] = colourSpans([{ text: "AB ", fill: "#f90" }, { text: "CD" }], 500, width, 0);
  assert.ok(first.x0 < 475 - 1000);
  assert.equal(first.x1, 500);
  const [last] = colourSpans([{ text: "AB " }, { text: "CD", fill: "#f90" }], 500, width, 0);
  assert.equal(last.x0, 500);
  assert.ok(last.x1 > 525 + 1000);
});

test("a part's own leading space is outside its span's letters", () => {
  // "Saraf kejepit": the second part starts with the space.
  const [span] = colourSpans([{ text: "Saraf" }, { text: " kejepit", fill: "#ff0" }], 0, width, 0);
  // 13 letters, 130 wide, from -65; the space is 50 to 60 along it.
  assert.equal(span.x0, -65 + 55);
});

test("a span cut inside a word ends where its letters do", () => {
  const [span] = colourSpans([{ text: "AB" }, { text: "CD", fill: "#f90" }, { text: "EF" }], 30, width, 0);
  assert.equal(span.x0, 20);
  assert.equal(span.x1, 40);
});

test("tracking is added after each letter before a span", () => {
  // "ab cd" with 2 after each letter but the last: 50 + 8 = 58 wide, from 71.
  const [span] = colourSpans([{ text: "ab " }, { text: "cd", fill: "#f90" }], 100, width, 2);
  // "ab" ends at 71 + 24 = 95, "cd" starts at 71 + 36 = 107.
  assert.equal(span.x0, 101);
});

test("an empty or all-space line has no spans", () => {
  assert.deepEqual(colourSpans([{ text: " ", fill: "#f90" }], 0, width, 0), []);
  assert.deepEqual(colourSpans([], 0, width, 0), []);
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

test("each letter starts where the widths before it and the tracking put it", () => {
  assert.deepEqual(letterXs("AB C", 100, width, 0), [100, 110, 120, 130]);
  assert.deepEqual(letterXs("ABC", 100, width, -2), [100, 108, 116]);
  assert.deepEqual(letterXs("", 100, width, 0), []);
});

test("a character of two UTF-16 units has one x for each, as an SVG text's x list counts them", () => {
  assert.deepEqual(letterXs("A😀B", 0, width, 0), [0, 10, 10, 20]);
});
