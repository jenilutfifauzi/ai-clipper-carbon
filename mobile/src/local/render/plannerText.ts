// The text half of the Render Planner (backend/app/planner.py, from `text_event` to `_caption_text`):
// Text Layers and Shapes as picture layers (their layouts, named by a hash of what they show), the
// hook and its Kicker, and the captions' Cues; with the measures they are set by (fonts.ts) and the
// planner's text constants. planner.ts (the other half) plans with these. Strings are taken a code
// point at a time, as Python takes them; every number is computed in Python's order, so that the
// plan is the backend's to the last bit.

import type { CueEdit, Keys, Shape, ShapeStyle, TextLayer, TextStyle, Transform, Word, WordEdit } from "@/shared/api";

import { type Box, type Canvas, canvasCaptionWidth, canvasCaptionsBelow, canvasHookBottom, canvasLowerCaptions, canvasSeamCaptions, canvasSplitCaptions, canvasStacked, canvasTopCaptions, canvasXFromReference, canvasYFromReference } from "./canvas.ts";
import { clusters, IMAGE_SET, imageOf, isEmoji } from "./emoji.ts";
import { FALLBACK_FACE, findFace, fontHas, fontMetrics, fontMetricsLettersHeight, fontMetricsWidth, hasMetrics, type FontMetrics } from "./fonts.ts";
import { brokenLines } from "./lineBreaks.ts";
import { pictureAt, withMotion, type Picture } from "./planner.ts";
import { turnedSize } from "./pictures.ts";
import { PyFloat, pyJsonDumps, pyRound, sha256Hex } from "./py.ts";
import { dropShadowOffset, dropShadowOn, dropShadowReach, HOOK_STYLE, type CaptionStyle, type DropShadow, type HookStyle } from "./styles.ts";

export type { FontMetrics } from "./fonts.ts";
export { fontMetrics, fontMetricsCentreY, fontMetricsLettersHeight, fontMetricsWidth } from "./fonts.ts";

// ---- Constants (planner.py's, of text) ----

export const CAPTION_LINGER_SECS = 0.3;
export const WORD_EDIT_REACH_SECS = 0.25;
export const CAPTION_MIN_SECS = 0.2;
export const HOOK_SECS = 3.0;
export const HOOK_SIZE = HOOK_STYLE.size;
export const MIN_SIZE = 1.0;
export const HOOK_LEADING = HOOK_STYLE.line_height;
// Ints.
export const HOOK_PAD_X = 36;
export const HOOK_PAD_Y = 26;
export const STRIP_PAD_X = 0.25;
export const STRIP_PAD_Y = 0.14;
export const STRIP_GAP = 0.06;
export const KICKER_SCALE = 0.8;
export const KICKER_PAD_X = 0.5;
export const KICKER_PAD_Y = 0.28;
export const KICKER_GAP = 0.25;
export const QUOTE_SCALE = 0.9;
export const QUOTE_INSET = 0.75;
export const QUOTE_CLEARANCE = 0.2;
// Ints.
export const TEXT_MARGIN = 48;
export const TEXT_INK_ROOM = 0.5;
export const MAX_LAYER_PICTURE = 4096;
export const LAYER_PICTURE_SCALES = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0];
export const SHAPE_ROOM = 2;
export const SIGNS = "%#@&";
export const TEXT_PICTURE_FORMAT = "v1-libass-matte";
export const SHAPE_PICTURE_FORMAT = "v1-libass-matte-shape";

// The widest a hook line can be on `canvas` (an int).
export const hookWidth = (canvas: Canvas): number => kickerWidest(canvas) - 2 * HOOK_PAD_X;
// The widest a Kicker's pill can be on `canvas`: as wide as the captions' area.
export const kickerWidest = (canvas: Canvas): number => canvasCaptionWidth(canvas);

// ---- Python's string semantics ----

// str.isspace() of one character.
const SPACE = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;
const isSpaceChar = (char: string): boolean => SPACE.test(char);
const chars = (text: string): string[] => Array.from(text);
const pyLen = (text: string): number => chars(text).length;
const isSpace = (text: string): boolean => text !== "" && chars(text).every(isSpaceChar);
function rstrip(text: string): string {
  const all = chars(text);
  while (all.length && isSpaceChar(all[all.length - 1])) all.pop();
  return all.join("");
}
const strip = (text: string): string => {
  const all = chars(rstrip(text));
  let start = 0;
  while (start < all.length && isSpaceChar(all[start])) start += 1;
  return all.slice(start).join("");
};
// str.split(): on runs of whitespace, none empty.
function split(text: string): string[] {
  const words: string[] = [];
  let word = "";
  for (const char of text) {
    if (isSpaceChar(char)) {
      if (word) words.push(word);
      word = "";
    } else word += char;
  }
  if (word) words.push(word);
  return words;
}
const sameBox = (a: Box, b: Box): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const even = (value: number): number => 2 * pyRound(value / 2);

// ---- Picture layers: Text Layers and Shapes ----

// A piece of a Text Layer's line set in one Face (TextRun). `x`, `width` floats.
export interface TextRun {
  text: string;
  face: string;
  x: number;
  width: number;
  image: string | null;
}

const textRun = (text: string, face: string, image: string | null = null): TextRun => ({ text, face, x: 0.0, width: 0.0, image });

// What a Text Layer's picture shows (TextLayout). `width`, `height`, `radius` and the plates' ints;
// `scale`, the anchors and `shadow` floats.
export interface TextLayout {
  style: TextStyle;
  lines: string[];
  anchors: [number, number][];
  runs: TextRun[][];
  width: number;
  height: number;
  scale: number;
  plates: Box[];
  radius: number;
  shadow: [number, number] | null;
}

// What a Shape's picture shows (ShapeLayout).
export interface ShapeLayout {
  style: ShapeStyle;
  width: number;
  height: number;
  scale: number;
}

export type PictureLayout = TextLayout | ShapeLayout;

export const isTextLayout = (layout: PictureLayout): layout is TextLayout => "runs" in layout;

// PictureLayout.raster: the picture's size in its own pixels.
export const pictureLayoutRaster = (layout: { width: number; height: number; scale: number }): [number, number] => [
  Math.max(1, pyRound(layout.width * layout.scale)),
  Math.max(1, pyRound(layout.height * layout.scale)),
];

// PictureLayout.faces: the Faces it is drawn in (sorted).
export function pictureLayoutFaces(layout: PictureLayout): string[] {
  if (!isTextLayout(layout)) return [];
  return [...new Set([layout.style.font, ...layout.runs.flatMap((line) => line.map((run) => run.face))])].sort();
}

const F = (value: number) => new PyFloat(value);
const shadowJson = (shadow: DropShadow) => ({ colour: shadow.colour, opacity: F(shadow.opacity), blur: F(shadow.blur), distance: F(shadow.distance), angle: F(shadow.angle) });
const boxJson = (box: Box) => ({ x: box.x, y: box.y, width: box.width, height: box.height });

// asdict(TextLayout), its floats marked as floats for json.dumps (a Text Style's lengths are floats once
// validated; its stroke width an int).
function textLayoutJson(layout: TextLayout) {
  const style = layout.style;
  return {
    style: {
      font: style.font, size: F(style.size), colour: style.colour, stroke_width: style.stroke_width, stroke_colour: style.stroke_colour,
      shadow: shadowJson(style.shadow),
      plate: {
        shape: style.plate.shape, colour: style.plate.colour, opacity: F(style.plate.opacity), radius: F(style.plate.radius),
        padding_x: F(style.plate.padding_x), padding_y: F(style.plate.padding_y),
      },
      line_height: F(style.line_height), tracking: F(style.tracking), align: style.align, wrap_width: F(style.wrap_width),
      fixed_height: F(style.fixed_height),
    },
    lines: layout.lines,
    anchors: layout.anchors.map(([x, y]) => [F(x), F(y)]),
    runs: layout.runs.map((line) => line.map((run) => ({ text: run.text, face: run.face, x: F(run.x), width: F(run.width), image: run.image }))),
    width: layout.width,
    height: layout.height,
    scale: F(layout.scale),
    plates: layout.plates.map(boxJson),
    radius: layout.radius,
    shadow: layout.shadow && [F(layout.shadow[0]), F(layout.shadow[1])],
  };
}

function shapeLayoutJson(layout: ShapeLayout) {
  const style = layout.style;
  return {
    style: {
      kind: style.kind, width: style.width, height: style.height, fill: style.fill, stroke_colour: style.stroke_colour,
      stroke_width: style.stroke_width, radius: F(style.radius), shadow: shadowJson(style.shadow),
    },
    width: layout.width,
    height: layout.height,
    scale: F(layout.scale),
  };
}

// TextLayout.name: a hash of the layout, of its Faces' files (their sha256; null for a Face the
// registry hasn't got), of TEXT_PICTURE_FORMAT and, with emoji, of their images' set.
export function textLayoutName(layout: TextLayout): string {
  const files: (string | null)[] = pictureLayoutFaces(layout).map((faceId) => findFace(faceId)?.sha256 ?? null);
  if (layout.runs.some((line) => line.some((run) => run.image))) files.push(IMAGE_SET);
  const drawn = pyJsonDumps([TEXT_PICTURE_FORMAT, files, textLayoutJson(layout)], { sortKeys: true });
  return `${sha256Hex(drawn).slice(0, 24)}.png`;
}

export function shapeLayoutName(layout: ShapeLayout): string {
  const drawn = pyJsonDumps([SHAPE_PICTURE_FORMAT, shapeLayoutJson(layout)], { sortKeys: true });
  return `${sha256Hex(drawn).slice(0, 24)}.png`;
}

// PictureLayout.name: its picture's file name.
export const pictureLayoutName = (layout: PictureLayout): string => (isTextLayout(layout) ? textLayoutName(layout) : shapeLayoutName(layout));

// PictureLayout.picture_key: its name at scale 1, without the extension.
export const pictureLayoutPictureKey = (layout: PictureLayout): string =>
  pictureLayoutName({ ...layout, scale: 1.0 } as PictureLayout).replace(/\.png$/, "");

// A picture layer as drawn (PictureLayer), with its JSON's computed fields `image` and `picture_key`.
export interface PictureLayer<Item extends TextLayer | Shape = TextLayer | Shape, Layout extends PictureLayout = PictureLayout> {
  layer: Item;
  start: number;
  end: number;
  area: Box;
  layout: Layout;
  picture: Picture;
  bounds: Box;
  image: string;
  picture_key: string;
}

// A Text Layer as drawn (TextEvent), with its JSON's `lines`.
export interface TextEvent extends PictureLayer<TextLayer, TextLayout> {
  anchors: [number, number][];
  box: Box | null;
  lines: string[];
}

export type ShapeEvent = PictureLayer<Shape, ShapeLayout>;

export const isTextEvent = (event: PictureLayer): event is TextEvent => isTextLayout(event.layout);

// PictureLayer.image and .picture_key, computed from its layout.
export const pictureLayerImage = (event: { layout: PictureLayout }): string => pictureLayoutName(event.layout);
export const pictureLayerPictureKey = (event: { layout: PictureLayout }): string => pictureLayoutPictureKey(event.layout);

// The event with another layout (as `replace(event, layout=\u2026)`), its computed fields made again.
export function pictureLayerWithLayout<E extends PictureLayer>(event: E, layout: E["layout"]): E {
  const changed = { ...event, layout, image: pictureLayoutName(layout), picture_key: pictureLayoutPictureKey(layout) };
  if (isTextLayout(layout)) (changed as unknown as TextEvent).lines = layout.lines;
  return changed;
}

// TextEvent.lines.
export const textEventLines = (event: TextEvent): string[] => event.layout.lines;

// The Text Layer in a Clip lasting `duration`, until its end if that comes sooner (planner.text_event);
// null when it is blank or would start at or after the Clip's end.
export function textEvent(layer: TextLayer, duration: number, canvas: Canvas): TextEvent | null {
  const start = pyRound(layer.start, 3);
  if (start >= duration) return null;
  const style = layer.style;
  const lines = textLines(layer.text, style, canvas);
  if (!lines.length) return null;
  const runs = lines.map((line) => textRuns(line, style.font));
  const metrics = fontMetrics(style.font);
  const widths = runs.map((line) => runsWidth(line, style.size, style.tracking));
  const [width, height, [padX, top]] = textBox(style, widths);
  const x = pyRound(layer.transform.x - width / 2);
  const y = pyRound(layer.transform.y - height / 2);
  const area: Box = { x, y, width, height };
  const middle = (line: number): number => {
    if (style.align === "left") return x + padX + line / 2;
    if (style.align === "right") return x + width - padX - line / 2;
    return x + width / 2;
  };
  const anchors: [number, number][] = widths.map((line, i) => [
    middle(line),
    y + top + (metrics.cap_height / metrics.units + i * style.line_height) * style.size,
  ]);
  const end = pyRound(Math.min(start + layer.secs, duration), 3);
  const plates = platesOf(style, area, lines, widths, anchors);
  const radius = plates.length ? Math.min(pyRound(style.plate.radius), Math.floor(Math.min(...plates.map((box) => box.height)) / 2)) : 0;
  const placed = runs.map((line, i) => placedRuns(line, anchors[i][0] - widths[i] / 2, style.size, style.tracking));
  const [layout, origin] = textLayoutOf(layer, lines, placed, area, anchors, plates, radius);
  const picture = layerPicture(layout, origin, layer, start);
  return {
    layer, start, end, area, layout, picture,
    bounds: turnedBox(area, picture.centre, layer.transform),
    image: textLayoutName(layout),
    picture_key: pictureLayoutPictureKey(layout),
    anchors,
    box: style.plate.shape === "block" ? area : null,
    lines: layout.lines,
  };
}

// ShapeStyle.size: the box its figure fills (ints).
export function shapeStyleSize(style: ShapeStyle): [number, number] {
  const tall = style.kind === "line" ? 1 : style.kind === "arrow" ? 4 : null;
  return tall === null ? [style.width, style.height] : [style.width, tall * style.stroke_width];
}

// The Shape in a Clip lasting `duration` (planner.shape_event); null when it would start at or after its end.
export function shapeEvent(shape: Shape, duration: number): ShapeEvent | null {
  const start = pyRound(shape.start, 3);
  if (start >= duration) return null;
  const style = shape.style;
  const [x, y] = [shape.transform.x, shape.transform.y];
  const [figureWidth, figureHeight] = shapeStyleSize(style);
  const room = SHAPE_ROOM + dropShadowReach(style.shadow);
  let width = figureWidth + 2 * room;
  let height = figureHeight + 2 * room;
  width += width % 2;
  height += height % 2;
  const layout: ShapeLayout = { style, width, height, scale: pictureScale(shape, width, height) };
  const area: Box = { x: pyRound(x - figureWidth / 2), y: pyRound(y - figureHeight / 2), width: figureWidth, height: figureHeight };
  const picture = layerPicture(layout, [x - width / 2, y - height / 2], shape, start);
  const end = pyRound(Math.min(start + shape.secs, duration), 3);
  return {
    layer: shape, start, end, area, layout, picture,
    bounds: turnedBox(area, picture.centre, shape.transform),
    image: shapeLayoutName(layout),
    picture_key: pictureLayoutPictureKey(layout),
  };
}

// A Text Layer's `text` as the lines it is set in (planner.text_lines).
export function textLines(text: string, style: TextStyle, canvas: Canvas): string[] {
  const paragraphs = text.split("\n").map((line) => textRuns(line, style.font).map((run) => run.text).join(""));
  while (paragraphs.length && !paragraphs[0]) paragraphs.shift();
  while (paragraphs.length && !paragraphs[paragraphs.length - 1]) paragraphs.pop();
  if (!paragraphs.length) return [];
  return brokenLines(paragraphs.join("\n"), textRoom(style, canvas), (line) => runsWidth(textRuns(line, style.font), style.size, style.tracking));
}

// How wide a Text Layer's lines may be (planner.text_room).
export function textRoom(style: TextStyle, canvas: Canvas): number {
  const padX = style.plate.shape !== "none" ? style.plate.padding_x : 0.0;
  return (style.wrap_width || canvas.width - 2 * TEXT_MARGIN) - 2 * padX;
}

// The box of a Text Layer's lines (planner.text_box): its width and height (ints), and where its lines
// start inside it.
export function textBox(style: TextStyle, widths: number[]): [number, number, [number, number]] {
  const metrics = fontMetrics(style.font);
  const plated = style.plate.shape !== "none";
  const [padX, padY] = plated ? [style.plate.padding_x, style.plate.padding_y] : [0.0, 0.0];
  const letters = fontMetricsLettersHeight(metrics, style.size) + (widths.length - 1) * style.line_height * style.size;
  const width = Math.ceil(Math.max(Math.max(...widths) + 2 * padX, style.wrap_width));
  const height = Math.ceil(Math.max(letters + 2 * padY, style.fixed_height));
  return [width, height, [padX, padY + Math.max(style.fixed_height - letters - 2 * padY, 0) / 2]];
}

// The rectangles of a Text Layer's plate on the frame (planner._plates).
export function platesOf(style: TextStyle, area: Box, lines: string[], widths: number[], anchors: [number, number][]): Box[] {
  const plate = style.plate;
  if (plate.shape === "none") return [];
  if (plate.shape === "block") return [area];
  const metrics = fontMetrics(style.font);
  const [padX, padY] = [plate.padding_x, plate.padding_y];
  const height = Math.ceil(fontMetricsLettersHeight(metrics, style.size) + 2 * padY);
  const strips: Box[] = [];
  lines.forEach((line, i) => {
    if (!line) return;
    const [x, baseline] = anchors[i];
    const width = Math.min(Math.ceil(widths[i] + 2 * padX), area.width);
    const left = Math.min(Math.max(pyRound(x - width / 2), area.x), area.x + area.width - width);
    strips.push({ x: left, y: pyRound(baseline - (metrics.cap_height / metrics.units) * style.size - padY), width, height });
  });
  return strips;
}

// A Text Layer's layout and where its picture's top-left corner is on the frame (planner._text_layout).
export function textLayoutOf(
  layer: TextLayer,
  lines: string[],
  runs: TextRun[][],
  area: Box,
  anchors: [number, number][],
  plates: Box[],
  radius: number,
): [TextLayout, [number, number]] {
  const style = layer.style;
  const room = Math.ceil(style.stroke_width + TEXT_INK_ROOM * style.size) + dropShadowReach(style.shadow);
  const left = area.x - room;
  const top = area.y - room;
  let width = area.width + 2 * room;
  let height = area.height + 2 * room;
  width += width % 2;
  height += height % 2;
  const local = anchors.map(([x, y]): [number, number] => [pyRound(x - left, 4), pyRound(y - top, 4)]);
  const localRuns = runs.map((line) => line.map((run) => ({ ...run, x: pyRound(run.x - left, 4) })));
  const moved = plates.map((box) => ({ x: box.x - left, y: box.y - top, width: box.width, height: box.height }));
  const shadow = dropShadowOn(style.shadow) ? dropShadowOffset(style.shadow) : null;
  const layout: TextLayout = {
    style, lines, anchors: local, runs: localRuns, width, height, scale: pictureScale(layer, width, height), plates: moved, radius, shadow,
  };
  return [layout, [left, top]];
}

// The largest scale a picture layer's item is drawn at (planner.reached_scale).
export function reachedScale(layer: TextLayer | Shape): number {
  const keyed = (layer.keys as Keys | undefined)?.scale;
  return keyed && keyed.length ? Math.max(...keyed.map((key) => key.value)) : layer.transform.scale;
}

// The scale a picture layer's picture is rasterised at (planner.picture_scale), a float.
export function pictureScale(layer: TextLayer | Shape, width: number, height: number): number {
  const reached = reachedScale(layer);
  const stepped = LAYER_PICTURE_SCALES.find((step) => reached <= step) ?? LAYER_PICTURE_SCALES[LAYER_PICTURE_SCALES.length - 1];
  return pyRound(Math.min(stepped, MAX_LAYER_PICTURE / Math.max(width, height)), 4);
}

// How a picture layer's picture is drawn, its top-left corner at `origin` at scale 1 (planner.layer_picture).
export function layerPicture(layout: PictureLayout, origin: [number, number], layer: TextLayer | Shape, start: number): Picture {
  const transform = layer.transform;
  const raster = pictureLayoutRaster(layout);
  const width = Math.max(2, even(layout.width * transform.scale));
  const height = Math.max(2, even(layout.height * transform.scale));
  const centre: [number, number] = [origin[0] + layout.width / 2, origin[1] + layout.height / 2];
  const [across, down] = turnedSize(width, height, transform.rotation);
  const bounds: Box = { x: pyRound(centre[0] - across / 2), y: pyRound(centre[1] - down / 2), width: pyRound(across), height: pyRound(down) };
  const picture = {
    crop: { x: 0, y: 0, width: raster[0], height: raster[1] },
    item_size: raster,
    width,
    height,
    centre,
    rotation: transform.rotation,
    flip_h: false,
    flip_v: false,
    opacity: transform.opacity,
    bounds,
    radius: 0.0,
    border: null,
    shadow: null,
    motion: {},
    unscaled: null,
  } as unknown as Picture;
  return withMotion(picture, (layer.keys ?? {}) as Keys, start, [layout.width, layout.height]);
}

// What holds `area` once scaled and turned by `transform` about `centre`, moved to `to` (planner._turned_box).
export function turnedBox(area: Box, centre: [number, number], transform: Transform, to: [number, number] | null = null): Box {
  const angle = (transform.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const u = (area.x + area.width / 2 - centre[0]) * transform.scale;
  const v = (area.y + area.height / 2 - centre[1]) * transform.scale;
  let [x, y] = to ?? centre;
  [x, y] = [x + u * cos - v * sin, y + u * sin + v * cos];
  const [across, down] = turnedSize(area.width * transform.scale, area.height * transform.scale, transform.rotation);
  return { x: pyRound(x - across / 2), y: pyRound(y - down / 2), width: pyRound(across), height: pyRound(down) };
}

// What holds a picture layer's area at `time` seconds into the Clip (planner.bounds_at).
export function boundsAt(event: PictureLayer, time: number, frame: [number, number]): Box {
  const picture = event.picture as Picture & { motion: Keys; unscaled: [number, number] | null };
  if (!picture.motion || !Object.keys(picture.motion).length || picture.unscaled === null) return event.bounds;
  const drawn = pictureAt(picture, time, frame) as Picture & { width: number; rotation: number; centre: [number, number] };
  const scale = "scale" in picture.motion ? drawn.width / picture.unscaled[0] : event.layer.transform.scale;
  return turnedBox(event.area, picture.centre as [number, number], { ...event.layer.transform, scale, rotation: drawn.rotation }, drawn.centre);
}

// The Face a Text Layer in the Face `faceId` sets `char` in: its own, the fallback, or null
// (planner._run_face). The phone hasn't got the fallback Face's file: without it, only the layer's own.
export function runFace(char: string, faceId: string): string | null {
  for (const face of [faceId, FALLBACK_FACE]) {
    if (face === FALLBACK_FACE && face !== faceId && !hasMetrics(face)) continue;
    if (fontHas(fontMetrics(face), char)) return face;
  }
  return null;
}

// `line` split into runs by Face and emoji, not yet placed (planner.text_runs).
export function textRuns(line: string, faceId: string): TextRun[] {
  const kept: [string, string | null][] = [];
  for (const [text, emoji] of clusters(line)) {
    const image = emoji ? imageOf(text) : null;
    if (isSpace(text)) {
      if (kept.length && kept[kept.length - 1][0] !== " ") kept.push([" ", null]);
    } else if (image !== null || (!emoji && runFace(text, faceId))) {
      kept.push([text, image]);
    }
  }
  if (kept.length && kept[kept.length - 1][0] === " ") kept.pop();
  const runs: TextRun[] = [];
  for (const [text, image] of kept) {
    const last = runs.length ? runs[runs.length - 1] : null;
    if (image !== null) {
      runs.push(textRun(text, faceId, image));
      continue;
    }
    let face: string | null;
    if (last !== null && text === " " && fontHas(fontMetrics(last.face), text)) face = last.face;
    else face = runFace(text, faceId);
    if (face === null) continue;
    if (last !== null && last.face === face && (last.image === null || text === " ")) runs[runs.length - 1] = { ...last, text: last.text + text };
    else runs.push(textRun(text, face));
  }
  return runs;
}

// How wide a line of `runs` is at font `size` (planner.runs_width).
export function runsWidth(runs: TextRun[], size: number, tracking = 0.0): number {
  let width = 0;
  for (const run of runs) width += runWidth(run, run.text, size);
  let count = 0;
  for (const run of runs) count += characterCount(run, run.text);
  return tracking && count ? width + tracking * (count - 1) : width;
}

// A line of `runs` set at font `size` from `left` (planner.placed_runs).
export function placedRuns(runs: TextRun[], left: number, size: number, tracking = 0.0): TextRun[] {
  const placed: TextRun[] = [];
  let x = left;
  for (const run of runs) {
    const drawn = rstrip(run.text);
    placed.push({ ...run, text: drawn, x: pyRound(x, 4), width: pyRound(runWidth(run, drawn, size, tracking), 4) });
    x += runWidth(run, run.text, size, tracking) + tracking;
  }
  return placed;
}

// How wide `text` of `run` is at font `size` (planner._run_width).
export function runWidth(run: TextRun, text: string, size: number, tracking = 0.0): number {
  const metrics = fontMetrics(run.face);
  if (run.image === null) return fontMetricsWidth(metrics, text, size, tracking);
  const spaces = chars(text).slice(pyLen(rstrip(text))).join("");
  return emojiSize(run.face, size) + fontMetricsWidth(metrics, spaces, size) + tracking * pyLen(spaces);
}

// How many characters `text` of `run` counts for tracking (planner._character_count).
export const characterCount = (run: TextRun, text: string): number => (run.image === null ? pyLen(text) : 1 + pyLen(text) - pyLen(rstrip(text)));

// How wide an emoji is on a line of the Face `faceId` set at `size`: 1 em of it.
export function emojiSize(faceId: string, size: number): number {
  const metrics = fontMetrics(faceId);
  return (size * metrics.em) / metrics.units;
}

// Where the emoji run `run` is drawn on a line set at `size` with its baseline at `baseline`.
export function emojiSquare(run: TextRun, baseline: number, size: number): [number, number, number] {
  const metrics = fontMetrics(run.face);
  const middle = baseline - ((metrics.cap_height / metrics.units) * size) / 2;
  return [run.x, middle - run.width / 2, run.width];
}

// ---- The hook ----

export interface HookKicker {
  text: string;
  size: number;
  box: Box;
  anchor: [number, number];
}

export interface HookEvent {
  lines: string[];
  start: number;
  end: number;
  area: Box;
  size: number;
  anchors: [number, number][];
  boxes: Box[];
  emphasis: [number, number][][];
  kicker: HookKicker | null;
  panel: Box | null;
  quote: Box | null;
}

// How the hook `text` is set in `style` on `canvas`: its lines and their font size (planner.fit_hook).
export function fitHook(text: string, style: HookStyle = HOOK_STYLE, options: { canvas: Canvas }): [string[], number] {
  const { canvas } = options;
  const words = hookWords(text, style.uppercase).map(([word]) => word);
  if (!words.length) return [[], style.size];
  const metrics = fontMetrics(style.font);
  const tracking = style.tracking;
  const own = style.padding_x !== null && style.shape !== "none";
  const [room, padding] = own ? [kickerWidest(canvas), 2 * (style.padding_x! + hookBorder(style))] : [hookWidth(canvas), 0.0];
  const widest = (lines: string[]) => Math.max(...lines.map((line) => fontMetricsWidth(metrics, line, style.size, tracking)));
  let lines: string[] = [];
  for (let count = 1; count <= Math.min(style.max_lines, words.length); count++) {
    lines = balanced(words, count, metrics, (tracking * metrics.units) / style.size);
    if (widest(lines) + padding <= room) return [lines, style.size];
  }
  const size = Math.min(
    ...lines.map((line) => (style.size * (room - tracking * (pyLen(line) - 1))) / (fontMetricsWidth(metrics, line, style.size) + padding)),
  );
  return [lines, Math.max(Math.floor(size * 10) / 10, MIN_SIZE)];
}

// How wide the hook's box's border is drawn (an int).
export const hookBorder = (style: HookStyle): number => (style.shape !== "none" && style.box_opacity > 0 ? style.border : 0);

// The hook's box padding across and down at `size` (planner._hook_padding).
export function hookPadding(style: HookStyle, size: number): [number, number] {
  const own: [number, number] = style.shape === "strips" ? [STRIP_PAD_X * size, STRIP_PAD_Y * size] : [HOOK_PAD_X, HOOK_PAD_Y];
  if (style.shape === "none") return own;
  const scale = size / style.size;
  const border = hookBorder(style);
  return [
    (style.padding_x === null ? own[0] : style.padding_x * scale) + border,
    (style.padding_y === null ? own[1] : style.padding_y * scale) + border,
  ];
}

// `text` with its emoji left out and its whitespace collapsed.
export const withoutEmoji = (text: string): string => split(chars(text).filter((char) => !isEmoji(char)).join("")).join(" ");

// The hook `text`'s words as shown, each with which of its characters are emphasised (planner._hook_words).
export function hookWords(text: string, uppercase: boolean): [string, boolean[]][] {
  const all = chars(text);
  const stars = all.flatMap((char, i) => (char === "*" ? [i] : []));
  const marks = new Set(stars.slice(0, Math.floor(stars.length / 2) * 2));
  const shown: [string, boolean][] = [];
  let inside = false;
  all.forEach((char, i) => {
    if (marks.has(i)) inside = !inside;
    else if (!isEmoji(char)) for (const each of uppercase ? char.toUpperCase() : char) shown.push([each, inside]);
  });
  const words: [string, boolean[]][] = [];
  let word: [string, boolean][] = [];
  for (const [char, emphasised] of [...shown, [" ", false] as [string, boolean]]) {
    if (isSpaceChar(char)) {
      if (word.length) words.push([word.map(([c]) => c).join(""), word.map(([, e]) => e)]);
      word = [];
    } else word.push([char, emphasised]);
  }
  return words;
}

// The emphasised runs of a line of `words`, as [start, end) ranges of its characters (planner._emphasis).
export function emphasisOf(words: [string, boolean[]][]): [number, number][] {
  const flags = words.flatMap(([, word], i) => [...(i ? [false] : []), ...word]);
  for (let i = 1; i < flags.length - 1; i++) flags[i] = flags[i] || (flags[i - 1] && flags[i + 1]);
  const spans: [number, number][] = [];
  let start: number | null = null;
  [...flags, false].forEach((flag, i) => {
    if (flag && start === null) start = i;
    else if (!flag && start !== null) {
      spans.push([start, i]);
      start = null;
    }
  });
  return spans;
}

// `words` on `count` lines, broken where the widest line is narrowest (planner._balanced).
export function balanced(words: string[], count: number, metrics: FontMetrics, tracking = 0.0): string[] {
  const advance = (char: string) => metrics.advances.get(char.codePointAt(0)!) ?? metrics.units;
  const space = advance(" ") + tracking;
  const ends: number[] = [0];
  for (const word of words) {
    let sum = 0;
    for (const char of word) sum += advance(char) + tracking;
    ends.push(ends[ends.length - 1] + sum);
  }
  const units = (i: number, j: number) => ends[j] - ends[i] + (j - i - 1) * space - tracking;
  const best: Map<number, [number, number]>[] = [new Map()];
  for (let j = 1; j <= words.length; j++) best[0].set(j, [units(0, j), 0]);
  for (let k = 2; k <= count; k++) {
    const before = best[best.length - 1];
    const next = new Map<number, [number, number]>();
    for (let j = k; j <= words.length; j++) {
      let chosen: [number, number] | null = null;
      for (let i = k - 1; i < j; i++) {
        const option: [number, number] = [Math.max(before.get(i)![0], units(i, j)), i];
        if (chosen === null || option[0] < chosen[0]) chosen = option;
      }
      next.set(j, chosen!);
    }
    best.push(next);
  }
  const lines: string[] = [];
  let j = words.length;
  for (let k = count; k > 0; k--) {
    const i = best[k - 1].get(j)![1];
    lines.unshift(words.slice(i, j).join(" "));
    j = i;
  }
  return lines;
}

const shifted = (box: Box, dx: number): Box => (dx ? { x: box.x + dx, y: box.y, width: box.width, height: box.height } : box);

// The hook `text` from `start` for `secs` seconds of the Clip, which lasts `duration` (planner._hook);
// null when it is blank or would start at or after the Clip's end.
export function hook(
  text: string,
  duration: number,
  style: HookStyle,
  canvas: Canvas,
  start = 0.0,
  secs: number = HOOK_SECS,
  kicker = "",
): HookEvent | null {
  const [lines, size] = fitHook(text, style, { canvas });
  start = pyRound(Math.max(start, 0.0), 3);
  if (!lines.length || start >= duration) return null;
  let words = hookWords(text, style.uppercase);
  const emphasis: [number, number][][] = [];
  for (const line of lines) {
    const count = split(line).length;
    emphasis.push(emphasisOf(words.slice(0, count)));
    words = words.slice(count);
  }
  const metrics = fontMetrics(style.font);
  const capsAt = (baseline: number, at: number) => baseline - (metrics.cap_height / metrics.units) * at;
  const widths = lines.map((line) => fontMetricsWidth(metrics, line, size, style.tracking));
  const left = style.align === "left";
  let [padX, padY] = hookPadding(style, size);
  const badge = style.quote ? pyRound(QUOTE_SCALE * size) : 0;
  const onTop = Boolean(badge) && style.quote_place === "top";
  if (onTop && style.shape !== "none") padY = Math.max(padY, badge / 2 + QUOTE_CLEARANCE * size);
  let width: number;
  let height: number;
  let boxes: Box[];
  let anchors: (x: number, y: number) => [number, number][];
  if (style.shape === "strips") {
    const stripHeight = Math.ceil(fontMetricsLettersHeight(metrics, size) + 2 * padY);
    const pitch = Math.max(stripHeight + pyRound(STRIP_GAP * size) + pyRound((style.line_height - HOOK_LEADING) * size), stripHeight);
    const strips = widths.map((line) => Math.ceil(line + 2 * padX));
    width = Math.max(...strips);
    height = (lines.length - 1) * pitch + stripHeight;
    const offsets = strips.map((strip) => (left ? 0 : Math.floor((width - strip) / 2)));
    boxes = strips.map((strip, i) => ({ x: offsets[i], y: i * pitch, width: strip, height: stripHeight }));
    const placedBoxes = boxes;
    const pad = padY;
    anchors = (x, y) => placedBoxes.map((box) => [x + box.x + box.width / 2, y + box.y + pad + (metrics.cap_height / metrics.units) * size]);
  } else {
    width = Math.ceil(Math.max(...widths) + 2 * padX);
    const letters = fontMetricsLettersHeight(metrics, size) + (lines.length - 1) * style.line_height * size;
    height = Math.ceil(letters + 2 * padY);
    boxes = style.shape === "block" ? [{ x: 0, y: 0, width, height }] : [];
    const [px, py] = [padX, padY];
    // As the backend's closure: `width` as it is when called (a Kicker widens it).
    anchors = (x, y) =>
      widths.map((line, i) => [
        left ? x + px + line / 2 : x + width / 2,
        y + py + (metrics.cap_height / metrics.units + i * style.line_height) * size,
      ]);
  }
  let linesX = 0;
  let linesY = 0;
  const linesHeight = height;
  const pill = kickerPill(kicker, size, style, canvas);
  let pillX = 0;
  if (pill !== null) {
    linesY = pill.height + pyRound(KICKER_GAP * size);
    let fullWidth: number;
    if (left) {
      pillX = Math.min(style.shape === "none" ? HOOK_PAD_X : 0, Math.max(0, kickerWidest(canvas) - pill.width));
      fullWidth = Math.max(width, pillX + pill.width);
    } else {
      fullWidth = Math.max(width, pill.width);
      pillX = Math.floor((fullWidth - pill.width) / 2);
      linesX = Math.floor((fullWidth - width) / 2);
    }
    width = fullWidth;
  }
  const [boxPadX, boxPadY] = style.shape === "none" ? [0, 0] : [padX, padY];
  const insetX = Math.floor(QUOTE_INSET * boxPadX);
  const insetY = Math.floor(QUOTE_INSET * boxPadY);
  if (badge) linesY += onTop && boxes.length ? Math.floor(badge / 2) : badge - insetY;
  height = linesY + linesHeight;
  const safe = canvas.safe_area;
  let top: number;
  if (style.position === "top") top = safe.y;
  else if (style.position === "middle") top = Math.floor((canvas.height - height) / 2);
  else if (style.position === "bottom") top = safe.y + safe.height - height;
  else top = Math.min(Math.max(canvasYFromReference(canvas, style.y), safe.y), canvasHookBottom(canvas) - height);
  let area: Box = { x: Math.floor((canvas.width - width) / 2), y: top, width, height };
  let placed: HookKicker | null = null;
  if (pill !== null) {
    const box: Box = { x: area.x + pillX, y: area.y, width: pill.width, height: pill.height };
    const baseline = box.y + pill.pad_y + (metrics.cap_height / metrics.units) * pill.size;
    placed = { text: pill.text, size: pill.size, box, anchor: [box.x + box.width / 2, baseline] };
  }
  const placedAnchors = anchors(area.x + linesX, area.y + linesY);
  const placedBoxes = boxes.map((box) => ({ x: area.x + linesX + box.x, y: area.y + linesY + box.y, width: box.width, height: box.height }));
  let quote: Box | null = null;
  if (badge) {
    if (onTop && placedBoxes.length) {
      const first = placedBoxes[0];
      quote = { x: first.x + Math.floor((first.width - badge) / 2), y: first.y - Math.floor(badge / 2), width: badge, height: badge };
    } else if (onTop) {
      const [x, baseline] = placedAnchors[0];
      const caps = capsAt(baseline, size);
      quote = { x: Math.floor(x - badge / 2), y: Math.floor(caps) - badge, width: badge, height: badge };
    } else {
      let cornerX: number;
      let cornerY: number;
      if (placedBoxes.length) [cornerX, cornerY] = [placedBoxes[0].x, placedBoxes[0].y];
      else {
        const [x, baseline] = placedAnchors[0];
        [cornerX, cornerY] = [x - widths[0] / 2, capsAt(baseline, size)];
      }
      quote = { x: Math.floor(cornerX) + insetX - badge, y: Math.floor(cornerY) + insetY - badge, width: badge, height: badge };
    }
    const leftEdge = Math.min(area.x, quote.x);
    const rightEdge = Math.max(area.x + area.width, quote.x + quote.width);
    area = { x: leftEdge, y: area.y, width: rightEdge - leftEdge, height: area.height };
  }
  let panel: Box | null = null;
  if (style.panel && placedBoxes.length && style.box_opacity > 0) {
    const panelTop = Math.floor((placedBoxes[0].y + placedBoxes[placedBoxes.length - 1].y + placedBoxes[placedBoxes.length - 1].height) / 2);
    panel = { x: 0, y: panelTop, width: canvas.width, height: canvas.height - panelTop };
  }
  const dx =
    style.x === null
      ? 0
      : Math.min(Math.max(Math.floor((2 * canvasXFromReference(canvas, style.x) - area.width) / 2), 0), canvas.width - area.width) - area.x;
  if (dx && placed !== null) placed = { ...placed, box: shifted(placed.box, dx), anchor: [placed.anchor[0] + dx, placed.anchor[1]] };
  return {
    lines,
    start,
    end: pyRound(Math.min(start + secs, duration), 3),
    area: shifted(area, dx),
    size,
    anchors: placedAnchors.map(([x, y]) => [x + dx, y]),
    boxes: placedBoxes.map((box) => shifted(box, dx)),
    emphasis,
    kicker: placed,
    panel,
    quote: quote && shifted(quote, dx),
  };
}

interface KickerPill {
  text: string;
  size: number;
  width: number;
  height: number;
  pad_y: number;
}

// The Kicker `text` over a hook set at `size` (planner._kicker_pill); null when it is blank.
export function kickerPill(text: string, size: number, style: HookStyle, canvas: Canvas): KickerPill | null {
  const widest = kickerWidest(canvas);
  text = withoutEmoji(text);
  if (style.uppercase) text = text.toUpperCase();
  if (!text) return null;
  const metrics = fontMetrics(style.font);
  let pillSize = KICKER_SCALE * size;
  const padded = fontMetricsWidth(metrics, text, pillSize) + 2 * KICKER_PAD_X * pillSize;
  if (padded > widest) pillSize = Math.floor(((pillSize * widest) / padded) * 10) / 10;
  const padY = KICKER_PAD_Y * pillSize;
  const width = Math.ceil(fontMetricsWidth(metrics, text, pillSize) + 2 * KICKER_PAD_X * pillSize);
  const height = Math.ceil(fontMetricsLettersHeight(metrics, pillSize) + 2 * padY);
  return { text, size: pillSize, width, height, pad_y: padY };
}

// ---- Captions ----

export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}

export interface CueKey {
  at: number;
  media: string | null;
}

export interface Cue {
  start: number;
  end: number;
  lines: CaptionWord[][];
  plain: string[];
  area: Box;
  size: number;
  key: CueKey;
  edited: boolean;
  joinable: boolean;
  needs_join: boolean;
  low: number;
  high: number;
  speed: number;
  word_ats: number[];
  cue_edit_ats: (number | null)[];
}

// Cue.words: its Words, line after line.
export const cueWords = (cue: Cue): CaptionWord[] => cue.lines.flat();
// Cue.text: its lines, one under the other.
export const cueText = (cue: Cue): string => cue.lines.map((line) => line.map((word) => word.text).join(" ")).join("\n");

// A Word as captions show it (planner._Spoken).
interface Spoken {
  text: string;
  start: number;
  end: number;
  ends_sentence: boolean;
  breaks_before: boolean;
  plain: string;
  key: CueKey;
  cue_edit: CueEdit | null;
  cue_edit_index: number;
}

// Anything keyed to a Word as a Word Edit is (TimelineKeyed).
export interface TimelineKeyed {
  at: number;
  media?: string | null;
}

// Each Word's Word Edit or Cue Edit, or null (planner.match_edits).
export function matchEdits<K extends TimelineKeyed>(
  words: readonly { start: number; end: number }[],
  edits: readonly K[],
  timelines: readonly (string | null)[] | null = null,
): (K | null)[] {
  const matched: (K | null)[] = words.map(() => null);
  for (const edit of edits) {
    let best: number | null = null;
    let distance = WORD_EDIT_REACH_SECS;
    for (let i = 0; i < words.length; i++) {
      if (timelines !== null && timelines[i] !== (edit.media ?? null)) continue;
      const word = words[i];
      const gap = Math.max(word.start - edit.at, edit.at - word.end, 0.0);
      if (gap < distance) {
        best = i;
        distance = gap;
      }
      if (gap === 0) break;
    }
    if (best !== null) matched[best] = edit;
  }
  return matched;
}

// What `captions` needs of a Scene: where it starts, its Layout and its panels' areas.
export interface CaptionScene {
  start: number;
  layout: string;
  panels: { area: Box }[];
}

// The Cues of `words` over the Clip (planner._captions), and the places of the Cue Edits whose Word is
// shown. `cueEdits` are [place, edit] pairs.
export function captions(
  words: readonly Word[],
  scenes: readonly CaptionScene[],
  duration: number,
  style: CaptionStyle,
  edits: readonly WordEdit[],
  cuts: number[] | null = null,
  at: CueKey[] | null = null,
  cueEdits: [number, CueEdit][] | null = null,
  speeds: number[] | null = null,
  givenAts: number[] | null = null,
  options: { canvas: Canvas },
): [Cue[], Set<number>] {
  const { canvas } = options;
  const cutList = cuts ?? [];
  const retimes = cueEdits ?? [];
  const named: Map<number, number> = givenAts !== null ? new Map(givenAts.map((value, i) => [i, value])) : new Map(retimes.map(([i, edit]) => [i, edit.at]));
  const keys = at ?? words.map((word) => ({ at: pyRound((word.start + word.end) / 2, 3), media: null }));
  const heard = words.map((word, i) => [word, keys[i]] as [Word, CueKey]).sort((a, b) => a[0].start - b[0].start);
  const ordered = heard.map(([word]) => word);
  const timelines = heard.map(([, key]) => key.media ?? null);
  const retimed = matchEdits(ordered, retimes.map(([, edit]) => edit), timelines);
  const places = new Map<CueEdit, number>(retimes.map(([i, edit]) => [edit, i]));
  const wordEdits = matchEdits(ordered, edits, timelines);
  const spoken: Spoken[] = [];
  heard.forEach(([word, key], index) => {
    const edit = wordEdits[index];
    const retime = retimed[index];
    const given = edit !== null && edit.text !== null && edit.text !== undefined ? edit.text : word.text;
    const [text, endsSentence] = captionText(given, style.uppercase);
    const middle = (word.start + word.end) / 2;
    if (text && 0 <= middle && middle < duration) {
      spoken.push({
        text,
        start: Math.max(word.start, 0.0),
        end: Math.min(Math.max(word.end, word.start), duration),
        ends_sentence: endsSentence,
        breaks_before: edit !== null && edit.break_before,
        plain: strip(given),
        key,
        cue_edit: retime,
        cue_edit_index: retime !== null ? places.get(retime)! : -1,
      });
    }
  });

  const areas = scenes.map((scene) => captionArea(style, scene, canvas));
  const moves = scenes.slice(1).flatMap((scene, i) => (sameBox(areas[i + 1], areas[i]) ? [] : [scene.start]));
  const areaAt = (time: number): Box => {
    for (let i = scenes.length - 1; i >= 0; i--) if (scenes[i].start <= time || i === 0) return areas[i];
    throw new Error("No Scene");
  };
  const parted = (before: Spoken[], word: Spoken) =>
    !sameBox(areaAt(word.start), areaAt(before[0].start)) || cutList.some((cut) => before[0].start < cut && cut <= word.start);
  const held = (cue: Spoken[], word: Spoken) =>
    word.end - cue[0].start > style.max_secs || word.start - cue[cue.length - 1].end >= style.pause_secs || cue[cue.length - 1].ends_sentence;

  const cues: Spoken[][] = [];
  for (const word of spoken) {
    const cue = cues.length ? cues[cues.length - 1] : null;
    const join = word.cue_edit !== null && word.cue_edit.join;
    if (cue !== null && join && fits([...cue, word], style) && !parted(cue, word)) cue.push(word);
    else if (cue === null || word.cue_edit !== null || !fits([...cue, word], style) || held(cue, word) || parted(cue, word)) cues.push([word]);
    else cue.push(word);
  }

  const bounds = [0.0, ...cutList, duration];
  const segmentIndex = (cue: Spoken[]): number => {
    for (let i = 0; i < bounds.length - 1; i++) if (cue[0].start < bounds[i + 1] || i === bounds.length - 2) return i;
    throw new Error("No Segment");
  };
  const segmentOf = (cue: Spoken[]): [number, number] => {
    const i = segmentIndex(cue);
    return [bounds[i], bounds[i + 1]];
  };

  const reaches: number[] = cues.map(() => 0.0);
  for (let i = cues.length - 1; i >= 0; i--) {
    const first = cues[i][0].start;
    const edit = cues[i][0].cue_edit;
    if (edit === null || edit.join) {
      reaches[i] = first;
      continue;
    }
    const [low, high] = segmentOf(cues[i]);
    const top = (i + 1 < cues.length ? Math.min(high, reaches[i + 1]) : high) - CAPTION_MIN_SECS;
    if (first <= top) reaches[i] = Math.min(Math.max(first + edit.shift + edit.start_delta, first), top);
    else reaches[i] = Math.min(first, Math.max(top, low, i ? cues[i - 1][0].start + CAPTION_MIN_SECS : low));
  }

  const metrics = fontMetrics(style.font);
  const events: Cue[] = [];
  let shownEnd = 0.0;
  cues.forEach((cue, i) => {
    let start = cue[0].start;
    const longest = Math.max(cue[0].start + style.max_secs, ...cue.slice(1).filter((word) => word.cue_edit !== null).map((word) => word.end));
    let end = Math.min(cue[cue.length - 1].end + CAPTION_LINGER_SECS, longest, duration);
    if (i + 1 < cues.length) end = Math.min(end, reaches[i + 1]);
    const lastEnd = cue[cue.length - 1].end;
    end = Math.min(end, ...[...moves, ...cutList].filter((time) => lastEnd <= time && time < end));
    let edit = cue[0].cue_edit;
    let shift = 0.0;
    if (edit !== null && edit.join) edit = null;
    const part = segmentOf(cue);
    const low = Math.max(part[0], shownEnd);
    const high = i + 1 < cues.length ? Math.min(part[1], reaches[i + 1]) : part[1];
    if (edit !== null) {
      shift = edit.shift;
      start = Math.min(Math.max(start + shift + edit.start_delta, low), high - CAPTION_MIN_SECS);
      end = Math.min(Math.max(end + shift + edit.end_delta, start + CAPTION_MIN_SECS), high);
      start = Math.max(start, low);
    }
    if (end <= start) return;
    shownEnd = end;
    const lines = linesOf(cue, style) ?? [cue];
    const texts = lines.map((line) => line.map((word) => word.text).join(" "));
    let widest = texts[0];
    let widestWidth = fontMetricsWidth(metrics, widest, style.size, style.tracking);
    for (const each of texts.slice(1)) {
      const width = fontMetricsWidth(metrics, each, style.size, style.tracking);
      if (width > widestWidth) [widest, widestWidth] = [each, width];
    }
    const starts = cue.map((word) => Math.min(Math.max(word.start + shift, start), end));
    starts[0] = start;
    const offs = [...starts.slice(1), end];
    let n = 0;
    const highlights = lines.map((line) =>
      line.map((word) => {
        const timed: [Spoken, number, number] = [word, starts[n], offs[n]];
        n += 1;
        return timed;
      }),
    );
    const placed = edit !== null && edit.y !== null && edit.y !== undefined;
    const edges = [start, ...moves.filter((time) => start < time && time < end && !placed), end];
    const parts: [number, number, Box][] = edges.slice(0, -1).map((a, k) => [a, edges[k + 1], areaAt(a)]);
    while (parts.length > 1) {
      const short = parts.findIndex(([a, b]) => b - a < CAPTION_MIN_SECS);
      if (short === -1) break;
      if (short + 1 < parts.length) parts[short + 1][0] = parts[short][0];
      else parts[short - 1][1] = parts[short][1];
      parts.splice(short, 1);
    }
    const joined = i > 0 ? [...cues[i - 1], { ...cue[0], breaks_before: false }, ...cue.slice(1)] : [];
    const joinable = i > 0 && !parted(cues[i - 1], cue[0]) && fits(joined, style);
    const needsJoin = i > 0 && held(cues[i - 1], cue[0]);
    const x =
      edit !== null && edit.x !== null && edit.x !== undefined ? edit.x : style.x === null ? null : canvasXFromReference(canvas, style.x);
    const scale = edit !== null && edit.scale !== null && edit.scale !== undefined ? edit.scale : 1.0;
    for (const [a, b, shownArea] of parts) {
      const area = placed ? customCaptionArea(edit!.y as number, canvas) : shownArea;
      const size = captionSize(widest, area, style, scale);
      events.push({
        start: pyRound(a, 3),
        end: pyRound(b, 3),
        lines: highlights.map((line) =>
          line.map(([word, on, off]) => ({ text: word.text, start: pyRound(Math.min(Math.max(on, a), b), 3), end: pyRound(Math.min(Math.max(off, a), b), 3) })),
        ),
        plain: lines.map((line) => line.map((word) => word.plain).join(" ")),
        area: captionPlaced(widest, captionBox(area, lines.length, size), size, style, x, canvas),
        size,
        key: cue[0].key,
        edited: edit !== null,
        joinable,
        needs_join: needsJoin,
        low: pyRound(low, 3),
        high: pyRound(high, 3),
        speed: speeds && speeds.length ? speeds[segmentIndex(cue)] : 1.0,
        word_ats: cue.map((word) => word.key.at),
        cue_edit_ats: cue.map((word) => (word.cue_edit !== null ? (named.get(word.cue_edit_index) ?? null) : null)),
      });
    }
  });
  return [events, new Set(spoken.filter((word) => word.cue_edit !== null).map((word) => word.cue_edit_index))];
}

// Whether `words` fit the style's line limits as one Cue (planner._fits).
const fits = (words: Spoken[], style: CaptionStyle): boolean => linesOf(words, style) !== null;

// `words` as a Cue's lines (planner._lines); null when even max_lines lines don't fit.
function linesOf<W extends { text: string; breaks_before: boolean }>(words: W[], style: CaptionStyle): W[][] | null {
  const starts = new Set(words.flatMap((word, i) => (word.breaks_before && i ? [i] : [])));
  const lengths: [number, number, number][] = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= words.length; j++) {
      if ((j - 1 > i && starts.has(j - 1)) || (style.max_words !== null && j - i > style.max_words)) break;
      const length = captionLength(words.slice(i, j).map((word) => word.text).join(" "), style);
      if (j - i > 1 && length > style.max_chars) break;
      lengths.push([i, j, length]);
    }
  }
  const n = words.length;
  const best: Map<number, [number, number]>[] = [new Map(lengths.filter(([i]) => i === 0).map(([, j, length]) => [j, [length, 0]]))];
  for (let k = 1; k < style.max_lines; k++) {
    const last = best[best.length - 1];
    if (last.has(n)) break;
    const more = new Map<number, [number, number]>();
    for (const [i, j, length] of lengths) {
      const before = last.get(i);
      if (before === undefined) continue;
      const option: [number, number] = [Math.max(before[0], length), i];
      const was = more.get(j);
      if (was === undefined || option[0] < was[0] || (option[0] === was[0] && option[1] < was[1])) more.set(j, option);
    }
    best.push(more);
  }
  if (!best[best.length - 1].has(n)) return null;
  const lines: W[][] = [];
  let j = n;
  for (let k = best.length - 1; k >= 0; k--) {
    const i = best[k].get(j)![1];
    lines.unshift(words.slice(i, j));
    j = i;
  }
  return lines;
}

// `area`, as tall as `count` lines set at `size` when they are taller than it (planner._caption_box).
export function captionBox(area: Box, count: number, size: number): Box {
  const height = 2 * Math.ceil((count * size) / 2);
  if (height <= area.height) return area;
  return { ...area, y: pyRound(area.y + area.height / 2 - height / 2), height };
}

// How many characters a caption line counts for against max_chars (planner._caption_length).
export function captionLength(text: string, style: CaptionStyle): number {
  if (!style.tracking) return pyLen(text);
  const metrics = fontMetrics(style.font);
  return (pyLen(text) * fontMetricsWidth(metrics, text, style.size, style.tracking)) / fontMetricsWidth(metrics, text, style.size);
}

// `area` moved to have its middle at `x`, kept in the frame (planner._caption_placed).
export function captionPlaced(text: string, area: Box, size: number, style: CaptionStyle, x: number | null, canvas: Canvas): Box {
  if (x === null) return area;
  const half = (fontMetricsWidth(fontMetrics(style.font), text, size, style.tracking) + 2 * style.outline) / 2;
  const centre = Math.min(Math.max(x, half), canvas.width - half);
  return shifted(area, pyRound(centre - area.width / 2) - area.x);
}

// Where a caption line is centred on `canvas` in `scene` (planner._caption_area).
export function captionArea(style: CaptionStyle, scene: CaptionScene, canvas: Canvas): Box {
  switch (style.position) {
    case "auto": {
      if (scene.layout === "split" && canvasStacked(canvas)) return canvasSplitCaptions(canvas, scene.panels.length);
      if (scene.layout === "blur") {
        const below = canvasCaptionsBelow(canvas, scene.panels[scene.panels.length - 1].area);
        if (below !== null) return below;
      }
      return canvasLowerCaptions(canvas);
    }
    case "top":
      return canvasTopCaptions(canvas);
    case "middle":
      return canvasSeamCaptions(canvas);
    case "bottom":
      return canvasLowerCaptions(canvas);
    case "custom":
      return customCaptionArea(canvasYFromReference(canvas, style.y), canvas);
  }
}

// Where a caption line centred at height `y` goes, kept inside the Safe Area (planner._custom_caption_area).
export function customCaptionArea(y: number, canvas: Canvas): Box {
  const lower = canvasLowerCaptions(canvas);
  const safe = canvas.safe_area;
  const half = Math.floor(lower.height / 2);
  const centre = Math.min(Math.max(pyRound(y), safe.y + half), safe.y + safe.height - half);
  return { ...lower, y: centre - half };
}

// The font size for a caption line (planner._caption_size).
export function captionSize(text: string, area: Box, style: CaptionStyle, scale = 1.0): number {
  const outline = style.outline;
  const tracking = style.tracking * (pyLen(text) - 1);
  const wanted = pyRound(style.size * scale, 1);
  const width = fontMetricsWidth(fontMetrics(style.font), text, wanted) + tracking + 2 * outline;
  if (width <= area.width) return wanted;
  const size = Math.floor((((wanted * (area.width - 2 * outline - tracking)) / (width - 2 * outline - tracking)) * 10)) / 10;
  return Math.max(size, MIN_SIZE);
}

const PUNCTUATION = /^\p{P}$/u;

// A Word as captions show it, and whether it ends a sentence (planner._caption_text).
export function captionText(text: string, uppercase = true): [string, boolean] {
  const punctuation = (char: string) => PUNCTUATION.test(char) && !SIGNS.includes(char);
  const shown = chars(withoutEmoji(text));
  let first = 0;
  let last = shown.length;
  while (first < last && punctuation(shown[first])) first += 1;
  while (last > first && punctuation(shown[last - 1])) last -= 1;
  const tail = shown.slice(last);
  const endsSentence = tail.some((char) => ".?!\u2026".includes(char));
  const marks = tail.filter((char) => "?!".includes(char)).join("");
  const kept = shown.slice(first, last).join("") + marks;
  return [first < last ? (uppercase ? kept.toUpperCase() : kept) : "", endsSentence];
}
