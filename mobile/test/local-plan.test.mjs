// The phone's Render Planner (src/local/render/planner.ts) plans as the backend's does: each case of
// test/fixtures/plan.json (written by make_plan_fixture.py from planner.plan_render) planned again
// from the same inputs gives the same Render Plan, field for field.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { canvasFor } from "../src/local/render/canvas.ts";
import { segmentInput, planRender } from "../src/local/render/planner.ts";
import { mattePieces, matteFrame } from "../src/local/render/matte.ts";
import { FALLBACK_FACE, metricsOf, setFaces } from "../src/local/render/fonts.ts";

// The bundled Faces, as the app reads them (the fallback Face's file isn't on the phone).
const FONTS = new URL("../assets/backend/fonts/", import.meta.url);
setFaces([
  ...JSON.parse(readFileSync(new URL("faces.json", FONTS), "utf8")).map((face) => {
    const path = new URL(face.file, FONTS).pathname;
    return { id: face.id, path, metrics: metricsOf(new Uint8Array(readFileSync(path))), sha256: face.sha256, family: face.family, label: face.label, bundled: true };
  }),
  { id: FALLBACK_FACE, path: null, metrics: null, sha256: "", family: "NotoSansSC Bold", label: "NotoSansSC Bold", bundled: true },
]);

const { cases } = JSON.parse(readFileSync(new URL("./fixtures/plan.json", import.meta.url), "utf8"));

// JSON round trip: tuples become lists, as the backend's dump makes them.
const plain = (value) => JSON.parse(JSON.stringify(value));

function options(given, aspect) {
  const made = { ...given, canvas: canvasFor(aspect) };
  if (given.main_track) made.main_track = given.main_track.map(({ start, end, ...fields }) => segmentInput(start, end, fields));
  return made;
}

for (const each of cases) {
  test(`plan: ${each.name}`, () => {
    const plan = planRender(each.start, each.end, each.source, options(each.options, each.aspect));
    const got = plain(plan);
    for (const key of Object.keys(each.plan)) assert.deepEqual(got[key], each.plan[key], `${each.name}: ${key}`);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(each.plan).sort());
  });
}

test("Matte pieces are chosen by frame", () => {
  assert.deepEqual(mattePieces(0, 25, 120, 30), [0, 10, 20]);
  assert.deepEqual(mattePieces(9.99, 9.99, 120, 30), [10]);
  assert.deepEqual(matteFrame(10.0, 29.97), [10, 0]);
});
