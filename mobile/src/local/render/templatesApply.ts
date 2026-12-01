// Templates' `capture` and `apply` (backend/app/templates.py, docs/adr/0023): a Candidate's Advanced
// Edit saved for reuse, and copied onto other Candidates of any length. Pure, over the Candidates'
// JSON (every field present, as the stores keep them); the store of Templates is stores/templates.ts.

import type { Candidate, CandidateChange } from "@/shared/api";

import { mainTrack, reviewUpdate, rewindow, segmentTime, sourceAt, timeLength, timelineLength, type Episode } from "../stores/candidates.ts";
import { pyRound } from "./py.ts";
import { overlayTime } from "./segmentTime.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

export const ITEM_MIN_SECS = 0.1;
const EDGE_REACH = 0.005;
const READ_REACH = 0.05;
export const HOOK_SECS: [number, number] = [0.5, 30.0];
const KEY_GAP_SECS = 1 / 30;
const TEXT_LAYER_MAX_CHARS = 300;
const DEFAULT_PRESET = "default";

export class InvalidTemplate extends Error {}

export type Boundary = "clip_start" | "main_start" | "main_end" | "clip_end";
const START_SIDE: Boundary[] = ["clip_start", "main_start"];
const END_SIDE: Boundary[] = ["main_end", "clip_end"];
const PREFERRED: Boundary[] = ["main_start", "main_end", "clip_start", "clip_end"];
const INTRO_SIDE: Boundary[] = ["clip_start", "main_start"];
const OUTRO_SIDE: Boundary[] = ["main_end", "clip_end"];

export type AnchorKind = "start" | "end" | "span";

export interface Edge {
  boundary: Boundary;
  offset: number;
}

export interface Anchor {
  start: Edge;
  end: Edge;
  kind: AnchorKind;
}

export type Boundaries = Record<Boundary, number>;

export const LAYER_KINDS = ["text_layers", "shapes", "music", "overlays", "adjustment_layers"] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];
const NAMES: Record<LayerKind, string> = {
  text_layers: "Text Layer",
  shapes: "Shape",
  music: "Music Clip",
  overlays: "Overlay",
  adjustment_layers: "Adjustment Layer",
};

function makeAnchor(start: Edge, end: Edge): Anchor {
  if (END_SIDE.includes(start.boundary) && START_SIDE.includes(end.boundary)) {
    throw new Error("An Anchor's start edge can't hang from an end-side boundary and its end edge from a start-side one");
  }
  const kind: AnchorKind = start.boundary !== end.boundary ? "span" : START_SIDE.includes(start.boundary) ? "start" : "end";
  return { start, end, kind };
}

// boundaries: the Candidate's boundaries on its Timeline.
export function boundaries(candidate: Candidate): Boundaries {
  const track = mainTrack(candidate);
  const [first, last] = mainSlot(track);
  return bounds(track, candidate.transitions as Json[], first, last + 1);
}

function mainSlot(track: Json[]): [number, number] {
  const sources = track.flatMap((segment, i) => (segment.media == null ? [i] : []));
  if (!sources.length) {
    throw new InvalidTemplate("A Template needs a Segment of the episode, whose place is its Main Slot: this clip shows only Media Library videos");
  }
  return [sources[0], sources[sources.length - 1]];
}

function bounds(track: Json[], transitions: Json[], first: number, end: number): Boundaries {
  const played = playedOf(track, transitions);
  return { clip_start: 0.0, main_start: played[first][0], main_end: played[end - 1][1], clip_end: timelineLength(track, transitions) };
}

const transitionOverlap = (secs: number, before: number, after: number) => pyRound(Math.min(secs, before / 2, after / 2), 3);

function playedOf(track: Json[], transitions: Json[]): [number, number][] {
  const byJoin = new Map(transitions.map((transition) => [transition.after, transition.secs as number]));
  const lengths = track.map((segment) => timeLength(segmentTime(segment)));
  const played: [number, number][] = [];
  let at = 0.0;
  track.forEach((segment, i) => {
    const length = lengths[i];
    played.push([pyRound(at, 3), pyRound(at + length, 3)]);
    const joined = byJoin.get(segment.id);
    at += length - (joined !== undefined && i + 1 < track.length ? transitionOverlap(joined, length, lengths[i + 1]) : 0.0);
  });
  return played;
}

export interface Anchored {
  item: Json;
  anchor: Anchor;
}

export type TemplateLayers = Record<LayerKind, Anchored[]>;

export interface TemplatePart {
  segments: Json[];
  transitions: Json[];
  join: Json | null;
  secs: number;
}

const templatePart = (segments: Json[] = [], transitions: Json[] = [], join: Json | null = null): TemplatePart => ({
  segments,
  transitions,
  join,
  secs: segments.length ? timelineLength(segments, transitions) : 0.0,
});

export interface Treatment {
  grade: Json;
  video_effects: Json[];
  audio_effects: Json[];
}

export interface Captured {
  layers: TemplateLayers;
  notices: string[];
  intro: TemplatePart;
  outro: TemplatePart;
  word_edits: Json[];
  cue_edits: Json[];
  hook_offset: number;
  hook_secs: number;
  preset_id: string;
  style_overrides: Json;
  layout: string;
  framing: Json | null;
  grade: Json;
  source_volume: number;
  treatment: Treatment;
  kicker: string;
}

// A Template as stored: Captured's fields but `notices`, and its id, name and times.
export type Template = Omit<Captured, "notices"> & { id: string; name: string; created_at: string; updated_at: string };

export interface AnchorOverride {
  kind: LayerKind;
  id: string;
  anchor: AnchorKind;
}

export interface Applied {
  change: CandidateChange;
  notices: string[];
}

function* layersOf(candidate: Json): Generator<[LayerKind, Json]> {
  for (const kind of LAYER_KINDS) for (const item of candidate[kind] as Json[]) yield [kind, item];
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// capture: the Template saved from `candidate`.
export function capture(candidate: Candidate, overrides: AnchorOverride[] = []): Captured {
  const json = candidate as unknown as Json;
  const bounded = boundaries(candidate);
  const chosen = new Map(overrides.map((override) => [`${override.kind}\u0000${override.id}`, override.anchor]));
  const have = new Set([...layersOf(json)].map(([kind, item]) => `${kind}\u0000${item.id}`));
  for (const key of chosen.keys()) {
    if (!have.has(key)) {
      const [kind, id] = key.split("\u0000");
      throw new InvalidTemplate(`The clip has no ${NAMES[kind as LayerKind]} ${id} to anchor`);
    }
  }
  const layers = Object.fromEntries(LAYER_KINDS.map((kind) => [kind, [] as Anchored[]])) as TemplateLayers;
  let unheard = 0;
  for (const [kind, each] of layersOf(json)) {
    let item = each;
    if (kind === "music") {
      if (item.media == null) {
        unheard += 1;
        continue;
      }
      item = { ...item, detached_from: null };
    }
    item = { ...item, template: null };
    const anchor = anchored(item.start, item.start + item.secs, bounded, chosen.get(`${kind}\u0000${item.id}`));
    layers[kind].push({ item, anchor });
  }
  const track = mainTrack(candidate);
  const [first, last] = mainSlot(track);
  const byJoin = new Map<string, Json>((candidate.transitions as Json[]).map((transition) => [transition.after, { ...transition, template: null }]));
  const intro = track.slice(0, first).map(unmarked);
  const outro = track.slice(last + 1).map(unmarked);
  const shown = new Set([...intro, ...outro].map((segment) => segment.media));
  const notices: string[] = [];
  const between = track.slice(first, last + 1).filter((segment) => segment.media != null).length;
  if (between) notices.push(`${count(between, "media Segment")} between the episode's Segments left out: a Template's Main Slot is each Candidate's own.`);
  if (unheard) notices.push(`${count(unheard, "Music Clip")} of the episode's sound left out: a Template plays only Media Library items.`);
  const own = (edit: Json) => edit.media != null && shown.has(edit.media);
  return {
    layers,
    notices,
    intro: templatePart(intro, betweenOf(intro, byJoin), intro.length ? (byJoin.get(intro[intro.length - 1].id) ?? null) : null),
    outro: templatePart(outro, betweenOf(outro, byJoin), outro.length ? (byJoin.get(track[last].id) ?? null) : null),
    word_edits: (candidate.word_edits as Json[]).filter(own).map((edit) => ({ ...edit, template: null })),
    cue_edits: (candidate.cue_edits as Json[]).filter(own).map((edit) => ({ ...edit, template: null })),
    hook_offset: pyRound(candidate.hook_start - bounded.main_start, 6),
    hook_secs: Math.min(Math.max(candidate.hook_secs, HOOK_SECS[0]), HOOK_SECS[1]),
    preset_id: candidate.preset_id,
    style_overrides: candidate.style_overrides as Json,
    layout: candidate.layout,
    framing: candidate.layout === "manual" ? (candidate.framing as Json) : null,
    grade: candidate.grade as Json,
    source_volume: candidate.source_volume,
    treatment: { grade: track[first].grade, video_effects: track[first].video_effects, audio_effects: track[first].audio_effects },
    kicker: candidate.hook_kicker,
  };
}

const unmarked = (segment: Json): Json => ({ ...segment, template: null });

function betweenOf(segments: Json[], byJoin: Map<string, Json>): Json[] {
  return segments.slice(0, -1).flatMap((segment) => (byJoin.has(segment.id) ? [byJoin.get(segment.id)!] : []));
}

// anchored: the Anchor of a layer from `start` to `end`.
export function anchored(start: number, end: number, bounded: Boundaries, kind?: AnchorKind | null): Anchor {
  let starts = START_SIDE;
  let ends = END_SIDE;
  let guessed = PREFERRED;
  if (bounded.main_start > bounded.clip_start && end <= bounded.main_start + 1e-6) starts = ends = guessed = INTRO_SIDE;
  else if (bounded.clip_end > bounded.main_end && start >= bounded.main_end - 1e-6) starts = ends = guessed = OUTRO_SIDE;
  if (kind == null) {
    const first = nearest(start, bounded, guessed);
    const last = nearest(end, bounded, guessed);
    if (starts === ends) return makeAnchor(edge(start, bounded, first), edge(end, bounded, last));
    kind = START_SIDE.includes(last) ? "start" : END_SIDE.includes(first) ? "end" : "span";
  }
  if (kind === "start") {
    const boundary = nearest(start, bounded, starts);
    return makeAnchor(edge(start, bounded, boundary), edge(end, bounded, boundary));
  }
  if (kind === "end") {
    const boundary = nearest(end, bounded, ends);
    return makeAnchor(edge(start, bounded, boundary), edge(end, bounded, boundary));
  }
  if (starts === ends) return makeAnchor(edge(start, bounded, starts[0]), edge(end, bounded, ends[1]));
  return makeAnchor(edge(start, bounded, nearest(start, bounded, starts)), edge(end, bounded, nearest(end, bounded, ends)));
}

function nearest(at: number, bounded: Boundaries, among: Boundary[]): Boundary {
  const sorted = [...among].sort((a, b) => PREFERRED.indexOf(a) - PREFERRED.indexOf(b));
  let best = sorted[0];
  for (const boundary of sorted.slice(1)) if (Math.abs(at - bounded[boundary]) < Math.abs(at - bounded[best])) best = boundary;
  return best;
}

const edge = (at: number, bounded: Boundaries, boundary: Boundary): Edge => ({ boundary, offset: pyRound(at - bounded[boundary], 6) });

interface Wrapped {
  segments: Json[];
  transitions: Json[];
  word_edits: Json[];
  cue_edits: Json[];
  bounds: Boundaries;
}

// apply: the Candidate's edits once `template` is applied (null: its Template items taken off).
export function apply(template: Template | null, candidate: Candidate, named: Record<string, Template> = {}, lengths: Record<string, number> = {}): Applied {
  const json = candidate as unknown as Json;
  const notices = replaced(json, named, template === null ? "removed" : "replaced", lengths);
  let wrap = wrapped(template, json);
  let look: Json = {};
  const shift = pyRound(wrap.bounds.main_start - mainStart(json), 6);
  let [kept, dropped] = shifted(json, shift);
  if (dropped) notices.push(`${count(dropped, "layer")} made by hand over the intro removed.`);
  let hook = moved(candidate.hook_start, candidate.hook_secs, shift);
  if (template !== null) {
    hook = [wrap.bounds.main_start + template.hook_offset, template.hook_secs];
    const placed = placedOf(template, wrap.bounds, kept, fieldValues(template, json), lengths);
    if (placed.crossed) notices.push(`${count(placed.crossed, "Span")} left out: ${placed.crossed === 1 ? "its" : "their"} edges cross on this clip.`);
    for (const [kind, n] of placed.stopped) notices.push(stopped(kind, n));
    const told = [placed.trimmed ? `${count(placed.trimmed, "layer")} cut short to fit` : "", placed.leftOut ? `${placed.leftOut} left out, falling outside the clip` : ""];
    if (placed.trimmed || placed.leftOut) notices.push(`${told.filter(Boolean).join("; ")}.`);
    for (const name of placed.empty) notices.push(`{${name}} left empty: this clip has no ${FIELD_NAMES[name]}.`);
    kept = placed.layers;
    wrap = { ...wrap, segments: wrap.segments.map((segment) => (segment.media == null ? treated(segment, template.treatment) : segment)) };
    look = {
      preset_id: template.preset_id,
      style_overrides: template.style_overrides,
      layout: template.layout,
      // None leaves a change's field as it is: a Template that isn't Manual sets no Framing.
      ...(template.layout === "manual" && template.framing != null ? { framing: template.framing } : {}),
      grade: template.grade,
      source_volume: template.source_volume,
      ...(template.kicker ? { hook_kicker: template.kicker } : {}),
    };
  }
  const hookSecs = Math.min(Math.max(hook[1], HOOK_SECS[0]), HOOK_SECS[1], Math.max(wrap.bounds.clip_end, HOOK_SECS[0]));
  const hookStart = pyRound(Math.max(0.0, Math.min(hook[0], wrap.bounds.clip_end - hookSecs)), 6);
  const track = trackOf(template, json, wrap);
  const change = { ...kept, ...track, ...look, hook_start: hookStart, hook_secs: pyRound(hookSecs, 6) } as unknown as CandidateChange;
  return { change, notices };
}

function wrapped(template: Template | null, candidate: Json): Wrapped {
  const own = mainTrack(candidate as Candidate).filter((segment) => segment.template == null);
  const inner = new Set(own.slice(0, -1).map((segment) => segment.id));
  let transitions = (candidate.transitions as Json[]).filter((transition) => transition.template == null && inner.has(transition.after));
  let wordEdits = (candidate.word_edits as Json[]).filter((edit) => edit.template == null);
  let cueEdits = (candidate.cue_edits as Json[]).filter((edit) => edit.template == null);
  if (template === null) return { segments: own, transitions, word_edits: wordEdits, cue_edits: cueEdits, bounds: bounds(own, transitions, 0, own.length) };
  const taken = new Set<string>(own.map((segment) => segment.id));
  const [intro, into] = part(template.intro, template.id, taken);
  const [outro, outOf] = part(template.outro, template.id, taken);
  if (template.intro.join != null && intro.length) into.push({ ...template.intro.join, after: intro[intro.length - 1].id, template: template.id });
  if (template.outro.join != null && outro.length) outOf.unshift({ ...template.outro.join, after: own[own.length - 1].id, template: template.id });
  const segments = [...intro, ...own, ...outro];
  transitions = [...into, ...transitions, ...outOf];
  let keys = new Set(wordEdits.map(key));
  wordEdits = [...wordEdits, ...template.word_edits.filter((edit) => !keys.has(key(edit))).map((edit) => ({ ...edit, template: template.id }))];
  keys = new Set(cueEdits.map(key));
  cueEdits = [...cueEdits, ...template.cue_edits.filter((edit) => !keys.has(key(edit))).map((edit) => ({ ...edit, template: template.id }))];
  return { segments, transitions, word_edits: wordEdits, cue_edits: cueEdits, bounds: bounds(segments, transitions, intro.length, intro.length + own.length) };
}

function part(given: TemplatePart, templateId: string, taken: Set<string>): [Json[], Json[]] {
  const ids = new Map<string, string>();
  for (const segment of given.segments) {
    ids.set(segment.id, freeId(segment.id, taken));
    taken.add(ids.get(segment.id)!);
  }
  const segments = given.segments.map((segment) => ({ ...segment, id: ids.get(segment.id), template: templateId }));
  const transitions = given.transitions.filter((transition) => ids.has(transition.after)).map((transition) => ({ ...transition, after: ids.get(transition.after), template: templateId }));
  return [segments, transitions];
}

const key = (edit: Json): string => `${edit.media ?? ""}\u0000${pyRound(edit.at, 3)}`;

function mainStart(candidate: Json): number {
  const track = mainTrack(candidate as Candidate);
  const found = track.findIndex((segment) => segment.template == null);
  return playedOf(track, candidate.transitions)[found === -1 ? 0 : found][0];
}

function trackOf(template: Template | null, candidate: Json, wrap: Wrapped): Json {
  const marked = [...candidate.segments, ...candidate.transitions, ...candidate.word_edits, ...candidate.cue_edits].some((item: Json) => item.template != null);
  const brings = template !== null && Boolean(template.intro.segments.length || template.outro.segments.length || template.word_edits.length || template.cue_edits.length);
  if (!(marked || brings || !deepEqual(wrap.segments, mainTrack(candidate as Candidate)))) return {};
  return { segments: wrap.segments, transitions: wrap.transitions, word_edits: wrap.word_edits, cue_edits: wrap.cue_edits };
}

type Layers = Record<LayerKind, Json[]>;
const noLayers = (): Layers => Object.fromEntries(LAYER_KINDS.map((kind) => [kind, [] as Json[]])) as Layers;

function shifted(candidate: Json, shift: number): [Layers, number] {
  const kept = noLayers();
  let dropped = 0;
  for (const [kind, item] of layersOf(candidate)) {
    if (item.template != null) continue;
    if (shift >= 0) kept[kind].push(shift ? { ...item, start: pyRound(item.start + shift, 6) } : item);
    else {
      const fitted = fittedOf(kind, item, item.start + shift, item.start + item.secs + shift, Infinity);
      if (fitted !== null) kept[kind].push(fitted[0]);
      else dropped += 1;
    }
  }
  return [kept, dropped];
}

function moved(start: number, secs: number, shift: number): [number, number] {
  if (shift >= 0) return [start + shift, secs];
  const end = start + secs + shift;
  if (end <= 0) return [0.0, secs];
  return [Math.max(start + shift, 0.0), end - Math.max(start + shift, 0.0)];
}

interface Placed {
  layers: Layers;
  trimmed: number;
  leftOut: number;
  empty: string[];
  crossed: number;
  stopped: Map<LayerKind, number>;
}

function placedOf(template: Template, bounded: Boundaries, kept: Layers, values: Record<string, string>, lengths: Record<string, number>): Placed {
  const layers = Object.fromEntries(LAYER_KINDS.map((kind) => [kind, [...kept[kind]]])) as Layers;
  let trimmed = 0;
  let leftOut = 0;
  let crossed = 0;
  const stoppedBy = new Map<LayerKind, number>();
  const empty = new Set<string>();
  for (const kind of LAYER_KINDS) {
    for (const layer of template.layers[kind] ?? []) {
      const start = bounded[layer.anchor.start.boundary] + layer.anchor.start.offset;
      const end = bounded[layer.anchor.end.boundary] + layer.anchor.end.offset;
      if (end - start < ITEM_MIN_SECS - 1e-9) {
        crossed += 1;
        continue;
      }
      const [item0, ends] = ended(kind, stretched(layer.item, end - start), lengths);
      if (ends) stoppedBy.set(kind, (stoppedBy.get(kind) ?? 0) + 1);
      const fitted = fittedOf(kind, item0, start, start + item0.secs, bounded.clip_end);
      if (fitted === null) {
        leftOut += 1;
        continue;
      }
      let [item, cut] = fitted;
      trimmed += cut ? 1 : 0;
      if (kind === "text_layers") item = { ...item, text: filled(item.text, values, empty) };
      const itemId = freeId(item.id, new Set(layers[kind].map((other) => other.id)));
      layers[kind].push({ ...item, id: itemId, template: template.id });
    }
  }
  return { layers, trimmed, leftOut, empty: Object.keys(FIELD_NAMES).filter((name) => empty.has(name)), crossed, stopped: stoppedBy };
}

function stopped(kind: LayerKind, n: number): string {
  const [item, media] = kind === "music" ? ["Music Clip", "song"] : ["Overlay", "video"];
  const end = n === 1 ? `its ${media}'s end` : `their ${media}s' ends`;
  return `${count(n, item)} stopped at ${end}${kind === "music" ? ": a song never loops" : ""}.`;
}

function stretched(item: Json, secs: number): Json {
  if (Math.abs(secs - item.secs) <= 1e-6) return item;
  const keys: Record<string, Json[]> | undefined = item.keys;
  if (!keys || !Object.keys(keys).length) return { ...item, secs: pyRound(secs, 6) };
  const reach = 1e-6;
  const movedKeys = (listed: Json[]) => {
    const keptKeys: Json[] = [];
    for (const each of listed) {
      const first = each.at <= item.secs / 2 + reach;
      const at = first ? each.at : each.at + secs - item.secs;
      const passes = first ? at > secs / 2 + reach : at < secs / 2 - reach;
      if (!passes && !(keptKeys.length && at - keptKeys[keptKeys.length - 1].at < KEY_GAP_SECS - reach)) keptKeys.push({ ...each, at: pyRound(at, 6) });
    }
    return keptKeys;
  };
  const out: Record<string, Json[]> = {};
  for (const [prop, listed] of Object.entries(keys)) {
    const keptKeys = movedKeys(listed);
    if (keptKeys.length) out[prop] = keptKeys;
  }
  return { ...item, secs: pyRound(secs, 6), keys: out };
}

function ended(kind: LayerKind, item: Json, lengths: Record<string, number>): [Json, boolean] {
  if (!(kind === "music" || kind === "overlays") || item.media == null || !(item.media in lengths)) return [item, false];
  const length = lengths[item.media];
  if (overlayTime(item.offset, item.secs, item.speed, item.reverse).end <= length + READ_REACH) return [item, false];
  const secs = Math.max(0.0, Math.floor(((length - item.offset) / item.speed) * 1e6) / 1e6);
  const keys: Record<string, Json[]> = {};
  for (const [prop, listed] of Object.entries(item.keys as Record<string, Json[]>)) {
    const cut = rewindow(listed as never, 0.0, secs);
    if (cut.length) keys[prop] = cut;
  }
  return [{ ...item, secs, keys }, true];
}

const FIELD_NAMES: Record<string, string> = { title: "title", hook: "hook text", kicker: "Kicker" };
const FIELD = /\{(title|hook|kicker)\}/g;
const TYPED: Record<string, string> = { title: "{title}", hook: "{hook}", kicker: "{kicker}" };

function fieldValues(template: Template, candidate: Json): Record<string, string> {
  return { title: candidate.title.trim(), hook: candidate.hook_text.replace(/\*/g, "").trim(), kicker: template.kicker || candidate.hook_kicker };
}

// Python's str.strip() strips whitespace as JS's trim() does, near enough for titles.
function filled(text: string, values: Record<string, string>, empty: Set<string>): string {
  const out = text.replace(FIELD, (_, name: string) => {
    if (!values[name]) empty.add(name);
    return values[name];
  });
  return Array.from(out).slice(0, TEXT_LAYER_MAX_CHARS).join("");
}

function treated(segment: Json, treatment: Treatment): Json {
  const audioEffects = segment.hold != null ? [] : treatment.audio_effects;
  return { ...segment, grade: treatment.grade, video_effects: treatment.video_effects, audio_effects: audioEffects };
}

function replaced(candidate: Json, named: Record<string, Template>, done: string, lengths: Record<string, number>): string[] {
  let changed = 0;
  let gone = 0;
  const layersByKind = Object.fromEntries(LAYER_KINDS.map((kind) => [kind, candidate[kind]])) as Layers;
  const marks = marked(candidate.segments, candidate.transitions, candidate.word_edits, candidate.cue_edits, layersByKind);
  const ids = [...new Set(marks.map(([, item]) => item.template as string))];
  for (const templateId of ids) {
    const mine = marks.filter(([, item]) => item.template === templateId);
    if (!(templateId in named)) {
      gone += mine.length;
      continue;
    }
    const template = named[templateId];
    const wrap = wrapped(template, candidate);
    const layers = placedOf(template, wrap.bounds, noLayers(), TYPED, lengths).layers;
    const fresh = new Map<string, Json[]>();
    for (const [kind, item] of marked(wrap.segments, wrap.transitions, wrap.word_edits, wrap.cue_edits, layers)) {
      fresh.set(kind, [...(fresh.get(kind) ?? []), item]);
    }
    for (const [kind, item] of mine) {
      const puts = fresh.get(kind) ?? [];
      const same = puts.findIndex((put) => alike(put, item));
      if (same === -1) changed += 1;
      else puts.splice(same, 1);
    }
  }
  const notices: string[] = [];
  if (changed) notices.push(`${count(changed, "Template item")} changed by hand ${done}.`);
  if (gone) notices.push(`${count(gone, "Template item")} of a deleted Template ${done}.`);
  return notices;
}

function marked(segments: Json[], transitions: Json[], wordEdits: Json[], cueEdits: Json[], layers: Partial<Layers>): [string, Json][] {
  const listed: [string, Json[]][] = [
    ...LAYER_KINDS.map((kind) => [kind, layers[kind] ?? []] as [string, Json[]]),
    ["segments", segments],
    ["transitions", transitions],
    ["word_edits", wordEdits],
    ["cue_edits", cueEdits],
  ];
  return listed.flatMap(([kind, items]) => items.filter((item) => item.template != null).map((item) => [kind, item] as [string, Json]));
}

function alike(put: Json, item: Json): boolean {
  const same: Json = {};
  for (const name of ["id", "after"]) if (name in put) same[name] = item[name];
  if ("text" in put && "style" in put && "text" in item && fills(put.text, item.text)) same.text = item.text;
  return deepEqual({ ...put, ...same }, item);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fills(typed: string, text: string): boolean {
  const parts = typed.split(/\{(title|hook|kicker)\}/);
  const pattern = parts.map((each, i) => (i % 2 ? ".*" : escapeRegExp(each))).join("");
  return new RegExp(`^(?:${pattern})$`, "s").test(text);
}

function fittedOf(kind: LayerKind, item: Json, start: number, end: number, length: number): [Json, boolean] | null {
  const shownStart = Math.max(start, 0.0);
  const shownEnd = end <= length + EDGE_REACH ? end : length;
  const secs = pyRound(shownEnd - shownStart, 6);
  if (secs < ITEM_MIN_SECS - 1e-9) return null;
  const keptFrom = shownStart - start;
  const keptTo = shownEnd - start;
  const cut = keptFrom > 1e-9 || end - shownEnd > 1e-9;
  const fields: Json = { start: pyRound(shownStart, 6), secs };
  if (item.keys && Object.keys(item.keys).length && (keptFrom > 1e-9 || keptTo < item.secs - 1e-9)) {
    fields.keys = Object.fromEntries(Object.entries(item.keys as Record<string, Json[]>).map(([prop, keys]) => [prop, rewindow(keys as never, keptFrom, keptTo)]));
  }
  if ((kind === "music" || kind === "overlays") && cut) {
    const played = overlayTime(item.offset, end - start, item.speed, item.reverse);
    fields.offset = pyRound(Math.max(0.0, Math.min(sourceAt(played, keptFrom), sourceAt(played, keptTo))), 6);
  }
  if (kind === "adjustment_layers") {
    const half = Math.floor((secs / 2) * 100) / 100;
    fields.fade_in = Math.min(item.fade_in, half);
    fields.fade_out = Math.min(item.fade_out, half);
  }
  return [{ ...item, ...fields }, cut];
}

function freeId(wanted: string, taken: Set<string>): string {
  if (!taken.has(wanted)) return wanted;
  const head = Array.from(wanted).slice(0, 28).join("");
  for (let n = 2; n < taken.size + 3; n++) {
    const id = `${head}-${n}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("No free id");
}

// Equality of two JSON values, as dataclasses compare (key order aside).
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return (a ?? null) === (b ?? null);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((each, i) => deepEqual(each, other[i]));
  }
  const left = a as Json;
  const right = b as Json;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const name of keys) if (!deepEqual(left[name], right[name])) return false;
  return true;
}

// branded: new Candidates (not saved yet) with `template` applied, still at their first Revision and
// not edited, as Selection or the owner's Add made them.
export function branded(template: Template, made: Candidate[], episode: Episode, lengths: Record<string, number> = {}): Candidate[] {
  return made.map((candidate) => {
    const [, applied] = reviewUpdate([candidate], candidate.id, apply(template, candidate, {}, lengths).change, episode);
    return { ...applied, revision: candidate.revision, edited: candidate.edited };
  });
}

// templates.gone: what a Job is told when its Template was deleted before its Candidates were made.
export const gone = (templateId: string): string => `Template ${templateId} was deleted: new Candidates are made without it.`;

export { DEFAULT_PRESET };
