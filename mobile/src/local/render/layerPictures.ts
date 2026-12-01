// Picture layers' pictures (backend/app/layer_pictures.py): a Text Layer's or a Shape's layout
// (plannerText.ts's TextLayout, ShapeLayout) drawn once by libass onto a transparent picture, which
// the render lays over the Clip and the preview shows as it is. The script is drawn twice in one
// ffmpeg run, over black and over white, and the straight alpha is recovered from the difference
// (`matted`), as the server does with numpy; here over typed arrays, ffmpeg writing the raw pixels
// to a file (the phone's ffmpeg has no pipe) and the PNG written by ffmpeg from raw RGBA.
//
// Emoji: the phone ships no emoji images, so a run never has one (app/emoji.py's `image_of` is None
// without its image) and nothing is pasted, as on a server without them.

import type { Shape, ShapeStyle, TextLayer } from "@/shared/api";

import {
  assAlpha,
  assFilter,
  assText,
  movedDrawing,
  reversedDrawing,
  roundedBox,
  shadowTags,
  spacing,
  styleColour,
  tagColour,
  tracked,
} from "./ass.ts";
import { canvasFor } from "./canvas.ts";
import { lastLines } from "./derived.ts";
import { facePath, findFace, fontMetrics } from "./fonts.ts";
import { joinPath, renderIo, stem, suffix } from "./io.ts";
import { ffmpegRunner } from "../native/ffmpeg.ts";
import { fixed, fmtG, pyRound } from "./py.ts";
import {
  isTextLayout,
  pictureLayoutFaces,
  pictureLayoutName,
  pictureLayoutRaster,
  shapeEvent,
  textEvent,
  type PictureLayout,
  type ShapeLayout,
  type TextLayout,
} from "./plannerText.ts";

// In a Job's directory.
export const PICTURES_DIR = "layer-pictures";
// Where they were kept when only Text Layers had them: removed whole by the Job's sweep.
export const OLD_PICTURES_DIR = "texts";

// What pictures being made are writing now, which the sweep leaves.
const writing = new Set<string>();

// The picture of `layout` in `folder`: made now if it isn't there yet.
export async function makePicture(layout: PictureLayout, folder: string): Promise<string> {
  const io = renderIo();
  const target = joinPath(folder, pictureLayoutName(layout));
  if (await io.exists(target)) return target;
  await io.makeDir(folder);
  const part = joinPath(folder, `.${stem(target)}.${randomHex()}.part.png`);
  writing.add(part);
  try {
    const pixels = await rasterised(layout);
    const [width, height] = pictureLayoutRaster(layout);
    await writePng(pixels, width, height, part);
    await io.rename(part, target);
  } finally {
    await io.remove(part);
    writing.delete(part);
  }
  return target;
}

// The pictures of `layouts` in `folder`, by their names, each made now if it isn't there yet.
export async function makePictures(layouts: Iterable<PictureLayout>, folder: string): Promise<Record<string, string>> {
  const made: Record<string, string> = {};
  for (const layout of layouts) made[pictureLayoutName(layout)] = await makePicture(layout, folder);
  return made;
}

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// Faces.gather: `folder` made to hold the Faces `faceIds` (copies of their files) and nothing else,
// for libass's fontsdir. A Face whose file is gone fails (MissingFace, from fonts.ts's facePath).
export async function gatherFaces(faceIds: Iterable<string>, folder: string): Promise<string> {
  const io = renderIo();
  await io.remove(folder);
  await io.makeDir(folder);
  for (const faceId of [...faceIds].sort()) {
    const file = facePath(faceId);
    await io.copy(file, joinPath(folder, `${faceId}${suffix(file)}`));
  }
  return folder;
}

// `layout` drawn by libass (`layoutScript`), as straight-alpha RGBA pixels of its raster size.
export async function rasterised(layout: PictureLayout): Promise<Uint8Array> {
  const io = renderIo();
  const [width, height] = pictureLayoutRaster(layout);
  const work = await io.tempDir("layer-picture-");
  try {
    const fonts = await gatherFaces(pictureLayoutFaces(layout), joinPath(work, "fonts"));
    const script = joinPath(work, "layout.ass");
    await io.writeText(script, layoutScript(layout));
    const raw = joinPath(work, "both.rgb");
    const result = await ffmpegRunner().ffmpeg(rasterCommand(layout, script, fonts, raw));
    if (result.code) throw new Error(`ffmpeg couldn't draw a picture layer: ${lastLines(result.log)}`);
    const both = await io.readBytes(raw);
    if (both.length < height * 2 * width * 3) throw new Error("ffmpeg couldn't draw a picture layer: its picture is cut short");
    return matted(both, width, height);
  } finally {
    await io.remove(work);
  }
}

// The command that draws `script` over black and over white side by side, as raw RGB to `output`
// (layer_pictures.rasterised's, written to a file in place of pipe:1).
export function rasterCommand(layout: PictureLayout, script: string, fonts: string, output: string): string[] {
  const [width, height] = pictureLayoutRaster(layout);
  const drawn = assFilter(script, fonts);
  const canvas = `s=${width}x${height}:r=1,format=rgb24`;
  const graph = `color=c=black:${canvas},${drawn}[black];color=c=white:${canvas},${drawn}[white];[black][white]hstack`;
  return [
    "-hide_banner", "-nostdin", "-v", "error", "-y", "-filter_complex", graph,
    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", output,
  ];
}

// The straight-alpha RGBA picture that shows as the left half of `both` (RGB, `width` x `height`
// each) over black and as its right half over white.
export function matted(both: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const black = (y * 2 * width + x) * 3;
      const white = black + width * 3;
      let most = -Infinity;
      for (let c = 0; c < 3; c++) most = Math.max(most, both[white + c] - both[black + c]);
      const alpha = Math.min(255, Math.max(0, 255 - most));
      const at = (y * width + x) * 4;
      if (alpha !== 0) {
        const divisor = Math.max(alpha, 1);
        for (let c = 0; c < 3; c++) out[at + c] = Math.min(255, Math.max(0, pyRound((both[black + c] * 255) / divisor)));
      }
      out[at + 3] = alpha;
    }
  }
  return out;
}

// Write RGBA `pixels` as a PNG at `path`, through ffmpeg from a raw file beside it.
export async function writePng(pixels: Uint8Array, width: number, height: number, path: string): Promise<void> {
  const io = renderIo();
  const raw = `${path}.rgba`;
  await io.writeBytes(raw, pixels);
  try {
    const result = await ffmpegRunner().ffmpeg([
      "-hide_banner", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`,
      "-i", raw, "-frames:v", "1", "-c:v", "png", "-pix_fmt", "rgba", "-f", "image2", "-update", "1", path,
    ]);
    if (result.code) throw new Error(`A picture couldn't be written to ${path}: ${lastLines(result.log)}`);
  } finally {
    await io.remove(raw);
  }
}

// ---- The scripts ----

export function layoutScript(layout: PictureLayout): string {
  return isTextLayout(layout) ? textScript(layout) : shapeScript(layout as ShapeLayout);
}

// A Text Layer's `layout` as an ASS script of its size at scale 1.
export function textScript(layout: TextLayout): string {
  const style = layout.style;
  const text = styleColour(style.colour);
  const edge = styleColour(style.stroke_colour);
  const events: string[] = [];
  if (layout.plates.length) {
    const plate = style.plate;
    const drawing = layout.plates.map((box) => movedDrawing(roundedBox(box.width, box.height, layout.radius), box.x, box.y)).join(" ");
    events.push(`{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\c${tagColour(plate.colour)}\\alpha${assAlpha(plate.opacity)}}${drawing}{\\p0}`);
  }
  const placed: [number, number, string, string][] = [];
  layout.runs.forEach((runs, i) => {
    const baseline = layout.anchors[i][1];
    for (const run of runs) {
      if (!run.text || run.image !== null && run.image !== undefined) continue;
      const centreY = fontMetricsCentreY(run.face, baseline, style.size);
      const face = run.face === style.font ? "" : `\\fn${faceFamily(run.face)}`;
      const x = tracked(run.x + run.width / 2, style.tracking);
      placed.push([x, centreY, `${face}${spacing(style.tracking)}`, assText(run.text)]);
    }
  });
  if (layout.shadow !== null && layout.shadow !== undefined) {
    const [dx, dy] = layout.shadow;
    const tags = shadowTags(style.shadow, style.stroke_width);
    for (const [x, y, runTags, words] of placed) events.push(`{\\an5\\pos(${fixed(x + dx, 3)},${fixed(y + dy, 1)})${runTags}${tags}}${words}`);
  }
  for (const [x, y, runTags, words] of placed) events.push(`{\\an5\\pos(${fixed(x, 3)},${fixed(y, 1)})${runTags}}${words}`);
  const look =
    `Text,${faceFamily(style.font)},${fmtG(style.size)},${text},${text},${edge},${edge},0,0,0,0,100,100,0,0,1,` +
    `${style.stroke_width},0,5,0,0,0,1`;
  return script(layout, look, events);
}

// font(face_id).family: the family libass picks a Face by (RenderFace's `family`, when given).
function faceFamily(faceId: string): string {
  const face = findFace(faceId) as ({ family?: string; label?: string } & object) | null;
  if (!face) throw new Error(`No Face ${faceId}`);
  return face.family ?? face.label ?? faceId;
}

// FontMetrics.centre_y
function fontMetricsCentreY(faceId: string, baseline: number, size: number): number {
  const metrics = fontMetrics(faceId);
  return baseline - (metrics.ascent / metrics.units) * size + size / 2;
}

const ALL_STROKE: Record<string, number> = { line: 1, arrow: 4 };

// ShapeStyle.size: the box its figure fills.
export function shapeStyleSize(style: ShapeStyle): [number, number] {
  const tall = ALL_STROKE[style.kind];
  return tall === undefined ? [style.width, style.height] : [style.width, tall * style.stroke_width];
}

// DropShadow.on and .offset
const shadowOn = (shadow: ShapeStyle["shadow"]) => shadow.opacity > 0 && (shadow.distance > 0 || shadow.blur > 0);
function shadowOffset(shadow: ShapeStyle["shadow"]): [number, number] {
  const angle = shadow.angle * (Math.PI / 180);
  return [pyRound(shadow.distance * Math.cos(angle), 4), pyRound(shadow.distance * Math.sin(angle), 4)];
}

// A Shape's `layout` as an ASS script of its size at scale 1: its shadow, its fill and its stroke.
export function shapeScript(layout: ShapeLayout): string {
  const style = layout.style;
  const [width, height] = shapeStyleSize(style);
  const left = (layout.width - width) / 2;
  const top = (layout.height - height) / 2;
  let shadowed: string;
  const drawn: [string, string][] = [];
  if (style.kind in ALL_STROKE) {
    shadowed = lineDrawing(style);
    drawn.push([shadowed, style.stroke_colour]);
  } else {
    const figure = figureDrawing(style);
    const inside = figureDrawing(style, style.stroke_width);
    const ring = !style.stroke_width ? "" : inside ? `${figure} ${reversedDrawing(inside)}` : figure;
    shadowed = style.fill !== null ? figure : ring;
    if (style.fill !== null) {
      const filled = figureDrawing(style, style.stroke_width / 2);
      if (filled) drawn.push([filled, style.fill]);
    }
    if (style.stroke_width) drawn.push([ring, style.stroke_colour]);
  }
  const events: string[] = [];
  if (shadowOn(style.shadow)) {
    const [dx, dy] = shadowOffset(style.shadow);
    events.push(`{\\an7\\pos(0,0)\\p1${shadowTags(style.shadow, 0)}}${movedDrawing(shadowed, left + dx, top + dy)}{\\p0}`);
  }
  for (const [drawing, colour] of drawn) {
    events.push(`{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\c${tagColour(colour)}}${movedDrawing(drawing, left, top)}{\\p0}`);
  }
  return script(layout, "Shape,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1", events);
}

function script(layout: PictureLayout, style: string, events: string[]): string {
  const name = style.split(",")[0];
  return (
    [
      "[Script Info]",
      "ScriptType: v4.00+",
      `PlayResX: ${layout.width}`,
      `PlayResY: ${layout.height}`,
      "WrapStyle: 2",
      "ScaledBorderAndShadow: yes",
      "YCbCr Matrix: None",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, " +
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, " +
        "MarginR, MarginV, Encoding",
      `Style: ${style}`,
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      ...events.map((event, layer) => `Dialogue: ${layer},0:00:00.00,0:00:10.00,${name},,0,0,0,,${event}`),
    ].join("\n") + "\n"
  );
}

export const SLANT = 0.25;
export const ARROW_HEAD_LENGTH = 3;
export const KAPPA = 0.5523;
export const ELLIPSE_STEPS = 360;

type Point = [number, number];

// An ASS drawing of a filled Shape Kind's figure, inset `inset` pixels on every side; "" when nothing is left.
export function figureDrawing(style: ShapeStyle, inset = 0): string {
  const { width, height } = style;
  let corners: Point[];
  switch (style.kind) {
    case "rectangle": {
      if (Math.min(width, height) - 2 * inset <= 0) return "";
      const radius = Math.max(style.radius * Math.min(width, height) - inset, 0);
      return movedDrawing(roundedBox(width - 2 * inset, height - 2 * inset, radius), inset, inset);
    }
    case "ellipse":
      return ellipse(width / 2, height / 2, inset);
    case "triangle":
      corners = [[width / 2, 0], [width, height], [0, height]];
      break;
    case "parallelogram": {
      const slant = SLANT * Math.min(width, height);
      corners = [[slant, 0], [width, 0], [width - slant, height], [0, height]];
      break;
    }
    case "trapezoid": {
      const slant = SLANT * Math.min(width, height);
      corners = [[slant, 0], [width - slant, 0], [width, height], [0, height]];
      break;
    }
    default:
      throw new Error(`A ${style.kind} isn't a filled figure`);
  }
  return polygon(insetCorners(corners, inset));
}

// An ASS drawing of a line or an arrow, all stroke.
export function lineDrawing(style: ShapeStyle): string {
  const [length, tall] = shapeStyleSize(style);
  const thick = style.stroke_width;
  if (style.kind === "line") return roundedBox(length, thick, Math.min(length, thick) / 2);
  const head = Math.min(ARROW_HEAD_LENGTH * thick, length);
  const shaft = length - head;
  const middle = tall / 2;
  const upper = middle - thick / 2;
  const lower = middle + thick / 2;
  const cap = Math.min(thick / 2, shaft);
  const drawing = polygon([[cap, upper], [shaft, upper], [shaft, 0], [length, middle], [shaft, tall], [shaft, lower], [cap, lower]]);
  if (!cap) return drawing;
  const reach = thick / 2;
  const g = fmtG;
  return (
    `${drawing} b ${g(cap - KAPPA * cap)} ${g(lower)} 0 ${g(middle + KAPPA * reach)} 0 ${g(middle)}` +
    ` b 0 ${g(middle - KAPPA * reach)} ${g(cap - KAPPA * cap)} ${g(upper)} ${g(cap)} ${g(upper)}`
  );
}

function polygon(corners: Point[]): string {
  if (!corners.length) return "";
  const [[x, y], ...rest] = corners;
  return [`m ${fmtG(x)} ${fmtG(y)}`, ...rest.map(([px, py]) => `l ${fmtG(px)} ${fmtG(py)}`)].join(" ");
}

// A convex figure's `corners` with each side moved `inset` in; [] when nothing is left.
export function insetCorners(corners: Point[], inset: number): Point[] {
  let kept = [...corners];
  const n = corners.length;
  for (let s = 0; s < n; s++) {
    const [x0, y0] = corners[s];
    const [x1, y1] = corners[(s + 1) % n];
    const length = pyHypot(x1 - x0, y1 - y0);
    const across: Point = [-(y1 - y0) / length, (x1 - x0) / length];
    const depth = (point: Point) => (point[0] - x0) * across[0] + (point[1] - y0) * across[1] - inset;
    const cut: Point[] = [];
    kept.forEach((here, i) => {
      const there = kept[(i + 1) % kept.length];
      if (depth(here) >= 0) cut.push(here);
      if (depth(here) >= 0 !== depth(there) >= 0) {
        const share = depth(here) / (depth(here) - depth(there));
        cut.push([here[0] + share * (there[0] - here[0]), here[1] + share * (there[1] - here[1])]);
      }
    });
    kept = cut;
  }
  let area = 0;
  kept.forEach(([ax, ay], i) => {
    const [bx, by] = kept[(i + 1) % kept.length];
    area += ax * by - bx * ay;
  });
  area /= 2;
  return kept.length >= 3 && area > 1e-6 ? kept : [];
}

// Dekker's exact product: a * b as hi + lo.
function twoProduct(a: number, b: number): [number, number] {
  const split = (x: number): [number, number] => {
    const c = 134217729 * x;
    const hi = c - (c - x);
    return [hi, x - hi];
  };
  const p = a * b;
  const [ah, al] = split(a);
  const [bh, bl] = split(b);
  return [p, ah * bh - p + ah * bl + al * bh + al * bl];
}

// math.hypot as CPython computes it: the square root corrected by the exact residual of the sum of
// squares, so correctly rounded where V8's Math.hypot can be an ulp off (which moves an inset side).
export function pyHypot(x: number, y: number): number {
  x = Math.abs(x);
  y = Math.abs(y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return Math.hypot(x, y);
  if (x === 0 || y === 0) return x + y;
  const h = Math.sqrt(x * x + y * y);
  const [xh, xl] = twoProduct(x, x);
  const [yh, yl] = twoProduct(y, y);
  const [hh, hl] = twoProduct(h, h);
  const residual = xh - hh + yh + (xl + yl - hl);
  return h + residual / (2 * h);
}

// numpy's linspace(start, stop, num, endpoint=False).
function linspace(start: number, stop: number, num: number): number[] {
  const step = (stop - start) / num;
  return Array.from({ length: num }, (_, i) => i * step + start);
}

function ellipse(across: number, down: number, inset: number): string {
  if (Math.min(across, down) <= inset) return "";
  const g = fmtG;
  if (!inset) {
    const a = across;
    const b = down;
    const ka = KAPPA * across;
    const kb = KAPPA * down;
    return (
      `m ${g(a)} 0 b ${g(a + ka)} 0 ${g(2 * a)} ${g(b - kb)} ${g(2 * a)} ${g(b)} b ${g(2 * a)} ${g(b + kb)} ${g(a + ka)} ${g(2 * b)} ${g(a)} ${g(2 * b)} ` +
      `b ${g(a - ka)} ${g(2 * b)} 0 ${g(b + kb)} 0 ${g(b)} b 0 ${g(b - kb)} ${g(a - ka)} 0 ${g(a)} 0`
    );
  }
  const turns = linspace(-Math.PI / 2, (3 * Math.PI) / 2, ELLIPSE_STEPS);
  let curve: Point[] = turns.map((turn) => {
    const ex = across * Math.cos(turn);
    const ey = down * Math.sin(turn);
    const ox = down * Math.cos(turn);
    const oy = across * Math.sin(turn);
    const norm = pyHypot(ox, oy);
    return [ex - (inset * ox) / norm, ey - (inset * oy) / norm];
  });
  if (inset > Math.min(across, down) ** 2 / Math.max(across, down)) {
    const dense = linspace(0, 2 * Math.PI, 4096);
    const edges = dense.map((turn) => [across * Math.cos(turn), down * Math.sin(turn)]);
    curve = curve.filter(([x, y]) => {
      let nearest = Infinity;
      for (const [ex, ey] of edges) nearest = Math.min(nearest, (x - ex) ** 2 + (y - ey) ** 2);
      return Math.sqrt(nearest) >= inset - 0.01;
    });
  }
  return polygon(curve.map(([x, y]) => [x + across, y + down]));
}

// ---- Which pictures a Job keeps ----

// The names of the pictures `candidates`' picture layers are drawn from.
export function picturesUsed(candidates: Iterable<{ text_layers: TextLayer[]; shapes: Shape[]; aspect: string }>): Set<string> {
  const used = new Set<string>();
  for (const candidate of candidates) {
    const canvas = canvasFor(candidate.aspect);
    for (const layer of candidate.text_layers) {
      const event = textEvent(layer, Infinity, canvas);
      if (event) used.add(pictureLayoutName(event.layout));
    }
    for (const shape of candidate.shapes) {
      const event = shapeEvent(shape, Infinity);
      if (event) used.add(pictureLayoutName(event.layout));
    }
  }
  return used;
}

// Remove the pictures in `folder` not named in `used` (and parts cut short), but nothing being written.
export async function sweep(folder: string, used: Iterable<string>): Promise<string[]> {
  const io = renderIo();
  const keep = new Set(used);
  const removed: string[] = [];
  for (const name of (await io.list(folder)).sort()) {
    const path = joinPath(folder, name);
    if (writing.has(path) || keep.has(name) || !name.endsWith(".png")) continue;
    await io.remove(path);
    removed.push(path);
  }
  return removed;
}
