// Save sound as WAV (backend/app/item_sound.py): the sound of one item of a Candidate (a Segment, a
// Music Clip or a video Overlay) alone, as it is heard in the Clip, made with the render's own sound
// chains (Renderer.saveSound). The pure part: the plan of that one sound (`alone`) and the file's name;
// stores/soundCopies.ts plans the Candidate and runs it.

import type { Candidate } from "@/shared/api";

import { mainTrack } from "../stores/candidates.ts";
import { pyRound } from "./py.ts";
import type { AudioEvent, RenderPlan, SegmentPlan } from "./planner.ts";

export type SoundOf = "segment" | "music" | "overlay";
export const SOUND_KINDS: SoundOf[] = ["segment", "music", "overlay"];

// The Candidate (or its draft) has no such item.
export class NoItem extends Error {}
// The item has no sound to save.
export class NoSound extends Error {}

export interface SoundMedia {
  find(mediaId: string): { name: string; has_audio: boolean; duration: number | null } | null;
}

// `plan` with only the item's sound, unmuted, from 0 s; and what to call it.
export function alone(plan: RenderPlan, candidate: Candidate, kind: SoundOf, itemId: string, media: SoundMedia): [RenderPlan, string] {
  const bare: RenderPlan = { ...plan, segments: [], audio: [], transitions: [] };
  let heard: AudioEvent | undefined;
  let name: string;
  if (kind === "segment") {
    const segments = mainTrack(candidate);
    const index = segments.findIndex((segment) => segment.id === itemId);
    if (index === -1) throw new NoItem(`no Segment ${itemId}`);
    name = `Segment ${index + 1}`;
    if (segments[index].hold != null) throw new NoSound(`${name} is a Freeze frame, which is silent`);
    // A Clip not cut: its range is its one Segment.
    if (!plan.segments.length) return [{ ...plan, audio: [], transitions: [] }, name];
    const planned = plan.segments.find((segment) => segment.id === itemId);
    if (!planned || planned.silent) throw new NoSound(`${name}'s video has no sound`);
    return [{ ...bare, segments: [fromStart(planned)] }, name];
  }
  if (kind === "music") {
    const clip = candidate.music.find((each) => each.id === itemId);
    if (!clip) throw new NoItem(`no Music Clip ${itemId}`);
    const clipMedia = clip.media ?? null;
    const item = clipMedia !== null ? media.find(clipMedia) : null;
    name = clipMedia === null ? "The episode's sound" : item ? item.name : "Music Clip";
    if (clipMedia !== null && (!item || !item.has_audio)) throw new NoSound(`Music Clip ${itemId} has no sound: its song or video is gone or silent`);
    // The Music Clips come first in the plan's audio, then the Overlays' sound.
    heard = plan.audio.find((event) => event.id === itemId && event.media === clipMedia);
  } else {
    const overlay = candidate.overlays.find((each) => each.id === itemId);
    if (!overlay) throw new NoItem(`no Overlay ${itemId}`);
    const item = media.find(overlay.media);
    name = `Overlay ${item ? item.name : itemId}`;
    if (item && item.duration === null) throw new NoSound(`Overlay ${itemId} is an image, which has no sound`);
    if (item && !item.has_audio) throw new NoSound(`Overlay ${itemId}'s video has no sound`);
    heard = [...plan.audio].reverse().find((event) => event.id === itemId && event.media === overlay.media);
  }
  if (!heard) throw new NoSound(`${name} has no sound in the Clip: it is at volume 0, or isn't heard before the Clip ends`);
  return [{ ...bare, audio: [fromStart(heard)] }, name];
}

// The item's sound heard alone: from 0 s, not Muted, and (a Music Clip's or an Overlay's) not ducked.
export function fromStart<T extends SegmentPlan | AudioEvent>(item: T): T {
  const moved = { ...item, start: 0.0, end: pyRound(item.end - item.start, 3), muted: false };
  return "duck" in moved ? { ...moved, duck: null, speech_spans: [], ducked: [] } : moved;
}

// `text` as part of a file name: without the characters file systems refuse.
export function fileName(text: string): string {
  const kept = Array.from(text, (char) => (`\\/:*?"<>|`.includes(char) || (char !== " " && /[\p{C}\p{Z}]/u.test(char)) ? " " : char)).join("");
  return kept.split(/\s+/).filter(Boolean).join(" ");
}

// The name a saved sound is downloaded under.
export const soundFileName = (candidate: Candidate, what: string): string => `${fileName(candidate.title) || `clip-${candidate.id}`} - ${fileName(what)}.wav`;
