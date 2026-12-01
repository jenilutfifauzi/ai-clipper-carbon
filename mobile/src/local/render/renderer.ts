// The Renderer (backend/app/renderer.py, its first half; the drawing of Overlays, picture layers and
// the ASS script is rendererDraw.ts): a Render Plan executed with the phone's ffmpeg (native/ffmpeg.ts,
// FFmpegKit), making a Clip's MP4 and poster, a frame, or its sound alone, with the same ffmpeg
// arguments the server runs, byte for byte (the leading ffmpeg binary left out, as the runner takes
// them). The command builders are pure and exported; the Renderer class runs them and writes the
// files beside them through render/io.ts.
//
// Where the phone differs from the server:
// - Keyed pictures' frame processes (app/frames.py: OpenCV threads writing raw frames to pipes) aren't
//   ported: no feed is ever made, so a keyed Overlay, Scene or picture layer is drawn still, at its
//   constants, as the backend's own `_command` draws a keyed one without a feed.
// - The encoders aren't probed (`available_codecs`): FFmpegKit full-gpl has libx264, libx265 and aac;
//   an encoder that isn't there fails its encode, and the next is tried, as on the server.
// - The Faces a script sets text in are copied into the render's fonts folder (the server links them).

import { ffmpegRunner } from "../native/ffmpeg.ts";
import { assFilter, filterValue } from "./ass.ts";
import { effectChain, MEASURED_GAIN, NORMALIZE, normalizeGain, type AudioEffect } from "./audioEffects.ts";
import { unscaled, type Box } from "./canvas.ts";
import { codecEncoders, RENDER_TUNING, type RenderTuning } from "./config.ts";
import { duckSteps } from "./ducking.ts";
import { AUDIO_KBPS, EXPORT_SETTINGS, encoderArgs, outputSize, type ExportSettings } from "./encoding.ts";
import { facePath, findFace } from "./fonts.ts";
import { gradeFilters } from "./grading.ts";
import { renderIo, suffix, stem, withName } from "./io.ts";
import { linearSteps } from "./keyframes.ts";
import type { AudioEvent, MatteRead, OverlayEvent, Panel, RenderPlan, ScenePlan, SegmentPlan, TransitionEvent } from "./planner.ts";
import { filled, onFrame } from "./planner.ts";
import type { PictureLayer, PictureLayout } from "./plannerText.ts";
import { fixed, fmtG, PyFloat, pyJsonDumps, pyRound, pyStr, sha256Hex } from "./py.ts";
import {
  adjustment,
  ass,
  behindInputs,
  faces as scriptFaces,
  feathered,
  lastLines,
  lay,
  layerInputs,
  logoOverlay,
  looped,
  overlay,
  overlayInputs,
  pad,
  picture as drawnPicture,
  pictureLayer,
  range,
  rate,
  rateValue,
  resampled,
  sceneBehind,
  sceneInputs,
  slotKey,
  textWatermark,
  type Behind,
  type Feeds,
  type LaidOverlay,
  type Lay,
} from "./rendererDraw.ts";
import { drawnScale, scaledPlan } from "./scaledPlan.ts";
import { overlayTime, segmentTimeOf, timeLength, timeSpan } from "./segmentTime.ts";
import { RECIPES, transitionLength, type Side } from "./transitions.ts";
import { videoEffectChain } from "./videoEffects.ts";

// The `blend` filter's mode of each Blend Mode but Normal (docs/adr/0014).
export const BLEND_MODES: Record<string, string> = {
  multiply: "multiply", screen: "screen", add: "addition", lighten: "lighten", darken: "darken",
};

// The highlight box's padding around its Word, in sizes of the line's font, and its corners' radius.
export const HIGHLIGHT_PAD_X = 0.12;
export const HIGHLIGHT_PAD_Y = 0.08;
export const HIGHLIGHT_RADIUS = 0.12;

export type AudioFormat = "wav" | "m4a";

// Files by id (the songs and videos a plan plays), as filesystem paths.
export type Files = Record<string, string>;

// The render was cut short: Stop, or the app stopping.
export class RenderStopped extends Error {}

// What made a Clip: its video encoder, and whether it did VBR where CBR was asked for.
export interface Encoded {
  encoder: string;
  bitrate_fallback: boolean;
}

// A cut-out picture of the plan: "segment:<i>", "overlay:<i>" or "behind:<i>" (MattePlace).
export const mattePlace = (kind: "segment" | "overlay" | "behind", place: number): string => `${kind}:${place}`;
// The concat listings of the cut-out pictures' Matte pieces, by their files (`listingKey`).
export type Listings = Map<string, string>;
export const listingKey = (files: readonly string[]): string => files.join("\u0000");

// ---- A plan's properties and time, as planner.py's dataclasses give them ----

// RenderPlan.duration
export function planDuration(plan: RenderPlan): number {
  return plan.segments.length ? plan.segments[plan.segments.length - 1].end : timeLength(segmentTimeOf(plan.start, plan.end));
}

// RenderPlan.picture_layers: its Shapes, then its Text Layers.
export const planPictureLayers = (plan: RenderPlan): PictureLayer[] => [...(plan.shapes as PictureLayer[]), ...(plan.texts as PictureLayer[])];

const segmentPlanTime = (segment: SegmentPlan) =>
  segmentTimeOf(segment.source_start, segment.source_end, segment.speed, segment.reverse, segment.hold ?? null);
const eventTime = (event: AudioEvent | OverlayEvent) => overlayTime(event.offset, event.end - event.start, event.speed, event.reverse);

// planner.own_volume: the Clip's own volume for the Source's sound, 1 for any other.
function ownVolume(event: AudioEvent | SegmentPlan, sourceVolume: number): number {
  const source = "source_start" in event ? event.media === null || event.media === undefined : (event as AudioEvent).source;
  return source ? sourceVolume : 1.0;
}

// A number as Python prints one that may be an int (a Literal loudness) or a float.
const num = (value: number): string => (Number.isInteger(value) ? String(value) : pyStr(value));

// f"{value:+.6g}"
const signed = (value: number): string => {
  const text = fmtG(value, 6);
  return text.startsWith("-") ? text : `+${text}`;
};

// ---- Checks ----

export function check(plan: RenderPlan): void {
  if (!plan.scenes.length || !plan.scenes.every((scene) => scene.panels.length || scene.picture)) {
    throw new Error("A Render Plan needs at least one scene, each with at least one panel or a picture");
  }
  let first = 0;
  for (const segment of plan.segments) {
    const scenes = plan.scenes.slice(first, first + segment.scenes);
    first += segment.scenes;
    if (!segment.background_removal) continue;
    checkMatte(segment.matte ?? null, `Segment ${segment.id}`, segment.reverse || Boolean(segment.read_from));
    if (scenes.some((scene) => scene.picture && Object.keys(scene.picture.motion ?? {}).length)) {
      throw new Error(`Segment ${segment.id} has a keyed picture (Keyframes), which Background removal can't draw yet`);
    }
  }
  for (const event of [...plan.overlays, ...plan.behind]) {
    if (event.background_removal) checkMatte(event.matte ?? null, `Overlay ${event.id}`, event.reverse);
  }
}

export function checkMatte(matte: MatteRead | null, name: string, reversed: boolean): void {
  if (matte === null || !matte.files.length) throw new Error(`${name}'s Matte wasn't made, so its background can't be removed`);
  if (reversed && (matte.copy === null || matte.copy === undefined)) {
    throw new Error(`${name}'s reversed Matte wasn't made, so its background can't be removed`);
  }
}

// ---- Frames ----

// The number of the frame of a Clip `duration` long at `fps` that shows at `at` seconds into it.
export function shownFrame(at: number, fps: number, duration: number): number {
  return Math.max(0, Math.min(Math.floor(at * fps + 1e-6), Math.ceil(duration * fps - 1e-6) - 1));
}

// `plan` without the Overlays and Adjustment Layers that don't show on the frame shown at `at`.
export function atFrame(plan: RenderPlan, at: number): RenderPlan {
  const fps = plan.fps > 0 ? plan.fps : 30;
  const time = shownFrame(at, fps, planDuration(plan)) / fps;
  const near = 1 / fps;
  const shows = (event: { start: number; end: number }) => event.start - near <= time && time <= event.end + near;
  return { ...plan, overlays: plan.overlays.filter(shows), behind: plan.behind.filter(shows), adjustment_layers: plan.adjustment_layers.filter(shows) };
}

// The layouts of the pictures a render of `plan` as `exportSettings` say draws, at its size.
export function pictureLayouts(plan: RenderPlan, exportSettings: ExportSettings): PictureLayout[] {
  return planPictureLayers(scaledPlan(plan, outputSize(exportSettings, [plan.width, plan.height]))).map((event) => event.layout);
}

// The codecs the phone's ffmpeg encodes (available_codecs): those with an encoder FFmpegKit full-gpl
// has, which isn't probed.
export const PHONE_ENCODERS = new Set(["libx264", "libx265"]);
export function availableCodecs(tuning: RenderTuning = RENDER_TUNING): Set<string> {
  return new Set(["h264", "hevc", "av1"].filter((codec) => codecEncoders(tuning, codec).some((encoder) => PHONE_ENCODERS.has(encoder))));
}

// ---- Inputs and sound ----

// How many arguments read one input: -ss, its start, -t, its length, -i, the file.
export const INPUT_ARGS = 6;
// How much of its video a Freeze frame reads, of which it holds the first frame.
export const HELD_READ_SECS = 0.5;

export function sourceInputs(plan: RenderPlan, source: string, files: Files, audioRate: number): [string[], string, string] {
  if (!plan.segments.length) return [[...range(plan), "-i", source], "", "[0:a:0]"];
  const inputs: string[] = [];
  for (const segment of plan.segments) {
    const file = segment.media || segment.read_from;
    const read = file ? files[file] : source;
    const span = segment.hold !== null && segment.hold !== undefined ? HELD_READ_SECS : timeSpan(segmentPlanTime(segment));
    inputs.push("-ss", fixed(segment.source_start, 3), "-t", fixed(span, 3), "-i", read);
  }
  const count = plan.segments.length;
  const plain = plan.segments.every(
    (segment) =>
      (segment.media === null || segment.media === undefined) && segment.volume === 1 && segment.speed === 1 &&
      (segment.hold === null || segment.hold === undefined) && !segment.gain.length && !(segment.fade_in || segment.fade_out) &&
      !segment.muted && !segment.audio_effects.length && !segment.video_effects.length,
  );
  if (plain && !plan.transitions.length) {
    return [inputs, Array.from({ length: count }, (_, i) => `[${i}:a:0]`).join("") + `concat=n=${count}:v=0:a=1[src];`, "[src]"];
  }
  const form = `aformat=sample_rates=${audioRate}:channel_layouts=stereo`;
  const chains: string[] = [];
  plan.segments.forEach((segment, i) => {
    if (segment.silent || (segment.hold !== null && segment.hold !== undefined) || segment.muted) {
      chains.push(`anullsrc=r=${audioRate}:cl=stereo,atrim=duration=${fixed(timeLength(segmentPlanTime(segment)), 3)}[a${i}]`);
      return;
    }
    const sped = speedFilters(segment.speed, segment.pitch, audioRate);
    const length = pyRound(segment.end - segment.start, 3);
    const faded = fades(segment.fade_in, segment.fade_out, length);
    const effected = effectChain(segment.audio_effects as AudioEffect[], audioRate, length);
    const zeroed = segment.gain.length || faded.length || effected.length ? [...sped, "asetpts=PTS-STARTPTS", ...effected] : sped;
    const own = ownVolume(segment, plan.source_volume);
    const level = segment.gain.length
      ? [...volume(segment.gain, segment.volume), ...(own !== 1 ? [`volume=${fmtG(own)}`] : [])]
      : [`volume=${fmtG(segment.volume * own)}`];
    chains.push(`[${i}:a:0]${[...zeroed, ...level, ...faded].join(",")},${form}[a${i}]`);
  });
  if (plan.transitions.length) {
    chains.push(joins(plan, Array.from({ length: count }, (_, i) => `[a${i}]`), "a", "[srcv]"));
  } else {
    chains.push(Array.from({ length: count }, (_, i) => `[a${i}]`).join("") + `concat=n=${count}:v=0:a=1[srcv]`);
  }
  return [inputs, chains.join(";") + ";", "[srcv]"];
}

// The Clip's sound as the encode and the measurement hear it: the Source's inputs, the music's (after
// `between` other inputs), how many those are, and the filters that mix them.
export function sound(plan: RenderPlan, source: string, files: Files, audioRate: number, between = 0): [string[], string[], number, string] {
  const [sources, sounds, heard] = sourceInputs(plan, source, files, audioRate);
  const [inputs, reads] = musicInputs(plan, files, sources.length / INPUT_ARGS + between, source);
  const mix = audioMix(plan, reads, audioRate, heard);
  return [sources, inputs, musicCount(reads), mix !== null ? `${sounds}${mix};[mix]` : `${sounds}${heard}`];
}

// The inputs and filters of `plan`'s one item's sound.
export function aloneSound(plan: RenderPlan, source: string, files: Files, audioRate: number): [string[], string] {
  if (plan.audio.length) {
    const [event] = plan.audio;
    const [inputs, reads] = musicInputs(plan, files, 0, source);
    const bed = `anullsrc=r=${audioRate}:cl=stereo,atrim=duration=${fixed(event.end - event.start, 3)}[bed];`;
    return [inputs, `${bed}${audioMix(plan, reads, audioRate, "[bed]")};[mix]`];
  }
  const [inputs, sounds, heard] = sourceInputs(plan, source, files, audioRate);
  const mix = audioMix(plan, new Map(), audioRate, heard);
  return [inputs, mix !== null ? `${sounds}${mix};[mix]` : `${sounds}${heard}`];
}

const SILENT_LUFS = -70.0;
const MEASURED_VERSION = 1;

// `plan` with only `item`'s sound, from 0 s, before its volume.
export function unvolumed(plan: RenderPlan, item: SegmentPlan | AudioEvent): RenderPlan {
  const length = pyRound(item.end - item.start, 3);
  const bare = { ...plan, segments: [], audio: [], transitions: [], source_volume: 1.0 };
  const level = { start: 0.0, end: length, volume: 1.0, gain: [], fade_in: 0.0, fade_out: 0.0, muted: false };
  if ("source_start" in item) return { ...bare, segments: [{ ...item, ...level }] };
  return { ...bare, audio: [{ ...(item as AudioEvent), ...level, duck: null, speech: false, ducked: [] }] };
}

// The name of the Normalize loudness measurement of `alone`'s one sound.
export function measuredKey(source: string, alone: RenderPlan, files: Files, audioRate: number): string {
  let item: Record<string, unknown>;
  if (alone.segments.length) {
    const [segment] = alone.segments;
    const file = segment.media || segment.read_from;
    item = { file: file ? files[file] : source, start: segment.source_start, end: segment.source_end, speed: segment.speed, pitch: segment.pitch, reverse: segment.reverse };
  } else {
    const [event] = alone.audio;
    item = {
      file: event.media === null || event.media === undefined ? source : files[event.media], offset: event.offset,
      span: timeSpan(eventTime(event)), speed: event.speed, pitch: event.pitch, reverse: event.reverse,
    };
  }
  const [heard] = alone.segments.length ? alone.segments : alone.audio;
  const made = {
    version: MEASURED_VERSION, rate: audioRate, ...item, secs: heard.end - heard.start,
    effects: (heard.audio_effects as AudioEffect[])
      .filter((effect) => effect.enabled)
      .map((effect) => [effect.id, Object.entries(effect.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]),
  };
  const floats = new Set(["start", "end", "speed", "offset", "span", "secs", "effects"]);
  return sha256Hex(pyJsonDumps(made, { sortKeys: true, floats: (key) => floats.has(key) })).slice(0, 32);
}

// Filters that take the mix to `lufs` with the `loudness` measured of it; only resampled without.
export function normalized(tuning: RenderTuning, lufs: number | null, loudness: Record<string, string> | null): string {
  if (lufs === null || loudness === null) return `aresample=${tuning.audio_rate}`;
  return (
    `aresample=${tuning.audio_rate},loudnorm=I=${num(lufs)}:TP=${num(tuning.true_peak_db)}:LRA=${num(tuning.loudness_range)}` +
    `:measured_I=${loudness.input_i}:measured_TP=${loudness.input_tp}` +
    `:measured_LRA=${loudness.input_lra}:measured_thresh=${loudness.input_thresh}` +
    `:offset=${loudness.target_offset}:linear=true,aresample=${tuning.audio_rate}`
  );
}

// Filters that play a sound at `speed`, its pitch kept (atempo stages) or changed with it.
export function speedFilters(speed: number, pitch: boolean, audioRate: number): string[] {
  if (speed === 1) return [];
  if (!pitch) return tempoStages(speed).map((stage) => `atempo=${fmtG(stage, 6)}`);
  return [`aresample=${audioRate}`, `asetrate=${audioRate}*${fmtG(speed, 6)}`, `aresample=${audioRate}`];
}

export function tempoStages(speed: number): number[] {
  const stages: number[] = [];
  while (speed > 2) {
    stages.push(2.0);
    speed /= 2;
  }
  while (speed < 0.5) {
    stages.push(0.5);
    speed /= 0.5;
  }
  return [...stages, speed];
}

// Filters that join the Segments' pictures ("v") or sounds ("a") from `links` into `out`.
export function joins(plan: RenderPlan, links: string[], kind: "v" | "a", out: string): string {
  const into = new Map(plan.transitions.map((transition) => [transition.start, transition]));
  const chains: string[] = [];
  let joined = links[0];
  for (let i = 1; i < links.length; i++) {
    const segment = plan.segments[i];
    const label = i === links.length - 1 ? out : `[${kind}j${i}]`;
    const transition = into.get(segment.start);
    if (transition === undefined) {
      chains.push(`${joined}${links[i]}concat=n=2:v=${kind === "v" ? 1 : 0}:a=${kind === "a" ? 1 : 0}${label}`);
    } else if (kind === "v") {
      chains.push(...crossed(plan, transition, joined, links[i], label, `x${i}`));
    } else {
      chains.push(...soundsCrossed(transition, joined, links[i], label, `x${i}`));
    }
    joined = label;
  }
  return chains.join(";");
}

export const CUT_SECS = 0.02;

export function soundsCrossed(transition: TransitionEvent, outgoing: string, incoming: string, out: string, name: string): string[] {
  const length = transitionLength(transition);
  if (transition.sound === "cut") {
    const middle = length / 2 - CUT_SECS / 2;
    return [
      `${outgoing}afade=t=out:st=${fixed(transition.start + middle, 3)}:d=${pyStr(CUT_SECS)}[${name}ao]`,
      `${incoming}afade=t=in:st=${fixed(middle, 3)}:d=${pyStr(CUT_SECS)}[${name}ai]`,
      `[${name}ao][${name}ai]acrossfade=d=${fixed(length, 3)}:c1=nofade:c2=nofade${out}`,
    ];
  }
  const curves = transition.sound === "equal_power" ? ":c1=qsin:c2=qsin" : "";
  return [`${outgoing}${incoming}acrossfade=d=${fixed(length, 3)}${curves}${out}`];
}

export function crossed(plan: RenderPlan, transition: TransitionEvent, outgoing: string, incoming: string, out: string, name: string): string[] {
  const recipe = RECIPES[transition.kind];
  const chains: string[] = [];
  if (recipe.outgoing !== null) {
    const side: Side = { start: transition.start, incoming: false, width: plan.width, height: plan.height, name: `${name}o` };
    chains.push(`${outgoing}${recipe.outgoing(transition, side)}[${name}o]`);
    outgoing = `[${name}o]`;
  }
  if (recipe.incoming !== null) {
    const side: Side = { start: 0.0, incoming: true, width: plan.width, height: plan.height, name: `${name}i` };
    chains.push(`${incoming}${recipe.incoming(transition, side)}[${name}i]`);
    incoming = `[${name}i]`;
  }
  const length = transitionLength(transition);
  chains.push(`${outgoing}${incoming}xfade=transition=${recipe.xfade}:duration=${fixed(length, 3)}:offset=${fixed(transition.start, 3)}${out}`);
  return chains;
}

// ---- Pictures ----

const sizeOf = (plan: RenderPlan): [number, number] => [plan.width, plan.height];
const hasHold = (segment: SegmentPlan) => segment.hold !== null && segment.hold !== undefined;

// The filtergraph that draws a Clip of several Segments into [frame].
export function segmented(
  plan: RenderPlan,
  tuning: RenderTuning,
  drawn: Map<number, number> | null = null,
  matted: Map<string, string> | null = null,
  images: Files | null = null,
  behind: Behind | null = null,
): string {
  const chains: string[] = [];
  let first = 0;
  const given_behind: Behind = behind ?? new Map();
  plan.segments.forEach((segment, i) => {
    const scenes = plan.scenes.slice(first, first + segment.scenes);
    const keyed = new Map<number, number>();
    for (let j = 0; j < segment.scenes; j++) {
      const number = drawn?.get(first + j);
      if (number !== undefined) keyed.set(j, number);
    }
    const places = Array.from({ length: segment.scenes }, (_, j) => first + j);
    first += segment.scenes;
    let timing = "";
    if (hasHold(segment)) {
      timing = held(segment.hold!, resampled(plan) ? rate(plan) : null);
    } else if (segment.speed !== 1) {
      timing = `settb=AVTB,setpts=(PTS-STARTPTS)/${fmtG(segment.speed, 6)}-${fmtG(0.001 / rateValue(plan), 6)}/TB,fps=${rate(plan)}:round=up,`;
    }
    const given = `[${i}:v]${timing}`;
    const read = matted?.get(mattePlace("segment", i));
    if (read !== undefined) {
      chains.push(
        ...removedBackground(plan, tuning, segment, scenes, given, `${read}${timing}`, `g${i}`, keyed, images ?? {}, lay(plan, given_behind.get(slotKey("segment", i)) ?? null)),
      );
      return;
    }
    const graded = [
      ...[gradeFilters(segment.grade)].filter(Boolean),
      ...videoEffectChain(segment.video_effects, sizeOf(plan), null, `g${i}fx`, undefined, { frame: unscaled(sizeOf(plan)) }),
    ].join(",");
    const drawnTo = graded ? `[g${i}u]` : `[g${i}]`;
    chains.push(scenesGraph(plan, tuning, scenes, given, drawnTo, `g${i}s`, segment.start, keyed, null, images, sceneBehind(plan, given_behind, places)));
    if (graded) chains.push(`${drawnTo}${graded}[g${i}]`);
  });
  const count = plan.segments.length;
  const all = (prefix: string) => Array.from({ length: count }, (_, i) => `[${prefix}${i}]`).join("");
  if (!plan.transitions.length && !resampled(plan)) {
    chains.push(all("g") + `concat=n=${count}:v=1:a=0[frame]`);
    return chains.join(";");
  }
  for (let i = 0; i < count; i++) chains.push(`[g${i}]fps=${rate(plan)},settb=AVTB,format=yuv420p[n${i}]`);
  if (!plan.transitions.length) {
    chains.push(all("n") + `concat=n=${count}:v=1:a=0[frame]`);
    return chains.join(";");
  }
  chains.push(joins(plan, Array.from({ length: count }, (_, i) => `[n${i}]`), "v", "[frame]"));
  return chains.join(";");
}


type Draw = (
  plan: RenderPlan, scene: ScenePlan, name: string, given: string, out: string, tuning: RenderTuning, keyed?: number | null,
  images?: Files | null, behind?: Lay | null,
) => string;

export function removedBackground(
  plan: RenderPlan,
  tuning: RenderTuning,
  segment: SegmentPlan,
  scenes: ScenePlan[],
  given: string,
  matte: string,
  name: string,
  keyed: Map<number, number>,
  images: Files,
  behind: Lay | null = null,
): string[] {
  const removal = segment.background_removal!;
  const graded = gradeFilters(segment.grade, `${name}a`);
  const effects = videoEffectChain(segment.video_effects, sizeOf(plan), null, `${name}fx`, undefined, { frame: unscaled(sizeOf(plan)) });
  const feather = feathered(removal.feather);
  const shown = segment.media !== null && segment.media !== undefined ? scenes[0].picture : null;
  const [width, height] = shown ? shown.item_size : [plan.source_width, plan.source_height];
  const backdrop: Draw = (p, scene, n, g, o, t, k, i) => backdropScene(p, scene, n, g, o, t, k, i, segment.background ?? null);
  return [
    `${given}split=2[${name}v][${name}w]`,
    scenesGraph(plan, tuning, scenes, `[${name}v]`, `[${name}p]`, `${name}s`, segment.start, keyed),
    scenesGraph(plan, tuning, scenes, `${matte}scale=${width}:${height},`, `[${name}t]`, `${name}t`, segment.start, null, matteScene),
    `[${name}t]${["format=gray", ...feather].join(",")}[${name}m]`,
    `[${name}p][${name}m]${["alphamerge", ...[graded].filter(Boolean), ...effects].join(",")}[${name}c]`,
    scenesGraph(plan, tuning, scenes, `[${name}w]`, `[${name}b]`, `${name}u`, segment.start, null, backdrop, images),
    ...(behind !== null ? [behind(`[${name}b]`, `[${name}h]`, `${name}h`)] : []),
    `[${name}${behind !== null ? "h" : "b"}][${name}c]overlay=0:0[${name}]`,
  ];
}

export const matteScene: Draw = (plan, scene, name, given, out, tuning) => {
  if (scene.picture) return sceneGraph(plan, { ...scene, panels: [], colour: "#000000", image: null }, name, given, out, tuning);
  return sceneGraph(plan, { ...scene, panels: scene.panels.filter((panel) => !panel.blur) }, name, given, out, tuning);
};

export function backdropScene(
  plan: RenderPlan,
  scene: ScenePlan,
  name: string,
  given: string,
  out: string,
  tuning: RenderTuning,
  _keyed: number | null = null,
  images: Files | null = null,
  background: { kind: string; colour: string; image?: string | null } | null = null,
): string {
  let image: string | null = null;
  let panels: Panel[];
  let colour: string | null;
  if (scene.picture) {
    panels = scene.panels.slice(0, 1);
    colour = scene.colour ?? null;
    image = scene.image ?? null;
  } else if (background !== null && background.kind === "colour") {
    panels = [];
    colour = background.colour;
  } else if (background !== null && background.kind === "image") {
    panels = [];
    colour = null;
    image = background.image ?? null;
  } else {
    const cover = filled(plan.source_width, plan.source_height, scene.start, sizeOf(plan));
    panels = [{ ...cover, area: { x: 0, y: 0, width: plan.width, height: plan.height }, blur: true }];
    colour = null;
  }
  if (panels.length) return `${given}${panelFilters(plan, scene, `${name}p0`, panels[0], tuning)}${pad(plan, panels[0])}${out}`;
  return plain(plan, given, out, name, colour, image ? ((images ?? {})[image] ?? null) : null);
}

// Filters that make a frame of `colour` (black when null) for each of the frames `given`; with
// `image`, that image over it, covering the frame.
export function plain(plan: RenderPlan, given: string, out: string, name: string, colour: string | null, image: string | null = null): string {
  const rgb = (colour || "#000000").replace(/^#/, "");
  const frame = `${given}crop=2:2:0:0,format=rgb24,drawbox=c=0x${rgb}:t=fill,scale=${plan.width}:${plan.height},setsar=1`;
  if (image === null) return `${frame}${out}`;
  const size = `${plan.width}:${plan.height}`;
  return (
    `${frame}[${name}k];movie=${filterValue(image)},` +
    `scale=${size}:force_original_aspect_ratio=increase,crop=${size},setsar=1[${name}i];` +
    `[${name}k][${name}i]overlay=0:0:eof_action=repeat${out}`
  );
}

// The inputs that read each cut-out picture's Matte, numbered from `first`, and each one's read.
export function matteInputs(plan: RenderPlan, listings: Listings, first: number, layered: LaidOverlay[], behind: Behind): [string[], Map<string, string>] {
  const inputs: string[] = [];
  const reads = new Map<string, string>();
  const shown: [string, SegmentPlan | OverlayEvent, number, OverlayEvent | null][] = plan.segments.map((segment, i) => [
    mattePlace("segment", i), segment, hasHold(segment) ? HELD_READ_SECS : timeSpan(segmentPlanTime(segment)), null,
  ]);
  const events: [string, OverlayEvent][] = layered.filter((laid) => laid.feed === null || laid.feed === undefined).map((laid) => [mattePlace("overlay", laid.place), laid.event]);
  for (const parts of behind.values()) {
    for (const part of parts) if (part.feed === null || part.feed === undefined) events.push([mattePlace("behind", part.place), part.event]);
  }
  for (const [key, event] of events) shown.push([key, event, timeSpan(eventTime(event)), event.image ? event : null]);
  for (const [key, item, span, image] of shown) {
    const matte = readMatte(item);
    if (matte === null) continue;
    const number = first + reads.size;
    let given: string[];
    let timed: string;
    if (image !== null) {
      const loops = looped(image) ? ["-loop", "1", "-framerate", rate(plan), "-t", fixed(image.end - image.start, 3)] : [];
      given = [...loops, "-i", matte.files[0]];
      timed = "";
    } else {
      [given, timed] = matteInput(matte, span, listings);
    }
    inputs.push(...given);
    reads.set(key, timed ? `[${number}:v]${timed},` : `[${number}:v]`);
  }
  return [inputs, reads];
}

export function readMatte(item: SegmentPlan | OverlayEvent): MatteRead | null {
  const matte = item.matte;
  return item.background_removal && matte && matte.files.length ? matte : null;
}

export function matteInput(matte: MatteRead, span: number, listings: Listings): [string[], string] {
  if (matte.copy !== null && matte.copy !== undefined) return [["-ss", fixed(matte.copy_at, 3), "-t", fixed(span, 3), "-i", matte.copy], ""];
  const offset = matte.at;
  const listing = listings.get(listingKey(matte.files));
  if (listing === undefined) throw new Error("A Matte's pieces weren't listed");
  return [
    ["-f", "concat", "-safe", "0", "-t", fixed(offset + span + 1, 3), "-i", listing],
    `trim=start=${fixed(Math.max(0.0, offset - 1e-4), 6)}:duration=${fixed(span, 3)},setpts=PTS-${fixed(offset, 6)}/TB`,
  ];
}

// A file's path as a concat listing names it: quoted, a quote within escaped.
export function concatPath(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

// Filters that make a Freeze frame's picture: the first frame, held `hold` seconds.
export function held(hold: number, frameRate: string | null = null): string {
  const timed = frameRate === null ? "" : `fps=${frameRate},`;
  return `trim=end_frame=1,setpts=PTS-STARTPTS,${timed}tpad=stop_mode=clone:stop_duration=${fixed(hold, 3)},trim=duration=${fixed(hold, 3)},`;
}

// The filtergraph that draws the plan's Scenes (or `scenes`, from `offset` seconds into the Clip)
// from `given` into `out` (renderer._scenes).
export function scenesGraph(
  plan: RenderPlan,
  tuning: RenderTuning,
  scenes: ScenePlan[] | null = null,
  given = "[0:v]",
  out = "[frame]",
  prefix = "s",
  offset = 0.0,
  keyed: Map<number, number> | null = null,
  draw: Draw | null = null,
  images: Files | null = null,
  behind: Map<number, Lay> | null = null,
): string {
  const shown = scenes ?? plan.scenes;
  const numbers = keyed ?? new Map<number, number>();
  const drawing: Draw = draw ?? sceneGraph;
  const laid = (i: number) => behind?.get(i) ?? null;
  if (shown.length === 1) return drawing(plan, shown[0], `${prefix}0`, given, out, tuning, numbers.get(0) ?? null, images, laid(0));
  const count = shown.length;
  const chains = [`${given}split=${count}` + Array.from({ length: count }, (_, i) => `[${prefix}${i}]`).join("")];
  shown.forEach((scene, i) => {
    const bounds: string[] = [];
    if (i > 0) bounds.push(`start=${fixed(scene.start - offset - 0.5 / plan.fps, 4)}`);
    if (i < count - 1) bounds.push(`end=${fixed(scene.end - offset - 0.5 / plan.fps, 4)}`);
    chains.push(
      drawing(plan, scene, `${prefix}${i}`, `[${prefix}${i}]trim=${bounds.join(":")},setpts=PTS-STARTPTS,`, `[${prefix}v${i}]`, tuning, numbers.get(i) ?? null, images, laid(i)),
    );
  });
  chains.push(Array.from({ length: count }, (_, i) => `[${prefix}v${i}]`).join("") + `concat=n=${count}:v=1:a=0${out}`);
  return chains.join(";");
}

// Filters that draw `scene` from the frames `given` into `out` (renderer._scene).
export function sceneGraph(
  plan: RenderPlan,
  scene: ScenePlan,
  name: string,
  given: string,
  out: string,
  tuning: RenderTuning,
  keyed: number | null = null,
  images: Files | null = null,
  behind: Lay | null = null,
): string {
  if (scene.picture && keyed !== null) return keyedScene(plan, scene, name, given, out, tuning, keyed, images, behind);
  if (scene.picture) return framedScene(plan, scene, name, given, out, tuning, images, behind);
  const panels = scene.panels;
  const chains: string[] = [];
  if (panels.length === 1) {
    chains.push(`${given}${panelFilters(plan, scene, `${name}p0`, panels[0], tuning)}${pad(plan, panels[0])}${out}`);
  } else {
    const copies = panels.map((_, j) => `[${name}c${j}]`).join("");
    chains.push(`${given}split=${panels.length}${copies}`);
    let below = `[${name}l0]`;
    chains.push(`[${name}c0]${panelFilters(plan, scene, `${name}p0`, panels[0], tuning)}${pad(plan, panels[0])}${below}`);
    panels.slice(1).forEach((panel, index) => {
      const j = index + 1;
      chains.push(`[${name}c${j}]${panelFilters(plan, scene, `${name}p${j}`, panel, tuning)}[${name}d${j}]`);
      const above = j === panels.length - 1 ? out : `[${name}l${j}]`;
      chains.push(`${below}[${name}d${j}]overlay=${panel.area.x}:${panel.area.y}${above}`);
      below = above;
    });
  }
  return chains.join(";");
}

export function framedScene(
  plan: RenderPlan,
  scene: ScenePlan,
  name: string,
  given: string,
  out: string,
  tuning: RenderTuning,
  images: Files | null = null,
  behind: Lay | null = null,
): string {
  const shown = onFrame(scene.picture!, sizeOf(plan));
  const cover = covers(plan, scene);
  const chains = [`${given}split=2[${name}b][${name}f]`];
  if (scene.panels.length && !cover) {
    const panel = scene.panels[0];
    chains.push(`[${name}b]${panelFilters(plan, scene, `${name}p0`, panel, tuning)}${pad(plan, panel)}[${name}l]`);
  } else {
    chains.push(plain(plan, `[${name}b]`, `[${name}l]`, name, scene.colour ?? null, !cover ? imageOf(scene, images) : null));
  }
  let under = `[${name}l]`;
  if (behind !== null && !cover) {
    chains.push(behind(under, `[${name}h]`, `${name}h`));
    under = `[${name}h]`;
  }
  chains.push(drawnPicture(shown, `[${name}f]`, under, out, `${name}q`));
  return chains.join(";");
}

export function keyedScene(
  plan: RenderPlan,
  scene: ScenePlan,
  name: string,
  given: string,
  out: string,
  tuning: RenderTuning,
  index: number,
  images: Files | null = null,
  behind: Lay | null = null,
): string {
  const timed = `${given}setpts=PTS-STARTPTS,fps=${rate(plan)}:start_time=0:round=up,`;
  const chains: string[] = [];
  if (scene.panels.length) {
    const panel = scene.panels[0];
    chains.push(`${timed}${panelFilters(plan, scene, `${name}p0`, panel, tuning)}${pad(plan, panel)}[${name}l]`);
  } else {
    chains.push(plain(plan, timed, `[${name}l]`, name, scene.colour ?? null, imageOf(scene, images)));
  }
  let under = `[${name}l]`;
  if (behind !== null) {
    chains.push(behind(under, `[${name}h]`, `${name}h`));
    under = `[${name}h]`;
  }
  chains.push(`[${index}:v]setpts=PTS-STARTPTS[${name}q];${under}[${name}q]overlay=0:0${out}`);
  return chains.join(";");
}

// Whether a Scene of one picture covers the frame: opaque, unturned, the frame's bounds exactly.
export function covers(plan: RenderPlan, scene: ScenePlan): boolean {
  const shown = onFrame(scene.picture!, sizeOf(plan));
  const bounds: Box = shown.bounds;
  return (
    shown.opacity >= 1 && !(((shown.rotation % 360) + 360) % 360) &&
    bounds.x === 0 && bounds.y === 0 && bounds.width === plan.width && bounds.height === plan.height
  );
}

function imageOf(scene: ScenePlan, images: Files | null): string | null {
  return scene.image ? ((images ?? {})[scene.image] ?? null) : null;
}

// Filters that crop the panel from the frame, as `crop@<name>`, and scale it into its area.
export function panelFilters(plan: RenderPlan, scene: ScenePlan, name: string, panel: Panel, tuning: RenderTuning): string {
  const [first, ...moves] = panel.path;
  const commands: string[] = [];
  let last = first;
  for (const point of moves) {
    const at = fixed(Math.max(0.0, point.at - scene.start - 0.25 / plan.fps), 4);
    for (const [key, old, now] of [["x", last.x, point.x], ["y", last.y, point.y]] as const) {
      if (now !== old) commands.push(`${at} crop@${name} ${key} ${now}`);
    }
    last = point;
  }
  const moving = commands.length ? `sendcmd=c=${commands.join("\\;")},` : "";
  const area = panel.area;
  let drawn = `${moving}crop@${name}=w=${panel.crop_width}:h=${panel.crop_height}:x=${first.x}:y=${first.y},`;
  if (panel.blur) {
    const shrink = tuning.blur_shrink * drawnScale(plan);
    const [smallWidth, smallHeight] = [area.width, area.height].map((side) => Math.max(2, pyRound(side / shrink / 2) * 2));
    drawn +=
      `scale=${smallWidth}:${smallHeight},gblur=sigma=${num(tuning.blur_sigma)},` +
      `eq=brightness=${num(tuning.blur_brightness)},scale=${area.width}:${area.height}`;
  } else {
    drawn += `scale=${area.width}:${area.height}:flags=lanczos`;
  }
  return drawn + ",setsar=1";
}

// ---- Music ----

// Where a sound of the plan's audio is read: its input's number, and how far into it its part starts.
export type Read = [number, number];

export function musicInputs(plan: RenderPlan, music: Files, first: number, source: string): [string[], Map<number, Read>] {
  const inputs: string[] = [];
  const songs = new Map<string, number>();
  const reads = new Map<number, Read>();
  let count = 0;
  plan.audio.forEach((event, i) => {
    if (event.muted) return;
    if (event.media === null || event.media === undefined) {
      reads.set(i, [first + count, 0.0]);
      inputs.push("-ss", fixed(event.offset, 3), "-t", fixed(timeSpan(eventTime(event)), 3), "-i", source);
      count += 1;
    } else if (event.media in music) {
      if (!songs.has(event.media)) {
        songs.set(event.media, first + count);
        inputs.push("-i", music[event.media]);
        count += 1;
      }
      reads.set(i, [songs.get(event.media)!, event.offset]);
    }
  });
  return [inputs, reads];
}

export function musicCount(reads: Map<number, Read>): number {
  return new Set([...reads.values()].map(([number]) => number)).size;
}

// Filters that mix the Clip's sound (the link `source`) with its music into [mix]; null without music
// at the Clip's own volume.
export function audioMix(plan: RenderPlan, reads: Map<number, Read>, audioRate: number, source = "[0:a:0]"): string | null {
  const heard = plan.audio.map((event, i) => [event, reads.get(i)] as const).filter(([, read]) => read !== undefined) as [AudioEvent, Read][];
  const level = source === "[srcv]" ? 1.0 : plan.source_volume;
  if (!heard.length && level === 1) return null;
  if (!heard.length) return `${source}volume=${fmtG(level)}[mix]`;
  const form = `aformat=sample_rates=${audioRate}:channel_layouts=stereo`;
  const chains = [`${source}volume=${fmtG(level)},${form}[m0]`];
  heard.forEach(([event, [number, at]], index) => {
    const i = index + 1;
    const length = pyRound(event.end - event.start, 3);
    const read = pyRound(timeSpan(eventTime(event)), 3);
    const sped = speedFilters(event.speed, event.pitch, audioRate);
    const own = ownVolume(event, plan.source_volume);
    const duck = event.duck !== null && event.duck !== undefined ? duckSteps(event.speech_spans, event.duck, plan.ducking, event.start) : [];
    const levels = event.gain.length
      ? [...volume(event.gain, event.volume, duck), ...(own !== 1 ? [`volume=${fmtG(own)}`] : [])]
      : volume(event.gain, event.volume * own, duck);
    const filters = [
      `atrim=start=${fmtG(at)}:end=${fmtG(at + read)}`, "asetpts=PTS-STARTPTS",
      ...(sped.length ? [...sped, "asetpts=PTS-STARTPTS"] : []), ...effectChain(event.audio_effects as AudioEffect[], audioRate, length), ...levels,
      ...fades(event.fade_in, event.fade_out, length), `adelay=${pyRound(event.start * 1000)}:all=1`,
    ];
    chains.push(`[${number}:a:0]${filters.join(",")},${form}[m${i}]`);
  });
  const labels = Array.from({ length: heard.length + 1 }, (_, i) => `[m${i}]`).join("");
  chains.push(`${labels}amix=inputs=${heard.length + 1}:duration=first:normalize=0[mix]`);
  return chains.join(";");
}

export function fades(fadeIn: number, fadeOut: number, length: number): string[] {
  return [
    ...(fadeIn ? [`afade=t=in:st=0:d=${fmtG(fadeIn)}`] : []),
    ...(fadeOut ? [`afade=t=out:st=${fmtG(length - fadeOut)}:d=${fmtG(fadeOut)}`] : []),
  ];
}

export const GAIN_BLOCK = 480;

export function volume(gain: readonly { at: number; value: number }[], level: number, duck: readonly [number, number][] = []): string[] {
  if (!gain.length && !duck.length) return [`volume=${fmtG(level)}`];
  const base = gain.length ? ramps(linearSteps(gain as Parameters<typeof linearSteps>[0])) : fmtG(level, 6);
  const expression = duck.length ? `(${base})*(${ramps(duck)})` : base;
  return [`asetnsamples=n=${GAIN_BLOCK}:p=0`, `volume=volume='${expression}':eval=frame`];
}

export function ramps(points: readonly [number, number][]): string {
  const terms = [fmtG(points[0][1], 6)];
  for (let i = 0; i + 1 < points.length; i++) {
    const [start, before] = points[i];
    const [end, after] = points[i + 1];
    if (after !== before && end > start) terms.push(`${signed(after - before)}*clip((t${signed(-start)})/${fmtG(end - start, 6)},0,1)`);
  }
  return terms.join("");
}

// ---- The encode's command ----

// The encode's command (renderer._command), without the leading ffmpeg: `plan` (drawn at the Clip's
// size) encoded by `encoder` as `exportSettings` say; with `still_at`, only the frame at that time,
// written to `video` as a PNG.
export function command(
  tuning: RenderTuning,
  source: string,
  plan: RenderPlan,
  loudness: Record<string, string> | null,
  encoder: string,
  video: string,
  poster: string,
  subtitles: string | null,
  logo: string | null = null,
  files: Files | null = null,
  feeds: Feeds | null = null,
  fonts = "",
  pictures: Files | null = null,
  above: string | null = null,
  exportSettings: ExportSettings = EXPORT_SETTINGS,
  options: { still_at?: number | null; mattes?: Listings | null } = {},
): string[] {
  const stillAt = options.still_at ?? null;
  const given_files = files ?? {};
  const given_feeds: Feeds = feeds ?? new Map();
  const [sources, inputs, songs, heard] = sound(plan, source, given_files, tuning.audio_rate, logo === null ? 0 : 1);
  const count = sources.length / INPUT_ARGS;
  const beforeMusic = count + (logo !== null ? 1 : 0);
  const [layers, layered] = overlayInputs(plan, given_files, beforeMusic + songs, given_feeds);
  const [behindGiven, behindDrawn] = behindInputs(plan, given_files, beforeMusic + songs + layered.length, given_feeds);
  const overlaid = layered.length + [...behindDrawn.values()].reduce((sum, laid) => sum + laid.length, 0);
  const [sceneGiven, drawn] = sceneInputs(plan, beforeMusic + songs + overlaid, given_feeds);
  const [pictureGiven, written] = layerInputs(plan, pictures ?? {}, beforeMusic + songs + overlaid + drawn.size, given_feeds);
  const given = [...sources, ...(logo === null ? [] : ["-i", logo]), ...inputs, ...layers, ...behindGiven, ...sceneGiven, ...pictureGiven];
  const [matteGiven, matted] = matteInputs(plan, options.mattes ?? new Map(), given.filter((arg) => arg === "-i").length, layered, behindDrawn);
  const behind: Behind = new Map(
    [...behindDrawn.entries()].map(([key, laid]) => [key, laid.map((part) => ({ ...part, matte: matted.get(mattePlace("behind", part.place)) ?? null }))]),
  );
  let frame = plan.segments.length
    ? segmented(plan, tuning, drawn, matted, given_files, behind)
    : scenesGraph(plan, tuning, null, "[0:v]", "[frame]", "s", 0.0, drawn, null, given_files, sceneBehind(plan, behind, plan.scenes.map((_, i) => i)));
  const posterAt = Math.min(tuning.poster_secs, planDuration(plan) / 2);
  let joined = "[frame]";
  const graded = gradeFilters(plan.grade);
  if (graded) {
    frame += `;[frame]${graded}[graded]`;
    joined = "[graded]";
  }
  if (layered.some((laid) => laid.feed !== null) || written.some(([, , feed]) => feed !== null) || resampled(plan)) {
    frame += `;${joined}fps=${rate(plan)}[timed]`;
    joined = "[timed]";
  }
  layered.forEach((laid, i) => {
    const drawnOverlay = overlay(laid.event, joined, `[over${i}]`, laid.number, i, laid.feed ?? null, rateValue(plan), matted.get(mattePlace("overlay", laid.place)) ?? null, {
      frame: unscaled(sizeOf(plan)),
    });
    frame += `;${drawnOverlay}`;
    joined = `[over${i}]`;
  });
  plan.adjustment_layers.forEach((event, i) => {
    const adjusted = adjustment(event, joined, `[adjusted${i}]`, i, sizeOf(plan), rateValue(plan));
    if (adjusted) {
      frame += `;${adjusted}`;
      joined = `[adjusted${i}]`;
    }
  });
  if (logo !== null && plan.watermark !== null) {
    frame += `;${logoOverlay(plan.watermark, joined, "[marked]", count)}`;
    joined = "[marked]";
  }
  let script = subtitles;
  if (written.length) {
    if (script !== null) {
      frame += `;${joined}${assFilter(script, fonts)}[captioned]`;
      joined = "[captioned]";
    }
    written.forEach(([event, number, feed], i) => {
      frame += `;${pictureLayer(event, joined, `[with_layer${i}]`, number, i, feed)}`;
      joined = `[with_layer${i}]`;
    });
    script = above;
  }
  const burned = script === null ? "" : `${assFilter(script, fonts)},`;
  const progress = ["-hide_banner", "-nostdin", "-nostats", "-v", "error", "-y", "-progress", "pipe:1"];
  if (stillAt !== null) {
    frame += `;${joined}${burned}format=yuv420p,select='gte(t\\,${fixed(stillAt, 4)})',trim=end_frame=1[still]`;
    return [
      ...progress, ...given, ...matteGiven, "-filter_complex", frame, "-map", "[still]", "-frames:v", "1", "-c:v", "png",
      "-f", "image2", "-update", "1", video,
    ];
  }
  frame += `;${joined}${burned}format=yuv420p,split=2[v][still];[still]select='gte(t\\,${fixed(posterAt, 3)})',trim=end_frame=1[poster]`;
  const audio = `${heard}${normalized(tuning, exportSettings.loudness, loudness)}[a]`;
  return [
    ...progress, ...given, ...matteGiven, "-filter_complex", `${frame};${audio}`,
    "-map", "[v]", "-map", "[a]", "-map_metadata", "-1", "-map_chapters", "-1",
    ...encoderArgs(exportSettings, plan.fps, encoder, sizeOf(plan)).args, "-g", String(Math.max(1, pyRound(plan.fps * tuning.keyframe_secs))),
    "-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`,
    "-movflags", "+faststart", "-f", "mp4", video,
    "-map", "[poster]", "-frames:v", "1", "-q:v", "3", "-f", "image2", "-update", "1", poster,
  ];
}

// The command that writes the Clip's sound alone (Renderer.render_audio), without the leading ffmpeg.
export function audioCommand(
  tuning: RenderTuning, source: string, plan: RenderPlan, part: string, format: AudioFormat, lufs: number | null,
  loudness: Record<string, string> | null, files: Files = {},
): string[] {
  const [sources, inputs, , heard] = sound(plan, source, files, tuning.audio_rate);
  const encode = format === "wav" ? ["-c:a", "pcm_s16le", "-f", "wav"] : ["-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-f", "mp4"];
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "error", "-y", ...sources, ...inputs,
    "-filter_complex", `${heard}${normalized(tuning, lufs, loudness)}[a]`,
    "-map", "[a]", "-map_metadata", "-1", ...encode, part,
  ];
}

// The command that writes `plan`'s one item's sound (Renderer.save_sound), without the leading ffmpeg.
export function soundCommand(tuning: RenderTuning, source: string, plan: RenderPlan, part: string, files: Files = {}): string[] {
  const audioRate = tuning.audio_rate;
  const [inputs, heard] = aloneSound(plan, source, files, audioRate);
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "error", "-y",
    ...inputs, "-filter_complex", `${heard}aresample=${audioRate}[a]`, "-map", "[a]",
    "-map_metadata", "-1", "-c:a", "pcm_s16le", "-ar", String(audioRate), "-ac", "2", "-f", "wav", part,
  ];
}

// The command that measures `alone`'s one item's loudness (Renderer._loudness_of).
export function loudnessCommand(tuning: RenderTuning, source: string, alone: RenderPlan, files: Files = {}): string[] {
  const audioRate = tuning.audio_rate;
  const [inputs, heard] = aloneSound(alone, source, files, audioRate);
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "info", ...inputs,
    "-filter_complex", `${heard}aresample=${audioRate},loudnorm=print_format=json[measured]`, "-map", "[measured]", "-f", "null", "-",
  ];
}

// The command that measures the range's mix for normalizing it to `lufs` (Renderer._measure).
export function measureCommand(tuning: RenderTuning, source: string, plan: RenderPlan, lufs: number, files: Files = {}): string[] {
  const measure = `loudnorm=I=${num(lufs)}:TP=${num(tuning.true_peak_db)}:LRA=${num(tuning.loudness_range)}:print_format=json`;
  const [sources, inputs, , heard] = sound(plan, source, files, tuning.audio_rate);
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "info", ...sources, ...inputs,
    "-filter_complex", `${heard}aresample=${tuning.audio_rate},${measure}[measured]`, "-map", "[measured]", "-f", "null", "-",
  ];
}

// loudnorm's JSON printed in `output` (its last {…}); null when there is none.
export function loudnormJson(output: string): Record<string, string> | null {
  if (!output.includes("{")) return null;
  return JSON.parse(output.slice(output.lastIndexOf("{"), output.lastIndexOf("}") + 1));
}

// ---- The Renderer ----

interface Drawing {
  plan: RenderPlan;
  subtitles: string | null;
  above: string | null;
  fonts: string;
  logo: string | null;
  mattes: Listings;
}

// What the runner is handed differs from the command in one way: FFmpegKit reports progress through its
// statistics (onProgress), and has no stdout to read `-progress pipe:1` from, which `-nostats` could
// silence; so those are left out of the arguments it runs (the builders keep them, as the backend's).
export function runnerArgs(args: string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-progress" && args[i + 1] === "pipe:1") {
      i += 1;
      continue;
    }
    if (args[i] === "-nostats") continue;
    kept.push(args[i]);
  }
  return kept;
}

export class Renderer {
  readonly tuning: RenderTuning;
  private stopping: AbortController = new AbortController();

  constructor(tuning: RenderTuning = RENDER_TUNING) {
    this.tuning = tuning;
  }

  // Write the Clip `plan` describes to `video` (MP4) and its poster to `poster` (JPEG), encoded as
  // `exportSettings` say; `progress` is called with the share encoded, 0 to 1. Both written under
  // temporary names and renamed. RenderStopped after `stop()`.
  async render(
    source: string,
    plan: RenderPlan,
    video: string,
    poster: string,
    progress: (done: number) => void = () => {},
    logo: string | null = null,
    files: Files | null = null,
    pictures: Files | null = null,
    exportSettings: ExportSettings = EXPORT_SETTINGS,
    measured: string | null = null,
  ): Promise<Encoded> {
    check(plan);
    const given = files ?? {};
    const drawnPictures = pictures ?? {};
    plan = await this.levelled(source, plan, given, measured);
    const parts = [withName(video, `.${stem(video)}.part${suffix(video)}`), withName(poster, `.${stem(poster)}.part${suffix(poster)}`)];
    const failures: string[] = [];
    const io = renderIo();
    try {
      const encoded = await this.drawing(source, plan, video, logo, given, drawnPictures, exportSettings, async (drawing) => {
        const loudness = exportSettings.loudness === null ? null : await this.measure(source, plan, exportSettings.loudness, given);
        for (const encoder of codecEncoders(this.tuning, exportSettings.codec)) {
          const args = command(
            this.tuning, source, drawing.plan, loudness, encoder, parts[0], parts[1], drawing.subtitles, drawing.logo, given, null,
            drawing.fonts, drawnPictures, drawing.above, exportSettings, { mattes: drawing.mattes },
          );
          let failed = await this.run(args, planDuration(plan), progress);
          if (failed === null && (await io.exists(parts[1]))) {
            await io.rename(parts[0], video);
            await io.rename(parts[1], poster);
            return { encoder, bitrate_fallback: encoderArgs(exportSettings, plan.fps, encoder, sizeOf(plan)).bitrate_fallback };
          }
          failed = failed || "no poster frame was written";
          console.warn(`Rendering with ${encoder} failed: ${failed}`);
          failures.push(`${encoder}: ${lastLines(failed)}`);
        }
        return null;
      });
      if (encoded !== null) return encoded;
    } finally {
      for (const part of parts) await io.remove(part);
    }
    throw new Error(`ffmpeg couldn't render the Clip (${failures.join("; ")})`);
  }

  // Write the frame of the Clip `render` would make that shows at `at` seconds into it to `still` (PNG).
  async frame(
    source: string,
    plan: RenderPlan,
    at: number,
    still: string,
    logo: string | null = null,
    files: Files | null = null,
    pictures: Files | null = null,
    exportSettings: ExportSettings = EXPORT_SETTINGS,
  ): Promise<void> {
    check(plan);
    plan = atFrame(plan, at);
    const given = files ?? {};
    const drawnPictures = pictures ?? {};
    const between = Math.max(0.0, (shownFrame(at, plan.fps, planDuration(plan)) - 0.5) / plan.fps);
    const part = withName(still, `.${stem(still)}.part${suffix(still)}`);
    const io = renderIo();
    let failed: string | null = null;
    try {
      const done = await this.drawing(source, plan, still, logo, given, drawnPictures, exportSettings, async (drawing) => {
        const args = command(
          this.tuning, source, drawing.plan, null, "png", part, part, drawing.subtitles, drawing.logo, given, null,
          drawing.fonts, drawnPictures, drawing.above, exportSettings, { still_at: between, mattes: drawing.mattes },
        );
        failed = await this.run(args, planDuration(plan), () => {});
        if (failed === null && (await io.exists(part))) {
          await io.rename(part, still);
          return true;
        }
        return false;
      });
      if (done) return;
    } finally {
      await io.remove(part);
    }
    throw new Error(`ffmpeg couldn't draw the frame at ${fixed(at, 3)} s (${lastLines(failed || "no frame was written")})`);
  }

  // What an encode of `plan` draws with: its scripts, Faces and Matte listings written beside
  // `output` while `use` runs.
  private async drawing<T>(
    source: string,
    plan: RenderPlan,
    output: string,
    logo: string | null,
    files: Files,
    pictures: Files,
    exportSettings: ExportSettings,
    use: (drawing: Drawing) => Promise<T>,
  ): Promise<T> {
    const io = renderIo();
    const drawn = scaledPlan(plan, outputSize(exportSettings, sizeOf(plan)));
    const missing = planPictureLayers(drawn).filter((event) => !(event.image in pictures)).map((event) => event.layer.id);
    if (missing.length) throw new Error(`The pictures of picture layers ${missing.join(", ")} weren't made`);
    const below = planPictureLayers(plan).length ? { ...plan, hook: null } : plan;
    const aboveScript = planPictureLayers(plan).length ? { ...plan, captions: [], watermark: null } : null;
    const scripts = new Map<string, [string, RenderPlan]>();
    for (const [name, end, script] of [["below", "", below], ["above", "-above", aboveScript]] as const) {
      if (script !== null && (script.captions.length || script.hook || textWatermark(script))) {
        scripts.set(name, [withName(output, `.${stem(output)}.part${end}.ass`), script]);
      }
    }
    const fonts = withName(output, `.${stem(output)}.part.fonts`);
    if (plan.watermark === null || plan.watermark.kind !== "logo") logo = null;
    const pieces: string[][] = [];
    for (const item of [...plan.segments, ...plan.overlays, ...plan.behind]) {
      const matte = readMatte(item);
      if (matte !== null && suffix(matte.files[0]) === ".mp4" && !pieces.some((each) => listingKey(each) === listingKey(matte.files))) pieces.push(matte.files);
    }
    const mattes: Listings = new Map(pieces.map((each, i) => [listingKey(each), withName(output, `.${stem(output)}.part-matte${i}.txt`)]));
    try {
      if (scripts.size) await gather(scriptFaces(plan), fonts);
      for (const [path, script] of scripts.values()) await io.writeText(path, ass(script));
      for (const each of pieces) {
        const listing = mattes.get(listingKey(each))!;
        await io.writeText(listing, "ffconcat version 1.0\n" + each.map((piece) => `file ${concatPath(files[piece])}\n`).join(""));
      }
      return await use({
        plan: drawn,
        subtitles: scripts.get("below")?.[0] ?? null,
        above: scripts.get("above")?.[0] ?? null,
        fonts,
        logo,
        mattes,
      });
    } finally {
      for (const [path] of scripts.values()) await io.remove(path);
      for (const listing of mattes.values()) await io.remove(listing);
      await io.remove(fonts);
    }
  }

  // Write the Clip's sound alone to `audio`, mixed as the Clip's is and normalized to `lufs`.
  async renderAudio(
    source: string,
    plan: RenderPlan,
    audio: string,
    format: AudioFormat,
    lufs: number | null,
    files: Files | null = null,
    measured: string | null = null,
  ): Promise<void> {
    const given = files ?? {};
    plan = await this.levelled(source, plan, given, measured);
    const loudness = lufs === null ? null : await this.measure(source, plan, lufs, given);
    const part = withName(audio, `.${stem(audio)}.part${suffix(audio)}`);
    const io = renderIo();
    try {
      const result = await this.ffmpeg(audioCommand(this.tuning, source, plan, part, format, lufs, loudness, given));
      if (result.code) throw new Error(`ffmpeg couldn't render the sound: ${lastLines(result.log)}`);
      await io.rename(part, audio);
    } finally {
      await io.remove(part);
    }
  }

  // Write the sound of `plan`'s one item to `wav`, 16-bit PCM at the Clip's rate in stereo.
  async saveSound(source: string, plan: RenderPlan, wav: string, files: Files | null = null, measured: string | null = null): Promise<void> {
    const given = files ?? {};
    const part = withName(wav, `.${stem(wav)}.part${suffix(wav)}`);
    const args = soundCommand(this.tuning, source, await this.levelled(source, plan, given, measured), part, given);
    const result = await this.ffmpeg(args);
    const io = renderIo();
    if (result.code) {
      await io.remove(part);
      throw new Error(`ffmpeg couldn't make the sound: ${lastLines(result.log)}`);
    }
    await io.rename(part, wav);
  }

  // `plan` with each Normalize loudness entry of its items' stacks given its measured gain.
  async levelled(source: string, plan: RenderPlan, files: Files, measured: string | null): Promise<RenderPlan> {
    const segments: SegmentPlan[] = [];
    for (const segment of plan.segments) {
      segments.push(segment.silent || hasHold(segment) || segment.muted ? segment : await this.itemLevelled(source, plan, segment, files, measured));
    }
    const audio: AudioEvent[] = [];
    for (const event of plan.audio) audio.push(event.muted ? event : await this.itemLevelled(source, plan, event, files, measured));
    return { ...plan, segments, audio };
  }

  private async itemLevelled<T extends SegmentPlan | AudioEvent>(source: string, plan: RenderPlan, item: T, files: Files, measured: string | null): Promise<T> {
    const stack = [...(item.audio_effects as AudioEffect[])];
    const io = renderIo();
    for (let i = 0; i < stack.length; i++) {
      const applied = stack[i];
      if (applied.id !== NORMALIZE || !applied.enabled || MEASURED_GAIN in applied.params) continue;
      const alone = unvolumed(plan, { ...item, audio_effects: stack.slice(0, i) });
      const path = measured === null ? null : `${measured}/${measuredKey(source, alone, files, this.tuning.audio_rate)}.json`;
      let loudness: number | null;
      if (path !== null && (await io.exists(path))) {
        loudness = (JSON.parse(await io.readText(path)) as { lufs: number | null }).lufs;
      } else {
        loudness = await this.loudnessOf(source, alone, files);
        if (path !== null) await io.writeText(path, pyJsonDumps({ lufs: loudness === null ? null : new PyFloat(loudness) }));
      }
      stack[i] = { ...applied, params: { ...applied.params, [MEASURED_GAIN]: normalizeGain(loudness, applied.params.target) } };
    }
    return { ...item, audio_effects: stack };
  }

  // The integrated loudness of `alone`'s one item's sound, as loudnorm measures it; null for one too
  // quiet or too short to measure.
  private async loudnessOf(source: string, alone: RenderPlan, files: Files): Promise<number | null> {
    const result = await this.ffmpeg(loudnessCommand(this.tuning, source, alone, files));
    const found = result.code ? null : loudnormJson(result.log);
    if (found === null) throw new Error(`ffmpeg couldn't measure the loudness of a sound: ${lastLines(result.log)}`);
    const loudness = Number(found.input_i);
    return Number.isFinite(loudness) && loudness > SILENT_LUFS ? loudness : null;
  }

  // Kill the running encode, if any; renders from now on raise RenderStopped.
  stop(): void {
    this.stopping.abort();
  }

  get stopped(): boolean {
    return this.stopping.signal.aborted;
  }

  // loudnorm's measurement of the range's mix for normalizing it to `lufs`; null when it is silent.
  private async measure(source: string, plan: RenderPlan, lufs: number, files: Files = {}): Promise<Record<string, string> | null> {
    const result = await this.ffmpeg(measureCommand(this.tuning, source, plan, lufs, files));
    const found = result.code ? null : loudnormJson(result.log);
    if (found === null) throw new Error(`ffmpeg couldn't measure the loudness of ${source.slice(source.lastIndexOf("/") + 1)}: ${lastLines(result.log)}`);
    return Number.isFinite(Number(found.input_i)) ? found : null;
  }

  // One ffmpeg run, stopped with the Renderer.
  private async ffmpeg(args: string[], onProgress?: (seconds: number) => void): Promise<{ code: number; log: string }> {
    if (this.stopped) throw new RenderStopped("The render was stopped");
    const result = await ffmpegRunner().ffmpeg(runnerArgs(args), {
      signal: this.stopping.signal,
      onProgress: onProgress ? (progress) => onProgress(progress.seconds) : undefined,
    });
    if (this.stopped) throw new RenderStopped("The render was stopped");
    return result;
  }

  // Run an encode, reporting its progress; null when it succeeds, else what ffmpeg said.
  private async run(args: string[], duration: number, progress: (done: number) => void): Promise<string | null> {
    const result = await this.ffmpeg(args, (seconds) => progress(Math.min(1.0, seconds / duration)));
    if (result.code === 0) return null;
    return result.log.trim() || `exit code ${result.code}`;
  }
}

// `folder`, made to hold the Faces `faceIds` and nothing else, for libass's fontsdir (Faces.gather):
// copies of their files, named by their ids.
export async function gather(faceIds: Set<string>, folder: string): Promise<string> {
  const io = renderIo();
  await io.remove(folder);
  await io.makeDir(folder);
  for (const faceId of [...faceIds].sort()) {
    if (findFace(faceId) === null) throw new Error(`No font ${faceId}: it has been deleted`);
    const file = facePath(faceId);
    await io.copy(file, `${folder}/${faceId}${suffix(file)}`);
  }
  return folder;
}
