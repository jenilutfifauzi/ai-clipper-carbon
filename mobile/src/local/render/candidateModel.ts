// What the render port needs of backend/app/candidates.py: the defaults its models are made with
// (Transform(), Crop(), Background(), Framing(), Grade(), …), the Keyframes' properties and ranges,
// and a Candidate's Main Track and Canvas. The models themselves are @/shared/api's types, as the
// Candidates' JSON has them.

import type {
  Adjust,
  Background,
  BackgroundRemoval,
  Border,
  Candidate,
  Crop,
  Ease,
  Framing,
  Grade,
  KeyProperty,
  Keys,
  Shadow,
  Transform,
} from "@/shared/api";

import { canvasFor, LONGEST, PORTRAIT, type Canvas } from "./canvas.ts";
import { pyRound } from "./py.ts";

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 8.0;
export const MAX_CUT = 0.9;

export const LINEAR: Ease = [0.0, 0.0, 1.0, 1.0];
export const EASE_IN: Ease = [0.42, 0.0, 1.0, 1.0];
export const EASE_OUT: Ease = [0.0, 0.0, 0.58, 1.0];
export const EASE_IN_OUT: Ease = [0.42, 0.0, 0.58, 1.0];

export const PICTURE_KEYS: KeyProperty[] = ["x", "y", "scale", "rotation", "opacity"];
export const SOUND_KEYS: KeyProperty[] = ["volume"];
export const KEY_RANGES: Record<KeyProperty, [number, number]> = {
  x: [0.0, LONGEST],
  y: [0.0, LONGEST],
  scale: [MIN_SCALE, MAX_SCALE],
  rotation: [-3600.0, 3600.0],
  opacity: [0.0, 1.0],
  volume: [0.0, 2.0],
};
export const KEY_GAP_SECS = 1 / 30;

// `prop`'s range on a frame `frame` (width, height) large: a centre's on it.
export function keyRange(prop: KeyProperty, frame: [number, number]): [number, number] {
  if (prop === "x") return [0.0, frame[0]];
  if (prop === "y") return [0.0, frame[1]];
  return KEY_RANGES[prop];
}

// Transform(): centred on the 9:16 Canvas.
export const TRANSFORM: Transform = {
  x: Math.floor(PORTRAIT.width / 2),
  y: Math.floor(PORTRAIT.height / 2),
  scale: 1.0,
  stretch_x: 1.0,
  stretch_y: 1.0,
  rotation: 0.0,
  flip_h: false,
  flip_v: false,
  opacity: 1.0,
};

const cut = (value: number, most: number) => Math.min(Math.max(value, 0.0), Math.max(most, 0.0));

// Transform(**fields), its centre brought onto the largest Canvas (__post_init__).
export function transformOf(fields: Partial<Transform> = {}): Transform {
  const made = { ...TRANSFORM, ...fields };
  return { ...made, x: cut(made.x, LONGEST), y: cut(made.y, LONGEST) };
}

export const CROP: Crop = { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };

// Crop(**fields), tidied as __post_init__ tidies it.
export function cropOf(fields: Partial<Crop> = {}): Crop {
  const made = { ...CROP, ...fields };
  const left = cut(made.left, MAX_CUT);
  const top = cut(made.top, MAX_CUT);
  return { left, top, right: cut(made.right, MAX_CUT - left), bottom: cut(made.bottom, MAX_CUT - top) };
}

export const BACKGROUND: Background = { kind: "blur", colour: "#000000", image: null };
export const FRAMING: Framing = { transform: TRANSFORM, crop: CROP, background: BACKGROUND };
export const BORDER: Border = { width: 8, colour: "#FFFFFF" };
export const SHADOW: Shadow = { blur: 24.0, x: 0.0, y: 12.0, colour: "#000000", opacity: 0.5 };

export const NEUTRAL_TEMPERATURE_K = 6500;
export const ADJUST: Adjust = {
  temperature: NEUTRAL_TEMPERATURE_K,
  tint: 0.0,
  saturation: 0.0,
  exposure: 0.0,
  brightness: 0.0,
  contrast: 0.0,
  highlights: 0.0,
  shadows: 0.0,
  whites: 0.0,
  blacks: 0.0,
  sharpen: 0.0,
  fade: 0.0,
  vignette: 0.0,
} as Adjust;
export const GRADE: Grade = { adjust: ADJUST, look: null, intensity: 100.0 } as Grade;

export const BACKGROUND_REMOVAL: BackgroundRemoval = { subject: "person", feather: 4.0 } as BackgroundRemoval;

// BackgroundRemoval.scaled: its feather times `scale`, to a thousandth.
export function backgroundRemovalScaled(removal: BackgroundRemoval, scale: number): BackgroundRemoval {
  return { ...removal, feather: pyRound(removal.feather * scale, 3) };
}

// The Main Track's whole-range Segment's id (candidates.WHOLE).
export const WHOLE = "main";

// Segment(WHOLE, start, end) with every default, as Candidate.main_track() makes it.
export function wholeSegment(start: number, end: number) {
  return {
    id: WHOLE, start, end, media: null, framing: null, volume: 1.0, speed: 1.0, pitch: false, reverse: false, keys: {} as Keys,
    hold: null, captions: null, fade_in: 0.0, fade_out: 0.0, muted: false, grade: GRADE, audio_effects: [], video_effects: [],
    template: null, background_removal: null, background: null,
  };
}

// Candidate.main_track(): its Segments, or the one from `start` to `end`.
export function mainTrack(candidate: Pick<Candidate, "segments" | "start" | "end">) {
  return candidate.segments?.length ? candidate.segments : [wholeSegment(candidate.start, candidate.end)];
}

// Candidate.canvas
export const candidateCanvas = (candidate: Pick<Candidate, "aspect">): Canvas => canvasFor(candidate.aspect ?? "9:16");

// Candidate.media_ids(): the Media Library items it uses, its Backgrounds' images among them.
export function candidateMediaIds(candidate: Candidate): Set<string> {
  const ids = new Set<string>();
  for (const clip of candidate.music ?? []) if (clip.media) ids.add(clip.media);
  for (const segment of candidate.segments ?? []) if (segment.media) ids.add(segment.media);
  for (const overlay of candidate.overlays ?? []) ids.add(overlay.media);
  const backgrounds: (Background | null | undefined)[] = [candidate.framing?.background];
  for (const override of candidate.layout_overrides ?? []) backgrounds.push(override.framing?.background);
  for (const segment of candidate.segments ?? []) {
    backgrounds.push(segment.framing?.background);
    backgrounds.push((segment as { background?: Background | null }).background);
  }
  for (const background of backgrounds) if (background?.image) ids.add(background.image);
  return ids;
}
