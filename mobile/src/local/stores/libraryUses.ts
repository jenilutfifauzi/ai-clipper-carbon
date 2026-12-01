// What the library's stores ask of the Jobs side of the local backend (routes/jobs.ts and its stores),
// which registers it at start: every Job's Candidates (a Face, a Look or a Media Library item in use
// can't be deleted), whether the Worker is busy (settings can't change meanwhile), and a Template's
// capture from a Candidate as its draft edits would make it. Until it is registered, there are no
// Candidates, the Worker is idle, and a Template can't be saved.

// A Candidate of a Job as stored (api.ts's Candidate), and the states in its Revision History.
export interface CandidateRecord {
  jobId: string;
  candidate: Record<string, unknown>;
  history: { revision: number; candidate: Record<string, unknown> }[];
}

// app/templates.py's Captured, as JSON: a Template's fields but its id, name and times, and `notices`.
export interface Captured {
  layers: Record<string, { item: Record<string, unknown>; anchor: unknown }[]>;
  notices: string[];
  intro: Record<string, unknown>;
  outro: Record<string, unknown>;
  [field: string]: unknown;
}

// What a Template is captured from (api.py's TemplateCapture).
export interface CaptureRequest {
  job_id: string;
  candidate_id: string;
  edits: unknown;
  anchors: { kind: string; id: string; anchor: string }[];
}

let candidates: () => Iterable<CandidateRecord> = () => [];
let busy: () => boolean = () => false;
let capturer: ((request: CaptureRequest) => Captured | Promise<Captured>) | null = null;

export function provideCandidates(provider: () => Iterable<CandidateRecord>): void {
  candidates = provider;
}

export function provideWorkerBusy(provider: () => boolean): void {
  busy = provider;
}

// `capture` answers 404 (HttpError) for an unknown Job or Candidate, 422 for a draft that isn't a valid
// edit or an Anchor of a layer the Candidate hasn't, as api.py's _captured does.
export function provideTemplateCapture(capture: (request: CaptureRequest) => Captured | Promise<Captured>): void {
  capturer = capture;
}

// A Template's poster drawn from a capture request's draft at `at` seconds into it, written as a PNG
// at `target` (a filesystem path); what the owner is told when it couldn't be (api._poster).
let poster: ((request: CaptureRequest, at: number, target: string) => Promise<string[]>) | null = null;

export function provideTemplatePoster(draw: (request: CaptureRequest, at: number, target: string) => Promise<string[]>): void {
  poster = draw;
}

export const templatePoster = () => poster;

export const allCandidates = (): Iterable<CandidateRecord> => candidates();
export const workerBusy = (): boolean => busy();
export const templateCapturer = () => capturer;

// ---- What a Candidate names (app/candidates.py's faces, looks, media_ids), read from its JSON ----

type Json = Record<string, unknown>;

const items = (value: unknown): Json[] => (Array.isArray(value) ? (value.filter((item) => item && typeof item === "object") as Json[]) : []);
const object = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function addTo(named: Map<string, string[]>, key: string, part: string): void {
  named.set(key, [...(named.get(key) ?? []), part]);
}

// The Faces its Text Layers and its Style Overrides name, each with the parts that name it.
export function facesOf(holder: Json, textLayers: Json[] = items(holder.text_layers)): Map<string, string[]> {
  const named = new Map<string, string[]>();
  for (const layer of textLayers) {
    const font = text(object(layer.style)?.font);
    if (font) addTo(named, font, `Text Layer ${String(layer.id)}`);
  }
  const overrides = object(holder.style_overrides);
  for (const section of ["caption", "hook", "watermark"]) {
    const face = text(object(overrides?.[section])?.font);
    if (face) addTo(named, face, `${section} style`);
  }
  return named;
}

// Each Grade of these parts, with the part it is (grades_of).
export function gradesOf(grade: unknown, segments: Json[], overlays: Json[], adjustmentLayers: Json[]): [string, Json][] {
  const found: [string, Json][] = [];
  const own = object(grade);
  if (own) found.push(["its grade", own]);
  for (const segment of segments) found.push([`Segment ${String(segment.id)}`, object(segment.grade) ?? {}]);
  for (const overlay of overlays) found.push([`Overlay ${String(overlay.id)}`, object(overlay.grade) ?? {}]);
  for (const layer of adjustmentLayers) found.push([`Adjustment Layer ${String(layer.id)}`, object(layer.grade) ?? {}]);
  return found;
}

// The Looks these Grades name, each with the parts that name it.
export function looksOf(grades: [string, Json][]): Map<string, string[]> {
  const named = new Map<string, string[]>();
  for (const [part, grade] of grades) {
    const look = text(grade.look);
    if (look) addTo(named, look, part);
  }
  return named;
}

export const candidateLooks = (candidate: Json) =>
  looksOf(gradesOf(candidate.grade, items(candidate.segments), items(candidate.overlays), items(candidate.adjustment_layers)));

// Each Background of these parts, with the part it is (backgrounds_of).
export function backgroundsOf(framing: unknown, overrides: Json[], segments: Json[]): [string, Json][] {
  const found: [string, Json][] = [];
  const own = object(object(framing)?.background);
  if (own) found.push(["Its framing's background", own]);
  for (const override of overrides) {
    const background = object(object(override.framing)?.background);
    if (background) found.push([`The Layout Override at ${String(override.at)} s's background`, background]);
  }
  for (const segment of segments) {
    const framed = object(object(segment.framing)?.background);
    if (framed) found.push([`Segment ${String(segment.id)}'s framing's background`, framed]);
    const background = object(segment.background);
    if (background) found.push([`Segment ${String(segment.id)}'s background`, background]);
  }
  return found;
}

// The Media Library items a Candidate uses, its Backgrounds' images among them.
export function candidateMedia(candidate: Json): Set<string> {
  const ids = new Set<string>();
  for (const clip of items(candidate.music)) if (text(clip.media)) ids.add(clip.media as string);
  for (const segment of items(candidate.segments)) if (text(segment.media)) ids.add(segment.media as string);
  for (const overlay of items(candidate.overlays)) if (text(overlay.media)) ids.add(overlay.media as string);
  for (const [, background] of backgroundsOf(candidate.framing, items(candidate.layout_overrides), items(candidate.segments))) {
    if (text(background.image)) ids.add(background.image as string);
  }
  return ids;
}

export const itemsOf = items;
export const objectOf = object;
