import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { knowFonts } from "../src/local/stores/libraryValidation.ts";
import { clusters } from "../src/local/render/emoji.ts";
import { FALLBACK_FACE, fontMetrics, metricsOf, setFaces } from "../src/local/render/fonts.ts";
import { brokenLines } from "../src/local/render/lineBreaks.ts";
import { canvasFor } from "../src/local/render/canvas.ts";
import { captions, fitHook, hook, matchEdits, shapeEvent, textEvent, textRuns } from "../src/local/render/plannerText.ts";
import { InvalidStyle, presetStyles } from "../src/local/render/styles.ts";

// Written by fixtures/make_text_fixture.py from the backend's own planner, styles, line breaks and emoji.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/text.json", import.meta.url), "utf8"));
const FONTS = new URL("../assets/backend/fonts/", import.meta.url);
const faces = JSON.parse(readFileSync(new URL("faces.json", FONTS), "utf8"));

setFaces([
  ...faces.map((face) => {
    const path = new URL(face.file, FONTS).pathname;
    return { id: face.id, path, metrics: metricsOf(new Uint8Array(readFileSync(path))), sha256: face.sha256, family: face.family, label: face.label, bundled: true };
  }),
  // The phone hasn't got the fallback Face's file.
  { id: FALLBACK_FACE, path: null, metrics: null, sha256: "", family: "NotoSansSC Bold", label: "NotoSansSC Bold", bundled: true },
]);
knowFonts(() => fixture.font_ids);

test("a Face's measures are fontTools' (getBestCmap and hmtx)", () => {
  for (const [faceId, want] of Object.entries(fixture.metrics)) {
    const got = fontMetrics(faceId);
    assert.deepEqual(Object.fromEntries([...got.advances].map(([code, advance]) => [String(code), advance])), want.advances, faceId);
    assert.deepEqual([got.units, got.em, got.ascent, got.cap_height, got.descent], [want.units, want.em, want.ascent, want.cap_height, want.descent], faceId);
  }
});

test("emoji clusters are the backend's", () => {
  for (const [text, want] of fixture.clusters) assert.deepEqual(clusters(text), want, text);
});

test("line breaks are the backend's", () => {
  for (const [text, width, want] of fixture.line_breaks) {
    assert.deepEqual(brokenLines(text, width, (line) => 10 * Array.from(line).length), want, text);
  }
});

test("a Candidate's styles resolve as the backend's", () => {
  for (const [presetId, overrides, want] of fixture.styles) {
    if (want.error) {
      assert.throws(() => presetStyles(fixture.presets, presetId, overrides), (error) => error instanceof InvalidStyle && error.message === want.error);
    } else {
      assert.deepEqual(presetStyles(fixture.presets, presetId, overrides), want, `${presetId} ${JSON.stringify(overrides)}`);
    }
  }
});

test("the hook is fitted and placed as the backend's", () => {
  for (const each of fixture.hooks) {
    const style = fixture.hook_styles[each.style];
    const canvas = canvasFor(each.aspect);
    const name = `${each.aspect} ${each.style} ${JSON.stringify(each.text)}`;
    assert.deepEqual(fitHook(each.text, style, { canvas }), each.fit, name);
    assert.deepEqual(hook(each.text, 30.0, style, canvas, 0.5, 3.0, each.kicker), each.event, name);
  }
});

test("captions are the backend's Cues", () => {
  const given = fixture.captions;
  const canvas = canvasFor("9:16");
  for (const each of given.cases) {
    const edited = each.variant !== "plain";
    const cut = each.variant === "cut";
    const [cues, used] = captions(
      given.words, given.scenes, given.duration, given.styles[each.style], edited ? given.word_edits : [],
      cut ? [6.0, 12.5] : null, null, edited ? given.cue_edits : null, cut ? [1.0, 1.5, 0.5] : null, null, { canvas },
    );
    assert.deepEqual(cues, each.cues, `${each.style} ${each.variant}`);
    assert.deepEqual([...used].sort(), each.used, `${each.style} ${each.variant}`);
  }
  const words = given.words;
  const offsets = [[1, 0.0], [2, 0.5], [4, -0.2], [4, -0.4]];
  assert.deepEqual(
    matchEdits(words, offsets.map(([i, d]) => ({ at: words[i].start + d }))).map((edit) => edit?.at ?? null),
    fixture.match_edits,
  );
});

test("Text Layers and Shapes are the backend's picture layers, named alike", () => {
  for (const each of fixture.events) {
    const canvas = canvasFor(each.aspect);
    const event = each.kind === "text" ? textEvent(each.item, 30.0, canvas) : shapeEvent(each.item, 30.0);
    assert.deepEqual(event, each.event, `${each.kind} ${each.item.id} ${each.aspect}`);
  }
});

test("without the fallback Face's file, a character the Face hasn't got is left out", () => {
  assert.deepEqual(textRuns("A中B", "montserrat-extrabold").map((run) => run.text), ["AB"]);
});
