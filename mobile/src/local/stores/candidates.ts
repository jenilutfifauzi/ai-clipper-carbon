// A Job's Candidates and the owner's review edits of them: a port of what the local backend needs of
// backend/app/candidates.py (a manual Candidate, Segment time, on_canvas), app/review.py (update,
// add_manual, ranked, the Segments' Keyframes kept on their moments when their ranges snap to Words)
// and app/rescale.py. Pure, with no runtime imports but the shared Keyframe sampling, so that the unit
// tests (test/local-jobs.test.mjs) run it under node. Ranges snap to Words by the Episode's `snap`,
// selection.ts's `snap` over the Job's Transcript.
//
// What the phone leaves out, and why:
// - Pydantic's deep validation of every item: `checkedUpdate` checks what CandidateUpdate declares
//   at its top level (fields, enums, ranges, list sizes); the editors build the items themselves.
// - The checks against other stores (Style Presets, Logos, Looks, the Media Library's items): the
//   API's, made before review.update runs; the Media Library's picture sizes are taken when given.

import type { Aspect, Candidate, CandidateChange, Keyframe, Layout } from "@/shared/api";

import { LINEAR, valueAt } from "../../shared/pages/job/editor/keyframes.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Item = Record<string, any>;

export const ASPECTS: Aspect[] = ["9:16", "4:5", "1:1", "16:9"];
export const LAYOUTS: Layout[] = ["auto", "track", "split", "split3", "blur", "manual"];
// Each Canvas, 1080 on its short side (backend/app/canvas.py).
export const CANVASES: Record<Aspect, [number, number]> = {
  "9:16": [1080, 1920],
  "4:5": [1080, 1350],
  "1:1": [1080, 1080],
  "16:9": [1920, 1080],
};
export const LONGEST = 1920;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 8;
// The longest clip an edit or a manual Candidate may make, unless the Job's range allows longer.
export const MAX_CLIP_SECS = 180;
// The shortest Segment of a Media Library video.
export const MIN_MEDIA_SECS = 0.1;
export const HOOK_MAX_CHARS = 200;
export const KICKER_MAX_CHARS = 24;
// How far a new song is ducked under speech unless the edit says (docs/adr/0016).
export const DEFAULT_DUCK = -12;
// The id of a Clip's one Segment when it isn't cut.
export const WHOLE = "main";
// The most of each list a CandidateUpdate holds (backend/app/api.py).
export const LIST_MAX: Partial<Record<keyof CandidateChange, number>> = {
  word_edits: 500,
  cue_edits: 500,
  layout_overrides: 200,
  text_layers: 50,
  shapes: 50,
  music: 50,
  adjustment_layers: 50,
  segments: 100,
  overlays: 50,
  transitions: 100,
};

export const NEUTRAL_ADJUST = {
  temperature: 6500,
  tint: 0,
  saturation: 0,
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  sharpen: 0,
  fade: 0,
  vignette: 0,
};

export const neutralGrade = () => ({ adjust: { ...NEUTRAL_ADJUST }, look: null, intensity: 100 });

export const defaultTransform = (x = 540, y = 960) => ({
  x,
  y,
  scale: 1,
  stretch_x: 1,
  stretch_y: 1,
  rotation: 0,
  flip_h: false,
  flip_v: false,
  opacity: 1,
});

// A Segment with every field at its default, as the backend stores one.
export function segmentOf(fields: Item & { id: string; start: number; end: number }): Item {
  return {
    media: null,
    framing: null,
    volume: 1,
    speed: 1,
    pitch: false,
    reverse: false,
    keys: {},
    hold: null,
    captions: null,
    fade_in: 0,
    fade_out: 0,
    muted: false,
    grade: neutralGrade(),
    audio_effects: [],
    video_effects: [],
    template: null,
    background_removal: null,
    background: null,
    ...fields,
  };
}

export function manualCandidate(id: string, start: number, end: number, aspect: Aspect = "9:16"): Candidate {
  return {
    id,
    start,
    end,
    predicted_score: null,
    hook_strength: null,
    emotion: "",
    reason: "",
    retention_notes: "",
    hook_text: "",
    title: "",
    descriptions: { tiktok: "", instagram: "", shorts: "" },
    hashtags: [],
    window_id: null,
    window_score: null,
    origin: "manual",
    layout: "auto",
    aspect,
    selected: false,
    edited: false,
    preset_id: "default",
    style_overrides: { caption: {}, hook: {}, watermark: {} },
    word_edits: [],
    cue_edits: [],
    hook_start: 0,
    hook_secs: 3,
    layout_overrides: [],
    hook_kicker: "",
    text_layers: [],
    shapes: [],
    music: [],
    source_volume: 1,
    segments: [],
    overlays: [],
    transitions: [],
    framing: null,
    grade: neutralGrade(),
    adjustment_layers: [],
    revision: 1,
  } as unknown as Candidate;
}

// A Project's one Candidate (pipeline.py `_open_project`): its whole Source, then each of its Media
// Library videos whole, fitted to the Canvas and uncaptioned.
export function projectCandidate(id: string, duration: number, aspect: Aspect, videos: { id: string; duration: number }[]): Candidate {
  const candidate = manualCandidate(id, 0, duration, aspect);
  if (!videos.length) return candidate;
  const [width, height] = CANVASES[aspect];
  const centre = [Math.floor(width / 2), Math.floor(height / 2)];
  const media = videos.map((video, i) =>
    segmentOf({
      id: `m${i + 1}`,
      start: 0,
      end: video.duration,
      media: video.id,
      framing: {
        transform: defaultTransform(centre[0], centre[1]),
        crop: { left: 0, top: 0, right: 0, bottom: 0 },
        background: { kind: "blur", colour: "#000000", image: null },
      },
      captions: false,
    }),
  );
  return { ...candidate, segments: [segmentOf({ id: "s0", start: 0, end: duration }), ...media] } as Candidate;
}

export class InvalidEdit extends Error {}

export class CandidateNotFound extends Error {
  readonly id: string;
  constructor(id: string) {
    super(id);
    this.id = id;
  }
}

// An edit made from a Revision the Candidate has moved past; `candidate` is it as it is now.
export class StaleRevision extends Error {
  readonly candidate: Candidate;
  constructor(candidate: Candidate) {
    super(`Candidate ${candidate.id} is at Revision ${candidate.revision}`);
    this.candidate = candidate;
  }
}

// Python's float format `:g`, as the backend's messages print times.
export function g(value: number): string {
  return String(Number(value.toPrecision(6)));
}

// Python's round(): half to even, to `digits` places.
export function pyRound(value: number, digits = 0): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const rounded = Math.abs(diff - 0.5) < 1e-9 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
  return rounded / factor;
}

// ---- Segment time (backend/app/segment_time.py) ----

export interface SegmentTime {
  start: number;
  end: number;
  speed: number;
  reverse: boolean;
  hold: number | null;
}

export const segmentTime = (segment: Item): SegmentTime => ({
  start: segment.start,
  end: segment.end,
  speed: segment.speed ?? 1,
  reverse: segment.reverse ?? false,
  hold: segment.hold ?? null,
});

export const timeLength = (time: SegmentTime): number => (time.hold !== null ? time.hold : pyRound((time.end - time.start) / time.speed, 6));

export function sourceAt(time: SegmentTime, offset: number): number {
  if (time.hold !== null) return time.start;
  return time.reverse ? time.end - offset * time.speed : time.start + offset * time.speed;
}

// How many seconds into it on the Timeline it shows `source`, a time in its range (its start, for a held one).
export function offsetAt(time: SegmentTime, source: number): number {
  if (time.hold !== null) return 0;
  return time.reverse ? (time.end - source) / time.speed : (source - time.start) / time.speed;
}

// ---- Keyframes of a span cut short (backend/app/keyframes.py's rewindow) ----

// How far outside a kept window a Keyframe can be and still be in it, for times rounded on the way.
const WINDOW_REACH = 1e-6;
// The closest two Keyframes of a property may be: a frame at 30 fps (candidates.KEY_GAP_SECS).
const KEY_GAP_SECS = 1 / 30;

// `keys` (sorted, in seconds from their item's start) for the item once it plays only from `start` to
// `end` of itself as it was (`start` below 0 when it starts earlier): each kept one moved `start`
// earlier, each outside removed. When some were removed before `start`, one is added at 0 with the
// value there; when some were removed after `end`, one at the new end with the value there and the
// Ease of the first one removed; neither closer than a frame to a kept one. A span cut short keeps its
// whole Ease rather than the part it plays.
export function rewindow(keys: readonly Keyframe[], start: number, end: number): Keyframe[] {
  const kept = keys.filter((key) => start - WINDOW_REACH <= key.at && key.at <= end + WINDOW_REACH);
  if (Math.abs(start) <= WINDOW_REACH && kept.length === keys.length) return [...keys];
  if (keys.some((key) => key.at < start - WINDOW_REACH) && !(kept.length && kept[0].at - start < KEY_GAP_SECS)) {
    kept.unshift({ at: start, value: valueAt(keys, start, 0), ease: [...LINEAR] });
  }
  const after = keys.find((key) => key.at > end + WINDOW_REACH);
  if (after && !(kept.length && end - kept[kept.length - 1].at < KEY_GAP_SECS)) {
    kept.push({ at: end, value: valueAt(keys, end, 0), ease: after.ease });
  }
  const length = end - start;
  return kept.map((key) => ({ ...key, at: pyRound(Math.min(Math.max(key.at - start, 0), length), 6), value: pyRound(key.value, 6) }));
}

// The Segment's Keyframes once its range is snapped to `start`..`end`: re-anchored to where its left
// edge now shows, so that each stays on its moment of the Source (review._snapped_keys).
function snappedKeys(segment: Item, start: number, end: number): Item {
  const keys: Record<string, Keyframe[]> = segment.keys ?? {};
  if (!Object.keys(keys).length) return keys;
  const was = segmentTime(segment);
  const now: SegmentTime = { start, end, speed: was.speed, reverse: was.reverse, hold: null };
  const first = offsetAt(was, sourceAt(now, 0));
  return Object.fromEntries(Object.entries(keys).map(([prop, list]) => [prop, rewindow(list, first, first + timeLength(now))]));
}

function overlayTime(offset: number, secs: number, speed = 1): SegmentTime {
  return { start: offset, end: offset + secs * speed, speed, reverse: false, hold: null };
}

const transitionOverlap = (secs: number, before: number, after: number) => pyRound(Math.min(secs, before / 2, after / 2), 3);

export function trackLength(times: SegmentTime[], joins: (number | null)[]): number {
  const lengths = times.map(timeLength);
  let total = lengths.reduce((sum, length) => sum + length, 0);
  for (let i = 0; i < lengths.length - 1; i++) {
    const secs = joins[i];
    if (secs !== null && secs !== undefined) total -= transitionOverlap(secs, lengths[i], lengths[i + 1]);
  }
  return pyRound(total, 3);
}

export function timelineLength(segments: Item[], transitions: Item[]): number {
  const byJoin = new Map(transitions.map((transition) => [transition.after, transition.secs as number]));
  return trackLength(segments.map(segmentTime), segments.map((segment) => byJoin.get(segment.id) ?? null));
}

export const mainTrack = (candidate: Candidate): Item[] =>
  candidate.segments.length ? (candidate.segments as Item[]) : [segmentOf({ id: WHOLE, start: candidate.start, end: candidate.end })];

export const sourceSegments = (candidate: Candidate): Item[] => mainTrack(candidate).filter((segment) => !segment.media);

export const duration = (candidate: Candidate): number => timelineLength(mainTrack(candidate), candidate.transitions as Item[]);

// ---- The Episode an edit is checked against (review.Episode) ----

// A range snapped to the Job's Words (selection.snap), or null when it covers none.
export type Snap = (start: number, end: number) => [number, number] | null;

export interface Episode {
  duration: number;
  maxSecs: number;
  aspect: Aspect;
  source: [number, number] | null;
  // The Media Library's pictures' sizes, by id, which a change of aspect rescales by.
  sizes: Record<string, [number, number]>;
  // How ranges of the Source snap to its Words; null in a Project, whose ranges are kept as given.
  snap: Snap | null;
}

// `start`..`end` as a usable clip; InvalidEdit when it isn't one.
export function bounds(episode: Episode, start: number, end: number, keepStart = false, keepEnd = false): [number, number] {
  if (!(0 <= start && start < end && end <= episode.duration)) {
    throw new InvalidEdit(`The range ${g(start)}–${g(end)} s must lie within the Source (0–${g(episode.duration)} s), start before end`);
  }
  const snapped: [number, number] | null = episode.snap ? episode.snap(start, end) : [start, end];
  if (snapped === null && !(keepStart || keepEnd)) throw new InvalidEdit(`No Words between ${g(start)} s and ${g(end)} s`);
  const kept: [number, number] = snapped ?? [start, end];
  const range: [number, number] = [keepStart ? start : kept[0], keepEnd ? end : kept[1]];
  if (range[0] >= range[1]) throw new InvalidEdit(`No Words between ${g(start)} s and ${g(end)} s`);
  const longest = Math.max(MAX_CLIP_SECS, episode.maxSecs);
  if (range[1] - range[0] > longest) {
    throw new InvalidEdit(`A clip can last at most ${g(longest)} s; this one would last ${(range[1] - range[0]).toFixed(0)} s`);
  }
  return range;
}

function touchingFrame(segments: Item[], i: number, at: number): boolean {
  if (i < 0 || i >= segments.length) return false;
  const held = segments[i];
  return !held.media && held.hold != null && pyRound(held.start, 3) === pyRound(at, 3);
}

function episodeSegments(episode: Episode, segments: Item[]): Item[] {
  if (!segments.some((segment) => !segment.media && segment.hold == null)) {
    throw new InvalidEdit("A clip needs at least one Segment of the episode that plays: a Freeze frame holds one frame");
  }
  return segments.map((segment, i) => {
    if (!segment.media !== !segment.framing) {
      throw new InvalidEdit(
        !segment.framing
          ? "A video's Segment needs its framing (its transform, crop and background)"
          : "A Segment of the episode has no framing: its Layout frames it",
      );
    }
    if (!segment.media && segment.hold != null) {
      if (segment.start > episode.duration) {
        throw new InvalidEdit(`Segment ${segment.id} holds a frame at ${g(segment.start)} s, past the Source's end (${g(episode.duration)} s)`);
      }
      return segment;
    }
    if (!segment.media) {
      const [first, last] = segment.reverse ? [segment.end, segment.start] : [segment.start, segment.end];
      const left = touchingFrame(segments, i - 1, first);
      const right = touchingFrame(segments, i + 1, last);
      const [keepStart, keepEnd] = segment.reverse ? [right, left] : [left, right];
      const [start, end] = bounds(episode, segment.start, segment.end, keepStart, keepEnd);
      return { ...segment, start, end, keys: snappedKeys(segment, start, end) };
    }
    if (timeLength(segmentTime(segment)) < MIN_MEDIA_SECS) throw new InvalidEdit(`A video's Segment lasts ${g(MIN_MEDIA_SECS)} s at least`);
    return segment;
  });
}

function checkMusic(episode: Episode, music: Item[]): void {
  for (const clip of music) {
    if (!clip.media && overlayTime(clip.offset ?? 0, clip.secs, clip.speed ?? 1).end > episode.duration + 0.05) {
      const atSpeed = (clip.speed ?? 1) !== 1 ? ` at ${g(clip.speed)}x` : "";
      throw new InvalidEdit(`Music Clip ${clip.id} runs past the end of the episode (${g(episode.duration)} s)${atSpeed}`);
    }
  }
}

function checkLength(episode: Episode, segments: Item[], transitions: Item[]): void {
  const longest = Math.max(MAX_CLIP_SECS, episode.maxSecs);
  const length = timelineLength(segments, transitions);
  if (length > longest) throw new InvalidEdit(`A clip can last at most ${g(longest)} s; its Segments would last ${length.toFixed(0)} s`);
}

// ---- The edit as sent: CandidateUpdate's checks ----

export interface ValidationError {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
}

export class InvalidRequest extends Error {
  readonly errors: ValidationError[];
  constructor(errors: ValidationError[]) {
    super(errors.map((error) => error.msg).join("; "));
    this.errors = errors;
  }
}

const UPDATE_FIELDS = new Set<string>([
  "start", "end", "hook_text", "layout", "aspect", "framing", "selected", "preset_id", "style_overrides",
  "word_edits", "cue_edits", "hook_start", "hook_secs", "layout_overrides", "hook_kicker", "text_layers",
  "shapes", "music", "source_volume", "grade", "adjustment_layers", "segments", "overlays", "transitions", "revision",
]);

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// The body of a PATCH as CandidateUpdate reads it, or InvalidRequest (422) with pydantic's errors.
export function checkedUpdate(body: unknown): CandidateChange {
  const errors: ValidationError[] = [];
  const fail = (field: string, type: string, msg: string, input: unknown) => errors.push({ type, loc: ["body", field], msg, input });
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidRequest([{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: body }]);
  }
  const given = body as Item;
  for (const [field, value] of Object.entries(given)) {
    if (!UPDATE_FIELDS.has(field)) {
      fail(field, "extra_forbidden", "Extra inputs are not permitted", value);
      continue;
    }
    // Every field is optional: null leaves it as it is.
    if (value === null) continue;
    const number = (low: number | null, high: number | null, lowOpen = false) => {
      if (!finite(value)) return fail(field, "finite_number", "Input should be a finite number", value);
      if (low !== null && (lowOpen ? value <= low : value < low)) return fail(field, "greater_than_equal", `Input should be greater than or equal to ${low}`, value);
      if (high !== null && value > high) return fail(field, "less_than_equal", `Input should be less than or equal to ${high}`, value);
    };
    switch (field) {
      case "start":
      case "end":
        number(null, null);
        break;
      case "hook_start":
        number(0, MAX_CLIP_SECS);
        break;
      case "hook_secs":
        number(0.5, 30);
        break;
      case "source_volume":
        number(0, 2);
        break;
      case "revision":
        if (!Number.isInteger(value)) fail(field, "int_type", "Input should be a valid integer", value);
        else if ((value as number) < 1) fail(field, "greater_than_equal", "Input should be greater than or equal to 1", value);
        break;
      case "hook_text":
      case "hook_kicker": {
        const most = field === "hook_text" ? HOOK_MAX_CHARS : KICKER_MAX_CHARS;
        if (typeof value !== "string") fail(field, "string_type", "Input should be a valid string", value);
        else if ([...value].length > most) fail(field, "string_too_long", `String should have at most ${most} characters`, value);
        break;
      }
      case "preset_id":
        if (typeof value !== "string") fail(field, "string_type", "Input should be a valid string", value);
        break;
      case "selected":
        if (typeof value !== "boolean") fail(field, "bool_type", "Input should be a valid boolean", value);
        break;
      case "layout":
        if (!LAYOUTS.includes(value)) fail(field, "enum", `Input should be ${LAYOUTS.map((name) => `'${name}'`).join(", ").replace(/, ([^,]*)$/, " or $1")}`, value);
        break;
      case "aspect":
        if (!ASPECTS.includes(value)) fail(field, "enum", `Input should be ${ASPECTS.map((name) => `'${name}'`).join(", ").replace(/, ([^,]*)$/, " or $1")}`, value);
        break;
      case "framing":
      case "style_overrides":
      case "grade":
        if (typeof value !== "object" || Array.isArray(value)) fail(field, "dict_type", "Input should be a valid dictionary", value);
        break;
      default: {
        if (!Array.isArray(value)) {
          fail(field, "list_type", "Input should be a valid list", value);
          break;
        }
        const most = LIST_MAX[field as keyof CandidateChange];
        if (most !== undefined && value.length > most) {
          fail(field, "too_long", `List should have at most ${most} items after validation, not ${value.length}`, value);
        }
      }
    }
  }
  if (errors.length) throw new InvalidRequest(errors);
  // A field sent as null is left as it is, as pydantic reads an Optional left out.
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null)) as CandidateChange;
}

// ---- review.update ----

// Where each list's items keep their Transform.
const PLACED_BY: Record<string, string[]> = {
  overlays: ["transform"],
  text_layers: ["transform"],
  shapes: ["transform"],
  segments: ["framing", "transform"],
  layout_overrides: ["framing", "transform"],
};

// The edit with the centres it left out at `canvas`'s centre, as a new item's is on every aspect
// (review._centred over api.unplaced). An item's Transform left out where its item takes the 9:16
// default is filled in whole.
function centred(change: Item, aspect: Aspect): Item {
  const [width, height] = CANVASES[aspect];
  const centre: Item = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  const place = (item: Item, path: string[]): Item => {
    if (!item || typeof item !== "object") return item;
    const [name, ...rest] = path;
    const inner = item[name];
    if (rest.length) {
      // A Framing left out stays out: it is centred on any Canvas.
      return inner && typeof inner === "object" ? { ...item, [name]: place(inner, rest) } : item;
    }
    const transform = inner && typeof inner === "object" ? inner : null;
    if (transform === null && inner !== undefined) return item;
    const base = transform ?? defaultTransform();
    const axes = (["x", "y"] as const).filter((axis) => !(transform && axis in transform));
    if (!axes.length) return item;
    return { ...item, [name]: { ...base, ...Object.fromEntries(axes.map((axis) => [axis, centre[axis]])) } };
  };
  const out: Item = { ...change };
  for (const [name, path] of Object.entries(PLACED_BY)) {
    if (Array.isArray(out[name])) out[name] = out[name].map((item: Item) => place(item, path));
  }
  if (out.framing && typeof out.framing === "object") out.framing = place(out.framing, ["transform"]);
  return out;
}

function checkIds(kind: string, ids: string[]): void {
  if (new Set(ids).size !== ids.length) throw new InvalidEdit(`Two of the ${kind}s have the same id`);
}

function checkFraming(what: string, layout: string, framing: unknown): void {
  if (layout === "manual" && framing == null) {
    throw new InvalidEdit(`${what} needs its framing: the transform, crop and background it frames the episode by`);
  }
  if (layout !== "manual" && framing != null) throw new InvalidEdit(`${what} has no framing: only the Manual Layout frames the episode by hand`);
}

function joined(transitions: Item[], segments: Item[]): Item[] {
  const joins = new Set(segments.slice(0, -1).map((segment) => segment.id));
  const byJoin = new Map<string, Item>();
  for (const transition of transitions) if (joins.has(transition.after)) byJoin.set(transition.after, transition);
  return segments
    .slice(0, -1)
    .filter((segment) => byJoin.has(segment.id))
    .map((segment) => byJoin.get(segment.id)!);
}

function withJoinTransition(before: string[], after: string[], transitions: Item[], join: Item | null): Item[] {
  if (join === null) return transitions;
  const old = new Set(before.slice(0, -1).map((id, i) => `${id}\u0000${before[i + 1]}`));
  const has = new Set(transitions.map((transition) => transition.after));
  const fresh = after.slice(0, -1).filter((id, i) => !old.has(`${id}\u0000${after[i + 1]}`) && !has.has(id));
  return [...transitions, ...fresh.map((id) => ({ after: id, ...join }))];
}

function timelineKey(edit: Item): string {
  return `${edit.media ?? ""}\u0000${pyRound(edit.at, 3).toFixed(3).padStart(12, "0")}`;
}

function byTimelineKey(edits: Item[]): Item[] {
  const byKey = new Map<string, Item>();
  for (const edit of edits) byKey.set(timelineKey(edit), edit);
  const ordered = [...byKey.entries()].sort(([a], [b]) => {
    const [mediaA, atA] = a.split("\u0000");
    const [mediaB, atB] = b.split("\u0000");
    return mediaA === mediaB ? Number(atA) - Number(atB) : mediaA < mediaB ? -1 : 1;
  });
  return ordered.map(([, edit]) => edit);
}

const merged = (edits: Item[]) => byTimelineKey(edits).filter((edit) => edit.text != null || edit.break_before);

function duckedByDefault(music: Item[], old: Item[], given: Item[]): Item[] {
  const had = new Set(old.map((clip) => clip.id));
  return music.map((clip, i) =>
    !("duck" in (given[i] ?? {})) && !had.has(clip.id) && clip.media && clip.detached_from == null && !clip.speech
      ? { ...clip, duck: DEFAULT_DUCK }
      : clip,
  );
}

function checkInside(next: Candidate, old: Candidate): void {
  const length = duration(next);
  for (const [kind, olds, news] of [
    ["Text Layer", old.text_layers, next.text_layers],
    ["Shape", old.shapes, next.shapes],
  ] as [string, Item[], Item[]][]) {
    const before = new Map(olds.map((item) => [item.id, item]));
    for (const item of news) {
      if (!same(item, before.get(item.id)) && item.start >= length) throw new InvalidEdit(`${kind} ${item.id} starts after the clip ends (${g(length)} s)`);
    }
  }
}

function checkRemovalKeyframes(candidate: Candidate): void {
  const pictureKeys = ["x", "y", "scale", "rotation", "opacity"];
  for (const segment of candidate.segments as Item[]) {
    if (segment.background_removal == null) continue;
    const keys: Item = segment.keys ?? {};
    const keyed = segment.media
      ? Object.entries(keys).some(([prop, list]) => pictureKeys.includes(prop) && (list as unknown[]).length > 0)
      : segment.hold == null &&
        (candidate.layout_overrides as Item[]).some(
          (override) =>
            override.layout === "manual" &&
            Object.values(override.keys ?? {}).some((list) => (list as unknown[]).length > 0) &&
            segment.start <= override.at &&
            override.at <= segment.end,
        );
    if (keyed) {
      throw new InvalidEdit(
        `Segment ${segment.id} is cut out (Background removal) but its picture has Keyframes, which Background removal ` +
          "can't draw yet: remove its Keyframes or switch Background removal off",
      );
    }
  }
}

function checkDetached(music: Item[], old: Item[], segments: Item[]): void {
  const ids = new Set(segments.map((segment) => segment.id));
  const carried = new Set(old.map((clip) => `${clip.id}\u0000${clip.detached_from}`));
  for (const clip of music) {
    if (clip.detached_from != null && !ids.has(clip.detached_from) && !carried.has(`${clip.id}\u0000${clip.detached_from}`)) {
      throw new InvalidEdit(`Music Clip ${clip.id} is Detached from Segment ${clip.detached_from}, which the clip doesn't have`);
    }
  }
}

function checkCueEdits(edits: Item[], aspect: Aspect): void {
  const [width, height] = CANVASES[aspect];
  for (const edit of edits) {
    for (const [axis, value, most] of [
      ["x", edit.x, width],
      ["y", edit.y, height],
    ] as [string, number | null | undefined, number][]) {
      if (value != null && value > most) {
        throw new InvalidEdit(`The Cue Edit at ${g(edit.at)} s has ${axis} ${value}: the ${aspect} Canvas is ${width} wide and ${height} tall`);
      }
    }
  }
}

const cut = (value: number, most: number) => Math.min(Math.max(value, 0), Math.max(most, 0));

// The Candidate with every centre it owns brought onto its Canvas (candidates.on_canvas).
export function onCanvas(candidate: Candidate): Candidate {
  const [width, height] = CANVASES[candidate.aspect];
  const placed = (transform: Item) => ({ ...transform, x: cut(transform.x, width), y: cut(transform.y, height) });
  const framed = (framing: Item | null | undefined) => (framing ? { ...framing, transform: placed(framing.transform) } : framing ?? null);
  const keyed = (keys: Item | undefined) => {
    if (!keys) return keys;
    const out: Item = {};
    for (const [prop, list] of Object.entries(keys)) {
      const most = prop === "x" ? width : prop === "y" ? height : null;
      out[prop] = most === null ? list : (list as Item[]).map((key) => ({ ...key, value: Math.min(Math.max(key.value, 0), most) }));
    }
    return out;
  };
  const item = (given: Item) => {
    const out = { ...given };
    if (given.transform && typeof given.transform === "object") out.transform = placed(given.transform);
    if (given.framing) out.framing = framed(given.framing);
    if (given.keys) out.keys = keyed(given.keys);
    return out;
  };
  return {
    ...candidate,
    framing: framed(candidate.framing as Item | null),
    segments: (candidate.segments as Item[]).map(item),
    overlays: (candidate.overlays as Item[]).map(item),
    text_layers: (candidate.text_layers as Item[]).map(item),
    shapes: (candidate.shapes as Item[]).map(item),
    layout_overrides: (candidate.layout_overrides as Item[]).map(item),
    cue_edits: (candidate.cue_edits as Item[]).map((edit) => ({
      ...edit,
      x: edit.x == null ? edit.x ?? null : Math.min(edit.x, width),
      y: edit.y == null ? edit.y ?? null : Math.min(edit.y, height),
    })),
  } as Candidate;
}

// ---- rescale.rescaled ----

function kept(width: number, height: number, crop: Item | undefined): [number, number] {
  const c = crop ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const left = pyRound(width * c.left);
  const right = pyRound(width * (1 - c.right));
  const top = pyRound(height * c.top);
  const bottom = pyRound(height * (1 - c.bottom));
  return [right - left, bottom - top];
}

const fittedWidth = (width: number, height: number, frame: [number, number]) => width * Math.min(frame[0] / width, frame[1] / height);
const coverScale = (width: number, height: number, frame: [number, number]) =>
  Math.max(frame[0] / width, frame[1] / height) / Math.min(frame[0] / width, frame[1] / height);

// The Candidate on the Canvas of `aspect`, its own positions rescaled from its Canvas's.
export function rescaled(candidate: Candidate, aspect: Aspect, sizes: Record<string, [number, number]>, source: [number, number] | null): Candidate {
  const old = CANVASES[candidate.aspect];
  const next = CANVASES[aspect];
  if (old[0] === next[0] && old[1] === next[1]) return { ...candidate, aspect };
  const across = next[0] / old[0];
  const down = next[1] / old[1];
  const on = (value: number, most: number) => pyRound(Math.min(Math.max(value, 0), most), 2);
  const scale = (value: number) => pyRound(Math.min(Math.max(value, MIN_SCALE), MAX_SCALE), 6);
  const cover = (size: [number, number] | null | undefined, crop: Item | undefined) => {
    if (!size) return 1;
    const [width, height] = kept(size[0], size[1], crop);
    return coverScale(width, height, next) / coverScale(width, height, old);
  };
  const fit = (size: [number, number] | null | undefined, crop: Item | undefined) => {
    if (!size) return 1;
    const [width, height] = kept(size[0], size[1], crop);
    return fittedWidth(width, height, old) / fittedWidth(width, height, next);
  };
  const moved = (transform: Item, grows: number) => ({
    ...transform,
    x: on(transform.x * across, next[0]),
    y: on(transform.y * down, next[1]),
    scale: scale(transform.scale * grows),
  });
  const keyed = (keys: Item | undefined, grows: number): Item => {
    const out: Item = {};
    for (const [prop, list] of Object.entries(keys ?? {})) {
      out[prop] = (list as Item[]).map((key) =>
        prop === "x"
          ? { ...key, value: on(key.value * across, next[0]) }
          : prop === "y"
            ? { ...key, value: on(key.value * down, next[1]) }
            : prop === "scale"
              ? { ...key, value: scale(key.value * grows) }
              : key,
      );
    }
    return out;
  };
  const framed = (framing: Item | null | undefined, size: [number, number] | null | undefined) =>
    framing ? { ...framing, transform: moved(framing.transform, cover(size, framing.crop)) } : null;
  return {
    ...candidate,
    aspect,
    framing: framed(candidate.framing as Item | null, source),
    segments: (candidate.segments as Item[]).map((segment) => {
      if (!segment.framing) return { ...segment, keys: keyed(segment.keys, 1) };
      const size = segment.media ? sizes[segment.media] : null;
      return { ...segment, framing: framed(segment.framing, size), keys: keyed(segment.keys, cover(size, segment.framing.crop)) };
    }),
    layout_overrides: (candidate.layout_overrides as Item[]).map((override) => {
      const grows = override.framing ? cover(source, override.framing.crop) : 1;
      return { ...override, framing: framed(override.framing, source), keys: keyed(override.keys, grows) };
    }),
    overlays: (candidate.overlays as Item[]).map((overlay) => {
      const grows = fit(sizes[overlay.media], overlay.crop);
      return { ...overlay, transform: moved(overlay.transform, grows), keys: keyed(overlay.keys, grows) };
    }),
    text_layers: (candidate.text_layers as Item[]).map((layer) => ({ ...layer, transform: moved(layer.transform, 1), keys: keyed(layer.keys, 1) })),
    shapes: (candidate.shapes as Item[]).map((shape) => ({ ...shape, transform: moved(shape.transform, 1), keys: keyed(shape.keys, 1) })),
    cue_edits: (candidate.cue_edits as Item[]).map((edit) => ({
      ...edit,
      x: edit.x == null ? null : pyRound(on(edit.x * across, next[0])),
      y: edit.y == null ? null : pyRound(on(edit.y * down, next[1])),
    })),
  } as Candidate;
}

// ---- review.update, add_manual, ranked ----

const pick = <T>(given: T | null | undefined, old: T): T => (given === null || given === undefined ? old : given);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return (a ?? null) === (b ?? null);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((value, i) => same(value, (b as unknown[])[i]));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (!same((a as Item)[key], (b as Item)[key])) return false;
  return true;
}

// What the owner's edits change about a Candidate's Clip (review._look): all of it but its AI fields,
// `selected`, `edited` and `revision`.
const LOOK: (keyof Candidate)[] = [
  "start", "end", "hook_text", "layout", "aspect", "preset_id", "style_overrides", "word_edits", "cue_edits", "hook_start",
  "hook_secs", "layout_overrides", "hook_kicker", "text_layers", "shapes", "music", "source_volume", "segments", "overlays",
  "transitions", "framing", "grade", "adjustment_layers",
];

const plainSegment = (segment: Item) =>
  (segment.volume ?? 1) === 1 &&
  !Object.keys(segment.keys ?? {}).length &&
  !(segment.fade_in || segment.fade_out) &&
  !segment.muted &&
  same(segment.grade?.adjust ?? NEUTRAL_ADJUST, NEUTRAL_ADJUST) &&
  (segment.grade?.look ?? null) === null &&
  !(segment.audio_effects ?? []).length &&
  !(segment.video_effects ?? []).length &&
  segment.background_removal == null &&
  segment.background == null;

// The Candidates with one of them changed by `change` (the PATCH's body, checked), and that one.
// `joinTransition` gives a Style Preset's Join Transition by its id (none on the phone yet).
export function reviewUpdate(
  candidates: Candidate[],
  candidateId: string,
  given: CandidateChange,
  episode: Episode,
  joinTransition: (presetId: string) => Item | null = () => null,
): [Candidate[], Candidate] {
  const i = candidates.findIndex((candidate) => candidate.id === candidateId);
  if (i === -1) throw new CandidateNotFound(candidateId);
  const old = candidates[i];
  if (given.revision !== undefined && given.revision !== old.revision) throw new StaleRevision(old);
  const aspect = pick(given.aspect, old.aspect);
  const change = centred(given as Item, aspect);
  // What the change doesn't send is kept as it looks: rescaled onto the new Canvas.
  const keptOld = aspect === old.aspect ? old : rescaled(old, aspect, episode.sizes, episode.source);
  let start = old.start;
  let end = old.end;
  let segments = keptOld.segments as Item[];
  let transitions = pick(change.transitions as Item[] | undefined, old.transitions as Item[]);
  if (change.start !== undefined || change.end !== undefined) {
    if (old.segments.length && change.segments === undefined) throw new InvalidEdit("This clip is cut into Segments: change them in the Advanced Edit");
    [start, end] = bounds(episode, pick(change.start, old.start), pick(change.end, old.end));
  }
  if (change.segments !== undefined) {
    checkIds("Segment", change.segments.map((segment: Item) => segment.id));
    segments = episodeSegments(episode, change.segments);
    if (change.transitions === undefined) {
      const before = mainTrack(old).map((segment) => segment.id);
      const after = segments.map((segment) => segment.id);
      transitions = withJoinTransition(before, after, transitions, joinTransition(pick(change.preset_id, old.preset_id)));
    }
    transitions = joined(transitions, segments);
    checkLength(episode, segments, transitions);
    const shown = segments.filter((segment) => !segment.media && segment.hold == null);
    start = Math.min(...shown.map((segment) => segment.start));
    end = Math.max(...shown.map((segment) => segment.end));
    const [first, ...more] = segments;
    const time = segmentTime(first);
    const asFilmed = time.start === start && time.end === end && time.speed === 1 && !time.reverse && time.hold === null;
    if (!more.length && asFilmed && plainSegment(first)) segments = [];
  } else if (change.transitions !== undefined) {
    checkLength(episode, mainTrack(old), joined(transitions, old.segments as Item[]));
  }
  if (change.text_layers !== undefined) checkIds("Text Layer", change.text_layers.map((layer: Item) => layer.id));
  if (change.shapes !== undefined) checkIds("Shape", change.shapes.map((shape: Item) => shape.id));
  let music = old.music as Item[];
  if (change.music !== undefined) {
    checkIds("Music Clip", change.music.map((clip: Item) => clip.id));
    checkMusic(episode, change.music);
    music = duckedByDefault(change.music, old.music as Item[], given.music as Item[]);
  }
  if (change.overlays !== undefined) checkIds("Overlay", change.overlays.map((overlay: Item) => overlay.id));
  if (change.adjustment_layers !== undefined) checkIds("Adjustment Layer", change.adjustment_layers.map((layer: Item) => layer.id));
  if (change.layout_overrides !== undefined) {
    for (const override of change.layout_overrides as Item[]) checkFraming(`A ${override.layout} Layout Override`, override.layout, override.framing);
  }
  const layout = pick(change.layout, old.layout);
  if (change.framing != null) checkFraming(`A ${layout} clip`, layout, change.framing);
  if (change.cue_edits !== undefined) {
    try {
      checkCueEdits(change.cue_edits, aspect);
    } catch (error) {
      throw new InvalidEdit((error as Error).message);
    }
  }
  // Kept while the clip is Manual; dropped with its Layout.
  const framing = layout === "manual" ? pick(change.framing, keptOld.framing) : null;
  checkFraming(`A ${layout} clip`, layout, framing);
  let next = {
    ...old,
    start,
    end,
    hook_text: change.hook_text === undefined ? old.hook_text : change.hook_text.split(/\s+/).filter(Boolean).join(" "),
    layout,
    framing,
    aspect,
    selected: pick(change.selected, old.selected),
    preset_id: pick(change.preset_id, old.preset_id),
    style_overrides: pick(change.style_overrides, old.style_overrides),
    word_edits: change.word_edits === undefined ? old.word_edits : merged(change.word_edits as Item[]),
    cue_edits: change.cue_edits === undefined ? keptOld.cue_edits : byTimelineKey(change.cue_edits as Item[]),
    hook_start: pick(change.hook_start, old.hook_start),
    hook_secs: pick(change.hook_secs, old.hook_secs),
    layout_overrides: pick(change.layout_overrides, keptOld.layout_overrides),
    hook_kicker: change.hook_kicker === undefined ? old.hook_kicker : change.hook_kicker.split(/\s+/).filter(Boolean).join(" "),
    text_layers: pick(change.text_layers, keptOld.text_layers),
    shapes: pick(change.shapes, keptOld.shapes),
    music,
    source_volume: pick(change.source_volume, old.source_volume),
    grade: pick(change.grade, old.grade),
    adjustment_layers: pick(change.adjustment_layers, old.adjustment_layers),
    segments,
    overlays: pick(change.overlays, keptOld.overlays),
    transitions: joined(transitions, segments),
  } as Candidate;
  // What it owns stays on its Canvas.
  next = onCanvas(next);
  if (change.segments !== undefined || change.layout_overrides !== undefined) checkRemovalKeyframes(next);
  if (change.text_layers !== undefined || change.shapes !== undefined) checkInside(next, old);
  if (change.music !== undefined) checkDetached(next.music as Item[], old.music as Item[], mainTrack(next));
  const edited = LOOK.some((name) => !same(next[name], old[name]));
  next = { ...next, edited: old.edited || edited };
  if (!same({ ...next, selected: old.selected }, old)) next = { ...next, revision: old.revision + 1 };
  return [[...candidates.slice(0, i), next, ...candidates.slice(i + 1)], next];
}

// The AI's Candidates by predicted score, then the manual ones in the order they were added.
export function ranked(candidates: Candidate[]): Candidate[] {
  return candidates
    .map((candidate, i) => ({ candidate, i }))
    .sort((a, b) => {
      const manual = Number(a.candidate.origin === "manual") - Number(b.candidate.origin === "manual");
      if (manual) return manual;
      const score = (b.candidate.predicted_score ?? 0) - (a.candidate.predicted_score ?? 0);
      return score || a.i - b.i;
    })
    .map(({ candidate }) => candidate);
}

// The Candidates with a manual one for `start`..`end` added after the AI's, and the new one.
export function addManual(candidates: Candidate[], start: number, end: number, episode: Episode, id: string): [Candidate[], Candidate] {
  const [from, to] = bounds(episode, start, end);
  const added = manualCandidate(id, from, to, episode.aspect);
  return [ranked([...candidates, added]), added];
}

// A Restore's edit (api.restore_revision): the Candidate as it was, but its being chosen for rendering.
export function restoreChange(was: Candidate, revision: number | undefined): CandidateChange {
  const change: Item = { segments: mainTrack(was) };
  for (const name of UPDATE_FIELDS) {
    if (["start", "end", "segments", "selected", "revision"].includes(name)) continue;
    change[name] = (was as unknown as Item)[name];
  }
  if (revision !== undefined) change.revision = revision;
  return checkedUpdate(change);
}
