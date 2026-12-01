// The drawing half of backend/app/renderer.py, ported filter for filter: the Overlays (and those Behind
// the Main Track), Adjustment Layers, picture layers, each picture's crop, scale, flips, Matte, corners,
// border, rotation, shadow and Blend Mode, the Logo, and the ASS script of the captions, the hook and a
// text Watermark with their animations. renderer.ts's `command` builds the encode from these, in
// Python's argument order.
//
// Not ported: the keyed pictures' frame processes (app/frames.py's FrameFeed: OpenCV drawing each
// frame and writing it to a pipe ffmpeg reads). `keyedItems` and `feeds` give none, so a keyed or
// animated Overlay, Behind Overlay, Manual Scene or picture layer is drawn still at its constants, as
// the backend's `_command` draws one it has no frame process for. The code that would lay a feed's
// frames is kept, for when one is given.

import type { Box } from "./canvas.ts";
import { unscaled } from "./canvas.ts";
import { assAlpha, assText, assTime, movedDrawing, reversedDrawing, roundedBox, shadowTags, spacing, styleColour, tagColour, tracked } from "./ass.ts";
import { faceFamily, fontMetrics, fontMetricsCentreY, fontMetricsWidth } from "./fonts.ts";
import { gradeFilters } from "./grading.ts";
import type { AdjustmentEvent, OverlayEvent, Panel, Picture, RenderPlan, ScenePlan, SegmentPlan, WatermarkEvent } from "./planner.ts";
import { pictureAt } from "./planner.ts";
import type { Cue, HookEvent, PictureLayer } from "./plannerText.ts";
import { hookBorder } from "./plannerText.ts";
import { fixed, fmtG, pyMod, pyRound } from "./py.ts";
import { covers } from "./renderer.ts";
import { overlayTime, segmentTimeOf, timePart, type SegmentTime } from "./segmentTime.ts";
import type { CaptionStyle, DropShadow, HookStyle, WatermarkStyle } from "./styles.ts";
import { dropShadowOffset, dropShadowOn } from "./styles.ts";
import { changesWithTime, videoEffectChain, type Clock } from "./videoEffects.ts";

// ---- From the top of renderer.py, which these use ----

// The `blend` filter's mode of each Blend Mode but Normal (docs/adr/0014).
export const BLEND_MODES: Record<string, string> = {
  multiply: "multiply", screen: "screen", add: "addition", lighten: "lighten", darken: "darken",
};

export const HIGHLIGHT_PAD_X = 0.12;
export const HIGHLIGHT_PAD_Y = 0.08;
export const HIGHLIGHT_RADIUS = 0.12;

// ---- Helpers of the plan's properties ----

// RenderPlan.duration
export function planDuration(plan: RenderPlan): number {
  if (plan.segments.length) return plan.segments[plan.segments.length - 1].end;
  return pyRound(plan.end - plan.start, 6);
}

// RenderPlan.picture_layers: its Shapes, then its Text Layers.
export const planPictureLayers = (plan: RenderPlan): PictureLayer[] => [
  ...(plan.shapes as unknown as PictureLayer[]),
  ...(plan.texts as unknown as PictureLayer[]),
];

// OverlayEvent.time
export const overlayEventTime = (event: OverlayEvent): SegmentTime => overlayTime(event.offset, event.end - event.start, event.speed, event.reverse);

// SegmentPlan.time
export const segmentPlanTime = (segment: SegmentPlan): SegmentTime =>
  segmentTimeOf(segment.source_start, segment.source_end, segment.speed, segment.reverse, segment.hold ?? null);

// Cue.words
export const cueWords = (cue: Cue) => cue.lines.flat();

const hasMotion = (picture: Picture): boolean => Object.keys(picture.motion ?? {}).length > 0;

// ---- Frame processes (app/frames.py): not ported ----

// A frame process: the number of the first frame it writes, and its pipe's reading end.
export interface FrameFeed {
  first: number;
  fd: number;
}

// A keyed picture of the plan, "<kind>:<place>" (kind overlay, behind, scene or layer), and each one's
// frame process.
export type Keyed = string;
export type Feeds = Map<Keyed, FrameFeed>;
export const keyedKey = (kind: string, place: number): Keyed => `${kind}:${place}`;

// _keyed_items: none on the phone (the frame processes aren't ported).
export function keyedItems(_plan: RenderPlan, _files: Record<string, string>, _source: string, _pictures?: Record<string, string> | null): Map<Keyed, string> {
  return new Map();
}

// _feeds: none on the phone, so every keyed picture is drawn still at its constants.
export function feeds(_plan: RenderPlan, _items: Map<Keyed, unknown>): Feeds {
  return new Map();
}

// ---- Overlays ----

export interface LaidOverlay {
  event: OverlayEvent;
  number: number;
  feed: FrameFeed | null;
  place: number;
  matte: string | null;
}

export function overlayInputs(plan: RenderPlan, files: Record<string, string>, first: number, given: Feeds): [string[], LaidOverlay[]] {
  const inputs: string[] = [];
  const drawn: LaidOverlay[] = [];
  plan.overlays.forEach((event, i) => {
    if (!(event.media in files)) return;
    const feed = given.get(keyedKey("overlay", i)) ?? null;
    inputs.push(...overlayInput(plan, event, files, feed));
    drawn.push({ event, number: first + drawn.length, feed, place: i, matte: null });
  });
  return [inputs, drawn];
}

export function overlayInput(plan: RenderPlan, event: OverlayEvent, files: Record<string, string>, feed: FrameFeed | null): string[] {
  if (feed !== null) return piped(plan, feed);
  const inputs: string[] = [];
  if (!event.image) {
    const time = overlayEventTime(event);
    inputs.push("-ss", fixed(event.offset, 3), "-t", fixed(time.end - time.start, 3));
  } else if (looped(event)) {
    inputs.push("-loop", "1", "-framerate", rate(plan), "-t", fixed(event.end - event.start, 3));
  }
  return [...inputs, "-i", files[event.media]];
}

// A stretch of the Main Track the Behind Overlays are laid in: "segment:<place>" or "scene:<place>".
export type Slot = string;
export const slotKey = (kind: "segment" | "scene", place: number): Slot => `${kind}:${place}`;

export interface BehindPart {
  slot: Slot;
  at: number;
  event: OverlayEvent;
  whole: OverlayEvent;
}

export type Lay = (below: string, out: string, name: string) => string;
export type Behind = Map<Slot, LaidOverlay[]>;

export function behindSlots(plan: RenderPlan): [Slot, number, number][] {
  if (!plan.behind.length) return [];
  const uncovered = (scene: ScenePlan) => scene.picture !== null && scene.picture !== undefined && (hasMotion(scene.picture) || !covers(plan, scene));
  if (!plan.segments.length) {
    const found: [Slot, number, number][] = [];
    plan.scenes.forEach((scene, j) => {
      if (uncovered(scene)) found.push([slotKey("scene", j), j ? scene.start : 0.0, scene.end]);
    });
    return found;
  }
  const slots: [Slot, number, number][] = [];
  let first = 0;
  plan.segments.forEach((segment, i) => {
    const scenes = plan.scenes.slice(first, first + segment.scenes);
    if (segment.background_removal !== null && segment.background_removal !== undefined) {
      slots.push([slotKey("segment", i), segment.start, segment.end]);
    } else {
      scenes.forEach((scene, j) => {
        if (uncovered(scene)) {
          slots.push([slotKey("scene", first + j), j ? scene.start : segment.start, j < scenes.length - 1 ? scene.end : segment.end]);
        }
      });
    }
    first += segment.scenes;
  });
  return slots;
}

export function behindParts(plan: RenderPlan): BehindPart[] {
  const fps = plan.fps > 0 ? plan.fps : 30;
  const parts: BehindPart[] = [];
  for (const [slot, start, end] of behindSlots(plan)) {
    for (const event of plan.behind) {
      const begin = Math.max(event.start, start);
      let until = Math.min(event.end, end);
      if (until - begin < 0.5 / fps) continue;
      until = Math.min(event.end, until + 1 / fps);
      const time = timePart(overlayEventTime(event), begin - event.start, until - event.start);
      const offset = event.image ? event.offset : pyRound(time.start, 3);
      const later = offset - event.offset;
      const part: OverlayEvent = {
        ...event,
        start: pyRound(begin - start, 3),
        end: pyRound(until - start, 3),
        offset,
        picture: hasMotion(event.picture) ? laterPicture(event.picture, -start) : event.picture,
        matte:
          event.matte === null || event.matte === undefined
            ? null
            : { ...event.matte, at: pyRound(event.matte.at + later, 6), copy_at: pyRound(event.matte.copy_at + later, 6) },
      };
      parts.push({ slot, at: start, event: part, whole: event });
    }
  }
  return parts;
}

export function behindInputs(plan: RenderPlan, files: Record<string, string>, first: number, given: Feeds): [string[], Behind] {
  const inputs: string[] = [];
  const behind: Behind = new Map();
  let count = 0;
  behindParts(plan).forEach((part, k) => {
    if (!(part.event.media in files)) return;
    const feed = given.get(keyedKey("behind", k)) ?? null;
    inputs.push(...overlayInput(plan, part.event, files, feed));
    if (!behind.has(part.slot)) behind.set(part.slot, []);
    behind.get(part.slot)!.push({ event: part.event, number: first + count, feed, place: k, matte: null });
    count += 1;
  });
  return [inputs, behind];
}

export function lay(plan: RenderPlan, laid: LaidOverlay[] | null | undefined): Lay | null {
  return laid && laid.length ? (below, out, name) => behindChains(plan, laid, below, out, name) : null;
}

export function sceneBehind(plan: RenderPlan, behind: Behind, places: Iterable<number>): Map<number, Lay> {
  const found = new Map<number, Lay>();
  let j = 0;
  for (const place of places) {
    const laid = lay(plan, behind.get(slotKey("scene", place)));
    if (laid !== null) found.set(j, laid);
    j += 1;
  }
  return found;
}

// _behind: the filters that lay a stretch's Behind Overlays' parts over its Background's frames.
export function behindChains(plan: RenderPlan, laid: LaidOverlay[], below: string, out: string, name: string): string {
  const chains: string[] = [];
  let under = below;
  if (laid.some((part) => part.feed !== null)) {
    chains.push(`${below}fps=${rate(plan)}[${name}r]`);
    under = `[${name}r]`;
  }
  laid.forEach(({ event, number, feed, place, matte }, n) => {
    const to = n === laid.length - 1 ? out : `[${name}${n}]`;
    chains.push(overlay(event, under, to, number, `b${place}`, feed, rateValue(plan), matte, { frame: unscaled([plan.width, plan.height]) }));
    under = to;
  });
  return chains.join(";");
}

export interface PictureMatte {
  read: string;
  feather: number;
  own: boolean;
}

export function overlay(
  event: OverlayEvent,
  below: string,
  out: string,
  index: number,
  number: number | string,
  feed: FrameFeed | null = null,
  fps = 30,
  matte: string | null = null,
  options: { frame: [number, number] },
): string {
  const shows = `enable='between(t\\,${fixed(event.start, 3)}\\,${fixed(event.end, 3)})'`;
  const spanned: [number, number, number] = [event.start, event.end, fps];
  if (feed !== null) {
    const name = `layer${number}`;
    return `[${index}:v]setpts=PTS-STARTPTS+${feed.first}[${name}];` + laid(below, name, "0:0", `${shows}:eof_action=pass`, out, event.blend, shows, spanned);
  }
  const held = event.image && !looped(event);
  const played = event.speed === 1 || event.image ? "PTS-STARTPTS" : `(PTS-STARTPTS)/${fmtG(event.speed, 6)}`;
  const timed = held ? "" : `,setpts=${played}+${fixed(event.start, 3)}/TB`;
  const ends = held ? "repeat" : "pass";
  const graded = gradeFilters(event.grade, `layer${number}g`);
  const clock: Clock = { start: 0.0, rate: event.image ? 1 : 1 / event.speed };
  const chain = videoEffectChain(event.video_effects, [event.picture.width, event.picture.height], null, `layer${number}fx`, clock, {
    frame: options.frame,
  });
  const effected = [...(graded ? [graded] : []), ...chain].join(",");
  const removal = event.background_removal;
  const cut = matte === null || removal === null || removal === undefined ? null : { read: matte, feather: removal.feather, own: event.image };
  return picture(event.picture, `[${index}:v]`, below, out, `layer${number}`, timed, `${shows}:eof_action=${ends}`, effected, event.blend, shows, spanned, cut);
}

export function looped(event: OverlayEvent): boolean {
  return event.image && changesWithTime(event.video_effects);
}

export function adjustment(event: AdjustmentEvent, below: string, out: string, index: number, size: [number, number], fps = 30): string {
  const span = `between(t\\,${fixed(event.start, 3)}\\,${fixed(event.end, 3)})`;
  const effects = videoEffectChain(event.video_effects, size, span, `adjust${index}fx`, { start: event.start, rate: 1.0 }, { frame: unscaled(size) });
  const graded = [...[gradeFilters(event.grade, null, span)].filter(Boolean), ...effects].join(",");
  if (!graded || event.strength <= 0) return "";
  const name = `adjust${index}`;
  const ramp = ["format=yuva420p"];
  if (event.strength < 100) ramp.push(`lut=a='val*${fixed(event.strength / 100, 6)}':enable='${span}'`);
  if (event.fade_in) ramp.push(`fade=t=in:st=${fixed(event.start, 3)}:d=${fixed(event.fade_in, 3)}:alpha=1:enable='${span}'`);
  if (event.fade_out) ramp.push(`fade=t=out:st=${fixed(event.end - event.fade_out, 3)}:d=${fixed(event.fade_out, 3)}:alpha=1:enable='${span}'`);
  const [cut, padded] = effects.length ? spannedFilters(event.start, event.end, span, fps) : [[], []];
  return (
    `${below}split[${name}a][${name}b];` +
    `[${name}b]${[...cut, graded, ...ramp, ...padded].join(",")}[${name}g];` +
    `[${name}a][${name}g]overlay=0:0:enable='${span}':eof_action=pass${out}`
  );
}

// _spanned
export function spannedFilters(start: number, end: number, span: string, fps: number): [string[], string[]] {
  const cut = [`trim=end=${fixed(end + 0.5 / fps, 6)}`, `select='${span}'`];
  const pads = Math.max(0, Math.floor(start * fps) - 2);
  if (!pads) return [cut, []];
  const shifted = `setpts='if(lt(N\\,${pads})\\,PTS\\,PTS-${pads}/(FRAME_RATE*TB))'`;
  return [cut, [`tpad=start=${pads}:color=black@0`, shifted]];
}

// ---- Picture layers ----

export function layerInputs(
  plan: RenderPlan,
  pictures: Record<string, string>,
  first: number,
  given: Feeds,
): [string[], [PictureLayer, number, FrameFeed | null][]] {
  const inputs: string[] = [];
  const drawn: [PictureLayer, number, FrameFeed | null][] = [];
  planPictureLayers(plan).forEach((event, i) => {
    const feed = given.get(keyedKey("layer", i)) ?? null;
    if (feed !== null) inputs.push(...piped(plan, feed));
    else {
      const file = pictures[event.image];
      if (file === undefined) throw new Error(`The picture ${event.image} wasn't made`);
      inputs.push("-i", file);
    }
    drawn.push([event, first + i, feed]);
  });
  return [inputs, drawn];
}

export function pictureLayer(event: PictureLayer, below: string, out: string, index: number, number: number, feed: FrameFeed | null = null): string {
  const shows = `enable='between(t\\,${fixed(event.start, 3)}\\,${fixed(event.end, 3)})'`;
  const name = `layer_picture${number}`;
  if (feed !== null) {
    return `[${index}:v]setpts=PTS-STARTPTS+${feed.first}[${name}];${below}[${name}]overlay=0:0:${shows}:eof_action=pass${out}`;
  }
  const shown = event.picture;
  let padded = "";
  if (pyMod(shown.rotation, 360) === 0) {
    const across = pyMod(pyRound(shown.centre[0] - shown.width / 2), 2);
    const down = pyMod(pyRound(shown.centre[1] - shown.height / 2), 2);
    if (across || down) padded = `,format=rgba,pad=iw+${2 * across}:ih+${2 * down}:${across}:${down}:color=black@0`;
  }
  return picture(shown, `[${index}:v]`, below, out, name, padded, `${shows}:eof_action=repeat`);
}

// ---- Animations (as the hook's) ----

// What is animated as the hook is, and the style it is animated by.
interface Shown {
  start: number;
  end: number;
}
interface Motion {
  animation_in: string;
  animation_out: string;
  animation_ms: number;
}

export function layerAt(event: PictureLayer, time: number, drawn = 1.0, options: { frame: [number, number] }): Picture {
  return animatedAt(event, event.layer as unknown as Motion, event.picture, time, drawn, options);
}

export function overlayAt(event: OverlayEvent, time: number, drawn = 1.0, options: { frame: [number, number] }): Picture {
  return animatedAt(event, event as unknown as Motion, event.picture, time, drawn, options);
}

export function animatedAt(shown: Shown, style: Motion, given: Picture, time: number, drawn = 1.0, options: { frame: [number, number] }): Picture {
  const [opacity, scale, below] = animationAt(shown, style, time);
  const sampled = pictureAt(given, time, options.frame);
  if (opacity === 1.0 && scale === 1.0 && below === 0.0) return sampled;
  const [x, y] = sampled.centre;
  return {
    ...sampled,
    width: sampled.width * scale,
    height: sampled.height * scale,
    radius: sampled.radius * scale,
    centre: [x, y + below * drawn],
    opacity: sampled.opacity * opacity,
  };
}

export function animationAt(shown: Shown, style: Motion, time: number): [number, number, number] {
  const moving = ["pop", "slide"];
  if (!moving.includes(style.animation_in) && !moving.includes(style.animation_out)) {
    const ms = style.animation_ms / 1000;
    const on = style.animation_in === "fade" ? (time - shown.start) / ms : 1.0;
    const off = style.animation_out === "fade" ? (shown.end - time) / ms : 1.0;
    return [Math.min(Math.max(Math.min(on, off), 0.0), 1.0), 1.0, 0.0];
  }
  const [on, off] = hookEnds(shown, style);
  if (on && time < shown.start + on) return animated(style.animation_in, (time - shown.start) / on);
  if (off && time >= shown.end - off) return animated(style.animation_out, (shown.end - time) / off);
  return [1.0, 1.0, 0.0];
}

function animated(animation: string, shown: number): [number, number, number] {
  shown = Math.min(Math.max(shown, 0.0), 1.0);
  if (animation === "pop") return [shown, (POP_FROM + (100 - POP_FROM) * shown) / 100, 0.0];
  if (animation === "slide") return [shown, 1.0, SLIDE_PX * (1 - shown)];
  return [shown, 1.0, 0.0];
}

// ---- Keyed pictures' inputs ----

export function sceneInputs(plan: RenderPlan, first: number, given: Feeds): [string[], Map<number, number>] {
  const inputs: string[] = [];
  const numbers = new Map<number, number>();
  for (const [key, feed] of given) {
    const [kind, place] = key.split(":");
    if (kind === "scene") {
      numbers.set(Number(place), first + numbers.size);
      inputs.push(...piped(plan, feed));
    }
  }
  return [inputs, numbers];
}

export function piped(plan: RenderPlan, feed: FrameFeed): string[] {
  return ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${plan.width}x${plan.height}`, "-framerate", rate(plan), "-i", `pipe:${feed.fd}`];
}

export const NTSC_RATES: [number, string][] = [
  [23.976, "24000/1001"],
  [29.97, "30000/1001"],
  [59.94, "60000/1001"],
];

export function rate(plan: RenderPlan): string {
  const fps = plan.fps > 0 ? plan.fps : 30;
  return NTSC_RATES.find(([each]) => each === fps)?.[1] ?? fmtG(fps, 6);
}

export function rateValue(plan: RenderPlan): number {
  const given = rate(plan);
  const slash = given.indexOf("/");
  return slash < 0 ? Number(given) : Number(given.slice(0, slash)) / Number(given.slice(slash + 1));
}

export function resampled(plan: RenderPlan): boolean {
  return plan.fps !== plan.source_fps;
}

export function comesAnimated(style: Motion): boolean {
  return style.animation_in !== "none" || style.animation_out !== "none";
}

export function keyedScenes(plan: RenderPlan): Map<number, [string | null, SegmentTime]> {
  const keyed = new Map<number, [string | null, SegmentTime]>();
  if (!plan.segments.length) {
    const whole = segmentTimeOf(plan.start, plan.end);
    plan.scenes.forEach((scene, i) => {
      if (scene.picture && hasMotion(scene.picture)) keyed.set(i, [null, timePart(whole, scene.start, scene.end)]);
    });
    return keyed;
  }
  let first = 0;
  for (const segment of plan.segments) {
    for (let i = first; i < first + segment.scenes; i++) {
      const scene = plan.scenes[i];
      if (scene.picture && hasMotion(scene.picture)) {
        const time = segmentPlanTime(segment);
        keyed.set(i, [segment.media ?? segment.read_from ?? null, timePart(time, scene.start - segment.start, scene.end - segment.start)]);
      }
    }
    first += segment.scenes;
  }
  return keyed;
}

// _later: a keyed picture with its motion `by` seconds later.
export function laterPicture(given: Picture, by: number): Picture {
  const motion: Record<string, unknown[]> = {};
  for (const [prop, keys] of Object.entries(given.motion ?? {})) {
    motion[prop] = (keys as { at: number }[]).map((key) => ({ ...key, at: key.at + by }));
  }
  return { ...given, motion } as Picture;
}

// ---- A picture's filters ----

export function picture(
  given: Picture,
  source: string,
  below: string,
  out: string,
  name: string,
  after = "",
  laidOptions = "",
  graded = "",
  blend = "normal",
  shows = "",
  spanned: [number, number, number] | null = null,
  cut: PictureMatte | null = null,
): string {
  const crop = given.crop;
  let steps: string[] =
    crop.width === given.item_size[0] && crop.height === given.item_size[1] ? [] : [`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`];
  steps.push(`scale=${given.width}:${given.height}:flags=lanczos`);
  if (given.flip_h) steps.push("hflip");
  if (given.flip_v) steps.push("vflip");
  if (cut !== null) {
    source = mattedPicture(given, source, steps, cut, name);
    steps = [];
  }
  if (graded) steps.push(graded);
  const turned = pyMod(given.rotation, 360) !== 0;
  const decorated = given.radius > 0 || (given.border !== null && given.border !== undefined);
  const shadowed = given.shadow !== null && given.shadow !== undefined;
  if (turned || given.opacity < 1 || decorated || shadowed) steps.push("format=rgba");
  if (decorated) steps[steps.length - 1] += corners(given, name);
  if (turned) {
    const angle = `${fmtG(given.rotation)}*PI/180`;
    steps.push(`rotate=${angle}:ow=rotw(${angle}):oh=roth(${angle}):c=none`);
  }
  if (shadowed) steps.push(shadow(given.shadow!, name));
  if (given.opacity < 1) steps.push(`colorchannelmixer=aa=${fmtG(given.opacity)}`);
  const [x, y] = given.centre;
  const at = `x=${fmtG(x)}-overlay_w/2:y=${fmtG(y)}-overlay_h/2`;
  if (cut !== null && steps.length) steps[0] = `,${steps[0]}`;
  return `${source}${steps.join(",")}${after}[${name}];` + laid(below, name, at, laidOptions, out, blend, shows, spanned);
}

export function feathered(feather: number): string[] {
  return feather > 0 ? [`gblur=sigma=${fixed(feather, 3)}`] : [];
}

export function mattedPicture(given: Picture, source: string, steps: string[], cut: PictureMatte, name: string): string {
  const [width, height] = given.item_size;
  const matte = `${cut.read}${[`scale=${width}:${height}`, ...steps, "format=gray", ...feathered(cut.feather)].join(",")}[${name}m]`;
  const drawn = `${source}${steps.join(",")}`;
  if (!cut.own) return `${drawn}[${name}x];${matte};[${name}x][${name}m]alphamerge`;
  return (
    `${drawn},format=rgba,split[${name}x][${name}o];[${name}o]alphaextract[${name}a];${matte};` +
    `[${name}a][${name}m]blend=all_mode=multiply[${name}k];[${name}x][${name}k]alphamerge`
  );
}

export function laid(
  below: string,
  name: string,
  at: string,
  laidOptions: string,
  out: string,
  blend = "normal",
  shows = "",
  spanned: [number, number, number] | null = null,
): string {
  if (blend === "normal") return `${below}[${name}]overlay=${at}${laidOptions ? ":" : ""}${laidOptions}${out}`;
  let cut: string[] = [];
  let padded: string[] = [];
  if (spanned !== null) {
    const [start, end, fps] = spanned;
    [cut, padded] = spannedFilters(start, end, `between(t\\,${fixed(start, 3)}\\,${fixed(end, 3)})`, fps);
  }
  return (
    `${below}split[${name}under][${name}worked];[${name}worked]${[...cut, "split"].join(",")}[${name}base][${name}clear]` +
    `;[${name}clear]scale,format=rgba,colorchannelmixer=aa=0[${name}canvas]` +
    `;[${name}canvas][${name}]overlay=${at}:format=rgb${laidOptions ? ":" : ""}${laidOptions},format=gbrap,split[${name}top][${name}cut]` +
    `;[${name}base]scale,format=gbrap[${name}bottom];[${name}bottom][${name}top]blend=all_mode=${BLEND_MODES[blend]}:${shows}[${name}mixed]` +
    `;[${name}cut]alphaextract[${name}mask];[${name}mixed][${name}mask]${["alphamerge", ...padded].join(",")}[${name}blended]` +
    `;[${name}under][${name}blended]overlay=0:0:${shows}${out}`
  );
}

export function corners(given: Picture, name: string): string {
  const size = `s=${given.width}x${given.height}:r=1:d=1`;
  const edge = edgeDistance(given.width, given.height, given.radius);
  let chain = `[${name}p]`;
  let graph = chain;
  if (given.border) {
    const [red, green, blue] = rgb(given.border.colour);
    const ring = `255*clip(${edge}+${given.border.width}+0.5,0,1)`;
    graph += `;color=c=black:${size},format=rgba,geq=r=${red}:g=${green}:b=${blue}:a='${ring}'[${name}ring];${chain}[${name}ring]overlay=format=rgb`;
    if (given.radius > 0) {
      graph += `[${name}bordered]`;
      chain = `[${name}bordered]`;
    }
  }
  if (given.radius > 0) {
    const inside = `255*clip(0.5-${edge},0,1)`;
    graph += `;color=c=white:${size},format=rgba,geq=r=255:g=255:b=255:a='${inside}'[${name}mask];${chain}[${name}mask]blend=c3_mode=multiply`;
  }
  return graph + ",format=rgba";
}

export function edgeDistance(width: number, height: number, radius: number): string {
  const across = `(abs(X+0.5-${fmtG(width / 2)})-${fmtG(width / 2 - radius)})`;
  const down = `(abs(Y+0.5-${fmtG(height / 2)})-${fmtG(height / 2 - radius)})`;
  return `(hypot(max(${across},0),max(${down},0))+min(max(${across},${down}),0)-${fmtG(radius)})`;
}

interface Shadow {
  blur: number;
  x: number;
  y: number;
  colour: string;
  opacity: number;
}

// frames.py's shadow_room: how far round a picture its shadow can fall, in output pixels.
export function shadowRoom(given: Shadow): number {
  return Math.ceil(1.5 * given.blur) + Math.ceil(Math.max(Math.abs(given.x), Math.abs(given.y)));
}

export function shadow(given: Shadow, name: string): string {
  const room = shadowRoom(given);
  const [red, green, blue] = rgb(given.colour);
  const pad = `pad=iw+${2 * room}:ih+${2 * room}:${room + pyRound(given.x)}:${room + pyRound(given.y)}`;
  let alpha = `[${name}cast]alphaextract` + (given.opacity < 1 ? `,lut=c0=val*${fmtG(given.opacity)}` : "") + `,${pad}:color=black`;
  if (given.blur) alpha += `,gblur=sigma=${fmtG(given.blur / 2)}`;
  return (
    `split[${name}lifted][${name}under];[${name}under]split[${name}tint][${name}cast]` +
    `;[${name}tint]lutrgb=r=${red}:g=${green}:b=${blue},${pad}:color=0x${given.colour.slice(1)}@0[${name}tinted]` +
    `;${alpha}[${name}alpha];[${name}tinted][${name}alpha]alphamerge[${name}shadow]` +
    `;[${name}shadow][${name}lifted]overlay=${room}:${room}:format=rgb`
  );
}

export function rgb(colour: string): [number, number, number] {
  return [parseInt(colour.slice(1, 3), 16), parseInt(colour.slice(3, 5), 16), parseInt(colour.slice(5, 7), 16)];
}

export function logoOverlay(watermark: WatermarkEvent, below: string, out: string, index = 1): string {
  const area = watermark.area;
  return (
    `[${index}:v]scale=${area.width}:${area.height}:flags=lanczos,format=rgba,colorchannelmixer=aa=${fmtG(watermark.opacity)}[logo];` +
    `${below}[logo]overlay=${area.x}:${area.y}:eof_action=repeat${out}`
  );
}

export function textWatermark(plan: RenderPlan): WatermarkEvent | null {
  return plan.watermark !== null && plan.watermark !== undefined && plan.watermark.kind === "text" ? plan.watermark : null;
}

export function pad(plan: RenderPlan, panel: Panel): string {
  const area = panel.area;
  if (area.width === plan.width && area.height === plan.height) return "";
  return `,pad=${plan.width}:${plan.height}:${area.x}:${area.y}:black`;
}

// The Faces the plan's ASS script sets text in.
export function faces(plan: RenderPlan): Set<string> {
  const found = new Set<string>();
  if (plan.captions.length) found.add(plan.caption_style.font);
  if (plan.hook) found.add(plan.hook_style.font);
  if (textWatermark(plan)) found.add(plan.watermark_style.font);
  return found;
}

// ---- The ASS script ----

export function ass(plan: RenderPlan): string {
  const caption = plan.caption_style;
  const hook = plan.hook_style;
  const watermark = textWatermark(plan);
  const script = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${plan.width}`,
    `PlayResY: ${plan.height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: None",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, " +
      "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, " +
      "MarginR, MarginV, Encoding",
    captionStyle(caption),
    `Style: Hook,${faceFamily(hook.font)},${hook.size},${styleColour(hook.colour)},${styleColour(hook.colour)},` +
      `${styleColour(hook.outline_colour)},${backColour(hook.shadow)},0,0,0,0,100,100,0,0,1,` +
      `${hook.outline},${fmtG(plainShadow(hook.shadow))},5,0,0,0,1`,
    ...(watermark ? [watermarkStyle(plan.watermark_style)] : []),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  if (watermark) script.push(watermarkEvent(watermark, plan.watermark_style, planDuration(plan)));
  for (const event of plan.captions) script.push(...captionEvents(event, caption));
  if (plan.hook) script.push(...hookEvents(plan.hook, hook));
  return script.join("\n") + "\n";
}

export function captionStyle(style: CaptionStyle): string {
  const text = styleColour(style.colour);
  const edge = styleColour(style.outline_colour);
  const back = backColour(style.shadow);
  return (
    `Style: Caption,${faceFamily(style.font)},${style.size},${text},${text},${edge},${back},0,0,0,0,100,100,0,0,1,` +
    `${style.outline},${fmtG(plainShadow(style.shadow))},5,0,0,0,1`
  );
}

export function plainShadow(given: DropShadow): number {
  const [x, y] = dropShadowOffset(given);
  return dropShadowOn(given) && !given.blur && x === y && y > 0 ? x : 0.0;
}

export function drawnShadow(given: DropShadow): DropShadow | null {
  return dropShadowOn(given) && !plainShadow(given) ? given : null;
}

export function backColour(given: DropShadow): string {
  return styleColour(given.colour, plainShadow(given) ? given.opacity : 1.0);
}

export function watermarkStyle(style: WatermarkStyle): string {
  const text = styleColour(style.colour);
  const edge = styleColour("#000000");
  const outline = style.outline ? Math.max(1, pyRound(style.size / 20)) : 0;
  return `Style: Watermark,${faceFamily(style.font)},${style.size},${text},${text},${edge},${edge},0,0,0,0,100,100,0,0,1,` + `${outline},0,5,0,0,0,1`;
}

const hex2 = (value: number) => value.toString(16).toUpperCase().padStart(2, "0");

export function watermarkEvent(event: WatermarkEvent, style: WatermarkStyle, duration: number): string {
  const area = event.area;
  let place = `\\pos(${fmtG(area.x + area.width / 2)},${fmtG(area.y + area.height / 2)})\\alpha&H${hex2(pyRound((1 - event.opacity) * 255))}&`;
  if (event.size !== style.size) place += `\\fs${fmtG(event.size)}`;
  return `Dialogue: 0,${assTime(0)},${assTime(duration)},Watermark,,0,0,0,,{${place}}${assText(event.text)}`;
}

export function captionEvents(event: Cue, style: CaptionStyle): string[] {
  const area = event.area;
  const centreX = area.x + area.width / 2;
  const centreY = area.y + area.height / 2;
  const sized = (event.size !== style.size ? `\\fs${fmtG(event.size)}` : "") + spacing(style.tracking);
  const place = `\\pos(${fmtG(tracked(centreX, style.tracking))},${fmtG(centreY)})` + sized;
  const drawn = drawnShadow(style.shadow);

  const shown = (active: number | null = null): string => {
    let i = 0;
    return event.lines
      .map((line) =>
        line
          .map((word) =>
            i++ === active
              ? `{\\c${tagColour(style.active_colour)}}${assText(word.text)}{\\c${tagColour(style.colour)}}`
              : assText(word.text),
          )
          .join(" "),
      )
      .join("\\N");
  };

  const plain = shown();

  const shadowed = (layer: number, start: string, end: string): string[] => {
    if (drawn === null) return [];
    const [dx, dy] = dropShadowOffset(drawn);
    const under = `\\pos(${fmtG(tracked(centreX, style.tracking) + dx)},${fmtG(centreY + dy)})${sized}${shadowTags(drawn, style.outline)}`;
    return [`Dialogue: ${layer},${start},${end},Caption,,0,0,0,,{${under}}${plain}`];
  };

  if (style.highlight === "none") {
    const start = assTime(event.start);
    const end = assTime(event.end);
    return start < end ? [...shadowed(0, start, end), `Dialogue: 0,${start},${end},Caption,,0,0,0,,{${place}}${plain}`] : [];
  }
  const events: string[] = [];
  cueWords(event).forEach((word, i) => {
    const start = assTime(word.start);
    const end = assTime(word.end);
    if (start >= end) return;
    if (style.highlight === "box") {
      events.push(`Dialogue: 0,${start},${end},Caption,,0,0,0,,${highlightBox(event, i, style)}`);
      events.push(...shadowed(1, start, end));
      events.push(`Dialogue: 1,${start},${end},Caption,,0,0,0,,{${place}}${plain}`);
      return;
    }
    events.push(...shadowed(0, start, end));
    events.push(`Dialogue: 0,${start},${end},Caption,,0,0,0,,{${place}}${shown(i)}`);
  });
  return events;
}

// len() of a str: its code points.
const length = (text: string): number => Array.from(text).length;

export function highlightBox(event: Cue, index: number, style: CaptionStyle): string {
  const metrics = fontMetrics(style.font);
  const size = event.size;
  const tracking = style.tracking;
  let row = 0;
  while (index >= event.lines[row].length) {
    index -= event.lines[row].length;
    row += 1;
  }
  const words = event.lines[row].map((word) => word.text);
  const line = fontMetricsWidth(metrics, words.join(" "), size, tracking);
  const beforeText = words.slice(0, index).join(" ") + (index ? " " : "");
  const before = fontMetricsWidth(metrics, beforeText, size) + tracking * length(beforeText);
  const word = fontMetricsWidth(metrics, words[index], size, tracking);
  const [padX, padY, radius] = highlightShape(style, size);
  const area = event.area;
  const middle = area.y + area.height / 2 + (row - (event.lines.length - 1) / 2) * size;
  const baseline = middle - size / 2 + (metrics.ascent / metrics.units) * size;
  const cap = (metrics.cap_height / metrics.units) * size;
  const left = area.x + area.width / 2 - line / 2 + before - padX;
  const top = baseline - cap - padY;
  const width = pyRound(word + 2 * padX);
  const height = pyRound(cap + 2 * padY);
  return (
    `{\\an7\\pos(${fixed(left, 1)},${fixed(top, 1)})\\p1\\bord0\\shad0\\c${tagColour(style.active_colour)}}` +
    `${roundedBox(width, height, Math.min(pyRound(radius), Math.floor(height / 2)))}{\\p0}`
  );
}

export function highlightShape(style: CaptionStyle, size: number): [number, number, number] {
  const scale = size / style.size;
  return [
    style.padding_x === null || style.padding_x === undefined ? HIGHLIGHT_PAD_X * size : style.padding_x * scale,
    style.padding_y === null || style.padding_y === undefined ? HIGHLIGHT_PAD_Y * size : style.padding_y * scale,
    style.radius === null || style.radius === undefined ? HIGHLIGHT_RADIUS * size : style.radius * scale,
  ];
}

// One of the hook's Dialogue events before it is timed and animated.
interface Element {
  layer: number;
  align: number;
  x: number;
  y: number;
  y_format: string;
  alpha: string | null;
  tags: string;
  body: string;
  step: number;
  alpha_tag: string;
}

const element = (
  layer: number, align: number, x: number, y: number, yFormat: string, alpha: string | null, tags: string, body: string, step: number, alphaTag = "\\alpha",
): Element => ({ layer, align, x, y, y_format: yFormat, alpha, tags, body, step, alpha_tag: alphaTag });

export function hookEvents(hook: HookEvent, style: HookStyle): string[] {
  const metrics = fontMetrics(style.font);
  const size = hook.size;
  const elements: Element[] = [];
  const first = hook.kicker !== null && hook.kicker !== undefined ? 1 : 0;
  const strips = hook.boxes.length > 1;
  const pops = style.animation_in === "pop" || style.animation_out === "pop";
  if (style.box_opacity > 0) {
    const alpha = assAlpha(style.box_opacity);
    const bare = style.outline || plainShadow(style.shadow) ? "\\bord0\\shad0" : "";
    const tags = `\\p1${bare}\\c${tagColour(style.box_colour)}\\alpha${alpha}`;
    const border = hookBorder(style);
    const ringTags = `\\p1\\bord0\\shad0\\c${tagColour(style.border_colour)}\\alpha&H00&`;
    hook.boxes.forEach((box: Box, i: number) => {
      const radius = Math.min(style.radius, Math.floor(box.height / 2));
      const outer = roundedBox(box.width, box.height, radius);
      const step = strips ? first + i : first;
      const [x, y, align] = pops ? [box.x + box.width / 2, box.y + box.height / 2, 5] : [box.x, box.y, 7];
      if (border) {
        const inside = roundedBox(box.width - 2 * border, box.height - 2 * border, Math.max(radius - border, 0));
        const inner = movedDrawing(inside, border, border);
        const fill = pops ? inside : inner;
        elements.push(element(1, align, x, y, "g", alpha, tags, `${fill}{\\p0}`, step));
        const ring = `${outer} ${reversedDrawing(inner)}{\\p0}`;
        elements.push(element(1, align, x, y, "g", null, ringTags, ring, step));
      } else {
        elements.push(element(1, align, x, y, "g", alpha, tags, `${outer}{\\p0}`, step));
      }
    });
  }
  if (hook.kicker !== null && hook.kicker !== undefined) {
    const kicker = hook.kicker;
    const box = kicker.box;
    const drawing = `${roundedBox(box.width, box.height, Math.floor(box.height / 2))}{\\p0}`;
    const tags = `\\p1\\bord0\\shad0\\c${tagColour(style.kicker_box_colour)}\\alpha&H00&`;
    if (pops) elements.push(element(1, 5, box.x + box.width / 2, box.y + box.height / 2, "g", null, tags, drawing, 0));
    else elements.push(element(1, 7, box.x, box.y, "g", null, tags, drawing, 0));
    const [x, baseline] = kicker.anchor;
    const centreY = fontMetricsCentreY(metrics, baseline, kicker.size);
    const textTags = `\\fs${fmtG(kicker.size)}\\bord0\\shad0\\c${tagColour(style.kicker_colour)}`;
    elements.push(element(2, 5, x, centreY, ".1f", null, textTags, assText(kicker.text), 0));
  }
  if (hook.quote !== null && hook.quote !== undefined) {
    const badge = hook.quote;
    const drawing = `${roundedBox(badge.width, badge.height, pyRound(QUOTE_RADIUS * badge.width))}{\\p0}`;
    const tags = `\\p1\\bord0\\shad0\\c${tagColour(style.quote_colour)}`;
    elements.push(element(3, 7, badge.x, badge.y, "g", null, tags, drawing, first));
    const marks = `${quoteMarks(badge.width)}{\\p0}`;
    elements.push(element(4, 7, badge.x, badge.y, "g", null, "\\p1\\bord0\\shad0\\c&HFFFFFF&", marks, first));
  }
  const sized = (size !== style.size ? `\\fs${fmtG(size)}` : "") + spacing(style.tracking);
  const centres = hook.anchors.map(([x, baseline]) => [tracked(x, style.tracking), fontMetricsCentreY(metrics, baseline, size)]);
  const drawn = drawnShadow(style.shadow);
  if (drawn !== null) {
    const [dx, dy] = dropShadowOffset(drawn);
    const alphaTag = style.outline ? "\\3a" : "\\1a";
    const alpha = assAlpha(drawn.opacity);
    const tags = sized + shadowTags(drawn, style.outline);
    hook.lines.forEach((line, i) => {
      if (i >= centres.length) return;
      const [x, y] = centres[i];
      elements.push(element(2, 5, x + dx, y + dy, ".1f", alpha, tags, assText(line), first + i, alphaTag));
    });
  }
  hook.lines.forEach((line, i) => {
    if (i >= centres.length || i >= hook.emphasis.length) return;
    const [x, y] = centres[i];
    elements.push(element(2, 5, x, y, ".1f", null, sized, emphasised(line, hook.emphasis[i] as [number, number][], style), first + i));
  });

  const step = stagger(hook, style, first + hook.lines.length - 1);
  const events: [number, number, string][] = panelEvents(hook, style).map((event, i) => [-1, i, event]);
  elements.forEach((each, order) => {
    hookPhases(hook, style, each.step * step).forEach(([begin, finish, phase], part) => {
      const start = assTime(begin);
      const end = assTime(finish);
      if (start >= end) return;
      const span = pyRound((finish - begin) * 1000);
      const [place, motion] = hookMotion(phase, span, each.x, each.y, each.y_format, each.alpha, style, each.alpha_tag);
      const text =
        each.layer === 1 || each.alpha_tag !== "\\alpha"
          ? `{\\an${each.align}${place}${each.tags}${motion}}${each.body}`
          : `{\\an${each.align}${place}${motion}${each.tags}}${each.body}`;
      events.push([part, order, `Dialogue: ${each.layer},${start},${end},Hook,,0,0,0,,${text}`]);
    });
  });
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return events.map(([, , event]) => event);
}

export function panelEvents(hook: HookEvent, style: HookStyle): string[] {
  const panel = hook.panel;
  if (panel === null || panel === undefined) return [];
  const [on, off] = hookEnds(hook, style);
  const tags = `\\an7\\pos(${panel.x},${panel.y})\\p1\\bord0\\shad0` + (on || off ? `\\fad(${pyRound(on * 1000)},${pyRound(off * 1000)})` : "");
  const start = assTime(hook.start);
  const end = assTime(hook.end);
  const fill = `{${tags}\\c${tagColour(style.box_colour)}\\alpha${assAlpha(style.box_opacity)}}${roundedBox(panel.width, panel.height, 0)}{\\p0}`;
  const events = [`Dialogue: 1,${start},${end},Hook,,0,0,0,,${fill}`];
  const border = hookBorder(style);
  if (border) {
    const line = `{${tags}\\c${tagColour(style.border_colour)}\\alpha&H00&}${roundedBox(panel.width, border, 0)}{\\p0}`;
    events.push(`Dialogue: 1,${start},${end},Hook,,0,0,0,,${line}`);
  }
  return events;
}

export function emphasised(line: string, spans: [number, number][], style: HookStyle): string {
  const chars = Array.from(line);
  const slice = (from: number, to?: number) => chars.slice(from, to).join("");
  let text = "";
  let at = 0;
  for (const [start, end] of spans) {
    text +=
      `${assText(slice(at, start))}{\\c${tagColour(style.emphasis_colour)}}${assText(slice(start, end))}` + `{\\c${tagColour(style.colour)}}`;
    at = end;
  }
  return text + assText(slice(at));
}

export const QUOTE_RADIUS = 0.22;
export const QUOTE_DOT_RADIUS = 11;
export const QUOTE_DOTS: [number, number][] = [
  [35, 58.8],
  [65, 58.8],
];

export function quoteMarks(width: number): string {
  const scale = width / 100;
  const r = QUOTE_DOT_RADIUS;
  const c = 0.5523 * r;
  const at = (x: number, y: number) => `${fixed(x * scale, 1)} ${fixed(y * scale, 1)}`;
  const shapes: string[] = [];
  for (const [x, y] of QUOTE_DOTS) {
    shapes.push(
      `m ${at(x + r, y)} b ${at(x + r, y + c)} ${at(x + c, y + r)} ${at(x, y + r)} ` +
        `b ${at(x - c, y + r)} ${at(x - r, y + c)} ${at(x - r, y)} b ${at(x - r, y - c)} ${at(x - c, y - r)} ${at(x, y - r)} ` +
        `b ${at(x + c, y - r)} ${at(x + r, y - c)} ${at(x + r, y)}`,
    );
    shapes.push(
      `m ${at(x - r, y)} b ${at(x - r, y - 1.5 * r)} ${at(x - 0.4 * r, y - 2.3 * r)} ${at(x + 0.8 * r, y - 2.6 * r)} ` +
        `l ${at(x + 0.8 * r, y - 1.9 * r)} b ${at(x + 0.1 * r, y - 1.7 * r)} ${at(x - 0.1 * r, y - 1.3 * r)} ${at(x - 0.1 * r, y - r)}`,
    );
  }
  return shapes.join(" ");
}

export const HOOK_STAGGER_SECS = 0.08;
export const POP_FROM = 70;
export const SLIDE_PX = 60;

export function hookEnds(hook: Shown, style: Motion): [number, number] {
  const most = (hook.end - hook.start) / 2;
  const on = style.animation_in !== "none" ? Math.min(style.animation_ms / 1000, most) : 0.0;
  const off = style.animation_out !== "none" ? Math.min(style.animation_ms / 1000, most) : 0.0;
  return [on, off];
}

export function stagger(hook: HookEvent, style: HookStyle, steps: number): number {
  if (style.animation_in === "none" || !steps) return 0.0;
  const [on, off] = hookEnds(hook, style);
  return Math.max(0.0, Math.min(HOOK_STAGGER_SECS, (hook.end - hook.start - on - off) / steps));
}

export function hookPhases(hook: Shown, style: Motion, delay = 0.0): [number, number, string][] {
  const moving = ["pop", "slide"];
  if (!moving.includes(style.animation_in) && !moving.includes(style.animation_out)) return [[hook.start + delay, hook.end, "fade"]];
  const [on, off] = hookEnds(hook, style);
  const begin = hook.start + delay;
  return [
    [begin, begin + on, "in"],
    [begin + on, hook.end - off, "hold"],
    [hook.end - off, hook.end, "out"],
  ];
}

const yText = (y: number, format: string): string => (format === "g" ? fmtG(y) : fixed(y, 1));

export function hookMotion(
  phase: string,
  span: number,
  x: number,
  y: number,
  yFormat: string,
  alpha: string | null,
  style: Motion,
  alphaTag = "\\alpha",
): [string, string] {
  const shown = alpha || "&H00&";
  const a = alphaTag;
  const place = `\\pos(${fmtG(x)},${yText(y, yFormat)})`;
  if (phase === "fade") {
    const on = style.animation_in === "fade" ? style.animation_ms : 0;
    const off = style.animation_out === "fade" ? style.animation_ms : 0;
    return [place, on || off ? `\\fad(${on},${off})` : ""];
  }
  const animation = phase === "in" ? style.animation_in : phase === "out" ? style.animation_out : "none";
  if (animation === "fade") return [place, phase === "in" ? `\\fad(${span},0)` : `\\fad(0,${span})`];
  if (animation === "pop") {
    if (phase === "in") return [place, `\\fscx${POP_FROM}\\fscy${POP_FROM}${a}&HFF&\\t(\\fscx100\\fscy100${a}${shown})`];
    return [place, `\\t(\\fscx${POP_FROM}\\fscy${POP_FROM}${a}&HFF&)`];
  }
  if (animation === "slide") {
    const here = `${fmtG(x)},${yText(y, yFormat)}`;
    const below = `${fmtG(x)},${yText(y + SLIDE_PX, yFormat)}`;
    if (phase === "in") return [`\\move(${below},${here})`, `${a}&HFF&\\t(${a}${shown})`];
    return [`\\move(${here},${below})`, `\\t(${a}&HFF&)`];
  }
  return [place, ""];
}

// _range: input options that read just the Clip's range of the Source.
export function range(plan: RenderPlan): string[] {
  return ["-ss", fixed(plan.start, 3), "-t", fixed(planDuration(plan), 3)];
}

// str.splitlines's line boundaries.
const LINE_BREAKS = new RegExp("\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029]");

// The last `count` lines of what ffmpeg said, on one line, for an error message.
export function lastLines(text: string, count = 3): string {
  const lines = text.trim().split(LINE_BREAKS);
  if (lines.length === 1 && lines[0] === "") return "";
  return lines.slice(-count).join(" ");
}
