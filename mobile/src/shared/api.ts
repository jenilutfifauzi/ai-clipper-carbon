// Ported from frontend/src (keep in step with the web).
// The backend's HTTP API (backend/app/api.py), as the web frontend uses it: a port of
// frontend/src/api.ts. Keep the two in step; the differences are only what a phone needs: the
// server's origin (EXPO_PUBLIC_API_BASE_URL), a Bearer token on uploads too, and files picked from
// the phone (NativeFile) in place of the browser's File.

import { File as DiskFile } from "expo-file-system";

import { apiRoot } from "@/lib/config";
import { isLocalUrl, localFetch, LocalXhr, resolveLocalUrl } from "@/local/http";

// A file picked on the phone (the document or image picker): what FormData takes in React Native.
export interface NativeFile {
  uri: string;
  name: string;
  type: string;
  size: number;
}
type File = NativeFile;

// A picked file as a part of a FormData that `fetch` sends. Expo's fetch reads a part's bytes
// itself and refuses React Native's { uri } parts ("Unsupported FormDataPart implementation");
// the XHR uploads below still take the NativeFile as it is.
function formFile(file: NativeFile): Blob {
  const bytes = async () => new Uint8Array(await new DiskFile(file.uri).arrayBuffer());
  return { uri: file.uri, name: file.name, type: file.type, size: file.size, bytes } as unknown as Blob;
}

// The API's root on the configured server: "https://host/api".
export function apiBase(): string {
  if (!apiRoot.root) throw new ApiError(0, apiRoot.error ?? "The server is not configured.");
  return apiRoot.root;
}
// A URL of the API's for an <Image> or a player, absolute; "" when no server is configured.
const API = () => apiRoot.root ?? "";
// The server's origin, for what it serves outside /api (a Job's /media files).
const ORIGIN = () => (apiRoot.root ?? "").replace(/\/api$/, "");

// A URL the server answered with ("/media/…"), made absolute on its origin; others as they are.
export function absoluteUrl(url: string): string {
  return url.startsWith("/") ? `${ORIGIN()}${url}` : url;
}

// Whether the server serves `url`, so that it is asked for with the owner's token.
export function isOwnUrl(url: string): boolean {
  const origin = ORIGIN();
  return origin !== "" && url.startsWith(`${origin}/`);
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export type JobStatus =
  | "queued"
  | "downloading"
  | "transcribing"
  | "analyzing"
  | "review"
  // In review, with Clips queued or being rendered.
  | "rendering"
  | "waiting_quota"
  // Stopped by the owner on its way to review; Continue resumes it where it stopped.
  | "stopped"
  | "error";

export interface JobOptions {
  language: string;
  min_secs: number;
  max_secs: number;
  captions: boolean;
  brief: string | null;
  transcribe_locally: boolean;
  // The Template its new Candidates get (GLOSSARY.md): "default" asks for the default Template when
  // the Job is created, which stores its id, or null for none.
  template: string | null;
  // The Canvas Aspect of its Candidates (docs/adr/0022).
  aspect: Aspect;
}

// A Job's Template when none is chosen: the default Template, whichever it is then.
export const DEFAULT_TEMPLATE = "default";
// "No Template" where a choice among the Templates is a string (a select's value): sent as null.
export const NO_TEMPLATE = "";

// One of the owner's Templates as listed (backend/app/api.py's TemplateInfo), `default` on the one
// new Jobs get.
export interface TemplateInfo {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  default: boolean;
  // Its intro's and outro's lengths, in seconds (0 for none): what it adds to a Clip. Absent from
  // a listing made before them.
  intro?: { secs: number };
  outro?: { secs: number };
}

// A kind of a Template's layers, by the list a Candidate holds them in (backend/app/templates.py).
export type TemplateLayerKind = "text_layers" | "shapes" | "music" | "overlays" | "adjustment_layers";
// What an edge of a Template's layer hangs from (GLOSSARY.md, Anchor).
export type AnchorBoundary = "clip_start" | "main_start" | "main_end" | "clip_end";
// The names an Anchor goes by: Start, End or Span.
export type AnchorKind = "start" | "end" | "span";

// How a Template's layer keeps its place on a Candidate of another length: by each of its edges, and
// the name the backend gives it.
export interface TemplateAnchor {
  start: { boundary: AnchorBoundary; offset: number };
  end: { boundary: AnchorBoundary; offset: number };
  kind: AnchorKind;
}

// A Template's layer: the item as it was on the Candidate, and its Anchor.
export interface AnchoredLayer {
  item: { id: string; start: number; secs: number; text?: string; media?: string | null };
  anchor: TemplateAnchor;
}

// What a Template saved from a Candidate would hold (backend/app/templates.py's Captured): its layers
// with their Anchors, guessed or as chosen, and what the owner is told.
export interface CapturedTemplate {
  layers: Record<TemplateLayerKind, AnchoredLayer[]>;
  notices: string[];
  intro: { secs: number };
  outro: { secs: number };
}

// An Anchor chosen for one of the Candidate's layers, in place of the guess.
export interface AnchorOverride {
  kind: TemplateLayerKind;
  id: string;
  anchor: AnchorKind;
}

// A Template saved from a Candidate of a Job: its draft edits (unsaved), the Anchors chosen, and the
// playhead (Timeline time), whose frame of the draft is its poster.
export interface TemplateSave {
  name: string;
  job_id: string;
  candidate_id: string;
  edits?: CandidateChange;
  anchors?: AnchorOverride[];
  poster_at?: number;
}

// One of the owner's Templates (backend/app/templates.py's Template), as renaming gives it.
export type Template = Omit<TemplateInfo, "default">;

// A Template as saved, and what the owner is told.
export type SavedTemplate = Template & { notices: string[] };

// What applying a Template made of one Candidate: its Revision, its edits as a PATCH sends them, and
// what the owner is told.
export interface AppliedTemplate {
  candidate_id: string;
  revision: number;
  edits: CandidateChange;
  notices: string[];
}

// A Template's poster: the frame at the playhead it was saved with, at a card's size. `updated_at`
// tells a poster drawn again (saved over) from the one cached.
export const templatePosterUrl = (template: { id: string; updated_at: string }) =>
  `${API()}/templates/${template.id}/poster?v=${encodeURIComponent(template.updated_at)}`;

export interface JobWarning {
  stage: JobStatus;
  message: string;
}

export interface QuotaWait {
  since: string;
  errors: number;
  retry_at: string;
  scored: number;
}

export interface SourceMetadata {
  duration: number;
  fps: number;
  width: number;
  height: number;
  codec: string;
}

export interface Source {
  video: string;
  caption_track: string | null;
  metadata: SourceMetadata;
  // A copy the browser can play, for previews, when it can't play `video` (an HEVC or ProRes master).
  preview: string | null;
}

// The master file the owner uploaded for a Job, in place of a URL.
export interface Upload {
  // Its name on the owner's machine, and its size in bytes.
  name: string;
  size: number;
  // The stored file, in the Job's directory.
  file: string;
}

export interface Job {
  id: string;
  // Empty for an uploaded master file.
  url: string;
  options: JobOptions;
  created_at: string;
  updated_at: string;
  status: JobStatus;
  // The stage running now, or the one the Job stopped in (error, waiting_quota, stopped).
  stage: JobStatus | null;
  error: string | null;
  progress: number | null;
  message: string | null;
  warnings: JobWarning[];
  quota: QuotaWait | null;
  upload: Upload | null;
  // Set for a Project (GLOSSARY.md): opened straight in the Advanced Edit, its uploaded file first on
  // the Main Track and these Media Library videos after it. Never transcribed nor analyzed.
  project: Project | null;
  source: Source | null;
  // The machine the Job was made on, which has its media (ADR 0033); none where every Job's are here.
  host?: Machine | null;
  prompt_version: string | null;
  history: { status: JobStatus; at: string }[];
  // Candidates queued to be prepared for the clip editor.
  preparing: string[];
}

export interface Project {
  media: string[];
}

// One of the machines the owner runs the app on (backend/app/machine.py).
export interface Machine {
  id: string;
  name: string;
}

export interface Word {
  text: string;
  start: number;
  end: number;
}

// A line of the Transcript, for display.
export interface Segment {
  text: string;
  start: number;
  end: number;
}

export interface Transcript {
  language: string;
  source: "youtube" | "whisper";
  words: Word[];
  segments: Segment[];
}

// Auto chooses per Scene by its faces (never Manual); Manual frames the Source by hand with a Framing.
export type Layout = "auto" | "track" | "split" | "split3" | "blur" | "manual";

// A Candidate's Canvas Aspect, width to height (docs/adr/0022): its Canvas is 1080 on the short side.
export type Aspect = "9:16" | "4:5" | "1:1" | "16:9";

// The Layout of the one Scene that holds `at` (seconds on the Source's timeline), in place of the
// Candidate's there. Auto chooses that Scene's by its faces. A Manual one has its Framing, and no
// other has one.
export interface LayoutOverride {
  at: number;
  layout: Layout;
  framing?: Framing | null;
  // A Manual one's Keyframes (ADR 0008): its Framing's Transform moved, each `at` in seconds from its
  // Scene's start on the Source's timeline (the plan's `ScenePlan.keys_from`).
  keys?: Keys;
}

// The owner's correction of one caption Word, keyed by a time on the Source's timeline, or with
// `media` on that Media Library item's (the Word whose span holds it, of that timeline's Words).
// `text` replaces the Word's (null keeps it; "" removes the Word).
export interface WordEdit {
  at: number;
  text: string | null;
  break_before: boolean;
  media?: string | null;
  // The Template that put it there (a Template item: one of an intro's or outro's video), as a Text
  // Layer's.
  template?: string | null;
}

// The owner's change to one Cue (GLOSSARY: Cue Edit), keyed as a Word Edit is: a time in its first
// Word on the Source's timeline (with `media`, on that Media Library item's). That Word starts a Cue.
// `shift` moves the Cue and its highlight, `start_delta` and `end_delta` one edge (negative: earlier),
// in seconds of that timeline (so they scale with Speed), each within ±CUE_SHIFT_MAX_SECS. With
// `join` (and every other field left 0), instead of starting a Cue its Word's Cue is kept with the
// one before, where only a pause, a sentence's end or the longest-Cue limit would part them.
export interface CueEdit {
  at: number;
  media: string | null;
  shift: number;
  start_delta: number;
  end_delta: number;
  // Its own place, the middle of its lines in output pixels (as the Caption Style's custom position,
  // kept in the frame), and its size, times the Caption Style's; null or missing: the style's.
  x?: number | null;
  y?: number | null;
  scale?: number | null;
  join: boolean;
  // The Template that put it there (a Template item), as a Word Edit's.
  template?: string | null;
}

// The furthest a Cue Edit moves its Cue or an edge (CUE_SHIFT_MAX_SECS in backend/app/candidates.py).
export const CUE_SHIFT_MAX_SECS = 10;
// The least and the most a Cue Edit scales its Cue (CUE_MIN_SCALE, CUE_MAX_SCALE in backend/app/candidates.py).
export const CUE_MIN_SCALE = 0.25;
export const CUE_MAX_SCALE = 4;

export type Highlight = "colour" | "box" | "none";
export type CaptionPosition = "auto" | "top" | "middle" | "bottom" | "custom";
export type HookPosition = "top" | "middle" | "bottom" | "custom";
// How the hook comes on or goes off: at once, fading, popping from 70%, or sliding 60 px up.
export type Animation = "none" | "fade" | "pop" | "slide";

// How captions look and are broken into lines (backend/app/styles.py). Sizes are libass's, which
// sets a font so that its Windows ascent plus descent is the size (see FontInfo).
export interface CaptionStyle {
  font: string;
  size: number;
  colour: string;
  active_colour: string;
  outline: number;
  outline_colour: string;
  // Under the text and its outline, as a Text Layer's.
  shadow: DropShadow;
  // Added after every character of a line but its last, in output pixels; may be negative.
  tracking: number;
  uppercase: boolean;
  highlight: Highlight;
  // The highlight box's padding across and down and its corners' radius, in output pixels at the
  // style's size (smaller on a line set smaller); null: 0.12, 0.08 and 0.12 of the line's size.
  padding_x: number | null;
  padding_y: number | null;
  radius: number | null;
  position: CaptionPosition;
  // The line's centre, for the custom position.
  y: number;
  // Each line's centre, at any position (the backend keeps the line in the frame); null: centred.
  x: number | null;
  // A Cue holds at most max_lines lines (1 to 3), each of at most max_chars characters and max_words
  // Words, its lines balanced; it lasts at most max_secs and ends after a pause of pause_secs.
  max_lines: number;
  max_chars: number;
  max_words: number | null;
  max_secs: number;
  pause_secs: number;
}

// One box behind all the lines, a strip behind each, or none.
export type HookShape = "block" | "strips" | "none";
export type HookAlign = "center" | "left";
export type QuotePlace = "corner" | "top";

export interface HookStyle {
  shape: HookShape;
  font: string;
  size: number;
  // 1 to 4: the hook is set smaller only when even this many lines are too wide.
  max_lines: number;
  uppercase: boolean;
  align: HookAlign;
  // Added after every character of a line but its last, in output pixels; may be negative. Not the Kicker's.
  tracking: number;
  // How far apart its lines' baselines are, in sizes.
  line_height: number;
  colour: string;
  // Of the words marked *like this*.
  emphasis_colour: string;
  // Around and under the text, in output pixels; the box has neither.
  outline: number;
  outline_colour: string;
  shadow: DropShadow;
  box_colour: string;
  box_opacity: number;
  // The box's corners, and its padding across and down, in output pixels (the padding at the style's
  // size, smaller with a hook set smaller); null: the Shape's own (backend/app/planner.py's _hook_padding).
  radius: number;
  padding_x: number | null;
  padding_y: number | null;
  // A line this wide just inside the box's edge (its padding as much wider), in output pixels; 0: none.
  border: number;
  border_colour: string;
  // A Hook Panel: the box's colour from the middle of the box down to the bottom of the frame.
  panel: boolean;
  // A badge with quote marks on the first line's box: over its corner, or centred on its top edge.
  quote: boolean;
  quote_colour: string;
  quote_place: QuotePlace;
  // The Kicker's text, and its pill.
  kicker_colour: string;
  kicker_box_colour: string;
  position: HookPosition;
  // The box's top, for the custom position.
  y: number;
  // Its middle, at any position (the backend keeps it in the frame); null: its lines centred.
  x: number | null;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
}

// Nothing, a line of text, or one of the Logos.
export type WatermarkKind = "none" | "text" | "logo";
// A corner, an edge's middle or the middle of the safe area; or custom, centred on (x, y).
export type WatermarkPosition =
  | "top_left"
  | "top"
  | "top_right"
  | "left"
  | "middle"
  | "right"
  | "bottom_left"
  | "bottom"
  | "bottom_right"
  | "custom";

// Shown over the whole Clip, under the captions and the hook.
export interface WatermarkStyle {
  kind: WatermarkKind;
  text: string;
  font: string;
  colour: string;
  // A thin black outline around the text.
  outline: boolean;
  // The Logo's id.
  logo: string | null;
  position: WatermarkPosition;
  // Its centre in output pixels, for the custom position.
  x: number;
  y: number;
  // How tall it is: the Logo's height, or the text's font size (libass's).
  size: number;
  opacity: number;
}

// An uploaded image a Watermark can show, kept as a PNG of this size.
export interface Logo {
  id: string;
  name: string;
  width: number;
  height: number;
  created: string;
}

export type MediaKind = "video" | "audio" | "image";

// A video, song or image in the Media Library (backend/app/media.py), normalized: its length (null
// for an image) and picture size (null for audio).
export interface MediaItem {
  id: string;
  kind: MediaKind;
  name: string;
  size_bytes: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  created: string;
  // A video's Media Words are transcribed in this language in every Job; null: each Job's.
  language?: string | null;
  // A video's frame rate, as it is kept (none: recorded before it was, 30).
  fps?: number | null;
}

// A built-in speaker of a speech engine (GLOSSARY.md, Voice; backend/app/voices.py).
export interface Voice {
  id: string;
  name: string;
  // Such as "Firm · female".
  detail: string;
  // The language it speaks; null for one that reads any.
  language: string | null;
}

// A speech engine set up on this Mac (backend/app/api.py's EngineInfo).
export interface VoiceEngine {
  id: string;
  label: string;
  // The service the words are sent to; null for one on this Mac.
  service: string | null;
  local: boolean;
  ready: boolean;
  takes_style: boolean;
  voices: Voice[];
}

// Kokoro's model on this Mac (backend/app/kokoro.py): absent, downloading (`done` bytes of `total`),
// ready (here) or failed (`message`). `total` is the archive's size whatever the state.
export interface KokoroInfo {
  state: "absent" | "downloading" | "ready" | "failed";
  done: number;
  total: number;
  message: string | null;
}

// The person model on this Mac (backend/app/person_model.py), which makes Background removal's Matte:
// as KokoroInfo, with its `name` and `licence` for the Inspector ("Person model (15 MB, GPL-3.0)").
export interface PersonModelInfo extends KokoroInfo {
  name: string;
  licence: string;
}

// How a Matte is coming along (backend/app/matte.py): made, being made, waiting for the person model,
// failed (its `error`, until a Retry) or not asked for; `progress` 0 to 1 over its pieces.
export interface MattePart {
  state: "ready" | "making" | "waiting" | "failed" | "missing";
  progress: number;
  error: string | null;
}

// The Matte of a saved Candidate's cut-out Segments and Overlays together, and each one's by its id.
export interface CandidateMatte extends MattePart {
  segments: Record<string, MattePart>;
  overlays?: Record<string, MattePart>;
}

export interface VoicesList {
  engines: VoiceEngine[];
  // The engine a Job in the language asked for starts with; null when none is ready.
  default: string | null;
  // Kokoro's download; null (or left out) when Kokoro isn't offered.
  kokoro?: KokoroInfo | null;
}

// A script to read aloud (GLOSSARY.md, Narration): at `speed` (0.5–2×), `pauses` seconds between its
// sentences, and `style` ("warm, unhurried") only for an engine that takes one (VoiceEngine.takes_style).
export interface NarrationRequest {
  text: string;
  engine: string;
  voice: string;
  speed?: number;
  pauses: number;
  style?: string | null;
}

// How far a Narration being made has got: its stage ("Loading the voice", "Reading", "Levelling",
// "Saving") and the sentences read, `done` of `of`.
export interface NarrationProgress {
  stage: string;
  done: number;
  of: number;
}

// A video's Media Words for a Job (backend/app/api.py's MediaWordsView): in its language (its own,
// else the Job's), their status, the error of a failure, and the Words when ready. (Their status is
// the item's, not a Segment's WordsStatus: a Segment of the video is "media" while they are "ready".)
export interface MediaWords {
  media_id: string;
  language: string;
  status: "ready" | "pending" | "failed" | "none";
  error: string | null;
  words: Word[] | null;
}

// What uses a Media Library item or a Look, as a refused delete names it: a Candidate, or a Template.
export interface MediaUse {
  kind: "candidate" | "template";
  // The Candidate's Job and the Candidate; null for a Template.
  job_id: string | null;
  candidate_id: string | null;
  // The Template's; null for a Candidate.
  template_id: string | null;
  // The Clip's title, or the Template's name.
  title: string;
}

export interface StylePreset {
  id: string;
  name: string;
  caption: CaptionStyle;
  hook: HookStyle;
  watermark: WatermarkStyle;
  // Built-in Presets can't be changed or deleted.
  builtin: boolean;
  // What each new join of its Candidates gets (pages/job/editor/joinTransition.ts); null for none, as
  // on the built-in ones. Copied, never linked.
  join_transition: JoinTransition | null;
}

// A Text Preset (GLOSSARY): a named Text Style a new Text Layer copies, never linked to it.
export interface TextPreset {
  id: string;
  name: string;
  style: TextStyle;
  // The words it is shown in on its shelf, which a Text Layer made from it starts with.
  sample: string;
  // Its shelf in the Text tab: "Mine" for the owner's, a built-in one's kind otherwise.
  category: string;
  // A built-in one's place among them.
  order: number;
  // Built-in Presets can't be changed, renamed or deleted.
  builtin: boolean;
  // The one used for new titles.
  default: boolean;
}

// Or, for a field that is a value of several fields (a shadow), those of it to replace.
export type StyleValue = string | number | boolean | null | Partial<DropShadow>;

// The fields of the Preset's styles a Candidate replaces.
export interface StyleOverrides {
  caption: Partial<Record<keyof CaptionStyle, StyleValue>>;
  hook: Partial<Record<keyof HookStyle, StyleValue>>;
  watermark: Partial<Record<keyof WatermarkStyle, StyleValue>>;
}

// The Render Plan (backend/app/planner.py), in the Canvas's pixels (its width and height) and seconds into the Clip.
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropPoint {
  at: number;
  x: number;
  y: number;
}

export interface Panel {
  area: Box;
  // The crop's size in Source pixels; `path` holds where it is from each change point on.
  crop_width: number;
  crop_height: number;
  path: CropPoint[];
  blur: boolean;
}

// "media": a Media Library video placed by its Framing; "manual": the Source placed by one by hand.
export type SceneLayout = "track" | "split" | "blur" | "passthrough" | "media" | "manual";

export interface ScenePlan {
  start: number;
  end: number;
  layout: SceneLayout;
  // Laid over one another. Under a picture, its Background's: one blurred cover, or none for a colour.
  panels: Panel[];
  // A media Segment's or a Manual Scene's: its one picture, over its panels, or over `colour` without any.
  picture: Picture | null;
  colour: string | null;
  // Or over this Media Library image (its id: a Framing's image Background, ADR 0015), covering the frame.
  image?: string | null;
  // The Framing that draws its first frame (a Manual Scene's own): what a switch to Manual copies.
  framing: Framing | null;
  // A Manual Scene of a Layout Override's: where (Timeline time) its Keyframes count from, before the
  // Scene when it shows its shot from part way in; and those past its shot's end, never reached.
  keys_from?: number | null;
  ignored?: Keys;
}

// What a Cue is known by (and a Cue Edit keys it by): the middle of its first Word on that Word's
// timeline, seconds into the Source (or, with `media`, into that Media Library item).
export interface CueKey {
  at: number;
  media: string | null;
}

// Captions shown at once (GLOSSARY: Cue). One moved at a Layout change is one of these in each place, keyed alike.
export interface Cue {
  start: number;
  end: number;
  // One under another; their Words, as captions show them, each highlighted from its start to its end.
  lines: Word[][];
  // Each line as its Words are written, with the Word Edits (not in the Caption Style's case, nor stripped).
  plain: string[];
  area: Box;
  size: number;
  key: CueKey;
  // A Cue Edit applies to it.
  edited: boolean;
  // Merged into the Cue before, it would still fit the line limits.
  joinable: boolean;
  // A pause, a sentence's end or the longest-Cue limit parts it from the Cue before: merging takes a join.
  needs_join: boolean;
  // Where a Cue Edit keeps it (seconds into the Clip: its Segment, the Cue before's end, what the Cue
  // after leaves it), and its Segment's Speed, which a Cue Edit's seconds are divided by.
  low: number;
  high: number;
  speed: number;
  // Each of its Words' middle on its timeline (the first's is `key.at`), and the `at`, as sent, of
  // the Cue Edit matched to each: the first's starts it, another's is a join keeping it in.
  word_ats: number[];
  cue_edit_ats: (number | null)[];
}

export interface HookEvent {
  lines: string[];
  start: number;
  end: number;
  // Holds all of the hook.
  area: Box;
  size: number;
  // Each line's anchor: the middle of its text and its baseline.
  anchors: [number, number][];
  // Drawn behind the lines in the box colour: one block, a strip per line, or none.
  boxes: Box[];
  // Each line's emphasised runs, as [start, end) ranges of its characters.
  emphasis: [number, number][][];
  // Above the lines; null without one.
  kicker: HookKicker | null;
  // The Quote Mark's badge; null without one.
  quote: Box | null;
  // The Hook Panel, across the frame from the boxes' middle to its bottom; null without one.
  panel: Box | null;
}

// The Kicker's text at font `size` on its pill, placed by its anchor (the middle of its text and its baseline).
export interface HookKicker {
  text: string;
  size: number;
  box: Box;
  anchor: [number, number];
}

// The Watermark in `area` for the whole Clip: the text at font `size`, centred in it, or the Logo filling it.
export interface WatermarkEvent {
  kind: WatermarkKind;
  area: Box;
  opacity: number;
  text: string;
  size: number;
  logo: string | null;
}

export type TextAlign = "center" | "left" | "right";

// What is drawn behind a Text Style's words (backend/app/candidates.py): nothing, a Block behind all
// its lines, or Strips, one behind each line, in `colour` at `opacity`, its corners `radius` round
// (at most half its height), reaching `padding_x` either side of the widest line (of each, for
// Strips) and `padding_y` above the capitals and below the descenders. Lengths in output pixels, at
// the style's size.
export interface Plate {
  shape: HookShape;
  colour: string;
  opacity: number;
  radius: number;
  padding_x: number;
  padding_y: number;
}

// A drop shadow under text (backend/app/styles.py): its letters and stroke again in `colour` at
// `opacity`, moved `distance` px towards `angle` degrees clockwise from the right (45: down and to
// the right) and blurred `blur` px (a CSS shadow's blur radius). Off at opacity 0, or with neither
// distance nor blur.
export interface DropShadow {
  colour: string;
  opacity: number;
  blur: number;
  distance: number;
  angle: number;
}

// How a Text Layer's words look (backend/app/candidates.py): its Face at `size` (libass's, as the
// captions') in `colour`, stroked `stroke_width` px (none at 0), with its shadow, over its plate (a
// Block, or Strips: one per line); its baselines `line_height` sizes apart, `tracking` px after
// each character but a line's last. Its box's least size, plate and padding and all: its words
// break into lines at `wrap_width` (0: the frame less a margin) and are centred down `fixed_height`
// (0: their own height); never set smaller.
export interface TextStyle {
  font: string;
  size: number;
  colour: string;
  stroke_width: number;
  stroke_colour: string;
  shadow: DropShadow;
  plate: Plate;
  line_height: number;
  tracking: number;
  align: TextAlign;
  wrap_width: number;
  fixed_height: number;
}

// A free text overlay of the Advanced Edit (backend/app/candidates.py): its text (lines split at
// newlines) from `start` for `secs` in Timeline time, centred by its Transform (never stretched nor
// flipped) in its Text Style. Its `keys` move its centre, scale, rotation and opacity as an
// Overlay's do (ADR 0008), its animations stacked on them.
export interface TextLayer {
  id: string;
  text: string;
  start: number;
  secs: number;
  transform: Transform;
  style: TextStyle;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
  keys: Keys;
  // The Template that put it there (a Template item, GLOSSARY.md; docs/adr/0023); none for one made by
  // hand. Edits keep it; a paste from the Clipboard drops it.
  template?: string | null;
}

// The figure a Shape draws (backend/app/candidates.py's ShapeKind, docs/adr/0011): a filled figure
// (the triangle point up, the parallelogram leaning right, the trapezoid narrower at the top), or a
// line or an arrow (its head at the right), all stroke.
export type ShapeKind = "rectangle" | "ellipse" | "triangle" | "parallelogram" | "trapezoid" | "line" | "arrow";

// How a Shape looks (backend/app/candidates.py): its figure `kind`, `width` x `height` output
// pixels before its Transform's scale (whole pixels, 2 to 4096), filled with `fill` (null: none),
// with a stroke `stroke_width` px thick (none at 0) drawn inside its width and height, its corners
// rounded `radius` times its shorter side (a rectangle's; 0.5 makes a pill) and a drop shadow as a
// Text Layer's. A fill or a stroke it has, or it is refused. Never stretched: a wider Shape is a new
// width, drawn again, its stroke and corners keeping their size. A line and an arrow are all stroke:
// `width` is their length, `stroke_width` their thickness (never 0) and `stroke_colour` their
// colour; their height and fill are kept but not used.
export interface ShapeStyle {
  kind: ShapeKind;
  width: number;
  height: number;
  fill: string | null;
  stroke_colour: string;
  stroke_width: number;
  radius: number;
  shadow: DropShadow;
}

// A figure of the Advanced Edit (backend/app/candidates.py): drawn in its Shape Style from `start`
// for `secs` in Timeline time, centred by its Transform (never stretched nor flipped), coming on and
// going off as a Text Layer does, its `keys` moving it as a Text Layer's do.
export interface Shape {
  id: string;
  start: number;
  secs: number;
  transform: Transform;
  style: ShapeStyle;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
  keys: Keys;
  // The Template that put it there (a Template item), as a Text Layer's.
  template?: string | null;
}

// What a picture layer draws (a Text Layer, a Shape): its id, its Transform and Keyframes, and its
// in/out animations.
export interface PictureLayerItem {
  id: string;
  transform: Transform;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
  keys: Keys;
}

// A picture layer as drawn (backend/app/planner.py's PictureLayer): its item `layer`, on screen from
// `start` to `end`, drawn as the picture the backend made of it (docs/adr/0010), the file `image`
// (layerPictureUrl), placed as `picture` says. `area` is what its Grips hold, and `bounds` that area
// once turned and scaled. `picture_key` names what its picture shows at any scale: its pictures of
// one key differ only in size.
export interface PictureLayerEvent<Item extends PictureLayerItem = PictureLayerItem> {
  layer: Item;
  start: number;
  end: number;
  area: Box;
  image: string;
  picture: Picture;
  bounds: Box;
  picture_key: string;
}

// A Text Layer as drawn, a picture layer: its lines at its style's size, each placed by its anchor
// (the middle of its text and its baseline), in `area`; `box` is the area when it has a Block plate.
export interface TextEvent extends PictureLayerEvent<TextLayer> {
  lines: string[];
  anchors: [number, number][];
  box: Box | null;
}

// A Shape as drawn, a picture layer: `area` is its figure's box, its Shape Style's width and height
// about its Transform's centre; its picture holds that and a little room round it.
export type ShapeEvent = PictureLayerEvent<Shape>;

// A song (or a video's sound) from the Media Library under the Clip, or with `media` null the Source's
// sound (scaled by the Clip's `source_volume`, `offset` then a time on the Source's timeline): heard
// from `start` for `secs` in Timeline time, playing `secs` × speed of its file from `offset` seconds
// into it (ADR 0016; in Reverse, backwards, as a video Overlay's sound), at `volume` (0 to 2), faded
// in and out. Its `keys` shape its volume over its length (ADR 0008), in place of `volume`; the fades
// multiply them.
// Muted (ADR 0016), it is silent and keeps them. With `duck`, a depth in dB (-30 to -1), it is
// turned down that far while speech is heard (ADR 0016); a Music Clip of the Source has none. Marked
// `speech` (ADR 0018), a song's or a video's is itself speech over its whole span, and has no `duck`.
export interface MusicClip extends Omit<Retiming, "hold"> {
  id: string;
  media: string | null;
  start: number;
  secs: number;
  offset: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  keys: Keys;
  muted?: boolean;
  duck?: number | null;
  // Left out, false: stored Music Clips aren't Speech.
  speech?: boolean;
  // The Segment whose sound was Detached onto it (ADR 0016), which Reattach finds it by.
  detached_from?: string | null;
  // Its sound's Audio Effects (ADR 0017), in order, after its Speed and before its volume, duck and
  // fades. Empty when missing.
  audio_effects?: AudioEffect[];
  // The Template that put it there (a Template item), as a Text Layer's.
  template?: string | null;
}

// How an item plays its range (docs/adr/0009): at its Speed (1 by default), its sound's pitch
// following the Speed with `pitch`, backwards from a Retimed copy with `reverse`; or, a Freeze
// frame's, its first frame held for `hold` seconds. Left out, they are 1, false, false and null.
export interface Retiming {
  speed?: number;
  pitch?: boolean;
  reverse?: boolean;
  hold?: number | null;
}

// A Music Clip (or an Overlay video's sound, `id` its item's) as heard, cut where the Clip or its
// song ends. A keyed one's `gain` is its volume Keyframes in seconds from its `start`, in place of
// `volume`; its fades multiply them. It plays (end − start) × speed of its item: with `source`, of
// the Source (`media` null), at the Clip's `source_volume` too. A Muted one (ADR 0016) isn't heard.
// A ducked one (`duck` dB) is turned down under the spans of speech that reach it (`speech_spans`),
// in seconds into the Clip, by the plan's `ducking` (ADR 0016).
export interface AudioEvent extends Omit<Retiming, "hold"> {
  media: string | null;
  source?: boolean;
  start: number;
  end: number;
  offset: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  gain: Keyframe[];
  id: string;
  muted?: boolean;
  duck?: number | null;
  speech_spans?: [number, number][];
  // Where a ducked one is turned down, ramps included, within it (the planner's ducked_stretches).
  ducked?: [number, number][];
  // A Music Clip's marked Speech (ADR 0018), as MusicClip.speech: its whole span is speech where it
  // isn't Muted.
  speech?: boolean;
  detached_from?: string | null;
  // Its item's enabled Audio Effects (ADR 0017), in order.
  audio_effects?: AudioEffect[];
}

// How a ducked sound follows speech (ADR 0016): down over `lead_secs` before a span, up over
// `release_secs` after it; spans less than `bridge_secs` apart are one.
export interface Ducking {
  lead_secs: number;
  release_secs: number;
  bridge_secs: number;
}

// Where and how a picture sits on the Canvas (backend/app/candidates.py, ADR 0007, 0022): its
// centre (x, y) in the Canvas's pixels, on the frame; `scale` times its fitted size (the largest that fits
// the frame keeping its aspect: 1 fits, 0.05 to 8); `stretch_x` and `stretch_y` on top of that (0.1
// to 10); `rotation` in degrees clockwise (-360 to 360); its flips and its opacity.
export interface Transform {
  x: number;
  y: number;
  scale: number;
  stretch_x: number;
  stretch_y: number;
  rotation: number;
  flip_h: boolean;
  flip_v: boolean;
  opacity: number;
}

// What is cut off each edge of a picture before it is fitted (backend/app/candidates.py), as
// fractions of its width and height: each 0 to 0.9, a pair leaving a tenth at least (tidyCrop).
export interface Crop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// What shows where a Framing's picture doesn't cover the frame (backend/app/candidates.py): the
// picture itself blurred, `colour` (#RRGGBB), or a Media Library image (`image`, its id) covering the
// frame (ADR 0015). The colour is kept when the kind changes; the image is dropped with its kind
// (a Background's image counts as used, so it can't be deleted).
export interface Background {
  kind: "blur" | "colour" | "image";
  colour: string;
  image?: string | null;
}

// How a picture fills the frame on its own (ADR 0007): a media Segment's video cut by its Crop and
// placed by its Transform, over its Background.
export interface Framing {
  transform: Transform;
  crop: Crop;
  background: Background;
}

// A line `width` output pixels wide (1 to 40) of `colour` along the inside of a picture's edge.
export interface Border {
  width: number;
  colour: string;
}

// A drop shadow: the picture's shape in `colour` at `opacity`, blurred `blur` output pixels (0 to
// 100, as a CSS shadow's) and moved `x` right and `y` down on the frame (-100 to 100).
export interface Shadow {
  blur: number;
  x: number;
  y: number;
  colour: string;
  opacity: number;
}

// How a Keyframe is approached from the one before it (backend/app/candidates.py, ADR 0008): a CSS
// cubic-bezier [x1, y1, x2, y2] from (0, 0) to (1, 1), its x within 0 to 1, its y -2 to 3.
export type Ease = [number, number, number, number];

// The value of one property of an item at `at` seconds from its start (in a picture's motion,
// seconds into the Clip), in the property's own units, approached from the one before by `ease`.
export interface Keyframe {
  at: number;
  value: number;
  ease: Ease;
}

// What a Keyframe sets: a picture's centre, scale, rotation and opacity, or a sound's volume.
export type KeyProperty = "x" | "y" | "scale" | "rotation" | "opacity" | "volume";

// Each keyed property's Keyframes, sorted by `at`; a property without any is left out.
export type Keys = Partial<Record<KeyProperty, Keyframe[]>>;

// A video or image from the Media Library laid over the Clip: from `start` for `secs` in Timeline
// time (a video from `offset` into it), cut by its Crop and placed by its Transform, a video's
// sound at `volume` (0, muted, by default); its corners rounded `radius` times its drawn shorter
// side (0 to 0.5), with a Border and a Shadow or none. Its `keys` move its centre, scale, rotation
// and opacity over its length, replacing those fields of its Transform, and a video's volume.
// A video's shows `secs` × speed of it from `offset` (docs/adr/0009); in Reverse its left edge shows
// `offset + secs × speed`, its right edge `offset`. It comes on and goes off as a Text Layer does.
// A video's sound may be Muted (ADR 0016), keeping its volume and Keyframes.
export interface Overlay extends Omit<Retiming, "hold">, OverlayAnimation {
  id: string;
  media: string;
  start: number;
  secs: number;
  offset: number;
  transform: Transform;
  crop: Crop;
  volume: number;
  radius: number;
  border: Border | null;
  shadow: Shadow | null;
  keys: Keys;
  muted?: boolean;
  // Its colour (ADR 0013): its picture graded before its corners, border and shadow. Neutral when missing.
  grade?: Grade;
  // A video's sound's Audio Effects (ADR 0017), as a Music Clip's; an image has none. Empty when missing.
  audio_effects?: AudioEffect[];
  // Its picture's Video Effects (ADR 0014), in order, after its Grade and before its corners, border,
  // rotation, shadow and opacity; sizes at its fitted size. Empty when missing.
  video_effects?: VideoEffect[];
  // How it is laid over what is under it (ADR 0014). Normal when missing.
  blend?: BlendMode;
  // The Template that put it there (a Template item), as a Text Layer's.
  template?: string | null;
  // Behind the Main Track (ADR 0015): on the Behind Track, over each Segment's Background and under its
  // picture. Over the Main Track when missing.
  behind?: boolean;
  // Its Background removal (ADR 0015): only its subject kept by its item's Matte, what is under it
  // showing elsewhere (times a Chroma or Luma key's alpha). Off when missing.
  background_removal?: BackgroundRemoval | null;
}

// How an Overlay is laid over what is under it (GLOSSARY.md, Blend Mode; ADR 0014): covering it by its
// alpha (Normal), or its colour mixed with what is under it by the mode, then laid by its alpha.
export type BlendMode = "normal" | "multiply" | "screen" | "add" | "lighten" | "darken";

// A span of the Adjust Track (GLOSSARY.md, Adjustment Layer; ADR 0013): its Grade laid over the Main
// Track and the Overlays from `start` for `secs` (Timeline time), mixed over the picture as it was by
// `strength` percent (0..100) times its ramp, up over `fade_in` seconds and down over `fade_out`
// (each at most half its length). Never on the Watermark, captions, Shapes, Text Layers or hook.
export interface AdjustmentLayer {
  id: string;
  start: number;
  secs: number;
  grade: Grade;
  strength: number;
  fade_in: number;
  fade_out: number;
  // Its Video Effects (ADR 0014), in order, after its Grade and mixed with it; sizes in the
  // Canvas's pixels. Empty when missing.
  video_effects?: VideoEffect[];
  // The Template that put it there (a Template item), as a Text Layer's.
  template?: string | null;
}

// An Adjustment Layer as the plan draws it: from `start` to `end` seconds into the Clip (cut at its
// end, its fades held to half of what is left), its Grade as given.
export interface AdjustmentEvent {
  id: string;
  start: number;
  end: number;
  grade: Grade;
  strength: number;
  fade_in: number;
  fade_out: number;
  // Its enabled Video Effects (ADR 0014), in order, after its Grade; sizes in the Canvas's pixels.
  video_effects?: VideoEffect[];
}

// How an Overlay comes on and goes off, as a Text Layer does (its picture only, never its sound).
// Left out, they are none, none and 300 ms.
export interface OverlayAnimation {
  animation_in?: Animation;
  animation_out?: Animation;
  animation_ms?: number;
}

// A picture as drawn (backend/app/planner.py): the pixels in `crop` of its item (`item_size`
// large) scaled to `width` x `height`, flipped, turned `rotation` degrees clockwise about `centre`,
// at `opacity`; `bounds` holds it once turned, and may go past the frame's edges. An Overlay's
// corners are rounded `radius` output pixels, and it may have a Border and a Shadow. A keyed one
// (ADR 0008) has its `motion`, the Keyframes of each keyed property in seconds into the Clip, and
// its drawn size at scale 1 (`unscaled`); its other fields are its constants' (pictureAt samples it).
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
  // Absent or empty, and null, for an unkeyed picture.
  motion?: Keys;
  unscaled?: [number, number] | null;
}

// An Overlay (`id`) as drawn: its `picture`, from `start` to `end`, coming on and going off by its
// animations; `image` for a still. A video's shows (end − start) × speed of it from `offset`
// (docs/adr/0009).
export interface OverlayEvent extends Omit<Retiming, "hold">, OverlayAnimation {
  id: string;
  media: string;
  picture: Picture;
  start: number;
  end: number;
  offset: number;
  image: boolean;
  // Its Overlay's Grade as given (ADR 0013): the preview folds it (editor/grading.ts), as the render does.
  grade?: Grade;
  // Its Overlay's enabled Video Effects (ADR 0014), in order, their sizes times its scale (as drawn).
  video_effects?: VideoEffect[];
  // Its Overlay's Blend Mode (ADR 0014). Normal when missing.
  blend?: BlendMode;
  // Its Overlay's Background removal (ADR 0015), the feather as drawn (times its scale).
  background_removal?: BackgroundRemoval | null;
}

// How one Segment gives way to the next: its stored id, with a recipe in backend/app/transitions.py and a look in pages/job/editor/transitions.ts.
export type TransitionKind =
  | "fade"
  | "fadeblack"
  | "fadewhite"
  | "fadegrays"
  | "dipcolour"
  | "dissolve"
  | "blurdissolve"
  | "slideleft"
  | "slideright"
  | "slideup"
  | "slidedown"
  | "coverleft"
  | "coverright"
  | "coverup"
  | "coverdown"
  | "whipleft"
  | "whipright"
  | "wipeleft"
  | "wiperight"
  | "wipeup"
  | "wipedown"
  | "radial"
  | "circleopen"
  | "circleclose"
  | "circlecrop"
  | "rectcrop"
  | "vertopen"
  | "horzopen"
  | "zoomin"
  | "squeezeh"
  | "squeezev"
  | "zoomblur"
  | "spin"
  | "filmburn"
  | "lightleak"
  | "glitch"
  | "rgbsplit"
  | "pixelize"
  | "hblur"
  | "distance"
  | "hlslice";

// How a Transition's sound crosses, whatever its kind: in straight lines, along quarter sines, or
// switched at its middle (pages/job/editor/transitionSound.ts).
export type TransitionSound = "linear" | "equal_power" | "cut";

// A Transition's knobs, read by the kinds that have them (pages/job/editor/transitions.ts): its
// strength (0 to 1; unset, its kind's own) and Dip to colour's colour (#RRGGBB; unset, black). Kept
// on a kind that doesn't read them. Always sent; one made by hand may leave them out.
export interface TransitionKnobs {
  strength?: number | null;
  colour?: string | null;
}

// A Transition from the Segment `after` into the next, the two overlapping by `secs` (0.1 to 3).
// Its sound is always sent; one made by hand may leave it out (linear).
export interface Transition extends TransitionKnobs {
  after: string;
  kind: TransitionKind;
  secs: number;
  sound?: TransitionSound;
  // The Template that put it there (a Template item: one at a join of its intro or outro), as a Text
  // Layer's.
  template?: string | null;
}

// A Style Preset's Join Transition (GLOSSARY): a Transition without the Segment it follows.
export type JoinTransition = Omit<Transition, "after" | "template">;

// A Transition as drawn, from `start` to `end` seconds into the Clip.
export interface TransitionEvent extends TransitionKnobs {
  kind: TransitionKind;
  start: number;
  end: number;
  sound?: TransitionSound;
}

// A Segment of a Clip cut into several, as played: the Source from `source_start` to `source_end`,
// from `start` to `end` seconds into the Clip; a Freeze frame holds its frame at `source_start`. Its
// Retiming is always sent; a plan made by hand may leave it out.
export interface SegmentPlan extends Retiming {
  start: number;
  end: number;
  source_start: number;
  source_end: number;
  // A Media Library video's instead of the Source's, its sound at `volume` (none when `silent`).
  media: string | null;
  volume: number;
  silent: boolean;
  // How many of the plan's Scenes, in order, are its.
  scenes: number;
  // A keyed video's volume Keyframes, in seconds from its start, setting its volume in place of `volume`.
  gain: Keyframe[];
  // Its Segment's id.
  id: string;
  // Its sound's linear fades from `start` and to `end` (a Transition's overlap included), fitted to it.
  fade_in: number;
  fade_out: number;
  // Its sound switched silent (ADR 0016), keeping its volume, Keyframes and fades.
  muted?: boolean;
  // Its Grade as given (ADR 0013): the preview folds it (editor/grading.ts), as the render does.
  grade?: Grade;
  // Its sound's enabled Audio Effects (ADR 0017), in order.
  audio_effects?: AudioEffect[];
  // Its frame's enabled Video Effects (ADR 0014), in order, after its Grade; sizes in the Canvas's pixels.
  video_effects?: VideoEffect[];
  // A cut-out Segment's (ADR 0015): its Background removal, the feather as drawn (times its picture's
  // scale); a Source Segment's Background in force (its own, else the picture blurred; a video's is
  // its Scene's) and what it reads of the Source's Matte (its pieces; the rest is the render's).
  background_removal?: BackgroundRemoval | null;
  background?: Background | null;
  matte?: MatteRead | null;
}

/**
 * What a picture with Background removal reads of its item's Matte (ADR 0015): its pieces, by their
 * starts in seconds (10 s each). The files, where its first frame is in them and a reversed copy are
 * filled in by the render only, so a Preview Plan has none (the preview reads `mattes` instead).
 */
export interface MatteRead {
  pieces: number[];
  files: string[];
  at: number;
  copy: string | null;
  copy_at: number;
}

export interface RenderPlan {
  start: number;
  end: number;
  source_width: number;
  source_height: number;
  fps: number;
  // The Source's own frame rate (0 when it isn't known), which its Matte's pieces have (ADR 0015).
  source_fps?: number;
  scenes: ScenePlan[];
  captions: Cue[];
  hook: HookEvent | null;
  caption_style: CaptionStyle;
  hook_style: HookStyle;
  // The Canvas (docs/adr/0022): the frame's size, and its Safe Area, in its pixels.
  width: number;
  height: number;
  safe_area: Box;
  watermark: WatermarkEvent | null;
  watermark_style: WatermarkStyle;
  // The Text Layers that show, in drawing order.
  texts: TextEvent[];
  // The Music Clips heard, under the Clip's own sound at `source_volume`.
  audio: AudioEvent[];
  source_volume: number;
  // A Clip cut into several Segments: each, in order; [] for a Clip of one range.
  segments: SegmentPlan[];
  // Laid over the Segments, in drawing order.
  overlays: OverlayEvent[];
  // Behind the Main Track (ADR 0015), in drawing order: over each Segment's Background, under its
  // picture. Missing from a plan made before them.
  behind?: OverlayEvent[];
  // Between Segments, in order.
  transitions: TransitionEvent[];
  // The Shapes that show, in drawing order, under the Text Layers.
  shapes: ShapeEvent[];
  // The Cue Edits whose Word isn't shown, which do nothing (and are kept).
  unused_cue_edits: CueEdit[];
  // The shortest a Cue Edit leaves its Cue shown, where it has room.
  cue_min_secs: number;
  // Its ducked sounds' ramps.
  ducking?: Ducking;
  // The Candidate's Grade as given (ADR 0013), over the Main Track: the preview folds it (editor/grading.ts).
  grade?: Grade;
  // Its Adjustment Layers that show, in the order applied, over the Main Track and the Overlays.
  // None in a plan from before them.
  adjustment_layers?: AdjustmentEvent[];
}

// A Word the captions are made of, as heard (in seconds into the Clip), with its middle on its
// timeline (the Source's, or with `media` its Media Library item's: what a Word Edit of it is keyed
// by) and its Word Edit.
export interface PreviewWord extends Word {
  edit: WordEdit | null;
  at: number;
  media?: string | null;
}

// Where a Segment's caption Words come from: "clip", transcribed for a Source Segment's range;
// "transcript", the episode's until it is; "media", a video's Media Words; "pending", while they are
// transcribed; "failed", when that failed (until a Retry); "off", a video's with its Captions switch
// off; "none" (a Freeze frame, Reverse, a silent video, or the Job's captions off). A Segment's, not
// its video's MediaWords status ("ready" there is "media" here).
export type WordsStatus = "clip" | "transcript" | "media" | "pending" | "failed" | "off" | "none";

/**
 * A saved Export file (a frame or a sound): its path on this Mac, its name, and the URL it downloads
 * from, with its time, since a file saved again keeps its name.
 */
export interface SavedExport {
  path: string;
  name: string;
  url: string;
}

export interface PreviewPlan {
  plan: RenderPlan;
  words: PreviewWord[];
  // "clip": transcribed for the Clip; "transcript": the episode's, until it is.
  words_source: "clip" | "transcript";
  // Each Segment's, by its id.
  words_status: Record<string, WordsStatus>;
  // Why a "failed" Segment's video failed to be transcribed, by the Segment's id.
  words_errors: Record<string, string>;
  // False while the Clip is planned as one Scene, unanalysed.
  analysed: boolean;
  // The Matte pieces its cut-out Segments and Overlays read (ADR 0015), in order: the preview draws
  // the cut from them, and the picture whole where a piece isn't served yet. None in a plan made by hand.
  mattes?: MattePiece[];
  // The reversed copies of the Matte its reversed cut-out Segments read (ADR 0015, 0009).
  matte_copies?: MatteCopy[];
}

// A reversed copy of an item's Matte (backend/app/matte.py's `Reversed`; the Source's, or the
// Media Library video `media`'s): what a reversed cut-out picture playing its range from `start` to
// `end` reads, where it is served once it is made, and seconds into it where it shows the range
// (`at`, as a Retimed copy's).
export interface MatteCopy {
  start: number;
  end: number;
  url: string;
  at: number;
  media?: string | null;
}

// A piece of an item's Matte (backend/app/matte.py; the Source's, or the Media Library item
// `media`'s), by its `start` in seconds (an image's one, 0, a PNG), and where it is served once it
// is made; with what its frames are found by (ADR 0001): the frame rate of its item's Matte (the
// Source's, or the video's own) and how long its item's pieces are.
export interface MattePiece {
  start: number;
  url: string;
  media?: string | null;
  fps: number;
  piece_secs: number;
}

export interface NewPreset {
  name: string;
  caption?: Partial<CaptionStyle>;
  hook?: Partial<HookStyle>;
  watermark?: Partial<WatermarkStyle>;
  join_transition?: JoinTransition | null;
}

// A Face (GLOSSARY): a bundled or imported font file of one weight and slant, with what its font says
// of its licence, and its measures in its units.
export interface FontInfo {
  id: string;
  label: string;
  // The name libass matches it by.
  family: string;
  // The family the picker groups it in.
  typographic_family: string;
  weight: number;
  italic: boolean;
  bundled: boolean;
  copyright: string;
  licence: string;
  licence_url: string;
  // Its font says it may not be embedded.
  restricted: boolean;
  // Its file, at a URL that changes with it.
  url: string;
  // Windows ascent plus descent: libass's font size. A browser's is the em.
  units: number;
  em: number;
  ascent: number;
  cap_height: number;
  descent: number;
}

// What importing a font file added, the Faces it holds that were there already, and its warnings.
export interface FontImported {
  faces: FontInfo[];
  existing: FontInfo[];
  warnings: string[];
}

// A piece of a Candidate's Main Track (docs/adr/0002-segments-and-timeline-time.md): the Source
// from `start` to `end`, snapped to Words; or, with `media`, a Media Library video from `start` to
// `end` seconds into it, placed by its `framing` (which only it has), its own sound at `volume`.
// A video's `keys` move its Framing's Transform and shape its volume (ADR 0008), each `at` in
// seconds from its start; the Source's have none. Its range plays in (end − start) ÷ speed on the
// Timeline (docs/adr/0009), its left edge showing `end` in Reverse; a Freeze frame holds the frame
// at `start`, silent, and its `end` is `start`. Muted (ADR 0016), its sound is silent and keeps its volume and Keyframes.
export interface ClipSegment extends Retiming {
  id: string;
  start: number;
  end: number;
  media?: string | null;
  framing?: Framing | null;
  volume?: number;
  keys?: Keys;
  // A video's Captions switch: false leaves it uncaptioned; empty means on. The Source's have none.
  captions?: boolean | null;
  // Its sound's fades in and out, 0 to 10 s each (the plan fits them to its length).
  fade_in?: number;
  fade_out?: number;
  muted?: boolean;
  // Its colour (ADR 0013): its whole frame graded before the joins. Neutral when missing.
  grade?: Grade;
  // Its sound's Audio Effects (ADR 0017), in order, after its Speed and before its volume and fades.
  // Empty when missing.
  audio_effects?: AudioEffect[];
  // Its whole frame's Video Effects (ADR 0014), in order, after its Grade and before the joins; sizes
  // in the Canvas's pixels. Empty when missing.
  video_effects?: VideoEffect[];
  // The Template that put it there (a Template item: a Segment of its intro or outro), as a Text
  // Layer's; never one of the Source.
  template?: string | null;
  // Its Background removal (ADR 0015): only its subject kept by its Matte, over its Background. Off when missing.
  background_removal?: BackgroundRemoval | null;
  // A Segment of the Source's own Background (ADR 0015), shown while it is cut out (in Blur in place of
  // its fill). The picture blurred when missing; a video's Segment has its Framing's.
  background?: Background | null;
}

// Background removal (GLOSSARY; ADR 0015): the subject kept (a person, for now), its edge softened by
// `feather` output pixels at the picture's fitted size, 0 to FEATHER_MAX.
export interface BackgroundRemoval {
  subject: "person";
  feather: number;
}

export const FEATHER_MAX = 40;
export const FEATHER_DEFAULT = 4;

// An Audio Effect applied to an item's sound (GLOSSARY: Audio Effect; ADR 0017): a catalogue
// effect's `id`, its settings by key (the server fills in each one left out with its default), and
// whether it is heard; off, it stays in the stack.
export interface AudioEffect {
  id: string;
  params: Record<string, number>;
  enabled: boolean;
}

// One of a catalogue effect's settings: a number from `min` to `max` in steps of `step`; the
// `intensity` one is the slider of the effect's row in the stack.
export interface AudioEffectSetting {
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step: number;
  unit: string;
  intensity: boolean;
  // Absent: a number. (A Video Effect's may be a colour, ColourSetting.)
  type?: "number";
}

// A Video Effect's colour setting (a key's colour, ADR 0014): `#RRGGBB`, `default` when left out.
export interface ColourSetting {
  key: string;
  label: string;
  type: "color";
  default: string;
  intensity: false;
}

// One of a Video Effect's settings: a number, as an Audio Effect's, or a colour.
export type VideoEffectSetting = AudioEffectSetting | ColourSetting;

/** Whether a Video Effect's `setting` is a colour (`#RRGGBB`) rather than a number. */
export const isColourSetting = (setting: VideoEffectSetting): setting is ColourSetting => setting.type === "color";

// An entry of the Audio Effects catalogue (backend/app/audio_effects.py), on its group's shelf at `order`.
export interface AudioEffectKind {
  id: string;
  name: string;
  group: "Clean" | "Voice" | "Tone" | "Space";
  order: number;
  description: string;
  settings: AudioEffectSetting[];
}

// A Video Effect applied to a picture (GLOSSARY: Video Effect; ADR 0014): a catalogue effect's `id`,
// its settings by key (the server fills in each one left out with its default), and whether it is
// drawn; off, it stays in the stack. An id is at most once in a stack. A colour setting's value is
// `#RRGGBB` (the server keeps it in capitals).
export interface VideoEffect {
  id: string;
  params: Record<string, number | string>;
  enabled: boolean;
}

// An entry of the Video Effects catalogue (backend/app/video_effects.py, the effects registry's video
// kind), on its category's shelf at `order`. A setting in "px" is output pixels at the picture's
// fitted size, times its scale when drawn. A Cutout effect (a key) is an Overlay's only.
export interface VideoEffectKind {
  id: string;
  kind: "video";
  name: string;
  category: "Blur" | "Distort" | "Light" | "Stylize" | "Cutout";
  order: number;
  description: string;
  settings: VideoEffectSetting[];
}

// The dials of a Grade (GLOSSARY: Adjust), in Concat's ranges, each neutral by default: temperature
// 2000–11000 K (6500 as shot), exposure ±3 EV, sharpen, fade and vignette 0–100, the rest −100–100.
export interface Adjust {
  temperature: number;
  tint: number;
  saturation: number;
  exposure: number;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  sharpen: number;
  fade: number;
  vignette: number;
}

// The colour of a picture (GLOSSARY: Grade, ADR 0013): its Adjust, then its Look (an id, or null)
// mixed over it at `intensity` percent. Constant over its item.
export interface Grade {
  adjust: Adjust;
  look: string | null;
  intensity: number;
}

// A Look a Grade's `look` names (GLOSSARY: Look; backend/app/looks.py): its Adjust values, laid over
// the Grade's own (editor/grading.ts says how); its category is its shelf in the Filters tab, and
// `order` its place.
export interface Look {
  id: string;
  name: string;
  category: string;
  order: number;
  adjust: Adjust;
  // An Imported Look's: it has a 3D table (from a .cube file), and the tables and matrix fitted to it,
  // which the preview draws in its place. A built-in Look has neither.
  has_table?: boolean;
  fit?: LookFit | null;
}

// The table per channel (R, G, B; 256 entries, 0..1) and the 3×3 matrix (rows R, G, B) fitted to an
// Imported Look's 3D table (backend/app/looks.py), drawn as a Grade's tables and matrix are.
export interface LookFit {
  tables: [number[], number[], number[]];
  matrix: [[number, number, number], [number, number, number], [number, number, number]];
}

// A range of a video to play from a Retimed copy (docs/adr/0009): backwards when `reverse`, at
// `speed` (1 by default), its pitch following the Speed with `pitch`.
export interface RetimedRange extends Omit<Retiming, "hold"> {
  start: number;
  end: number;
}

// A Retimed copy as it is coming along: its `progress` from 0 to 1, then its `url` and where in it
// the range asked for starts (`at`, seconds); or the `error` that stopped it.
export interface RetimedCopy {
  progress: number;
  url: string | null;
  at: number | null;
  error: string | null;
}

export interface Candidate {
  id: string;
  // On the Source's timeline; with several Segments, the hull of what they show.
  start: number;
  end: number;
  // The AI's assessment; null for a manual Candidate.
  predicted_score: number | null;
  hook_strength: number | null;
  emotion: string;
  reason: string;
  retention_notes: string;
  hook_text: string;
  title: string;
  descriptions: { tiktok: string; instagram: string; shorts: string };
  hashtags: string[];
  window_id: string | null;
  window_score: number | null;
  origin: "ai" | "manual";
  layout: Layout;
  // Its Canvas Aspect: everything it owns is placed in its Canvas's pixels (the Preview Plan's width and height).
  aspect: Aspect;
  // How its Manual Layout frames every Scene without an override; null for another Layout.
  framing: Framing | null;
  // Chosen for rendering.
  selected: boolean;
  // The owner has changed its bounds, hook text, layout or style.
  edited: boolean;
  preset_id: string;
  style_overrides: StyleOverrides;
  word_edits: WordEdit[];
  cue_edits: CueEdit[];
  // When the hook comes on, in seconds into the Clip, and how long it stays.
  hook_start: number;
  hook_secs: number;
  layout_overrides: LayoutOverride[];
  // A short label in a pill above the hook; "" for none.
  hook_kicker: string;
  // The Advanced Edit's, drawn in this order (the last on top).
  text_layers: TextLayer[];
  // The Advanced Edit's, drawn in this order over the captions and under the Text Layers.
  shapes: Shape[];
  // Its Music Clips, under its own sound at `source_volume` (0 to 2).
  music: MusicClip[];
  source_volume: number;
  // Its Main Track; [] (one piece, from `start` to `end`) unless the Advanced Edit has cut it.
  segments: ClipSegment[];
  // Laid over the Main Track, the last on top.
  overlays: Overlay[];
  // Between its Segments, each by the Segment it follows.
  transitions: Transition[];
  // Its own colour (ADR 0013): laid over its whole Main Track, after the Segments' Grades and the
  // Transitions, never on the Overlays. Neutral when missing.
  grade?: Grade;
  // Its Adjustment Layers (ADR 0013), applied in this order; none when missing.
  adjustment_layers?: AdjustmentLayer[];
  // Its saved state's number: each save that changes it makes the next (ADR 0003).
  revision: number;
}

// A Candidate's Main Track: its Segments, or its one range.
export const mainTrackOf = (candidate: Pick<Candidate, "start" | "end" | "segments">): ClipSegment[] =>
  candidate.segments.length ? candidate.segments : [{ id: "main", start: candidate.start, end: candidate.end }];

// The items whose sound can be saved as a WAV.
export type SoundKind = "segment" | "music" | "overlay";

// An item's Effected copy (ADR 0017): its sound before its volume, through its Audio Effects, at
// `url`; or none (`url` null) for an item without one, and `why`.
export interface EffectedCopy {
  url: string | null;
  why?: string | null;
}

// A review edit: fields left out stay as they are. The backend snaps start and end to Words.
export interface CandidateChange {
  start?: number;
  end?: number;
  hook_text?: string;
  layout?: Layout;
  // Positions are kept where they are, in pixels.
  aspect?: Aspect;
  // The Manual Layout's, needed with it and refused with another; null leaves it (dropped with Manual).
  framing?: Framing | null;
  selected?: boolean;
  preset_id?: string;
  // Replaces the Candidate's overrides as a whole.
  style_overrides?: StyleOverrides;
  // Replaces the Candidate's Word Edits as a whole.
  word_edits?: WordEdit[];
  // Replaces the Candidate's Cue Edits as a whole.
  cue_edits?: CueEdit[];
  hook_start?: number;
  hook_secs?: number;
  // Replaces the Candidate's Layout Overrides as a whole.
  layout_overrides?: LayoutOverride[];
  hook_kicker?: string;
  // Replaces the Candidate's Text Layers as a whole.
  text_layers?: TextLayer[];
  // Replaces the Candidate's Shapes as a whole.
  shapes?: Shape[];
  // Replaces the Candidate's Music Clips as a whole.
  music?: MusicClip[];
  source_volume?: number;
  // Replaces the Main Track as a whole; one Segment is kept as `start` and `end`.
  segments?: ClipSegment[];
  // Replaces the Candidate's Overlays as a whole.
  overlays?: Overlay[];
  // Replaces the Candidate's Transitions as a whole; those without a join are left out.
  transitions?: Transition[];
  // The Candidate's own Grade (ADR 0013), replaced as a whole.
  grade?: Grade;
  // Replaces the Candidate's Adjustment Layers as a whole.
  adjustment_layers?: AdjustmentLayer[];
  // The Revision the change was made from: refused (409) if the Candidate has moved past it.
  revision?: number;
}

// Which editor saves an edit, so that other editors can say who changed a Candidate.
export type EditSource = "advanced-edit" | "clip-editor";
// Who saved a Revision: an editor, the agent (MCP), a Restore, or unknown (a CLI run, an older caller);
// "original" for a Candidate as Selection (or the owner, for a manual one) made it.
export type SavedBy = EditSource | "agent" | "restore" | "unknown" | "original";

// This tab's id, sent with its edits: its own saves are then told apart from another tab's.
export const TAB_ID = crypto.randomUUID();

// An entry of a Candidate's Revision History: the last of a stretch of saves from one editor (in one
// tab), with the parts it changed since the entry before.
export interface RevisionEntry {
  revision: number;
  // null when it isn't known (a state written by another process).
  at: string | null;
  source: SavedBy;
  tab: string | null;
  parts: string[];
}

// A new Revision of one of a Job's Candidates, from its Candidate events: who saved it (`tab` for an
// editor's), and the parts it changed since the one before, as the editors name them.
export interface CandidateEvent {
  candidate: Candidate;
  source: SavedBy;
  tab: string | null;
  parts: string[];
}

export type Codec = "h264" | "hevc" | "av1";

// How a Clip is encoded (backend/app/encoding.py). The frame is 9:16, `resolution` its short side.
export interface ExportSettings {
  codec: Codec;
  resolution: 720 | 1080 | 1440 | 2160;
  // null for the Source's.
  fps: number | null;
  quality: "high" | "recommended" | "smallest";
  // A bitrate of their own, in place of the quality tier.
  bitrate: { mode: "vbr" | "cbr"; kbps: number } | null;
  // The loudness target in LUFS; null for none.
  loudness: -14 | -16 | null;
}

// Named, global Export Settings that a render uses for its whole batch.
export interface ExportPreset {
  id: string;
  name: string;
  builtin: boolean;
  order: number;
  settings: ExportSettings;
}

export interface ExportPresetList {
  // The built-in ones first.
  presets: ExportPreset[];
  // The one a render uses when none is asked for.
  default: string;
  // The codecs this Mac's ffmpeg can encode.
  available: Codec[];
}

// The formats a Candidate's sound is saved alone in: a 48 kHz 16-bit WAV, or AAC in an M4A.
export type AudioFormat = "wav" | "m4a";

// A finished render: the Candidate as it was rendered, and its files (relative to the Job's directory).
export interface RenderedClip {
  start: number;
  end: number;
  hook_text: string;
  layout: Layout;
  // Its Manual Layout's Framing, as rendered; null for another Layout (and before Manual).
  framing?: Framing | null;
  video: string;
  poster: string;
  plan: string;
  duration: number;
  size_bytes: number;
  encoder: string;
  render_secs: number;
  at: string;
  // The clip editor's edits as rendered and the styles they resolved to; null in a Clip rendered
  // before the editor.
  preset_id: string | null;
  style_overrides: StyleOverrides | null;
  word_edits: WordEdit[] | null;
  hook_start: number | null;
  hook_secs: number | null;
  layout_overrides: LayoutOverride[] | null;
  caption_style: CaptionStyle | null;
  hook_style: HookStyle | null;
  // "" in a Clip rendered before Kickers.
  hook_kicker: string;
  // null in a Clip rendered before Watermarks.
  watermark_style: WatermarkStyle | null;
  // [] in a Clip rendered before Text Layers, and before music.
  text_layers: TextLayer[];
  // [] in a Clip rendered before Shapes.
  shapes: Shape[];
  music: MusicClip[];
  source_volume: number;
  segments: ClipSegment[];
  overlays: Overlay[];
  transitions: Transition[];
  // The Candidate's Revision it was rendered from; null in a Clip rendered before Revisions.
  revision: number | null;
  // Its caption files, beside the MP4; null for a Job with captions off, and in a Clip rendered
  // before caption files.
  srt: string | null;
  vtt: string | null;
  // The Export Preset it was asked for (perhaps deleted since) and the Export Settings it was made
  // with, for display only; null in a Clip rendered before Export Presets (1080p H.264).
  export_preset_id: string | null;
  export: ExportSettings | null;
  // CBR was asked for and the encoder did VBR.
  bitrate_fallback: boolean;
  // Its Candidate's Canvas Aspect as rendered: the Clip's shape ("9:16" in a Clip rendered before aspects).
  aspect: Aspect;
}

export type ClipStatus = "queued" | "rendering" | "done" | "error";

// A caption file's format (backend/app/caption_files.py): one subtitle cue per Cue, in the Words'
// own case, with the Word Edits.
export type CaptionFormat = "srt" | "vtt";

export interface Clip {
  candidate_id: string;
  // Where its latest render request is.
  status: ClipStatus;
  requested_at: string;
  // The latest finished render; kept while it is rendered again, and when that fails.
  output: RenderedClip | null;
  error: string | null;
  // When the worker started rendering it; null unless it is rendering.
  started_at: string | null;
  // The Export Preset its latest request asked for; null in a Clip asked for before Export Presets.
  export_preset_id: string | null;
}

export interface JobDetail extends Job {
  transcript: Transcript | null;
  // Best first; null until the Job has been analyzed.
  candidates: Candidate[] | null;
  // In their Candidates' order.
  clips: Clip[];
}

// A `job` event from GET /api/jobs/{id}/events.
export interface JobProgress {
  status: JobStatus;
  stage: JobStatus | null;
  progress: number | null;
  message: string | null;
  error: string | null;
  warnings: JobWarning[];
  retry_at: string | null;
}

export interface NewJob {
  url: string;
  options: Partial<JobOptions>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // What the backend said besides its message, such as a refused delete's uses.
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

type ClerkTokenProvider = () => Promise<string | null>;
let clerkTokenProvider: ClerkTokenProvider | null = null;

export function setClerkTokenProvider(provider: ClerkTokenProvider | null): void {
  clerkTokenProvider = provider;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await send(path, init);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

// The API's answer to a request, or an ApiError with its reason for refusing it.
async function send(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const token = await clerkTokenProvider?.();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await (isLocalUrl(apiBase()) ? localFetch : fetch)(`${apiBase()}${path}`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const [message, detail] = await errorMessage(response);
    throw new ApiError(response.status, message, detail);
  }
  return response;
}

// The Candidate as it is now, when a save was refused for being made from an older Revision.
export function staleCandidate(reason: unknown): Candidate | null {
  if (!(reason instanceof ApiError) || reason.status !== 409) return null;
  const detail = reason.detail as { candidate?: Candidate } | undefined;
  return detail?.candidate ?? null;
}

// FastAPI's `detail`: a message, a list of validation errors, or an object with a message.
async function errorMessage(response: Response): Promise<[string, unknown]> {
  try {
    const { detail } = await response.json();
    return [detailMessage(detail) ?? `${response.status} ${response.statusText}`, detail];
  } catch {
    // not JSON: fall through to the status line
  }
  return [`${response.status} ${response.statusText}`, undefined];
}

function detailMessage(detail: unknown): string | null {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((error: { msg: string }) => error.msg).join("; ");
  if (detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string") return detail.message;
  return null;
}

export type SettingsProvider = "gemini" | "openai-compatible";
export interface AppSettings {
  provider: SettingsProvider;
  model: string;
  base_url: string | null;
  thinking: boolean;
  api_key_configured: boolean;
  youtube_cookies_uploaded: boolean;
  // The phone's only (its local backend; the server's model is set by its environment): the Whisper
  // model that transcribes on the phone, and those it can choose from.
  whisper_model?: string;
  whisper_models?: WhisperModelChoice[];
  // The phone's only: the speech services Narrations may be read by besides Gemini TTS (which reads
  // with the Gemini key) and Kokoro (on the phone). Never their keys: only whether each is kept.
  voices?: VoiceSettings;
}
export interface VoiceSettings {
  // An OpenAI-compatible /audio/speech service (OpenAI or another): its base URL and model.
  tts_base_url: string | null;
  tts_model: string | null;
  tts_api_key_configured: boolean;
  elevenlabs_api_key_configured: boolean;
}
// A blank or left-out key keeps the one kept; `remove_*` forgets it.
export interface VoiceSettingsUpdate {
  tts_base_url: string | null;
  tts_model: string | null;
  tts_api_key?: string | null;
  elevenlabs_api_key?: string | null;
  remove_tts_api_key?: boolean;
  remove_elevenlabs_api_key?: boolean;
}
export interface WhisperModelChoice {
  id: string;
  label: string;
  size_bytes: number;
  // Already downloaded to the phone.
  downloaded: boolean;
}
export interface AppSettingsUpdate {
  provider: SettingsProvider;
  model: string;
  base_url?: string;
  api_key?: string;
  thinking: boolean;
}

// The phone's yt-dlp (GET /system/yt-dlp): its version, or why it isn't in this build.
export interface YtDlpInfo {
  available: boolean;
  version: string | null;
  reason: string | null;
}

export interface YtDlpUpdate extends YtDlpInfo {
  status: "DONE" | "ALREADY_UP_TO_DATE";
}

export const api = {
  getSettings: () => request<AppSettings>("/settings"),
  saveSettings: (settings: AppSettingsUpdate) =>
    request<AppSettings>("/settings", { method: "PUT", body: JSON.stringify(settings) }),
  // The phone's only: the Whisper model its next transcriptions use.
  saveWhisperModel: (model: string) =>
    request<AppSettings>("/settings/whisper-model", { method: "PUT", body: JSON.stringify({ model }) }),
  // The phone's only: the speech services Narrations may be read by.
  saveVoiceSettings: (update: VoiceSettingsUpdate) =>
    request<AppSettings>("/settings/voices", { method: "PUT", body: JSON.stringify(update) }),
  uploadYoutubeCookies: (file: File) => {
    const body = new FormData();
    body.append("file", formFile(file));
    return request<AppSettings>("/settings/youtube-cookies", { method: "POST", body });
  },
  deleteYoutubeCookies: () => request<void>("/settings/youtube-cookies", { method: "DELETE" }),
  // The phone's only: the yt-dlp it downloads YouTube links with, and its update to the latest release.
  getYtDlp: () => request<YtDlpInfo>("/system/yt-dlp"),
  updateYtDlp: () => request<YtDlpUpdate>("/system/yt-dlp/update", { method: "POST", body: JSON.stringify({ channel: "stable" }) }),
  // Newest first: a page of `limit`, the one before the Job created at `before` (the last listed);
  // with `project`, only the Projects (true) or only the clipper's Jobs (false).
  listJobs: (page: { limit: number; before?: string; project?: boolean }) => {
    const query = new URLSearchParams({ limit: String(page.limit) });
    if (page.before) query.set("before", page.before);
    if (page.project !== undefined) query.set("project", String(page.project));
    return request<Job[]>(`/jobs?${query}`);
  },
  getJob: (id: string) => request<JobDetail>(`/jobs/${id}`),
  // This machine; null where the Jobs' documents are files on it, and so are all their media.
  machine: () => request<Machine | null>("/machine"),
  createJob: (job: NewJob) => request<Job>("/jobs", { method: "POST", body: JSON.stringify(job) }),
  retryJob: (id: string) => request<Job>(`/jobs/${id}/retry`, { method: "POST" }),
  // Stop a Job on its way to review (a running stage stops soon after), and queue a stopped one again.
  stopJob: (id: string) => request<Job>(`/jobs/${id}/stop`, { method: "POST" }),
  continueJob: (id: string) => request<Job>(`/jobs/${id}/continue`, { method: "POST" }),
  deleteJob: (id: string) => request<void>(`/jobs/${id}`, { method: "DELETE" }),
  // Rejects with the backend's message (507) when an upload this size wouldn't fit on the disk.
  checkUpload: (size: number) => request<void>(`/jobs/upload/check?size=${size}`),
  updateCandidate: (jobId: string, id: string, change: CandidateChange, source: EditSource) =>
    request<Candidate>(`/jobs/${jobId}/candidates/${id}`, {
      method: "PATCH",
      body: JSON.stringify(change),
      headers: { "X-Edit-Source": source, "X-Edit-Tab": TAB_ID },
    }),
  // The Candidate's Revision History, newest first.
  listRevisions: (jobId: string, id: string) =>
    request<{ revisions: RevisionEntry[] }>(`/jobs/${jobId}/candidates/${id}/revisions`).then((answer) => answer.revisions),
  // Saves the Candidate as it was at Revision `restore`, as its next Revision; refused (409) when it
  // has moved past `revision`.
  restoreRevision: (jobId: string, id: string, restore: number, revision: number, source: EditSource) =>
    request<Candidate>(`/jobs/${jobId}/candidates/${id}/revisions/${restore}/restore`, {
      method: "POST",
      body: JSON.stringify({ revision }),
      headers: { "X-Edit-Source": source, "X-Edit-Tab": TAB_ID },
    }),
  addCandidate: (jobId: string, range: { start: number; end: number }) =>
    request<Candidate>(`/jobs/${jobId}/candidates`, { method: "POST", body: JSON.stringify(range) }),
  // Queues Clips of the given Candidates, or of the selected ones, with an Export Preset (the
  // default without one); answers with the Job's Clips.
  render: (jobId: string, candidateIds?: string[], exportPresetId?: string) =>
    request<Clip[]>(`/jobs/${jobId}/render`, {
      method: "POST",
      body: JSON.stringify({ candidate_ids: candidateIds, export_preset_id: exportPresetId }),
    }),
  listExportPresets: () => request<ExportPresetList>("/export-presets"),
  // The owner's Export Presets: a built-in one is refused (409) a change or a delete.
  createExportPreset: (name: string, settings: ExportSettings) =>
    request<ExportPreset>("/export-presets", { method: "POST", body: JSON.stringify({ name, settings }) }),
  changeExportPreset: (id: string, name: string, settings: ExportSettings) =>
    request<ExportPreset>(`/export-presets/${id}`, { method: "PUT", body: JSON.stringify({ name, settings }) }),
  deleteExportPreset: (id: string) => request<void>(`/export-presets/${id}`, { method: "DELETE" }),
  useExportPresetAsDefault: (id: string) =>
    request<ExportPreset>("/export-presets/default", { method: "PUT", body: JSON.stringify({ preset_id: id }) }),
  // The bytes Clips `secs` long in all come to as `settings` say, at the Source's frame rate `fps`
  // when they keep it, of the Canvas Aspect `aspect`: the formula is the backend's alone.
  estimateExport: (settings: ExportSettings, secs: number, fps: number, aspect: Aspect = "9:16") =>
    request<{ bytes: number }>("/export-presets/estimate", { method: "POST", body: JSON.stringify({ settings, secs, fps, aspect }) }).then(
      (answer) => answer.bytes,
    ),
  // The Candidate's sound alone, at the Export Preset's loudness (the default's when left out).
  saveAudio: (jobId: string, candidateId: string, format: AudioFormat, exportPresetId?: string) =>
    request<SavedExport>(`/jobs/${jobId}/candidates/${candidateId}/audio`, {
      method: "POST",
      body: JSON.stringify({ format, export_preset_id: exportPresetId }),
    }),
  listClips: (jobId: string) => request<Clip[]>(`/jobs/${jobId}/clips`),
  listFonts: () => request<FontInfo[]>("/fonts"),
  importFont: (file: File) => {
    const form = new FormData();
    form.append("file", formFile(file));
    return request<FontImported>("/fonts", { method: "POST", body: form });
  },
  // The Candidate's Render Plan, or that of an unsaved draft of its edits.
  previewPlan: (jobId: string, id: string, draft?: CandidateChange, signal?: AbortSignal) =>
    request<PreviewPlan>(`/jobs/${jobId}/candidates/${id}/preview-plan`, {
      method: "POST",
      body: draft ? JSON.stringify(draft) : undefined,
      signal,
    }),
  // The frame at `at` (Timeline time) as the render draws it, of the Candidate or of an unsaved
  // draft, at an Export Preset's size (the default's), saved as a PNG in the Job (an Export file).
  saveFrame: (jobId: string, id: string, frame: { at: number; draft?: CandidateChange; export_preset_id?: string }) =>
    request<SavedExport>(`/jobs/${jobId}/candidates/${id}/frame`, { method: "POST", body: JSON.stringify(frame) }),
  // Compare render: the frame at `at` (Timeline time) as the render draws it at its Canvas's size, of the
  // Candidate or of an unsaved draft, as a PNG; never kept in the Job.
  compareFrame: (jobId: string, id: string, frame: { at: number; draft?: CandidateChange }, signal?: AbortSignal) =>
    send(`/jobs/${jobId}/candidates/${id}/compare-frame`, { method: "POST", body: JSON.stringify(frame), signal }).then((response) =>
      response.blob(),
    ),
  // Save sound as WAV: the sound of the Candidate's item of `kind`, alone as heard in the Clip, from an
  // unsaved draft of its edits; the WAV, and the Content-Disposition that names the file.
  saveSound: async (jobId: string, id: string, kind: SoundKind, item: string, draft: CandidateChange) => {
    const response = await send(`/jobs/${jobId}/candidates/${id}/sound/${kind}/${encodeURIComponent(item)}`, {
      method: "POST",
      body: JSON.stringify(draft),
    });
    return { wav: await response.blob(), disposition: response.headers.get("Content-Disposition") };
  },
  // The Effected copy of the Candidate's item of `kind` as an unsaved draft of its edits has it: made
  // (or waited for while it is made) before it answers.
  effectedCopy: (jobId: string, id: string, kind: SoundKind, item: string, draft: CandidateChange | null, signal?: AbortSignal) =>
    request<EffectedCopy>(`/jobs/${jobId}/candidates/${id}/effected/${kind}/${encodeURIComponent(item)}`, {
      method: "POST",
      body: draft ? JSON.stringify(draft) : undefined,
      signal,
    }),
  prepareCandidate: (jobId: string, id: string) =>
    request<Job>(`/jobs/${jobId}/candidates/${id}/prepare`, { method: "POST" }),
  // The Candidate's captions as an SRT or VTT file, from its saved state, without a render. Rejects
  // (409) for a Job with captions off, and while a captioned Segment's Words are still being transcribed.
  captionFile: (jobId: string, id: string, format: CaptionFormat) =>
    send(`/jobs/${jobId}/candidates/${id}/captions/${format}`).then((response) => response.text()),
  listPresets: () => request<StylePreset[]>("/presets"),
  createPreset: (preset: NewPreset) => request<StylePreset>("/presets", { method: "POST", body: JSON.stringify(preset) }),
  updatePreset: (id: string, preset: NewPreset) =>
    request<StylePreset>(`/presets/${id}`, { method: "PUT", body: JSON.stringify(preset) }),
  deletePreset: (id: string) => request<void>(`/presets/${id}`, { method: "DELETE" }),
  listTextPresets: () => request<TextPreset[]>("/text-presets"),
  listTemplates: () => request<TemplateInfo[]>("/templates"),
  // What a Template saved from a Candidate (as its draft edits would make it) would hold, with each
  // layer's Anchor guessed; nothing saved.
  captureTemplate: (capture: Omit<TemplateSave, "name" | "poster_at">) =>
    request<CapturedTemplate>("/templates/capture", { method: "POST", body: JSON.stringify(capture) }),
  // A new Template; or with `over`, saved over that one, which keeps its id (and its default status).
  saveTemplate: (template: TemplateSave, over?: string | null) =>
    over
      ? request<SavedTemplate>(`/templates/${over}`, { method: "PUT", body: JSON.stringify(template) })
      : request<SavedTemplate>("/templates", { method: "POST", body: JSON.stringify(template) }),
  renameTemplate: (id: string, name: string) =>
    request<Template>(`/templates/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteTemplate: (id: string) => request<void>(`/templates/${id}`, { method: "DELETE" }),
  // Make a Template the default for new Jobs, or with null, have none.
  useTemplateAsDefault: (templateId: string | null) =>
    request<{ template_id: string | null }>("/templates/default", { method: "PUT", body: JSON.stringify({ template_id: templateId }) }),
  // Applies a Template (null: "No Template", taking Template items off) to these Candidates, all of
  // them or none (409 unless the Job is in review or rendering); with dry_run, nothing is saved.
  applyTemplate: (jobId: string, body: { template_id: string | null; candidate_ids: string[]; dry_run: boolean }) =>
    request<{ candidates: AppliedTemplate[] }>(`/jobs/${jobId}/templates/apply`, { method: "POST", body: JSON.stringify(body) }),
  // Every Audio Effect an item's stack can name, by group and order.
  listAudioEffects: () => request<AudioEffectKind[]>("/audio-effects"),
  listVideoEffects: () => request<VideoEffectKind[]>("/video-effects"),
  // The starred Video and Audio Effects' ids, one list for every Job; a PUT replaces it.
  listStarredEffects: () => request<string[]>("/starred-effects"),
  setStarredEffects: (ids: string[]) => request<string[]>("/starred-effects", { method: "PUT", body: JSON.stringify(ids) }),
  // Every Look, by its order.
  listLooks: () => request<Look[]>("/looks"),
  // A .cube file (a 3D table, 2 to 65 a side) as a new Imported Look; rejects naming its bad line.
  importLook: (file: File) => {
    const form = new FormData();
    form.append("file", formFile(file));
    return request<Look>("/looks", { method: "POST", body: form });
  },
  // Rejects with an ApiError of 409, saying which clips' grades use it, while any does.
  deleteLook: (id: string) => request<void>(`/looks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  createTextPreset: (name: string, style: TextStyle) =>
    request<TextPreset>("/text-presets", { method: "POST", body: JSON.stringify({ name, style }) }),
  // One of the owner's renamed, or given another style.
  changeTextPreset: (id: string, change: { name?: string; style?: TextStyle }) =>
    request<TextPreset>(`/text-presets/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
  deleteTextPreset: (id: string) => request<void>(`/text-presets/${id}`, { method: "DELETE" }),
  useTextPresetForNewTitles: (id: string) =>
    request<TextPreset>("/text-presets/default", { method: "PUT", body: JSON.stringify({ id }) }),
  listLogos: () => request<Logo[]>("/logos"),
  // A PNG, JPEG or WebP image of 5 MB at most; rejects with the backend's message otherwise.
  uploadLogo: (file: File) => {
    const form = new FormData();
    form.append("file", formFile(file));
    return request<Logo>("/logos", { method: "POST", body: form });
  },
  deleteLogo: (id: string) => request<void>(`/logos/${id}`, { method: "DELETE" }),
  listMedia: () => request<MediaItem[]>("/media"),
  // A video's language for its Media Words, in every Job (null: each Job's).
  setMediaLanguage: (id: string, language: string | null) =>
    request<MediaItem>(`/media/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ language }) }),
  // Retry a video's Media Words for the Job, or with `again`, transcribe them again.
  transcribeMediaWords: (jobId: string, mediaId: string, again = false) =>
    request<MediaWords>(`/jobs/${encodeURIComponent(jobId)}/media/${encodeURIComponent(mediaId)}/words`, {
      method: "POST",
      body: JSON.stringify({ again }),
    }),
  // Asks for the preview Retimed copy of a video's range (made in the background), and how it is coming along: poll it until it has a `url`.
  retimedCopy: (mediaId: string, range: RetimedRange, signal?: AbortSignal) =>
    request<RetimedCopy>(`/media/${encodeURIComponent(mediaId)}/retimed`, { method: "POST", body: JSON.stringify(range), signal }),
  // The same, of a range of the Job's Source.
  sourceRetimedCopy: (jobId: string, range: RetimedRange, signal?: AbortSignal) =>
    request<RetimedCopy>(`/jobs/${encodeURIComponent(jobId)}/retimed`, { method: "POST", body: JSON.stringify(range), signal }),
  // Rejects with an ApiError of 409 whose detail lists the clips using it.
  deleteMedia: (id: string) => request<void>(`/media/${id}`, { method: "DELETE" }),
  // The speech engines and their Voices, and the default engine for a Job in `language`.
  listVoices: (language?: string) => request<VoicesList>(`/voices${language ? `?language=${encodeURIComponent(language)}` : ""}`),
  // Starts downloading Kokoro's model in the background (nothing when it is here or downloading); its
  // progress is in listVoices' `kokoro`.
  downloadKokoro: () => request<KokoroInfo>("/voices/kokoro/download", { method: "POST" }),
  // Cancels the download, what it fetched kept for the next.
  cancelKokoroDownload: () => request<void>("/voices/kokoro/download", { method: "DELETE" }),
  // Removes Kokoro's model from this Mac. Rejects with a 409 while a Narration or sample is being made.
  removeKokoro: () => request<void>("/voices/kokoro", { method: "DELETE" }),
  // The person model's state, polled while it downloads.
  personModel: () => request<PersonModelInfo>("/models/person"),
  // Starts downloading the person model in the background (nothing when it is here or downloading).
  downloadPersonModel: () => request<PersonModelInfo>("/models/person/download", { method: "POST" }),
  // Cancels the download, what it fetched kept for the next.
  cancelPersonModelDownload: () => request<void>("/models/person/download", { method: "DELETE" }),
  // Removes the person model from this Mac. Rejects with a 409 while it is being downloaded.
  removePersonModel: () => request<void>("/models/person", { method: "DELETE" }),
  // How the saved Candidate's Matte is coming along, its missing pieces asked for; with `retry`, its
  // failed pieces made again. Polled by the Remove background section.
  candidateMatte: (jobId: string, candidateId: string, retry = false) =>
    request<CandidateMatte>(`/jobs/${jobId}/candidates/${candidateId}/matte`, { method: "POST", body: JSON.stringify({ retry }) }),
  // A Narration started: its id, whose events tell its outcome (narrationEventsUrl). Rejects with a 409
  // while another is being made, a 422 for a script, engine or Voice that can't be narrated.
  startNarration: (body: NarrationRequest) =>
    request<{ id: string }>("/narrations", { method: "POST", body: JSON.stringify(body) }).then((answer) => answer.id),
  // Cancels a Narration being made: it stops before its next sentence and leaves nothing. Rejects with a
  // 409 when it has ended already.
  cancelNarration: (id: string) => request<void>(`/narrations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  // A Voice reading a fixed sentence in `language` (a WAV), made once and kept on this Mac. Rejects with
  // a 409 while a Narration or another sample is being made, a 422 for an engine that isn't ready.
  voiceSample: (engine: string, voice: string, language: string) =>
    send(`/voices/${encodeURIComponent(engine)}/${encodeURIComponent(voice)}/sample?lang=${encodeURIComponent(language)}`).then((response) =>
      response.blob(),
    ),
  // The Agent Providers and whether each is ready (backend/app/agent/routes.py). Never carries a key.
  listAgentProviders: () => request<AgentProviderListing[]>("/agent/providers"),
  // Saves an API provider's key, base URL or model; a field left out keeps what was saved. Rejects with
  // a 404 for an unknown provider, a 400 for an ACP one or a base URL that can't be changed.
  saveAgentCredential: (providerId: string, credential: AgentCredentialUpdate) =>
    request<AgentProviderListing>(`/agent/credentials/${encodeURIComponent(providerId)}`, {
      method: "PUT",
      body: JSON.stringify(credential),
    }),
  // Forgets what was saved for an API provider: its key comes from the backend's .env again, if there.
  deleteAgentCredential: (providerId: string) =>
    request<void>(`/agent/credentials/${encodeURIComponent(providerId)}`, { method: "DELETE" }),
  // Signs an ACP provider in: the browser opens on the backend's Mac, or the answer names a command to
  // run in a terminal. Rejects with a 400 for an agent that isn't installed, a 502 when it can't start
  // a sign-in.
  loginAgentProvider: (providerId: string) =>
    request<AgentLogin>(`/agent/providers/${encodeURIComponent(providerId)}/login`, { method: "POST" }),
  // The models an ACP agent offers and the one it runs, read from a session it opens unprompted the
  // first time. Rejects with a 400 for an API provider or an agent not installed, a 502 for one that
  // won't open a session (it isn't signed in).
  agentProviderModels: (providerId: string) => request<AgentModels>(`/agent/providers/${encodeURIComponent(providerId)}/models`),
  // Starts an Agent Turn on the Candidate from this tab: its id, whose events come on agentEventsUrl.
  // Rejects with a 409 while this tab's turn runs, a 400 for a provider that isn't ready.
  sendAgentTurn: (jobId: string, candidateId: string, body: AgentTurnRequest) =>
    request<{ turn: string }>(`${agentPath(jobId, candidateId)}/turns`, { method: "POST", body: JSON.stringify(body) }).then(
      (answer) => answer.turn,
    ),
  // Stops the tab's turn, if one runs: it ends with what it had done so far.
  cancelAgentTurn: (jobId: string, candidateId: string, tab: string) =>
    request<void>(`${agentPath(jobId, candidateId)}/cancel`, { method: "POST", body: JSON.stringify({ tab }) }),
  // An Agent Thread's finished Agent Turns, oldest first: the newest Thread's when none is named. Rejects
  // with a 404 for a Thread the Candidate hasn't got.
  agentTranscript: (jobId: string, candidateId: string, thread?: string | null) =>
    request<AgentTranscriptTurn[]>(`${agentPath(jobId, candidateId)}/transcript${thread ? `?thread=${encodeURIComponent(thread)}` : ""}`),
  // The Candidate's Agent Threads, the most recently used first; never none (one is made).
  agentThreads: (jobId: string, candidateId: string) => request<AgentThread[]>(`${agentPath(jobId, candidateId)}/threads`),
  // A new Agent Thread, titled "New chat" until its first turn finishes.
  createAgentThread: (jobId: string, candidateId: string) => request<AgentThread>(`${agentPath(jobId, candidateId)}/threads`, { method: "POST" }),
  renameAgentThread: (jobId: string, candidateId: string, thread: string, title: string) =>
    request<AgentThread>(`${agentPath(jobId, candidateId)}/threads/${encodeURIComponent(thread)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),
  // Forgets the Thread and its turns (not the Revisions they saved). Rejects with a 409 while a turn runs in it.
  deleteAgentThread: (jobId: string, candidateId: string, thread: string) =>
    request<void>(`${agentPath(jobId, candidateId)}/threads/${encodeURIComponent(thread)}`, { method: "DELETE" }),
  // Undoes a finished Agent Turn (ADR 0028): `revert` restores the Revision before it, `restore` its
  // last. Either is a Restore, saved as the Candidate's next Revision; 409 for a turn that saved nothing.
  undoAgentTurn: (jobId: string, candidateId: string, turn: string, how: AgentTurnUndo, source: EditSource) =>
    request<Candidate>(`${agentPath(jobId, candidateId)}/turns/${encodeURIComponent(turn)}/${how}`, {
      method: "POST",
      headers: { "X-Edit-Source": source, "X-Edit-Tab": TAB_ID },
    }),
};

export type AgentTurnUndo = "revert" | "restore";

const agentPath = (jobId: string, candidateId: string) =>
  `/jobs/${encodeURIComponent(jobId)}/candidates/${encodeURIComponent(candidateId)}/agent`;

// An image sent to the Agent with a message, by the id the chat keeps it under: its chip's thumbnail.
export const agentAttachmentUrl = (jobId: string, candidateId: string, id: string) =>
  `${API()}${agentPath(jobId, candidateId)}/attachments/${encodeURIComponent(id)}`;

// `ready` with the turns running now (`{running: {tab: turn}}`), then each AgentEvent named by its type.
export const agentEventsUrl = (jobId: string, candidateId: string) => `${API()}${agentPath(jobId, candidateId)}/events`;

// What signing an ACP provider in asks of the owner: a command to run in a terminal, or a note.
// (backend/app/agent/routes.py's LoginStarted: `login: "acp"` opened the browser on the backend's Mac.)
export interface AgentLogin {
  provider: string;
  login: "acp" | "terminal";
  command: string[] | null;
  message: string;
}

export interface AgentTurnRequest {
  provider: string;
  // Else the provider's saved or default model.
  model?: string;
  prompt: string;
  tab: string;
  // The Agent Thread it goes to; else the newest.
  thread?: string;
  // What goes with the prompt, at most 6.
  attachments?: AgentAttachment[];
}

// An Agent Attachment as a turn request sends it (backend/app/agent/attachments.py): a picture the
// model sees, in base64, at most 5 MB decoded; a text file's text, at most 50 KB; another Candidate of
// the Job, as a style reference; or the Channel Profile, once.
export type AgentAttachment =
  | { kind: "image"; name: string; media_type: AgentImageType; data: string }
  | { kind: "text"; name: string; text: string }
  | { kind: "candidate"; candidate_id: string }
  | { kind: "channel_profile" };

export type AgentImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

// What the chat keeps of an Agent Attachment, for its chip: an image's id names its picture.
export interface AgentSentAttachment {
  kind: string;
  name: string;
  id?: string | null;
}

// One chat of a Candidate with the Agent (backend/app/agent/transcript_store.py).
export interface AgentThread {
  id: string;
  title: string;
  created_at: string;
  // When its last turn finished, or it was made.
  updated_at: string;
}

// Why an Agent Turn ended (backend/app/agent/events.py).
export type AgentStop = "end_turn" | "step_limit" | "cancelled" | "error";

// What an Agent Turn tells the editor as it runs, on agentEventsUrl.
export type AgentEvent =
  | {
      type: "turn_started";
      turn: string;
      tab: string;
      thread: string;
      provider: string;
      model: string | null;
      prompt: string;
      attachments?: AgentSentAttachment[];
    }
  | { type: "text"; turn: string; delta: string }
  | { type: "thought"; turn: string; delta: string }
  // `tool` comes without any `mcp__…__` prefix. `input` and `output` are JSON or text, cut to 4096
  // characters; a finish carries the input when an ACP agent sent it only then.
  | { type: "tool_started"; turn: string; call: string; tool: string; summary: string; input?: string | null }
  | {
      type: "tool_finished";
      turn: string;
      call: string;
      ok: boolean;
      error?: string | null;
      revision?: number | null;
      output?: string | null;
      input?: string | null;
      // A show_ui call's Agent UI, its output parsed (backend/app/agent/ui_spec.py).
      ui?: AgentUi | null;
    }
  | { type: "turn_finished"; turn: string; stop: AgentStop; first_revision?: number | null; last_revision?: number | null }
  | { type: "error"; turn?: string | null; message: string };

// What the Agent shows in the chat through show_ui (backend/app/agent/ui_spec.py, ADR 0031): a spec
// the Agent tab draws as a component. Fields left out are absent, not null.
export type AgentUi =
  | { kind: "choices"; title?: string; options: { label: string; prompt: string; detail?: string }[] }
  // The Candidate as the editor holds it; `frame` is a path save_frame returned, shown as its picture.
  | { kind: "candidate"; note?: string; frame?: string }
  | { kind: "table"; title?: string; columns: string[]; rows: (string | number)[][] }
  | { kind: "key_values"; title?: string; items: { label: string; value: string | number }[] }
  | {
      kind: "callout";
      tone: "info" | "success" | "warning" | "danger";
      title?: string;
      body: string;
      checklist?: { text: string; done: boolean }[];
    };

// A part of a turn: a run of text or of thought, or a tool call (ok null while it runs), with what it
// was given and gave back (none in a chat kept before they were), and a show_ui call's Agent UI.
export type AgentTurnPart =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | {
      type: "tool";
      call: string;
      tool: string;
      summary: string;
      ok: boolean | null;
      error: string | null;
      revision: number | null;
      input?: string | null;
      output?: string | null;
      ui?: AgentUi | null;
    };

// A finished turn of an Agent Thread (backend/app/agent/transcript_store.py).
export interface AgentTranscriptTurn {
  id: string;
  provider: string;
  model: string | null;
  prompt: string;
  // None in a chat kept before Agent Attachments.
  attachments?: AgentSentAttachment[];
  parts: AgentTurnPart[];
  first_revision: number | null;
  last_revision: number | null;
  stop: AgentStop;
  started_at: string;
}

// A coding agent the backend launches over the Agent Client Protocol (backend/app/agent/providers.py).
export interface AcpAgentProvider {
  kind: "acp";
  id: string;
  label: string;
  command: string[];
  // Run through `npx -y` when `command` isn't installed but npx is.
  npx_package: string | null;
  install_hint: string;
  // Signed in through ACP, or by running `login_command` in a terminal.
  login: "acp" | "terminal";
  login_command: string[] | null;
  docs_url: string;
  // Shown in its setup, such as Antigravity's terms note.
  warning: string | null;
  // What to do before its first turn, such as choosing Antigravity's sign-in in its own settings.
  setup_note: string | null;
}

// A model the backend's own tool loop calls over its API.
export interface ApiAgentProvider {
  kind: "api";
  id: string;
  label: string;
  base_url: string;
  base_url_editable: boolean;
  models: string[];
  default_model: string | null;
  // The .env names its key is read from when none is saved.
  key_env: string[];
  docs_url: string;
  // Whether its models take images with a message (an ACP agent says so only once it runs).
  sees_images: boolean;
}

export type AgentProvider = AcpAgentProvider | ApiAgentProvider;

// Whether a provider can run an Agent Turn now. ACP fields are null for an API provider, and the other way round.
export interface ProviderStatus {
  id: string;
  ready: boolean;
  installed: boolean | null;
  // The command it would be launched with, the npx fallback included.
  command: string[] | null;
  version: string | null;
  login: "unknown" | "signed_in" | "signed_out" | null;
  has_key: boolean | null;
  key_source: "saved" | "env" | null;
  base_url: string | null;
  model: string | null;
}

// The models an ACP agent offers to switch between (backend/app/agent/acp_client.py), by id.
export interface AgentModels {
  models: { id: string; name: string }[];
  current: string | null;
}

export interface AgentProviderListing {
  provider: AgentProvider;
  status: ProviderStatus;
}

export interface AgentCredentialUpdate {
  api_key?: string;
  // Only for a provider whose base_url_editable is true.
  base_url?: string;
  model?: string;
}

export const logoUrl = (id: string) => `${API()}/logos/${encodeURIComponent(id)}`;
// A picture layer's picture (a Text Layer's or a Shape's), by the name its event gives: never stale.
export const layerPictureUrl = (jobId: string, name: string) => `${API()}/jobs/${encodeURIComponent(jobId)}/texts/${encodeURIComponent(name)}`;
// A Media Library item's normalized file, a video's small copy for the preview, and its still.
export const mediaItemUrl = (id: string) => `${API()}/media/${encodeURIComponent(id)}`;
export const mediaProxyUrl = (id: string) => `${API()}/media/${encodeURIComponent(id)}/proxy`;
export const mediaThumbnailUrl = (id: string) => `${API()}/media/${encodeURIComponent(id)}/thumbnail`;
// A video's Filmstrip chunk from `start` seconds, a multiple of 30 (docs/adr/0005-timeline-media-is-derived-per-chunk.md).
export const mediaFilmstripUrl = (id: string, start: number) => `${API()}/media/${encodeURIComponent(id)}/filmstrip/v1/${start}.jpg`;
// A video's or a song's Peaks chunk from `start` seconds, likewise.
export const mediaPeaksUrl = (id: string, start: number) => `${API()}/media/${encodeURIComponent(id)}/peaks/v1/${start}.peaks`;

// A file from the Job's directory (such as "clips/<id>.mp4"), served with range support for the
// player. `version` tells a file rendered again from the one the browser has cached.
export const mediaUrl = (jobId: string, file: string, version?: string) =>
  `${ORIGIN()}/media/${jobId}/${file.split("/").map(encodeURIComponent).join("/")}` +
  (version ? `?v=${encodeURIComponent(version)}` : "");

// A still of the Source where a Candidate starts. Its range is in the URL, so a trim fetches the new
// still rather than the cached one.
export const candidateThumbnailUrl = (jobId: string, candidate: Pick<Candidate, "id" | "start" | "end">) =>
  `${API()}/jobs/${jobId}/candidates/${candidate.id}/thumbnail?v=${candidate.start}-${candidate.end}`;

// A Filmstrip chunk of the Job's Source from `start` seconds, a multiple of 30, made when first asked for.
export const jobFilmstripUrl = (jobId: string, start: number) => `${API()}/jobs/${encodeURIComponent(jobId)}/filmstrip/v1/${start}.jpg`;
// A Peaks chunk of the Job's Source from `start` seconds, likewise.
export const jobPeaksUrl = (jobId: string, start: number) => `${API()}/jobs/${encodeURIComponent(jobId)}/peaks/v1/${start}.peaks`;

export interface UploadProgress {
  loaded: number;
  total: number;
}

/**
 * Create a Job from a master file, streamed to the backend as multipart/form-data. XHR rather than
 * fetch, because only XHR reports upload progress. `abort()` cancels the upload, which then rejects
 * with an AbortError; the backend keeps nothing of it. With `project`, the Job is a Project.
 */
export function uploadJob(
  file: File,
  options: Partial<JobOptions>,
  onProgress: (progress: UploadProgress) => void,
  project?: Project,
): { done: Promise<Job>; abort: () => void } {
  const xhr = (isLocalUrl(apiBase()) ? new LocalXhr() : new XMLHttpRequest()) as XMLHttpRequest;
  const done = new Promise<Job>((resolve, reject) => {
    xhr.upload.onprogress = (event) => onProgress({ loaded: event.loaded, total: event.total || file.size });
    xhr.onload = () => {
      let body: { detail?: unknown } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON: fall through to the status line
      }
      if (xhr.status === 201 && body) return resolve(body as Job);
      const detail = body?.detail;
      const message =
        typeof detail === "string"
          ? detail
          : Array.isArray(detail)
            ? detail.map((error: { msg: string }) => error.msg).join("; ")
            : `${xhr.status} ${xhr.statusText}`;
      reject(new ApiError(xhr.status, message));
    };
    xhr.onerror = () => reject(new ApiError(0, "The upload stopped: the connection to AI Clipper was lost."));
    xhr.onabort = () => reject(abortError("The upload was cancelled"));
  });
  const form = new FormData();
  // The options go first: the backend checks them before it stores any of the file.
  form.append("options", JSON.stringify(options));
  if (project) form.append("project", JSON.stringify(project));
  form.append("file", file as unknown as Blob);
  void sendAuthorized(xhr, "/jobs/upload", form);
  return { done, abort: () => xhr.abort() };
}

export const jobEventsUrl = (id: string) => `${API()}/jobs/${id}/events`;
export const candidateEventsUrl = (id: string) => `${API()}/jobs/${id}/candidates/events`;
// A Narration's `progress` (NarrationProgress), then its outcome: `done` with its Media Library item,
// `failed` with `{message}`, or `cancelled`.
export const narrationEventsUrl = (id: string) => `${API()}/narrations/${encodeURIComponent(id)}/events`;

/**
 * Upload a video, song or image to the Media Library, with its upload progress (XHR, as uploadJob).
 * The backend converts it before it answers, so the upload reaching 100% isn't the end.
 */
export function uploadMedia(file: File, onProgress: (progress: UploadProgress) => void): { done: Promise<MediaItem>; abort: () => void } {
  const xhr = (isLocalUrl(apiBase()) ? new LocalXhr() : new XMLHttpRequest()) as XMLHttpRequest;
  const done = new Promise<MediaItem>((resolve, reject) => {
    xhr.upload.onprogress = (event) => onProgress({ loaded: event.loaded, total: event.total || file.size });
    xhr.onload = () => {
      let body: { detail?: unknown } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON: fall through to the status line
      }
      if (xhr.status === 201 && body) return resolve(body as MediaItem);
      reject(new ApiError(xhr.status, detailMessage(body?.detail) ?? `${xhr.status} ${xhr.statusText}`, body?.detail));
    };
    xhr.onerror = () => reject(new ApiError(0, "The upload stopped: the connection to AI Clipper was lost."));
    xhr.onabort = () => reject(abortError("The upload was cancelled"));
  });
  const form = new FormData();
  form.append("file", file as unknown as Blob);
  void sendAuthorized(xhr, "/media", form);
  return { done, abort: () => xhr.abort() };
}

// Open `xhr` as a POST to the API's `path` with the owner's token, and send `form`. Without a server
// or a token, the request fails as a lost connection does.
async function sendAuthorized(xhr: XMLHttpRequest, path: string, form: FormData): Promise<void> {
  try {
    xhr.open("POST", `${apiBase()}${path}`);
    const token = await clerkTokenProvider?.();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.send(form);
  } catch {
    xhr.onerror?.({} as ProgressEvent<XMLHttpRequestEventTarget>);
  }
}

// The owner's token, for what the app loads from the API itself (an <Image>, a player): null when
// signed out.
export async function authToken(): Promise<string | null> {
  return (await clerkTokenProvider?.()) ?? null;
}

// What an <Image>, a player or a download loads for `url`: the local backend's file:// URI for a
// local:// URL, the server's own URLs with the owner's token, and others as they are.
export async function mediaSource(url: string): Promise<{ uri: string; headers?: Record<string, string> }> {
  const uri = absoluteUrl(url);
  if (isLocalUrl(uri)) return { uri: await resolveLocalUrl(uri) };
  if (!isOwnUrl(uri)) return { uri };
  const token = await authToken();
  return token ? { uri, headers: { Authorization: `Bearer ${token}` } } : { uri };
}
