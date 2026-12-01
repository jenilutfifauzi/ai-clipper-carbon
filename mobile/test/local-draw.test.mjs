// The drawing half of the render (src/local/render/rendererDraw.ts, ass.ts, grading.ts,
// videoEffects.ts) against the backend's own output for the same Render Plans
// (test/fixtures/make_draw_fixture.py → draw.json): byte for byte.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as ass from "../src/local/render/ass.ts";
import { unscaled } from "../src/local/render/canvas.ts";
import { setFaces, metricsOf } from "../src/local/render/fonts.ts";
import { gradeFilters, lookTables, mixedCubeName, mixedCubeText, provideLooks, LookNotFound } from "../src/local/render/grading.ts";
import * as draw from "../src/local/render/rendererDraw.ts";
import { changesWithTime, scaledEffects, videoEffectChain } from "../src/local/render/videoEffects.ts";
import { parseCube } from "../src/local/stores/looksCube.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/draw.json", import.meta.url), "utf8"));
const FACES = JSON.parse(readFileSync(new URL("../assets/backend/fonts/faces.json", import.meta.url), "utf8"));
const BUILTIN_LOOKS = JSON.parse(readFileSync(new URL("../assets/backend/looks.json", import.meta.url), "utf8"));

setFaces(
  FACES.map((face) => {
    const path = new URL(`../assets/backend/fonts/${face.file}`, import.meta.url).pathname;
    return { id: face.id, path, metrics: metricsOf(new Uint8Array(readFileSync(path))), sha256: face.sha256, label: face.label, family: face.family, bundled: true };
  }),
);

const { looks: LOOKS, imported } = fixture;
const importedLook = { id: imported.id, adjust: { ...BUILTIN_LOOKS[0].adjust, temperature: 6500, tint: 0, saturation: 0, contrast: 0, highlights: 0, shadows: 0, blacks: 0, vignette: 0 }, has_table: true, fit: { tables: [[], [], []], matrix: [] } };
for (const key of Object.keys(importedLook.adjust)) importedLook.adjust[key] = key === "temperature" ? 6500 : 0;
provideLooks({
  find: (id) => (id === imported.id ? importedLook : (BUILTIN_LOOKS.find((look) => look.id === id) ?? null)),
  table: (id, intensity) => {
    if (id !== imported.id) throw new LookNotFound(id);
    return `${LOOKS}/${mixedCubeName(id, intensity)}`;
  },
});

const FILES = { ["a".repeat(32)]: "/media/img1.png", ["b".repeat(32)]: "/media/vid1.mp4", ["c".repeat(32)]: "/media/png2.png" };

test("Grades fold into the backend's filters, Looks built in and imported", () => {
  for (const { grade, filters } of fixture.grades) {
    assert.deepEqual([gradeFilters(grade), gradeFilters(grade, "x"), gradeFilters(grade, null, "gte(t\\,2)")], filters, JSON.stringify(grade));
  }
});

test("an Imported Look's mixed tables are the backend's files", () => {
  const { table } = parseCube(imported.own);
  for (const [name, text] of Object.entries(imported.tables)) {
    const intensity = Number(name.slice(name.indexOf("@") + 1, -".cube".length));
    assert.equal(mixedCubeName(imported.id, intensity), name);
    assert.equal(mixedCubeText(table.size, table.values, intensity), text);
  }
  const needed = lookTables(fixture.grades.map(({ grade }) => grade)).map((each) => each.name).sort();
  assert.deepEqual(needed, [`${imported.id}.cube`, ...Object.keys(imported.tables)].sort());
});

test("Video Effects' chains are the backend's", () => {
  for (const each of fixture.effects) {
    const clock = { start: each.clock[0], rate: each.clock[1] };
    assert.deepEqual(videoEffectChain(each.stack, each.size, each.enable, "fx", clock, { frame: each.frame }), each.chain);
    assert.deepEqual(scaledEffects(each.stack, 1.37), each.scaled);
    assert.equal(changesWithTime(each.stack), each.timed);
  }
});

test("the ASS helpers write what ass.py writes", () => {
  const h = fixture.helpers;
  assert.deepEqual(["/a/b c/d.ass", "it's: [x],y;z\\w", "C:\\fonts"].map(ass.filterValue), h.filter_value);
  assert.equal(ass.assFilter("/tmp/x y/.clip.part.ass", "/tmp/x y/.clip.part.fonts"), h.ass_filter);
  assert.deepEqual([0, 0.004, 0.005, 0.015, 1.234, 59.995, 61.5, 3599.999, 3725.25, 36000.0].map(ass.assTime), h.ass_time);
  assert.deepEqual([0, 0.5, 0.6, 1, 0.001, 0.998].map(ass.assAlpha), h.ass_alpha);
  assert.deepEqual([ass.styleColour("#12abEF"), ass.styleColour("#FF9F0A", 0.4)], h.style_colour);
  assert.deepEqual([[100, 50, 10], [333, 87, 43.5], [20.5, 10.25, 0]].map((a) => ass.roundedBox(...a)), h.rounded_box);
  const drawings = ["m 0 0 l 100 0 l 100 50 l 0 50", "m 10 0 l 90 0 b 95 0 100 5 100 10 l 100 40 b 100 45 95 50 90 50 l 0 50"];
  assert.deepEqual(drawings.map((d) => ass.movedDrawing(d, 4, 7.5)), h.moved);
  assert.deepEqual(drawings.map(ass.reversedDrawing), h.reversed);
  assert.deepEqual([0, 2.5, -1.0, 3.0].map(ass.spacing), h.spacing);
  const soft = { colour: "#112233", opacity: 0.8, blur: 12.0, distance: 8.0, angle: 60.0 };
  const plain = { colour: "#000000", opacity: 1.0, distance: 6 * Math.SQRT2, blur: 0.0, angle: 45.0 };
  assert.deepEqual([ass.shadowTags(soft, 0), ass.shadowTags(soft, 4), ass.shadowTags(plain, 2)], h.shadow_tags);
  assert.equal(ass.assText("a\\b{c}d"), h.text);
  assert.deepEqual([88, 120, 57].map(draw.quoteMarks), h.quote_marks);
  assert.deepEqual([draw.edgeDistance(481, 359, 12.5), draw.edgeDistance(100, 100, 0)], h.edge);
  assert.deepEqual(
    [draw.spannedFilters(0.0, 2.0, "x", 30.0), draw.spannedFilters(5.5, 9.25, "y", 29.97002997002997)],
    h.spanned,
  );
  const byName = Object.fromEntries(fixture.plans.map((each) => [each.name, each.plan]));
  const [box, plainHook, fade] = ["box", "plain", "fade"].map((name) => byName[name]);
  assert.deepEqual(
    [draw.hookPhases(box.hook, box.hook_style, 0.16), draw.hookPhases(plainHook.hook, plainHook.hook_style)],
    h.phases,
  );
  const motions = [];
  for (const phase of ["fade", "in", "hold", "out"])
    for (const fmt of ["g", ".1f"])
      for (const [alpha, tag] of [[null, "\\alpha"], ["&H66&", "\\3a"]])
        for (const style of [box.hook_style, plainHook.hook_style, fade.hook_style]) motions.push(draw.hookMotion(phase, 200, 540.5, 812.25, fmt, alpha, style, tag));
  assert.deepEqual(motions, h.motion);
  assert.deepEqual([draw.lastLines("a\nb\r\nc\n\nd\n  "), draw.lastLines("only"), draw.lastLines("1\n2\n3\n4\n5", 2)], h.last_lines);
});

test("a picture's filters are the backend's: crop, flips, Matte, corners, border, turn, shadow, Blend Modes", () => {
  for (const each of fixture.pictures) {
    const cut = each.cut === null ? null : { read: each.cut[0], feather: each.cut[1], own: each.cut[2] };
    const chain = draw.picture(each.picture, "[3:v]", "[below]", "[out]", "layer3", ",setpts=PTS", "enable='x'", "eq=1", each.blend, "enable='x'", each.spanned, cut);
    assert.equal(chain, each.chain, `${each.blend} ${JSON.stringify(each.cut)}`);
  }
  const shown = fixture.pictures[0].picture;
  assert.equal(draw.corners(shown, "n"), fixture.helpers.corners);
  assert.deepEqual([draw.shadow(shown.shadow, "s")], fixture.helpers.shadow);
});

for (const plan of fixture.plans) {
  test(`plan "${plan.name}": the ASS script, Overlays, Behind, layers, Adjustment Layers, Logo and Grade are the backend's`, () => {
    const p = plan.plan;
    const frame = [p.width, p.height];
    assert.equal(draw.ass(p), plan.ass);
    assert.equal(draw.rate(p), plan.rate);
    assert.equal(draw.rateValue(p), plan.rate_value);
    const [inputs, laid] = draw.overlayInputs(p, FILES, 3, new Map());
    assert.deepEqual(inputs, plan.overlay_inputs);
    const unscaledFrame = unscaled(frame);
    assert.deepEqual(
      laid.map((each, i) => ({
        number: each.number,
        place: each.place,
        chain: draw.overlay(each.event, "[below]", `[over${i}]`, each.number, i, null, draw.rateValue(p), null, { frame: unscaledFrame }),
      })),
      plan.overlays,
    );
    assert.deepEqual(draw.behindSlots(p), plan.behind_slots);
    assert.deepEqual([draw.behindParts(p).length], plan.behind_parts);
    const [behindInputs, behind] = draw.behindInputs(p, FILES, 20, new Map());
    assert.deepEqual(behindInputs, plan.behind_inputs);
    const chains = {};
    for (const [slot, parts] of behind) {
      const place = slot.split(":")[1];
      chains[slot] = { laid: parts.map((part) => [part.number, part.place]), chain: draw.behindChains(p, parts, "[bg]", "[bo]", `behind${place}`) };
    }
    assert.deepEqual(chains, plan.behind);
    const pictures = Object.fromEntries(draw.planPictureLayers(p).map((event) => [event.image, `/pictures/${event.image}`]));
    const [layerInputs, written] = draw.layerInputs(p, pictures, 30, new Map());
    assert.deepEqual(layerInputs, plan.layer_inputs);
    assert.deepEqual(
      written.map(([event, number], i) => draw.pictureLayer(event, "[c]", `[with_layer${i}]`, number, i)),
      plan.layers,
    );
    assert.deepEqual(
      p.adjustment_layers.map((event, i) => draw.adjustment(event, "[j]", `[adjusted${i}]`, i, frame, draw.rateValue(p))),
      plan.adjustments,
    );
    const logo = p.watermark !== null && p.watermark.kind === "logo" ? draw.logoOverlay(p.watermark, "[joined]", "[marked]", 2) : null;
    assert.equal(logo, plan.logo);
    assert.equal(gradeFilters(p.grade), plan.grade);
    assert.equal(gradeFilters(p.grade, "g"), plan.grade_alpha);
    assert.equal(gradeFilters(p.grade, null, "between(t\\,1.000\\,2.000)"), plan.grade_enable);
    assert.deepEqual([...draw.faces(p)].sort(), plan.faces);
    assert.deepEqual([...draw.keyedScenes(p).keys()].sort(), plan.keyed_scenes);
    assert.deepEqual(
      p.overlays.map((event) => [event.start, event.start + 0.1, (event.start + event.end) / 2, event.end - 0.05].map((at) => draw.animationAt(event, event, at))),
      plan.animations,
    );
  });
}
