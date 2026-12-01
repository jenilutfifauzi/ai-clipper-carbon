// The Render Planner (backend/app/planner.py): how a Clip is cut from its Source and framed on its
// Candidate's Canvas, as a Render Plan that the Renderer executes and the editors' preview draws. This
// is its half without text: the plan's types, `planRender`, Scenes and their Layouts (Track, Split,
// Blur, passed through, Manual, a video's), the faces' cameras, Freeze frames, Speed and Reverse,
// Transitions, sounds, Overlays, pictures and the Watermark. Captions, the hook, Text Layers and Shapes
// are plannerText.ts's. Pure, so node's tests check it against the backend's own plans.
//
// The plan is JSON as the backend's TypeAdapter(RenderPlan) dumps it: every field, snake_case.
// Properties are functions: `plan.duration` is `renderPlanDuration(plan)`.

import type {
  AdjustmentLayer,
  Background,
  BackgroundRemoval,
  Border,
  CueEdit,
  Ease,
  Framing,
  Grade,
  Keyframe,
  KeyProperty,
  Keys,
  Layout,
  LayoutOverride,
  MusicClip,
  Overlay,
  Shadow,
  Shape,
  SourceMetadata,
  TextLayer,
  Transform,
  WatermarkKind,
  Word,
  WordEdit,
} from "@/shared/api";

import type { AudioEffect } from "./audioEffects.ts";
import { enabledEffects } from "./audioEffects.ts";
import {
  backgroundRemovalScaled,
  BACKGROUND,
  cropOf,
  CROP,
  GRADE,
  keyRange,
  LINEAR,
  MAX_SCALE,
  PICTURE_KEYS,
  TRANSFORM,
  transformOf,
} from "./candidateModel.ts";
import {
  box,
  canvasCaptionWidth,
  canvasCentre,
  canvasSize,
  canvasSplitPanels,
  canvasStacked,
  canvasXFromReference,
  canvasYFromReference,
  SPLIT_MOST,
  type Box,
  type Canvas,
} from "./canvas.ts";
import { CAMERA_TUNING, DUCK_TUNING, type CameraTuning, type DuckTuning } from "./config.ts";
import { duckAt, duckedStretches, heardWords, speechSpans, touching, type Span } from "./ducking.ts";
import { fontMetrics, fontMetricsWidth } from "./fonts.ts";
import { valueAt } from "./keyframes.ts";
import { mattePieces } from "./matte.ts";
import { coverScale, drawnSize, fitted, kept, turnedSize } from "./pictures.ts";
import {
  captions as plannedCaptions,
  hook as plannedHook,
  shapeEvent,
  textEvent,
  withoutEmoji,
  type Cue,
  type CueKey,
  type HookEvent,
  type PictureLayer,
  type ShapeEvent,
  type TextEvent,
} from "./plannerText.ts";
import { fmtG, pyRound } from "./py.ts";
import {
  overlayTime,
  segmentTimeOf,
  timeLength,
  timeOffsetOf,
  timeSpan,
  transitionOverlap,
  type SegmentTime,
} from "./segmentTime.ts";
import { CAPTION_STYLE, HOOK_STYLE, WATERMARK_STYLE, type CaptionStyle, type HookStyle, type WatermarkStyle } from "./styles.ts";
import type { TransitionKind, TransitionSound } from "./transitionKinds.ts";
import type { VideoEffect } from "./videoEffects.ts";
import { enabledVideoEffects, scaledEffects } from "./videoEffects.ts";

// A Scene's Layout follows its number of faces in this many of its sampled frames, spread through it.
export const LAYOUT_SAMPLES = 5;
// A Scene shorter than this is merged into a neighbour before Layouts are chosen.
export const MIN_SCENE_SECS = 1.0;
// In a stacked Split panel, the face's centre is put this far down the panel.
export const SPLIT_FACE_AT = 0.4;
// The shortest a Cue Edit leaves its Cue shown (planner.CAPTION_MIN_SECS), carried in the plan.
const CAPTION_MIN_SECS = 0.2;
// The hook is shown from the Clip's start for this long by default (planner.HOOK_SECS).
const HOOK_SECS = 3.0;
// How far inside the Safe Area's edges the Watermark sits, at its nine positions.
export const WATERMARK_MARGIN = 32;

// ---- The planner's input, found by app/analysis.py ----

// A shot between two cuts, in seconds into the Clip.
export interface Scene {
  start: number;
  end: number;
}

// A detected face's box in Source pixels, from its top-left corner, and the detector's confidence.
export interface Face {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

export const faceCentreX = (face: Face): number => face.x + face.width / 2;
export const faceCentreY = (face: Face): number => face.y + face.height / 2;

// The faces found in the sampled frame `at` seconds into the Clip.
export interface FrameFaces {
  at: number;
  faces: Face[];
}

// A Transition into a Segment from the one before.
export interface Join {
  kind: TransitionKind;
  secs: number;
  sound: TransitionSound;
  strength: number | null;
  colour: string | null;
}

export function joinOf(kind: TransitionKind, secs: number, sound: TransitionSound = "linear", strength: number | null = null, colour: string | null = null): Join {
  return { kind, secs, sound, strength, colour };
}

// A Segment of a Clip cut into several, as the planner frames it (planner.SegmentInput).
export interface SegmentInput {
  start: number;
  end: number;
  scenes: Scene[] | null;
  faces: FrameFaces[] | null;
  layout_overrides: LayoutOverride[];
  media: string | null;
  width: number;
  height: number;
  framing: Framing | null;
  volume: number;
  silent: boolean;
  words: Word[] | null;
  word_edits: WordEdit[];
  join: Join | null;
  keys: Keys;
  id: string;
  speed: number;
  reverse: boolean;
  hold: number | null;
  analysed: [number, number] | null;
  pitch: boolean;
  fade_in: number;
  fade_out: number;
  muted: boolean;
  grade: Grade;
  audio_effects: AudioEffect[];
  video_effects: VideoEffect[];
  background_removal: BackgroundRemoval | null;
  background: Background | null;
}

// SegmentInput(start, end, **fields) with its defaults.
export function segmentInput(start: number, end: number, fields: Partial<SegmentInput> = {}): SegmentInput {
  return {
    start, end, scenes: null, faces: null, layout_overrides: [], media: null, width: 0, height: 0, framing: null, volume: 1.0,
    silent: false, words: null, word_edits: [], join: null, keys: {}, id: "", speed: 1.0, reverse: false, hold: null, analysed: null,
    pitch: false, fade_in: 0.0, fade_out: 0.0, muted: false, grade: GRADE, audio_effects: [], video_effects: [],
    background_removal: null, background: null,
    ...fields,
  };
}

export const segmentInputTime = (given: SegmentInput): SegmentTime => segmentTimeOf(given.start, given.end, given.speed, given.reverse, given.hold);

// ---- The Render Plan ----

export type SceneLayout = "track" | "split" | "blur" | "passthrough" | "media" | "manual";

// The widest a hook line can be on `canvas` (its box as wide as the captions' area, less its padding).
export const HOOK_PAD_X = 36;
export const kickerWidest = (canvas: Canvas): number => canvasCaptionWidth(canvas);
export const hookWidth = (canvas: Canvas): number => kickerWidest(canvas) - 2 * HOOK_PAD_X;

// From `at` seconds into the Clip on, the panel's crop has its top-left corner at (x, y) in the Source.
export interface CropPoint {
  at: number;
  x: number;
  y: number;
}

// Part of the output frame, showing a crop of the Source scaled to fill it.
export interface Panel {
  area: Box;
  crop_width: number;
  crop_height: number;
  path: CropPoint[];
  blur: boolean;
}

const panelOf = (area: Box, crop_width: number, crop_height: number, path: CropPoint[], blur = false): Panel => ({
  area, crop_width, crop_height, path, blur,
});

export interface ScenePlan {
  start: number;
  end: number;
  layout: SceneLayout;
  panels: Panel[];
  picture: Picture | null;
  colour: string | null;
  framing: Framing | null;
  image: string | null;
  keys_from: number | null;
  ignored: Keys;
}

function scenePlan(
  start: number, end: number, layout: SceneLayout, panels: Panel[],
  fields: Partial<Pick<ScenePlan, "picture" | "colour" | "framing" | "image" | "keys_from" | "ignored">> = {},
): ScenePlan {
  return { start, end, layout, panels, picture: null, colour: null, framing: null, image: null, keys_from: null, ignored: {}, ...fields };
}

// The Watermark, in `area` for the whole Clip at `opacity`.
export interface WatermarkEvent {
  kind: WatermarkKind;
  area: Box;
  opacity: number;
  text: string;
  size: number;
  logo: string | null;
}

// A Music Clip (or an Overlay video's sound) as heard (planner.AudioEvent).
export interface AudioEvent {
  media: string | null;
  start: number;
  end: number;
  offset: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  gain: Keyframe[];
  id: string;
  speed: number;
  pitch: boolean;
  reverse: boolean;
  muted: boolean;
  source: boolean;
  duck: number | null;
  speech_spans: Span[];
  ducked: Span[];
  speech: boolean;
  detached_from: string | null;
  audio_effects: AudioEffect[];
}

export const audioEventTime = (event: AudioEvent): SegmentTime => overlayTime(event.offset, event.end - event.start, event.speed, event.reverse);

// What a picture with Background removal reads of its item's Matte.
export interface MatteRead {
  pieces: number[];
  files: string[];
  at: number;
  copy: string | null;
  copy_at: number;
}

export const matteRead = (pieces: number[] = [], fields: Partial<MatteRead> = {}): MatteRead => ({
  pieces, files: [], at: 0.0, copy: null, copy_at: 0.0, ...fields,
});

// A Segment as played (planner.SegmentPlan).
export interface SegmentPlan {
  start: number;
  end: number;
  source_start: number;
  source_end: number;
  media: string | null;
  volume: number;
  silent: boolean;
  scenes: number;
  gain: Keyframe[];
  id: string;
  speed: number;
  reverse: boolean;
  hold: number | null;
  pitch: boolean;
  read_from: string | null;
  fade_in: number;
  fade_out: number;
  muted: boolean;
  grade: Grade;
  audio_effects: AudioEffect[];
  video_effects: VideoEffect[];
  background_removal: BackgroundRemoval | null;
  background: Background | null;
  matte: MatteRead | null;
}

export const segmentPlanTime = (plan: SegmentPlan): SegmentTime =>
  segmentTimeOf(plan.source_start, plan.source_end, plan.speed, plan.reverse, plan.hold);

// A Transition as drawn.
export interface TransitionEvent {
  kind: TransitionKind;
  start: number;
  end: number;
  sound: TransitionSound;
  strength: number | null;
  colour: string | null;
}

export const transitionEventLength = (event: TransitionEvent): number => event.end - event.start;

// What the planner needs of a Media Library item.
export interface MediaInfo {
  width: number;
  height: number;
  duration: number | null;
  has_audio: boolean;
}

// A picture as drawn, the same in the renderer and the preview (planner.Picture).
export interface Picture {
  crop: Box;
  item_size: [number, number];
  width: number;
  height: number;
  centre: [number, number];
  rotation: number;
  flip_h: boolean;
  flip_v: boolean;
  opacity: number;
  bounds: Box;
  radius: number;
  border: Border | null;
  shadow: Shadow | null;
  motion: Keys;
  unscaled: [number, number] | null;
}

// An Adjustment Layer as drawn.
export interface AdjustmentEvent {
  id: string;
  start: number;
  end: number;
  grade: Grade;
  strength: number;
  fade_in: number;
  fade_out: number;
  video_effects: VideoEffect[];
}

export function adjustmentEvent(layer: AdjustmentLayer, duration: number): AdjustmentEvent | null {
  const start = pyRound(layer.start, 3);
  if (start >= duration) return null;
  const end = pyRound(Math.min(layer.start + layer.secs, duration), 3);
  const half = (end - start) / 2;
  return {
    id: layer.id, start, end, grade: layer.grade, strength: layer.strength,
    fade_in: pyRound(Math.min(layer.fade_in, half), 3), fade_out: pyRound(Math.min(layer.fade_out, half), 3),
    video_effects: enabledVideoEffects((layer.video_effects ?? []) as VideoEffect[]),
  };
}

export type Animation = "none" | "fade" | "pop" | "slide";
export type BlendMode = "normal" | "multiply" | "screen" | "add" | "lighten" | "darken";

// An Overlay as drawn (planner.OverlayEvent).
export interface OverlayEvent {
  media: string;
  picture: Picture;
  start: number;
  end: number;
  offset: number;
  image: boolean;
  id: string;
  speed: number;
  pitch: boolean;
  reverse: boolean;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
  grade: Grade;
  video_effects: VideoEffect[];
  blend: BlendMode;
  background_removal: BackgroundRemoval | null;
  matte: MatteRead | null;
}

export const overlayEventTime = (event: OverlayEvent): SegmentTime => overlayTime(event.offset, event.end - event.start, event.speed, event.reverse);

export interface RenderPlan {
  start: number;
  end: number;
  source_width: number;
  source_height: number;
  fps: number;
  source_fps: number;
  scenes: ScenePlan[];
  width: number;
  height: number;
  safe_area: Box;
  captions: Cue[];
  hook: HookEvent | null;
  caption_style: CaptionStyle;
  hook_style: HookStyle;
  watermark: WatermarkEvent | null;
  watermark_style: WatermarkStyle;
  texts: TextEvent[];
  audio: AudioEvent[];
  source_volume: number;
  segments: SegmentPlan[];
  overlays: OverlayEvent[];
  behind: OverlayEvent[];
  transitions: TransitionEvent[];
  shapes: ShapeEvent[];
  unused_cue_edits: CueEdit[];
  cue_min_secs: number;
  ducking: DuckTuning;
  grade: Grade;
  adjustment_layers: AdjustmentEvent[];
}

export function renderPlanDuration(plan: Pick<RenderPlan, "segments" | "start" | "end">): number {
  return plan.segments.length ? plan.segments[plan.segments.length - 1].end : timeLength(segmentTimeOf(plan.start, plan.end));
}

// Its picture layers in drawing order, over the captions and under the hook: its Shapes, then its Text Layers.
export const renderPlanPictureLayers = (plan: Pick<RenderPlan, "shapes" | "texts">): PictureLayer[] => [
  ...(plan.shapes as PictureLayer[]),
  ...(plan.texts as PictureLayer[]),
];

// Whether Clips of `source` are reframed: all but a portrait Source, which is passed through.
export const reframes = (source: Pick<SourceMetadata, "width" | "height">): boolean => source.height <= source.width;

export interface PlanOptions {
  scenes?: Scene[] | null;
  faces?: FrameFaces[] | null;
  layout?: Layout;
  words?: Word[] | null;
  hook?: string;
  camera?: CameraTuning;
  caption_style?: CaptionStyle;
  hook_style?: HookStyle;
  word_edits?: WordEdit[] | null;
  hook_start?: number;
  hook_secs?: number;
  layout_overrides?: LayoutOverride[] | null;
  hook_kicker?: string;
  watermark_style?: WatermarkStyle;
  logo_size?: [number, number] | null;
  text_layers?: TextLayer[] | null;
  music?: MusicClip[] | null;
  source_volume?: number;
  main_track?: SegmentInput[] | null;
  overlays?: Overlay[] | null;
  media_info?: Record<string, MediaInfo> | null;
  framing?: Framing | null;
  shapes?: Shape[] | null;
  cue_edits?: CueEdit[] | null;
  fps?: number | null;
  captioned?: boolean;
  music_words?: Record<string, Word[]> | null;
  ducking?: DuckTuning;
  grade?: Grade;
  adjustment_layers?: AdjustmentLayer[] | null;
  canvas: Canvas;
}

type Showing = ManualShowing;

// The Render Plan for the Clip from `start` to `end` seconds of `source` (planner.plan_render).
export function planRender(start: number, end: number, source: SourceMetadata, options: PlanOptions): RenderPlan {
  const {
    scenes = null, faces = null, layout = "auto", hook = "", camera = CAMERA_TUNING, hook_start = 0.0, hook_secs = HOOK_SECS,
    layout_overrides = null, hook_kicker = "", logo_size = null, text_layers = null, music = null, source_volume = 1.0,
    main_track = null, overlays = null, media_info = null, framing = null, shapes = null, cue_edits = null, captioned = true,
    music_words = null, ducking = DUCK_TUNING, grade = GRADE, adjustment_layers = null, canvas,
  } = options;
  const caption_style = options.caption_style ?? CAPTION_STYLE;
  const hook_style = options.hook_style ?? HOOK_STYLE;
  const watermark_style = options.watermark_style ?? WATERMARK_STYLE;
  let words = options.words ?? null;
  let word_edits = options.word_edits ?? null;
  if (!(0 <= start && start < end)) throw new Error(`A Clip runs forwards from 0 s or later, not ${fmtG(start)}–${fmtG(end)} s`);
  const segments: SegmentPlan[] = [];
  const transitions: TransitionEvent[] = [];
  const cuts: number[] = [];
  const fps = options.fps ?? source.fps;
  const rate = fps > 0 ? fps : 30.0;
  const resampled = fps !== source.fps;
  const wholeFrames = (secs: number) => (resampled ? pyRound(Math.max(1, pyRound(secs * rate)) / rate, 3) : secs);
  let plans: ScenePlan[];
  let duration: number;
  let keys: CueKey[];
  let retimes: [number, CueEdit][];
  let heard: Word[];
  if (main_track && main_track.length) {
    plans = [];
    let at = 0.0;
    let showings: Showing[] = [];
    let stills: [Showing, number][] = [];
    let before = 0.0;
    main_track.forEach((given, i) => {
      const time = segmentInputTime(given);
      const hold = given.hold === null ? null : wholeFrames(given.hold);
      const length = pyRound(hold === null ? timeLength(time) : hold, 3);
      if (i && given.join !== null) {
        const overlap = wholeFrames(transitionOverlap(given.join.secs, before, length));
        at = pyRound(at - overlap, 3);
        transitions.push({
          kind: given.join.kind, start: at, end: pyRound(at + overlap, 3), sound: given.join.sound,
          strength: given.join.strength, colour: given.join.colour,
        });
        cuts.push(pyRound(at + overlap / 2, 3));
      } else if (i) {
        cuts.push(at);
      }
      const placed = given.framing ?? centredFraming(canvas);
      let framed: ScenePlan[];
      if (given.media !== null) {
        framed = [framedScene(0.0, length, "media", given.width, given.height, placed, canvas)];
      } else if (given.hold !== null) {
        const [still, held] = stillScene(given, length, source, layout, camera, framing, plans.length, canvas);
        framed = [still];
        stills = [...stills, ...held.map((showing): [Showing, number] => [showing, given.start])];
      } else {
        const reach = pyRound(timeSpan(time), 3);
        framed = framedScenes(reach, source, given.scenes, given.faces, layout, camera, given.layout_overrides, canvas, framing);
        showings = [...showings, ...manualShowings(framed, given.layout_overrides, reach, time, plans.length)];
        framed = retimed(framed, time, length, source, canvas);
      }
      let moved = framed.map((scene) => movedScene(scene, at));
      if (given.media !== null) moved = moved.map((scene) => keyedScene(scene, placed.transform, given.keys, at, rate, canvas));
      plans.push(...moved);
      const [fade_in, fade_out] = fadesWithin(given.fade_in, given.fade_out, length);
      const cut = segmentRemoval(given, framed[0], source.duration, source.fps);
      segments.push({
        start: at, end: pyRound(at + length, 3), source_start: given.start, source_end: given.end, media: given.media,
        volume: given.volume, silent: given.silent, scenes: framed.length, gain: given.keys.volume ?? [], id: given.id,
        speed: given.speed, reverse: given.reverse, hold, pitch: given.pitch, read_from: null, fade_in, fade_out, muted: given.muted,
        grade: given.grade, audio_effects: enabledEffects(given.audio_effects), video_effects: enabledVideoEffects(given.video_effects),
        background_removal: null, background: null, matte: null,
        ...cut,
      });
      at = pyRound(at + length, 3);
      before = length;
    });
    duration = at;
    const placedWords = segmentWords(main_track, segments, cuts, duration);
    words = placedWords[0];
    keys = placedWords[1];
    word_edits = placedWords[2];
    retimes = segmentCueEdits(main_track, segments, cue_edits ?? []);
    // Speech is the Source's, not a Muted Segment's (docs/adr/0016).
    const unheard = main_track.map((given) => (given.media === null && !given.muted ? given : { ...given, words: null }));
    heard = segmentWords(unheard, segments, cuts, duration)[0] ?? [];
    plans = keyedManual(frozen(plans, stills, showings, source, canvas), showings, rate, canvas);
  } else {
    duration = pyRound(timeLength(segmentTimeOf(start, end)), 3);
    keys = (words ?? []).map((word) => ({ at: pyRound(start + (word.start + word.end) / 2, 3), media: null }));
    retimes = [];
    (cue_edits ?? []).forEach((edit, i) => {
      if ((edit.media ?? null) === null) retimes.push([i, { ...edit, at: pyRound(edit.at - start, 3) }]);
    });
    plans = framedScenes(duration, source, scenes, faces, layout, camera, layout_overrides, canvas, framing);
    plans = keyedManual(plans, manualShowings(plans, layout_overrides ?? [], duration, segmentTimeOf(start, end), 0), rate, canvas);
    heard = heardWords(words ?? [], 0.0, duration);
  }
  const audio = [
    ...audioEvents(music ?? [], duration, media_info ?? {}, source.duration),
    ...overlaySound(overlays ?? [], duration, media_info ?? {}, canvas),
  ];
  const [captions, used] = plannedCaptions(
    captioned ? (words ?? []) : [], plans, duration, caption_style, word_edits ?? [], cuts, captioned ? keys : [], retimes,
    segments.map((segment) => segment.speed), (cue_edits ?? []).map((edit) => edit.at), { canvas },
  );
  const usedSet = new Set<number>(used as Iterable<number>);
  return {
    start,
    end,
    source_width: source.width,
    source_height: source.height,
    fps,
    source_fps: source.fps,
    scenes: plans,
    width: canvas.width,
    height: canvas.height,
    safe_area: canvas.safe_area,
    captions,
    hook: plannedHook(hook, duration, hook_style, canvas, hook_start, hook_secs, hook_kicker),
    caption_style,
    hook_style,
    watermark: watermark(watermark_style, logo_size, { canvas }),
    watermark_style,
    texts: (text_layers ?? []).map((layer) => textEvent(layer, duration, canvas)).filter((event): event is TextEvent => event !== null),
    audio: ducked(audio, heard, music_words ?? {}, ducking),
    source_volume,
    segments,
    overlays: overlayEvents((overlays ?? []).filter((overlay) => !overlay.behind), duration, media_info ?? {}, canvas),
    behind: overlayEvents((overlays ?? []).filter((overlay) => overlay.behind), duration, media_info ?? {}, canvas),
    transitions,
    shapes: (shapes ?? []).map((shape) => shapeEvent(shape, duration)).filter((event): event is ShapeEvent => event !== null),
    unused_cue_edits: (cue_edits ?? []).filter((_, i) => !usedSet.has(i)),
    cue_min_secs: CAPTION_MIN_SECS,
    ducking,
    grade,
    adjustment_layers: (adjustment_layers ?? []).map((layer) => adjustmentEvent(layer, duration)).filter((event): event is AdjustmentEvent => event !== null),
  };
}

function segmentRemoval(given: SegmentInput, shown: ScenePlan, duration: number, fps: number): Partial<SegmentPlan> {
  const removal = given.background_removal;
  if (removal === null || removal === undefined) return {};
  const placed = shown.layout === "manual" || shown.layout === "media";
  const scale = placed && shown.framing !== null ? overlayScale(shown.framing.transform) : 1.0;
  if (given.media !== null) return { background_removal: backgroundRemovalScaled(removal, scale) };
  const end = given.hold !== null ? given.start : given.end;
  return {
    background_removal: backgroundRemovalScaled(removal, scale),
    background: given.background ?? BACKGROUND,
    matte: matteRead(mattePieces(given.start, end, duration, fps)),
  };
}

// A Word Edit's or Cue Edit's time and timeline (TimelineKeyed).
interface TimelineKeyed {
  at: number;
  media?: string | null;
}

export const WORD_EDIT_REACH_SECS = 0.25;

export function editShown(edit: TimelineKeyed, media: string | null, start: number, end: number): boolean {
  return (edit.media ?? null) === media && start - WORD_EDIT_REACH_SECS <= edit.at && edit.at <= end + WORD_EDIT_REACH_SECS;
}

function segmentCueEdits(main_track: SegmentInput[], segments: SegmentPlan[], cue_edits: CueEdit[]): [number, CueEdit][] {
  const shown: [number, CueEdit][] = [];
  main_track.forEach((given, index) => {
    const segment = segments[index];
    if (given.hold !== null || given.reverse || given.words === null) return;
    const time = segmentInputTime(given);
    cue_edits.forEach((edit, i) => {
      if (editShown(edit, given.media, given.start, given.end)) {
        shown.push([
          i,
          {
            ...edit,
            at: pyRound(timeOffsetOf(time, edit.at - given.start) + segment.start, 3),
            shift: edit.shift / given.speed,
            start_delta: edit.start_delta / given.speed,
            end_delta: edit.end_delta / given.speed,
          },
        ]);
      }
    });
  });
  return shown.sort((a, b) => a[1].at - b[1].at);
}

function segmentWords(
  main_track: SegmentInput[], segments: SegmentPlan[], cuts: number[], duration: number,
): [Word[] | null, CueKey[], WordEdit[]] {
  if (main_track.every((given) => given.words === null)) return [null, [], []];
  const edges = [0.0, ...cuts, duration];
  const words: Word[] = [];
  const at: CueKey[] = [];
  let edits: WordEdit[] = [];
  main_track.forEach((given, i) => {
    const segment = segments[i];
    const low = edges[i];
    const high = edges[i + 1];
    if (given.hold !== null || given.reverse) return;
    const time = segmentInputTime(given);
    for (const word of given.words ?? []) {
      const on = timeOffsetOf(time, word.start) + segment.start;
      const off = timeOffsetOf(time, word.end) + segment.start;
      if (low <= (on + off) / 2 && (on + off) / 2 < high) {
        words.push({ text: word.text, start: pyRound(Math.max(on, low), 3), end: pyRound(Math.min(off, high), 3) });
        at.push({ at: pyRound(given.start + (word.start + word.end) / 2, 3), media: given.media });
      }
    }
    edits = [...edits, ...given.word_edits.map((edit) => ({ ...edit, at: pyRound(timeOffsetOf(time, edit.at) + segment.start, 3) }))];
  });
  return [words, at, edits.sort((a, b) => a.at - b.at)];
}

function ducked(audio: AudioEvent[], words: Word[], music_words: Record<string, Word[]>, ducking: DuckTuning): AudioEvent[] {
  if (audio.every((event) => event.duck === null)) return audio;
  let said = [...words];
  for (const event of audio) {
    if (event.source && !event.muted && !event.reverse) {
      said = [...said, ...heardWords(music_words[event.id] ?? [], event.start, event.end, event.speed)];
    }
    if (event.speech && !event.muted) said.push({ text: "", start: event.start, end: event.end });
  }
  const spans = speechSpans(said, ducking);
  return audio.map((event) =>
    event.duck !== null
      ? { ...event, speech_spans: touching(spans, event.start, event.end, ducking), ducked: duckedStretches(spans, event.start, event.end, ducking) }
      : event,
  );
}

// planner._framed: the Scenes of a range of `source` lasting `duration`.
export function framedScenes(
  duration: number,
  source: SourceMetadata,
  scenes: Scene[] | null,
  faces: FrameFaces[] | null,
  layout: Layout,
  camera: CameraTuning,
  layout_overrides: LayoutOverride[] | null,
  canvas: Canvas,
  framing: Framing | null = null,
): ScenePlan[] {
  const heldHere = (layout_overrides ?? []).filter((o) => 0 <= o.at && o.at <= duration);
  if (!reframes(source) && layout !== "manual" && heldHere.every((o) => o.layout !== "manual")) {
    return [portrait(0.0, duration, source, canvas)];
  }
  const cutSet = new Set((scenes ?? []).map((scene) => pyRound(scene.start, 3)));
  cutSet.delete(0.0);
  const cuts = [...cutSet].sort((a, b) => a - b);
  const edges = [0.0, ...cuts.filter((cut) => cut < duration), duration];
  const plans: ScenePlan[] = [];
  for (const [a, b] of mergeShort(edges)) {
    const override = heldOverride(layout_overrides ?? [], a, b, duration);
    const wanted = override ? override.layout : layout;
    if (wanted === "manual") {
      const byHand = (override ? override.framing ?? null : framing) ?? centredFraming(canvas);
      plans.push(framedScene(a, b, "manual", source.width, source.height, byHand, canvas));
      continue;
    }
    if (!reframes(source)) {
      plans.push(portrait(a, b, source, canvas));
      continue;
    }
    const seen = faces === null ? null : faces.filter((frame) => a <= frame.at && frame.at < b);
    const count = seen === null ? null : faceCount(seen);
    const chosen = choose(wanted, count);
    let panels: Panel[];
    if (chosen === "track") panels = [track(a, b, seen, source, camera, canvas)];
    else if (wanted === "split3") panels = splitThree(a, b, seen, source, camera, canvas);
    else if (chosen === "split") panels = split(a, b, count && count >= 2 ? seen : null, source, camera, canvas, count || 0);
    else panels = blur(a, source, canvas);
    plans.push(scenePlan(a, b, chosen, panels, { framing: firstFraming(chosen, panels, source, canvas) }));
  }
  return plans;
}

// planner._still: the one Scene of a Freeze frame of the Source.
function stillScene(
  given: SegmentInput, length: number, source: SourceMetadata, layout: Layout, camera: CameraTuning, framing: Framing | null, first: number,
  canvas: Canvas,
): [ScenePlan, Showing[]] {
  const [low, high] = given.analysed ?? [given.start, given.start + length];
  const at = pyRound(given.start - low, 3);
  const reach = pyRound(high - low, 3);
  const framed = framedScenes(reach, source, given.scenes, given.faces, layout, camera, given.layout_overrides, canvas, framing);
  const scene = framed.find((each) => each.start <= at && at < each.end) ?? framed[framed.length - 1];
  const held = (panel: Panel): Panel => {
    const point = [...panel.path].reverse().find((each) => each.at <= at + 1e-6) ?? panel.path[0];
    return { ...panel, path: [{ ...point, at: 0.0 }] };
  };
  const panels = scene.panels.map(held);
  const shown = scene.layout === "track" ? firstFraming(scene.layout, panels, source, canvas) : scene.framing;
  const showings = manualShowings([scene], given.layout_overrides, reach, segmentTimeOf(low, high), first);
  return [scenePlan(0.0, length, scene.layout, panels, { picture: scene.picture, colour: scene.colour, framing: shown }), showings];
}

function frozen(plans: ScenePlan[], stills: [Showing, number][], showings: Showing[], source: SourceMetadata, canvas: Canvas): ScenePlan[] {
  const result = [...plans];
  for (const [still, frame] of stills) {
    if (!Object.values(still.override.keys ?? {}).some((keys) => keys && keys.length)) continue;
    let alike = showings.filter((other) => sameSceneAs(still, other));
    if (!alike.length) alike = [still];
    const start = Math.min(...alike.map((other) => other.start));
    const end = Math.max(...alike.map((other) => other.end));
    const given = still.override.framing!;
    const sampled: Partial<Record<KeyProperty, number>> = {};
    for (const [prop, keys] of Object.entries(still.override.keys ?? {}) as [KeyProperty, Keyframe[]][]) {
      const within = keys.filter((key) => key.at <= end - start + 1e-3);
      if (within.length) {
        const [low, high] = keyRange(prop, canvasSize(canvas));
        const value = valueAt(within, frame - start, given.transform[prop as keyof Transform] as number);
        sampled[prop] = prop === "rotation" ? value % 360 : Math.min(Math.max(value, low), high);
      }
    }
    const scene = result[still.index];
    const heldFraming: Framing = { ...given, transform: transformOf({ ...given.transform, ...sampled }) };
    result[still.index] = framedScene(scene.start, scene.end, scene.layout, source.width, source.height, heldFraming, canvas);
  }
  return result;
}

// planner._held: the Layout Override of the Scene from `start` to `end` of a range lasting `duration`.
function heldOverride(overrides: LayoutOverride[], start: number, end: number, duration: number): LayoutOverride | null {
  const held = overrides.filter((o) => (start <= o.at && o.at < end) || (end === duration && o.at === end));
  return held.length ? held[held.length - 1] : null;
}

// A Manual Scene of the plan framed by a Layout Override (planner._ManualShowing).
interface ManualShowing {
  index: number;
  override: LayoutOverride;
  start: number;
  end: number;
  at: number;
  speed: number;
  reverse: boolean;
}

const SAME_OVERRIDE_SECS = 0.002;

function sameSceneAs(one: ManualShowing, other: ManualShowing): boolean {
  const same =
    deepEqual(one.override.framing ?? null, other.override.framing ?? null) && deepEqual(one.override.keys ?? {}, other.override.keys ?? {});
  return same && Math.abs(one.at - other.at) < SAME_OVERRIDE_SECS;
}

// ==, as two dataclasses (or dicts, lists, numbers) compare.
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a as object);
  const keysB = Object.keys(b as object);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function manualShowings(framed: ScenePlan[], overrides: LayoutOverride[], duration: number, time: SegmentTime, first: number): ManualShowing[] {
  const found: ManualShowing[] = [];
  framed.forEach((scene, i) => {
    const override = scene.layout === "manual" ? heldOverride(overrides, scene.start, scene.end, duration) : null;
    if (override !== null && override.layout === "manual") {
      const on = pyRound(time.start + scene.start, 3);
      const off = pyRound(time.start + scene.end, 3);
      const index = first + (time.reverse ? framed.length - 1 - i : i);
      found.push({ index, override, start: on, end: off, at: time.start + override.at, speed: time.speed, reverse: time.reverse });
    }
  });
  return found;
}

function keyedManual(plans: ScenePlan[], showings: ManualShowing[], fps: number, canvas: Canvas): ScenePlan[] {
  const result = [...plans];
  for (const showing of showings) {
    const alike = showings.filter((other) => sameSceneAs(showing, other));
    const start = Math.min(...alike.map((other) => other.start));
    const end = Math.max(...alike.map((other) => other.end));
    const scene = result[showing.index];
    const speed = showing.speed;
    const framing = showing.override.framing!;
    const given = (showing.override.keys ?? {}) as Record<KeyProperty, Keyframe[]>;
    if (showing.reverse) {
      const reach = end - start + 1e-3;
      const backwards: Keys = {};
      for (const [prop, keys] of Object.entries(given) as [KeyProperty, Keyframe[]][]) {
        const within = keys.filter((key) => key.at <= reach);
        if (within.length) backwards[prop] = keysBackwards(within, showing.end - start, speed);
      }
      result[showing.index] = keyedScene(scene, framing.transform, backwards, scene.start, fps, canvas);
      continue;
    }
    const keysFrom = pyRound(scene.start - (showing.start - start) / speed, 3);
    const keptKeys: Keys = {};
    const ignored: Keys = {};
    for (const [prop, keys] of Object.entries(given) as [KeyProperty, Keyframe[]][]) {
      const within = keys.filter((key) => key.at <= end - start + 1e-3).map((key) => ({ ...key, at: pyRound(key.at / speed, 6) }));
      if (within.length) keptKeys[prop] = within;
      const past = keys.filter((key) => key.at > end - start + 1e-3).map((key) => ({ ...key, at: pyRound(keysFrom + key.at / speed, 4) }));
      if (past.length) ignored[prop] = past;
    }
    const keyed = keyedScene(scene, framing.transform, keptKeys, keysFrom, fps, canvas);
    result[showing.index] = { ...keyed, keys_from: keysFrom, ignored };
  }
  return result;
}

function keysBackwards(keys: Keyframe[], until: number, speed: number): Keyframe[] {
  const turned = [...keys].reverse().map((key) => ({ ...key, at: pyRound((until - key.at) / speed, 6) }));
  for (let i = 1; i < turned.length; i++) {
    const [x1, y1, x2, y2] = turned[i - 1].ease;
    turned[i] = { ...turned[i], ease: [x2, y2, x1, y1].map((value) => pyRound(1 - value, 6)) as Ease };
  }
  return turned.length ? [{ ...turned[0], ease: LINEAR }, ...turned.slice(1)] : turned;
}

function portrait(start: number, end: number, source: SourceMetadata, canvas: Canvas): ScenePlan {
  if (canvas.aspect !== "9:16" && canvas.width * source.height > source.width * canvas.height) {
    const panels = blur(start, source, canvas);
    return scenePlan(start, end, "blur", panels, { framing: firstFraming("blur", panels, source, canvas) });
  }
  return passedThrough(start, end, source, canvas);
}

function passedThrough(start: number, end: number, source: SourceMetadata, canvas: Canvas): ScenePlan {
  const shown: Framing = { transform: TRANSFORM, crop: CROP, background: { kind: "colour", colour: "#000000", image: null } };
  return scenePlan(start, end, "passthrough", [fittedPanel(source.width, source.height, start, canvas)], { framing: shown });
}

function firstFraming(layout: SceneLayout, panels: Panel[], source: SourceMetadata, canvas: Canvas): Framing {
  if (layout === "track") {
    const [panel] = panels;
    const first = panel.path[0];
    return showingFraming(source.width, source.height, box(first.x, first.y, panel.crop_width, panel.crop_height), canvas);
  }
  if (layout === "split") return centredFraming(canvas, Math.min(coverScale(source.width, source.height, canvasSize(canvas)), MAX_SCALE));
  return centredFraming(canvas);
}

export function centredFraming(canvas: Canvas, scale = 1.0): Framing {
  const [x, y] = canvasCentre(canvas);
  return { transform: transformOf({ x, y, scale }), crop: CROP, background: BACKGROUND };
}

// planner._showing: the Framing that draws `box` of a `width` x `height` picture over the whole Canvas.
function showingFraming(width: number, height: number, area: Box, canvas: Canvas): Framing {
  const [frameWidth, frameHeight] = canvasSize(canvas);
  const zoom = Math.max(frameWidth / area.width, frameHeight / area.height);
  const cuts = (size: number, start: number, length: number, frame: number): [number, number] => {
    const middle = start + length / 2;
    const reach = frame / 2 / zoom;
    if (size / 2 > middle + reach) return [0.0, pyRound(1 - (2 * (middle + reach)) / size, 4)];
    if (size / 2 < middle - reach) return [pyRound((2 * (middle - reach) - size) / size, 4), 0.0];
    return [0.0, 0.0];
  };
  const [left, right] = cuts(width, area.x, area.width, frameWidth);
  const [top, bottom] = cuts(height, area.y, area.height, frameHeight);
  const crop = cropOf({ left, top, right, bottom });
  const [cx, cy, cw, ch] = kept(width, height, crop);
  const scale = zoom / Math.min(frameWidth / cw, frameHeight / ch);
  const x = frameWidth / 2 + (cx + cw / 2 - (area.x + area.width / 2)) * zoom;
  const y = frameHeight / 2 + (cy + ch / 2 - (area.y + area.height / 2)) * zoom;
  const centre = [pyRound(Math.min(Math.max(x, 0.0), frameWidth), 2), pyRound(Math.min(Math.max(y, 0.0), frameHeight), 2)];
  return { transform: transformOf({ x: centre[0], y: centre[1], scale: pyRound(Math.min(scale, MAX_SCALE), 4) }), crop, background: BACKGROUND };
}

// A Scene of a `width` x `height` picture placed on `canvas` by its `framing`, over its Background.
export function framedScene(start: number, end: number, layout: SceneLayout, width: number, height: number, framing: Framing, canvas: Canvas): ScenePlan {
  const picture = pictureOf(width, height, framing.transform, framing.crop, { canvas });
  if (framing.background.kind === "colour") return scenePlan(start, end, layout, [], { picture, colour: framing.background.colour, framing });
  if (framing.background.kind === "image") return scenePlan(start, end, layout, [], { picture, framing, image: framing.background.image ?? null });
  const cropped = picture.crop;
  const cover = filled(cropped.width, cropped.height, start, canvasSize(canvas));
  const point = { ...cover.path[0], x: cover.path[0].x + cropped.x, y: cover.path[0].y + cropped.y };
  return scenePlan(start, end, layout, [{ ...cover, path: [point], blur: true }], { picture, framing });
}

// `scene`, of one picture placed by `transform`, moved by the `keys` of its item.
export function keyedScene(scene: ScenePlan, transform: Transform, keys: Keys, start: number, fps: number, canvas: Canvas): ScenePlan {
  const picture = withMotion(scene.picture!, keys, start, stretchedFit(scene.picture!, transform, canvas));
  if (!Object.keys(picture.motion).length) return scene;
  const count = Math.ceil((scene.end - scene.start) * fps - 1e-6);
  let all = true;
  for (let n = 0; n < count; n++) {
    if (!covers(pictureAt(picture, scene.start + n / fps, canvasSize(canvas)), canvas)) {
      all = false;
      break;
    }
  }
  if (all) return { ...scene, picture, panels: [], colour: null, image: null };
  return { ...scene, picture };
}

const COVER_REACH = 1e-3;

export function covers(picture: Picture, canvas: Canvas): boolean {
  if (picture.opacity < 1) return false;
  const angle = (picture.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const [cx, cy] = picture.centre;
  const halfWidth = picture.width / 2 + COVER_REACH;
  const halfHeight = picture.height / 2 + COVER_REACH;
  const corners: [number, number][] = [[0, 0], [canvas.width, 0], [0, canvas.height], [canvas.width, canvas.height]];
  for (const [px, py] of corners) {
    const across = (px - cx) * cos + (py - cy) * sin;
    const down = -(px - cx) * sin + (py - cy) * cos;
    if (Math.abs(across) > halfWidth || Math.abs(down) > halfHeight) return false;
  }
  return true;
}

function retimed(framed: ScenePlan[], time: SegmentTime, length: number, source: SourceMetadata, canvas: Canvas): ScenePlan[] {
  const speed = time.speed;
  let scenes = framed;
  if (time.reverse) {
    const span = scenes[scenes.length - 1].end;
    scenes = [...scenes].reverse().map((scene) => mirroredScene(scene, span, source, canvas));
  }
  if (speed === 1 && !time.reverse) return scenes;
  const onTimeline = (scene: ScenePlan): ScenePlan => {
    const panels = scene.panels.map((panel) => ({ ...panel, path: panel.path.map((point) => ({ ...point, at: pyRound(point.at / speed, 3) })) }));
    return { ...scene, start: pyRound(scene.start / speed, 3), end: pyRound(scene.end / speed, 3), panels };
  };
  const result = scenes.map(onTimeline);
  result[result.length - 1] = { ...result[result.length - 1], end: length };
  return result;
}

function mirroredScene(scene: ScenePlan, span: number, source: SourceMetadata, canvas: Canvas): ScenePlan {
  const mirrored = (panel: Panel): Panel => {
    const ends = [...panel.path.slice(1).map((point) => point.at), scene.end];
    const points = [...panel.path].reverse();
    const untils = [...ends].reverse();
    return { ...panel, path: points.map((point, i) => ({ ...point, at: pyRound(span - untils[i], 3) })) };
  };
  const panels = scene.panels.map(mirrored);
  const shown = scene.layout === "track" ? firstFraming(scene.layout, panels, source, canvas) : scene.framing;
  return { ...scene, start: pyRound(span - scene.end, 3), end: pyRound(span - scene.start, 3), panels, framing: shown };
}

function movedScene(scene: ScenePlan, by: number): ScenePlan {
  if (!by) return scene;
  const panels = scene.panels.map((panel) => ({ ...panel, path: panel.path.map((point) => ({ ...point, at: pyRound(point.at + by, 3) })) }));
  return { ...scene, start: pyRound(scene.start + by, 3), end: pyRound(scene.end + by, 3), panels };
}

// The Watermark in `style` on `canvas`, its Logo `logo_size` pixels; null when it shows nothing.
export function watermark(style: WatermarkStyle, logo_size: [number, number] | null = null, { canvas }: { canvas: Canvas }): WatermarkEvent | null {
  if (style.kind === "text") {
    const text = withoutEmoji(style.text).trim();
    if (!text) return null;
    const width = Math.ceil(fontMetricsWidth(fontMetrics(style.font), text, style.size));
    const size = width <= canvas.width ? style.size : Math.floor(((style.size * canvas.width) / width) * 10) / 10;
    const area = watermarkArea(style, Math.min(width, canvas.width), Math.ceil(size), canvas);
    return { kind: "text", area, opacity: style.opacity, text, size, logo: null };
  }
  if (style.kind === "logo" && style.logo !== null && logo_size !== null) {
    const [logoWidth, logoHeight] = logo_size;
    let height = Math.min(style.size, canvas.height);
    let width = Math.max(1, pyRound((height * logoWidth) / logoHeight));
    if (width > canvas.width) {
      width = canvas.width;
      height = Math.max(1, pyRound((canvas.width * logoHeight) / logoWidth));
    }
    return { kind: "logo", area: watermarkArea(style, width, height, canvas), opacity: style.opacity, text: "", size: 0, logo: style.logo };
  }
  return null;
}

function watermarkArea(style: WatermarkStyle, width: number, height: number, canvas: Canvas): Box {
  if (style.position === "custom") {
    const centreX = canvasXFromReference(canvas, style.x);
    const centreY = canvasYFromReference(canvas, style.y);
    const x = Math.min(Math.max(pyRound(centreX - width / 2), 0), canvas.width - width);
    const y = Math.min(Math.max(pyRound(centreY - height / 2), 0), canvas.height - height);
    return box(x, y, width, height);
  }
  const position = style.position as string;
  const split = position.lastIndexOf("_");
  let vertical = split === -1 ? "" : position.slice(0, split);
  const horizontal = split === -1 ? position : position.slice(split + 1);
  vertical = vertical || (horizontal === "top" || horizontal === "bottom" ? horizontal : "");
  const safe = canvas.safe_area;
  const left = safe.x + WATERMARK_MARGIN;
  const top = safe.y + WATERMARK_MARGIN;
  const right = safe.x + safe.width - WATERMARK_MARGIN - width;
  const bottom = safe.y + safe.height - WATERMARK_MARGIN - height;
  const x = horizontal === "left" ? left : horizontal === "right" ? right : Math.floor((canvas.width - width) / 2);
  const y = vertical === "top" ? top : vertical === "bottom" ? bottom : Math.floor((safe.y * 2 + safe.height - height) / 2);
  return box(Math.min(Math.max(x, 0), canvas.width - width), Math.min(Math.max(y, 0), canvas.height - height), width, height);
}

// A sound's fades in a sound `secs` long: as set, or both shortened by the same share to fit.
export function fadesWithin(fade_in: number, fade_out: number, secs: number): [number, number] {
  const share = Math.min(1.0, secs / (fade_in + fade_out || 1.0));
  return [pyRound(fade_in * share, 3), pyRound(fade_out * share, 3)];
}

// The Music Clips as heard in a Clip lasting `duration`.
export function audioEvents(music: MusicClip[], duration: number, items: Record<string, MediaInfo>, source = Infinity): AudioEvent[] {
  const events: AudioEvent[] = [];
  for (const clip of music) {
    const item = clip.media !== null ? items[clip.media] : undefined;
    const length = clip.media === null ? source : item !== undefined ? item.duration : null;
    const start = pyRound(clip.start, 3);
    if (length === null || start >= duration || clip.offset >= length) continue;
    const speed = clip.speed ?? 1.0;
    const reverse = clip.reverse ?? false;
    const time = overlayTime(clip.offset, clip.secs, speed, reverse, length, duration - start);
    const end = pyRound(start + timeLength(time), 3);
    const [fade_in, fade_out] = fadesWithin(clip.fade_in, clip.fade_out, end - start);
    events.push({
      media: clip.media, start, end, offset: pyRound(time.start, 3), volume: clip.volume, fade_in, fade_out,
      gain: clip.keys?.volume ?? [], id: clip.id, speed, pitch: clip.pitch ?? false, reverse, muted: clip.muted ?? false,
      source: clip.media === null, duck: clip.duck ?? null, speech_spans: [], ducked: [], speech: clip.speech ?? false,
      detached_from: clip.detached_from ?? null, audio_effects: enabledEffects((clip.audio_effects ?? []) as AudioEffect[]),
    });
  }
  return events;
}

// How loud `event` is heard `time` seconds into the Clip (planner.gain_at).
export function gainAt(
  event: AudioEvent | SegmentPlan,
  time: number,
  ducking: DuckTuning = DUCK_TUNING,
  source_volume = 1.0,
  crossfade: TransitionEvent | null = null,
): number {
  const into = time - event.start;
  if (into < 0 || time > event.end || event.muted) return 0.0;
  let share = 1.0;
  if (event.fade_in > 0) share = Math.min(share, into / event.fade_in);
  if (event.fade_out > 0) share = Math.min(share, (event.end - time) / event.fade_out);
  const taken = crossfade && time > crossfade.start ? (crossfade.end - time) / (crossfade.end - crossfade.start) : 1.0;
  const isAudio = "duck" in event;
  const duck = isAudio ? (event as AudioEvent).duck : null;
  const duckedBy = isAudio && duck !== null ? duckAt((event as AudioEvent).speech_spans, duck, time, ducking) : 1.0;
  const level = valueAt(event.gain, into, event.volume) * ownVolume(event, source_volume);
  return level * Math.min(Math.max(share, 0.0), 1.0) * Math.min(Math.max(taken, 0.0), 1.0) * duckedBy;
}

export function ownVolume(event: AudioEvent | SegmentPlan, source_volume: number): number {
  const source = "duck" in event ? (event as AudioEvent).source : event.media === null;
  return source ? source_volume : 1.0;
}

export function overlayEvents(overlays: Overlay[], duration: number, items: Record<string, MediaInfo>, canvas: Canvas): OverlayEvent[] {
  return overlays.map((overlay) => overlayEvent(overlay, duration, items, canvas)).filter((event): event is OverlayEvent => event !== null);
}

export function overlaySound(overlays: Overlay[], duration: number, items: Record<string, MediaInfo>, canvas: Canvas): AudioEvent[] {
  const sounds: AudioEvent[] = [];
  for (const overlay of overlays) {
    const event = overlayEvent(overlay, duration, items, canvas);
    const gain = overlay.keys?.volume ?? [];
    if (event === null || event.image || (overlay.volume <= 0 && !gain.length) || !items[overlay.media].has_audio) continue;
    sounds.push({
      media: overlay.media, start: event.start, end: event.end, offset: event.offset, volume: overlay.volume, fade_in: 0.0, fade_out: 0.0,
      gain, id: overlay.id, speed: event.speed, pitch: event.pitch, reverse: event.reverse, muted: overlay.muted ?? false, source: false,
      duck: null, speech_spans: [], ducked: [], speech: false, detached_from: null,
      audio_effects: enabledEffects((overlay.audio_effects ?? []) as AudioEffect[]),
    });
  }
  return sounds;
}

function overlayEvent(overlay: Overlay, duration: number, items: Record<string, MediaInfo>, canvas: Canvas): OverlayEvent | null {
  const item = items[overlay.media];
  const start = pyRound(overlay.start, 3);
  if (item === undefined || !item.width || !item.height || start >= duration) return null;
  if (item.duration !== null && overlay.offset >= item.duration) return null;
  const video = item.duration === null ? Infinity : item.duration;
  const speed = overlay.speed ?? 1.0;
  const reverse = overlay.reverse ?? false;
  const time = overlayTime(overlay.offset, overlay.secs, speed, reverse, video, duration - start);
  const end = pyRound(start + timeLength(time), 3);
  const offset = item.duration === null ? 0.0 : pyRound(time.start, 3);
  const placed = pictureOf(item.width, item.height, overlay.transform, overlay.crop, { canvas });
  let picture = withMotion(placed, overlay.keys ?? {}, start, stretchedFit(placed, overlay.transform, canvas));
  const radius = pyRound(overlay.radius * Math.min(picture.width, picture.height), 2);
  picture = { ...picture, radius, border: overlay.border, shadow: overlay.shadow };
  const scale = overlayScale(overlay.transform);
  const removal = overlay.background_removal ?? null;
  return {
    media: overlay.media, picture, start, end, offset, image: item.duration === null, id: overlay.id, speed, pitch: overlay.pitch ?? false,
    reverse, animation_in: overlay.animation_in ?? "none", animation_out: overlay.animation_out ?? "none",
    animation_ms: overlay.animation_ms ?? 300, grade: overlay.grade ?? GRADE,
    video_effects: scaledEffects(enabledVideoEffects((overlay.video_effects ?? []) as VideoEffect[]), scale), blend: overlay.blend ?? "normal",
    background_removal: removal === null ? null : backgroundRemovalScaled(removal, scale), matte: null,
  };
}

// How many times its fitted size an Overlay is drawn: the larger of its scale times its stretch.
export const overlayScale = (transform: Transform): number => transform.scale * Math.max(transform.stretch_x, transform.stretch_y);

// `picture`, moved by the `keys` of an item that starts `start` seconds into the Clip.
export function withMotion(picture: Picture, keys: Keys, start: number, unscaled: [number, number]): Picture {
  const picked = Object.entries(keys).filter(([prop]) => PICTURE_KEYS.includes(prop as KeyProperty)) as [KeyProperty, Keyframe[]][];
  if (!picked.length) return picture;
  const motion: Keys = {};
  for (const [prop, given] of picked) motion[prop] = given.map((key) => ({ ...key, at: pyRound(start + key.at, 4) }));
  return { ...picture, motion, unscaled };
}

export function stretchedFit(picture: Picture, transform: Transform, canvas: Canvas): [number, number] {
  const [across, down] = fitted(picture.crop.width, picture.crop.height, canvasSize(canvas));
  return [across * transform.stretch_x, down * transform.stretch_y];
}

// `picture` as drawn at `time` seconds into the Clip (planner.picture_at).
export function pictureAt(picture: Picture, time: number, frame: [number, number]): Picture {
  const motion = picture.motion;
  if (!Object.keys(motion).length) return picture;
  const sampled = (prop: KeyProperty, constant: number): number => {
    const keys = motion[prop];
    if (keys === undefined) return constant;
    const [low, high] = keyRange(prop, frame);
    const value = valueAt(keys, time, constant);
    return prop === "rotation" ? value : Math.min(Math.max(value, low), high);
  };
  let width = picture.width;
  let height = picture.height;
  if (motion.scale !== undefined && picture.unscaled !== null) {
    const scale = sampled("scale", 1.0);
    width = picture.unscaled[0] * scale;
    height = picture.unscaled[1] * scale;
  }
  const x = sampled("x", picture.centre[0]);
  const y = sampled("y", picture.centre[1]);
  const rotation = sampled("rotation", picture.rotation);
  const [across, down] = turnedSize(width, height, rotation);
  const radius = picture.radius ? (picture.radius * Math.min(width, height)) / Math.min(picture.width, picture.height) : 0.0;
  return {
    ...picture,
    width,
    height,
    radius,
    centre: [x, y],
    rotation,
    opacity: sampled("opacity", picture.opacity),
    bounds: box(pyRound(x - across / 2), pyRound(y - down / 2), pyRound(across), pyRound(down)),
    motion: {},
  };
}

export function keyTimes(picture: Picture): number[] {
  const times = new Set<number>();
  for (const keys of Object.values(picture.motion)) for (const key of keys ?? []) times.add(key.at);
  return [...times].sort((a, b) => a - b);
}

// A `width` x `height` item cut by `crop` and drawn on `canvas` as `transform` places it.
export function pictureOf(width: number, height: number, transform: Transform, crop = CROP, { canvas }: { canvas: Canvas }): Picture {
  const [cx, cy, cw, ch] = kept(width, height, crop);
  const [drawnWidth, drawnHeight] = drawnSize(cw, ch, transform, canvasSize(canvas));
  const x = pyRound(Math.min(Math.max(transform.x, 0.0), canvas.width), 2);
  const y = pyRound(Math.min(Math.max(transform.y, 0.0), canvas.height), 2);
  const [across, down] = turnedSize(drawnWidth, drawnHeight, transform.rotation);
  const bounds = box(pyRound(x - across / 2), pyRound(y - down / 2), pyRound(across), pyRound(down));
  return {
    crop: box(cx, cy, cw, ch), item_size: [width, height], width: drawnWidth, height: drawnHeight, centre: [x, y], rotation: transform.rotation,
    flip_h: transform.flip_h, flip_v: transform.flip_v, opacity: transform.opacity, bounds, radius: 0.0, border: null, shadow: null,
    motion: {}, unscaled: null,
  };
}

// The part of an unturned `picture` that is on the `frame`, as a Picture of its own.
export function onFrame(picture: Picture, frame: [number, number]): Picture {
  if (picture.rotation % 360 || Object.keys(picture.motion).length) return picture;
  const [x, y] = picture.centre;
  const left = x - picture.width / 2;
  const top = y - picture.height / 2;
  const shown = [Math.max(left, 0.0), Math.max(top, 0.0), Math.min(left + picture.width, frame[0]), Math.min(top + picture.height, frame[1])];
  if (shown[2] <= shown[0] || shown[3] <= shown[1]) return picture;
  const crop = picture.crop;
  const across = mirrored((shown[0] - left) / picture.width, (shown[2] - left) / picture.width, picture.flip_h).sort((a, b) => a - b);
  const down = mirrored((shown[1] - top) / picture.height, (shown[3] - top) / picture.height, picture.flip_v).sort((a, b) => a - b);
  const cutX = pyRound(crop.x + across[0] * crop.width);
  const cutRight = pyRound(crop.x + across[1] * crop.width);
  const cutY = pyRound(crop.y + down[0] * crop.height);
  const cutBottom = pyRound(crop.y + down[1] * crop.height);
  if (cutX === crop.x && cutY === crop.y && cutRight - cutX === crop.width && cutBottom - cutY === crop.height) return picture;
  const width = Math.max(2, even(shown[2] - shown[0]));
  const height = Math.max(2, even(shown[3] - shown[1]));
  const centre: [number, number] = [pyRound((shown[0] + shown[2]) / 2, 2), pyRound((shown[1] + shown[3]) / 2, 2)];
  return {
    ...picture,
    crop: box(cutX, cutY, Math.max(1, cutRight - cutX), Math.max(1, cutBottom - cutY)),
    width,
    height,
    centre,
    bounds: box(pyRound(centre[0] - width / 2), pyRound(centre[1] - height / 2), width, height),
  };
}

const mirrored = (low: number, high: number, flipped: boolean): [number, number] => (flipped ? [1 - high, 1 - low] : [low, high]);

// ---- Scenes and their Layouts ----

export function mergeShort(edges: number[]): [number, number][] {
  const shots: [number, number][] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const a = edges[i];
    const b = edges[i + 1];
    if (shots.length && b - a < MIN_SCENE_SECS - 1e-9) shots[shots.length - 1] = [shots[shots.length - 1][0], b];
    else shots.push([a, b]);
  }
  if (shots.length > 1 && shots[0][1] - shots[0][0] < MIN_SCENE_SECS - 1e-9) shots.splice(0, 2, [shots[0][0], shots[1][1]]);
  return shots;
}

export function faceCount(given: FrameFaces[]): number {
  if (!given.length) return 0;
  let frames = given;
  if (frames.length > LAYOUT_SAMPLES) {
    frames = Array.from({ length: LAYOUT_SAMPLES }, (_, i) => given[Math.floor(((2 * i + 1) * given.length) / (2 * LAYOUT_SAMPLES))]);
  }
  const counts = frames.map((frame) => frame.faces.length).sort((a, b) => a - b);
  return counts[Math.floor(counts.length / 2)];
}

function choose(layout: Layout, count: number | null): SceneLayout {
  if (layout === "split3") return "split";
  if (layout !== "auto") return layout as SceneLayout;
  if (count === null || count === 1) return "track";
  return 2 <= count && count <= SPLIT_MOST ? "split" : "blur";
}

function track(start: number, end: number, faces: FrameFaces[] | null, source: SourceMetadata, camera: CameraTuning, canvas: Canvas): Panel {
  const panel = filled(source.width, source.height, start, canvasSize(canvas));
  if (!faces || !faces.length) return panel;
  const tracked = trackFaces(faces, source.width, source.height, camera);
  return follow(panel, followSpeaker(tracked, source.fps, camera), start, end, source, camera);
}

function split(
  start: number, end: number, faces: FrameFaces[] | null, source: SourceMetadata, camera: CameraTuning, canvas: Canvas, count = 2,
): Panel[] {
  const tracked = faces && faces.length ? trackFaces(faces, source.width, source.height, camera) : [];
  const wanted = Math.min(Math.max(count, 2), SPLIT_MOST, identities(tracked).size);
  if (wanted < 2) return splitCrops(start, source, canvas, 2);
  return splitFaces(start, end, tracked, source, camera, canvas, wanted);
}

function splitThree(start: number, end: number, faces: FrameFaces[] | null, source: SourceMetadata, camera: CameraTuning, canvas: Canvas): Panel[] {
  const tracked = faces && faces.length ? trackFaces(faces, source.width, source.height, camera) : [];
  if (identities(tracked).size >= SPLIT_MOST) return splitFaces(start, end, tracked, source, camera, canvas, SPLIT_MOST);
  return splitThirds(start, end, faces ?? [], source, camera, canvas);
}

function identities(tracked: TrackedFrame[]): Set<number> {
  const ids = new Set<number>();
  for (const frame of tracked) for (const id of frame.faces.keys()) ids.add(id);
  return ids;
}

const splitRise = (cropHeight: number, canvas: Canvas): number => (canvasStacked(canvas) ? (0.5 - SPLIT_FACE_AT) * cropHeight : 0.0);

function splitFaces(
  start: number, end: number, tracked: TrackedFrame[], source: SourceMetadata, camera: CameraTuning, canvas: Canvas, count: number,
): Panel[] {
  const crops = splitCrops(start, source, canvas, count);
  const seen = new Map<number, number>();
  for (const frame of tracked) for (const id of frame.faces.keys()) seen.set(id, (seen.get(id) ?? 0) + 1);
  const area = new Map<number, number>();
  for (const frame of tracked) for (const [id, face] of frame.faces) area.set(id, (area.get(id) ?? 0) + face.width * face.height);
  const shown = [...seen.keys()].sort((a, b) => -seen.get(a)! - -seen.get(b)! || -(area.get(a) ?? 0) - -(area.get(b) ?? 0)).slice(0, count);
  const centre = new Map<number, number>();
  for (const id of shown) {
    let sum = 0;
    for (const frame of tracked) {
      const face = frame.faces.get(id);
      if (face) sum += faceCentreX(face);
    }
    centre.set(id, sum / seen.get(id)!);
  }
  shown.sort((a, b) => centre.get(a)! - centre.get(b)!);
  const rise = splitRise(crops[0].crop_height, canvas);
  return crops.slice(0, shown.length).map((panel, i) =>
    follow(panel, tracked.map((frame): [number, Face | null] => [frame.at, frame.faces.get(shown[i]) ?? null]), start, end, source, camera, rise),
  );
}

function splitThirds(start: number, end: number, faces: FrameFaces[], source: SourceMetadata, camera: CameraTuning, canvas: Canvas): Panel[] {
  const width = source.width;
  const crops = splitCrops(start, source, canvas, SPLIT_MOST);
  const rise = splitRise(crops[0].crop_height, canvas);
  const level = facesLevel(faces);
  const panels: Panel[] = [];
  crops.forEach((crop, i) => {
    const low = (width * i) / SPLIT_MOST;
    const high = (width * (i + 1)) / SPLIT_MOST;
    const targets = faces.map((frame): [number, Face | null] => [frame.at, largestWithin(frame.faces, low, high)]);
    if (targets.some(([, face]) => face !== null)) panels.push(follow(crop, targets, start, end, source, camera, rise));
    else if (level !== null) panels.push(heldAt(crop, level + rise, source));
    else panels.push(crop);
  });
  return panels;
}

function largestWithin(faces: Face[], low: number, high: number): Face | null {
  let largest: Face | null = null;
  for (const face of faces) {
    if (low <= faceCentreX(face) && faceCentreX(face) < high && (largest === null || face.width * face.height > largest.width * largest.height)) {
      largest = face;
    }
  }
  return largest;
}

function facesLevel(frames: FrameFaces[]): number | null {
  const heights = frames.flatMap((frame) => frame.faces.map(faceCentreY));
  if (!heights.length) return null;
  let sum = 0;
  for (const height of heights) sum += height;
  return sum / heights.length;
}

function heldAt(panel: Panel, centreY: number, source: SourceMetadata): Panel {
  const [first] = panel.path;
  const y = Math.min(Math.max(even(centreY - panel.crop_height / 2), 0), evenFloor(source.height - panel.crop_height));
  return { ...panel, path: [{ ...first, y }] };
}

function splitCrops(start: number, source: SourceMetadata, canvas: Canvas, count: number): Panel[] {
  const { width, height } = source;
  const boxes = canvasSplitPanels(canvas, count);
  const panelWidth = boxes[0].width;
  const panelHeight = boxes[0].height;
  let cropWidth = evenFloor(width / count);
  let cropHeight = even((cropWidth * panelHeight) / panelWidth);
  if (cropHeight > evenFloor(height)) {
    cropHeight = evenFloor(height);
    cropWidth = even((cropHeight * panelWidth) / panelHeight);
  }
  const y = centred(height, cropHeight);
  return boxes.map((area, i) => {
    const centre = (width * (2 * i + 1)) / (2 * count);
    const x = Math.min(Math.max(even(centre - cropWidth / 2), 0), evenFloor(width - cropWidth));
    return panelOf(area, cropWidth, cropHeight, [{ at: start, x, y }]);
  });
}

function blur(start: number, source: SourceMetadata, canvas: Canvas): Panel[] {
  const background = { ...filled(source.width, source.height, start, canvasSize(canvas)), blur: true };
  return [background, fittedPanel(source.width, source.height, start, canvas)];
}

function follow(
  panel: Panel, targets: [number, Face | null][], start: number, end: number, source: SourceMetadata, camera: CameraTuning, rise = 0.0,
): Panel {
  const width = panel.crop_width;
  const height = panel.crop_height;
  const axes = (
    [
      [(face: Face) => faceCentreX(face), width, source.width],
      [(face: Face) => faceCentreY(face) + rise, height, source.height],
    ] as [(face: Face) => number, number, number][]
  ).map(([centre, size, frame]) =>
    cameraPath(
      targets.map(([at, face]): [number, number | null] => [at, face === null ? null : centre(face)]),
      start, end, source.fps, size / 2, frame - size / 2, size, camera,
    ),
  );
  const highestX = evenFloor(source.width - width);
  const highestY = evenFloor(source.height - height);
  const path: CropPoint[] = [];
  const count = Math.min(axes[0].length, axes[1].length);
  for (let i = 0; i < count; i++) {
    const [at, centreX] = axes[0][i];
    const centreY = axes[1][i][1];
    const x = Math.min(Math.max(even(centreX - width / 2), 0), highestX);
    const y = Math.min(Math.max(even(centreY - height / 2), 0), highestY);
    if (!path.length) path.push({ at: start, x, y });
    else if (x !== path[path.length - 1].x || y !== path[path.length - 1].y) path.push({ at: pyRound(at, 3), x, y });
  }
  return { ...panel, path };
}

// A sampled frame's faces by identity, and the score of every identity seen so far in the Scene.
interface TrackedFrame {
  at: number;
  faces: Map<number, Face>;
  scores: Map<number, number>;
}

function trackFaces(frames: FrameFaces[], width: number, height: number, camera: CameraTuning): TrackedFrame[] {
  const limit = camera.match_distance * width;
  const centres = new Map<number, [number, number]>();
  let scores = new Map<number, number>();
  const tracked: TrackedFrame[] = [];
  for (const frame of frames) {
    scores = new Map([...scores].map(([id, score]) => [id, score * camera.score_decay]));
    const pairs: [number, number, number][] = [];
    frame.faces.forEach((face, i) => {
      for (const [id, [x, y]] of centres) {
        const distance = Math.hypot(faceCentreX(face) - x, faceCentreY(face) - y);
        if (distance < limit) pairs.push([distance, i, id]);
      }
    });
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const matched = new Map<number, number>();
    for (const [, i, id] of pairs) {
      if (!matched.has(i) && ![...matched.values()].includes(id)) matched.set(i, id);
    }
    const seen = new Map<number, Face>();
    frame.faces.forEach((face, i) => {
      const id = matched.get(i) ?? centres.size;
      centres.set(id, [faceCentreX(face), faceCentreY(face)]);
      scores.set(id, (scores.get(id) ?? 0.0) + (face.width * face.height) / (width * height));
      seen.set(id, face);
    });
    tracked.push({ at: frame.at, faces: seen, scores: new Map(scores) });
  }
  return tracked;
}

function followSpeaker(tracked: TrackedFrame[], fps: number, camera: CameraTuning): [number, Face | null][] {
  const cooldown = camera.cooldown_frames / fps;
  let target: number | null = null;
  let since = 0.0;
  const result: [number, Face | null][] = [];
  for (const frame of tracked) {
    let best: number | null = null;
    for (const id of frame.faces.keys()) {
      if (id === target) continue;
      if (best === null || frame.scores.get(id)! > frame.scores.get(best)!) best = id;
    }
    if (best !== null && (target === null || (frame.at - since >= cooldown && frame.scores.get(best)! > camera.stickiness * frame.scores.get(target)!))) {
      target = best;
      since = frame.at;
    }
    result.push([frame.at, target !== null ? (frame.faces.get(target) ?? null) : null]);
  }
  return result;
}

function cameraPath(
  targets: [number, number | null][], start: number, end: number, fps: number, lowest: number, highest: number, crop: number, camera: CameraTuning,
): [number, number][] {
  const zone = (camera.dead_zone * crop) / 2;
  const topSpeed = camera.max_speed * crop;
  const step = 1 / fps;
  const inside = (value: number) => Math.min(Math.max(value, lowest), highest);
  const known = targets.filter(([, at]) => at !== null).map(([, at]) => inside(at!));
  let goal = known.length ? known[0] : inside((lowest + highest) / 2);
  let position = goal;
  let speed = 0.0;
  let trail = goal;
  let jumped: number[] = [];
  let next = 0;
  let pending = targets.length ? targets[next++] : null;
  const path: [number, number][] = [];
  const last = Math.ceil(end * fps - 1e-6);
  for (let frame = Math.ceil(start * fps - 1e-6); frame < last; frame++) {
    const at = frame * step;
    while (pending !== null && pending[0] <= at + 1e-6) {
      if (pending[1] !== null) {
        const seen = inside(pending[1]);
        if (Math.abs(seen - trail) > zone) {
          if (jumped.length && jumped[jumped.length - 1] > trail !== seen > trail) jumped = [];
          jumped.push(seen);
        }
        if (Math.abs(seen - trail) <= zone || jumped.length >= camera.confirmations) {
          trail = seen;
          jumped = [];
          if (Math.abs(trail - goal) > zone) goal = trail;
        }
      }
      pending = next < targets.length ? targets[next++] : null;
    }
    if (path.length) [position, speed] = spring(position, speed, goal, camera.spring_rate, step, topSpeed);
    path.push([at, position]);
  }
  return path;
}

function spring(position: number, speed: number, goal: number, rate: number, step: number, topSpeed: number): [number, number] {
  const offset = position - goal;
  const decay = Math.exp(-rate * step);
  const pull = speed + rate * offset;
  let moved = (offset + pull * step) * decay;
  let newSpeed = (speed - rate * pull * step) * decay;
  const limit = topSpeed * step;
  moved = offset + Math.min(Math.max(moved - offset, -limit), limit);
  newSpeed = Math.min(Math.max(newSpeed, -topSpeed), topSpeed);
  if (offset && moved * offset <= 0) return [goal, 0.0];
  return [goal + moved, newSpeed];
}

// The largest crop of `frame`'s shape from the middle of a frame of any shape, filling `frame`.
export function filled(width: number, height: number, start: number, frame: [number, number]): Panel {
  const [frameWidth, frameHeight] = frame;
  let cropWidth: number;
  let cropHeight: number;
  if (width * frameHeight >= height * frameWidth) {
    cropHeight = evenFloor(height);
    cropWidth = Math.min(even((cropHeight * frameWidth) / frameHeight), evenFloor(width));
  } else {
    cropWidth = evenFloor(width);
    cropHeight = Math.min(even((cropWidth * frameHeight) / frameWidth), evenFloor(height));
  }
  const x = centred(width, cropWidth);
  const y = centred(height, cropHeight);
  return panelOf(box(0, 0, frameWidth, frameHeight), cropWidth, cropHeight, [{ at: start, x, y }]);
}

// planner._fitted: the whole frame, as large as fits on `canvas` and centred on it.
function fittedPanel(width: number, height: number, start: number, canvas: Canvas): Panel {
  const cropWidth = evenFloor(width);
  const cropHeight = evenFloor(height);
  const scale = Math.min(canvas.width / cropWidth, canvas.height / cropHeight);
  const areaWidth = Math.min(even(cropWidth * scale), canvas.width);
  const areaHeight = Math.min(even(cropHeight * scale), canvas.height);
  const area = box(centred(canvas.width, areaWidth), centred(canvas.height, areaHeight), areaWidth, areaHeight);
  return panelOf(area, cropWidth, cropHeight, [{ at: start, x: 0, y: 0 }]);
}

// Sizes and offsets are kept even: 4:2:0 video can't be cut at odd pixels.
export const even = (value: number): number => 2 * pyRound(value / 2);
export const evenFloor = (value: number): number => 2 * Math.floor(value / 2);
export const centred = (outer: number, inner: number): number => Math.min(even((outer - inner) / 2), evenFloor(outer - inner));
