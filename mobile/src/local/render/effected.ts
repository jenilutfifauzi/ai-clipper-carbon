// Effected copies (backend/app/effected.py, docs/adr/0017): the file the preview plays an item's sound
// from while it has Audio Effects: its sound up to (not including) its volume, made by the render's
// sound chains as a WAV, named by a hash of everything it is made from (`copyKey`). The pure part;
// stores/soundCopies.ts makes and sweeps them.

import type { Candidate } from "@/shared/api";

import { mainTrack } from "../stores/candidates.ts";
import { alone, NoSound, type SoundMedia, type SoundOf } from "./itemSound.ts";
import type { RenderPlan } from "./planner.ts";
import { PyFloat, pyJsonDumps, sha256Hex } from "./py.ts";

export const EFFECTED_DIR = "effected";
const VERSION = 1;

// The item has no Effected copy: the preview plays its own sound.
export class NoCopy extends Error {}

export function muted(candidate: Candidate, kind: SoundOf, itemId: string): boolean {
  const items = (kind === "segment" ? mainTrack(candidate) : kind === "music" ? candidate.music : candidate.overlays) as unknown as { id: string; muted?: boolean }[];
  return items.some((item) => item.id === itemId && Boolean(item.muted));
}

// The plan of the item's sound alone in the Candidate's `plan`, before its volume. NoCopy for an item
// without one (NoItem passes through).
export function unvolumed(plan: RenderPlan, candidate: Candidate, kind: SoundOf, itemId: string, media: SoundMedia): RenderPlan {
  if (muted(candidate, kind, itemId)) throw new NoCopy(`${kind} ${itemId} is Muted`);
  let heard: RenderPlan;
  try {
    [heard] = alone(plan, candidate, kind, itemId, media);
  } catch (error) {
    if (error instanceof NoSound) throw new NoCopy(error.message);
    throw error;
  }
  const [segment] = heard.segments;
  if (segment && segment.audio_effects.length) {
    return { ...heard, source_volume: 1.0, segments: [{ ...segment, volume: 1.0, gain: [], fade_in: 0.0, fade_out: 0.0 }] };
  }
  const [event] = heard.audio;
  if (event && event.audio_effects.length) {
    return { ...heard, source_volume: 1.0, audio: [{ ...event, volume: 1.0, gain: [], fade_in: 0.0, fade_out: 0.0 }] };
  }
  throw new NoCopy(`${kind} ${itemId} has no Audio Effects switched on`);
}

// The name of the copy of `heard`'s one sound: a hash of everything it is made from (`source` is the
// Job's Source's file name, `rate` the Clip's sample rate).
export function copyKey(heard: RenderPlan, source: string, rate: number): string {
  const F = (value: number) => new PyFloat(value);
  let item: Record<string, unknown>;
  let stack;
  if (heard.segments.length) {
    const [segment] = heard.segments;
    item = {
      media: segment.media, start: F(segment.source_start), end: F(segment.source_end),
      speed: F(segment.speed), pitch: segment.pitch, reverse: segment.reverse, secs: F(segment.end - segment.start),
    };
    stack = segment.audio_effects;
  } else {
    const [event] = heard.audio;
    item = { media: event.media, offset: F(event.offset), speed: F(event.speed), pitch: event.pitch, reverse: event.reverse, secs: F(event.end - event.start) };
    stack = event.audio_effects;
  }
  const made = {
    version: VERSION,
    rate,
    source: item.media === null ? source : null,
    ...item,
    effects: stack.map((effect) => [effect.id, Object.entries(effect.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, value]) => [key, F(value)])]),
  };
  return sha256Hex(pyJsonDumps(made, { sortKeys: true })).slice(0, 32);
}

// The items of the Candidate that have an Effected copy, by kind.
export function effectedItems(candidate: Candidate): [SoundOf, string][] {
  return [
    ...mainTrack(candidate).filter((segment) => (segment.audio_effects ?? []).length).map((segment) => ["segment", segment.id] as [SoundOf, string]),
    ...candidate.music.filter((clip) => (clip.audio_effects ?? []).length).map((clip) => ["music", clip.id] as [SoundOf, string]),
    ...candidate.overlays.filter((overlay) => (overlay.audio_effects ?? []).length).map((overlay) => ["overlay", overlay.id] as [SoundOf, string]),
  ];
}

// The names of the Effected copies the Candidates' items play from; `planOf` plans one (uncaptioned).
export function copiesUsed(candidates: Iterable<Candidate>, planOf: (candidate: Candidate) => RenderPlan, media: SoundMedia, source: string, rate: number): Set<string> {
  const used = new Set<string>();
  for (const candidate of candidates) {
    const items = effectedItems(candidate);
    if (!items.length) continue;
    const plan = planOf(candidate);
    for (const [kind, itemId] of items) {
      try {
        used.add(`${copyKey(unvolumed(plan, candidate, kind, itemId, media), source, rate)}.wav`);
      } catch {
        continue;
      }
    }
  }
  return used;
}
