// The render queue's planning (backend/app/rendering.py): what a Clip's Segments need found
// (`neededAnalysis`, `analysedRange`), their Words at hand, and the Render Plan of a Candidate as it
// is (`candidatePlan`), which renders, saved frames and the editor's preview all plan by. Pure: the
// stores (stores/renders.ts) read the files and run ffmpeg.

import type { Candidate, ClipSegment as Segment, Transcript, Word, WordEdit } from "@/shared/api";

import type { ClipAnalysis } from "./analysis.ts";
import type { CameraTuning } from "./config.ts";
import type { SourceMetadata } from "@/shared/api";

import { candidateCanvas, candidateMediaIds, mainTrack } from "./candidateModel.ts";
import { editShown, planRender, reframes, segmentInput, type Join, type MediaInfo, type RenderPlan, type SegmentInput } from "./planner.ts";
import { pyRound } from "./py.ts";
import { overlayTime, segmentTime } from "./segmentTime.ts";
import type { CaptionStyle, HookStyle, WatermarkStyle } from "./styles.ts";

// The statuses in which Candidates can be asked to be rendered.
export const RENDERABLE: ReadonlySet<string> = new Set(["review", "rendering"]);
// A Clip's captions are transcribed from this long before its start to this long after its end.
export const CAPTION_MARGIN_SECS = 2.0;
// A Freeze frame no other Segment plays through is framed from this long either side of its frame.
export const HELD_REACH_SECS = 1.0;
export const WORDS_DIR = "words";

// The Words transcribed for a Clip's captions, with its range, language and Whisper model.
export interface ClipWords {
  start: number;
  end: number;
  language: string;
  model: string;
  words: Word[];
}

// The cached caption Words of the Clip from `start` to `end` on the Source, relative to the Job's directory.
export const wordsFile = (start: number, end: number): string => `${WORDS_DIR}/${pyRound(start * 1000)}-${pyRound(end * 1000)}.json`;

// The saved Words when they are of this range, language and model (saved_words, given the file's value).
export function savedWordsOf(saved: ClipWords | null | undefined, start: number, end: number, language: string, model: string): Word[] | null {
  if (!saved || !Array.isArray(saved.words)) return null;
  return saved.start === start && saved.end === end && saved.language === language && saved.model === model ? saved.words : null;
}

// What the planner and the queue read of a Media Library item.
export interface MediaEntry {
  id: string;
  name: string;
  kind: "video" | "audio" | "image";
  duration: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  language?: string | null;
}

export const mediaLanguage = (jobLanguage: string, item: { language?: string | null }): string => item.language || jobLanguage;

export const hasMediaWords = (item: MediaEntry): boolean => item.kind === "video" && item.has_audio;

// Whether the media Segment is captioned from its item's Media Words.
export function captionedMedia(segment: Segment, item: MediaEntry | null): boolean {
  return (
    segment.media != null && item !== null && hasMediaWords(item) && segment.hold == null && !segment.reverse && segment.captions !== false
  );
}

// The Words of a media Segment from its item's Media Words, within CAPTION_MARGIN_SECS of its range, in seconds into it.
export function mediaSegmentWords(words: Word[], segment: Segment): Word[] {
  return words
    .filter((word) => word.end > segment.start - CAPTION_MARGIN_SECS && word.start < segment.end + CAPTION_MARGIN_SECS)
    .map((word) => ({ text: word.text, start: pyRound(word.start - segment.start, 3), end: pyRound(word.end - segment.start, 3) }));
}

// What a Segment needs found of its range: nothing, its Scenes, or its Scenes and faces.
export type Analysis = "none" | "scenes" | "faces";

// The range of the Source whose analysis frames the Candidate's Source `segment`.
export function analysedRange(candidate: Candidate, segment: Segment, duration: number): [number, number] {
  if (segment.hold == null) return [segment.start, segment.end];
  const at = segment.start;
  const through = mainTrack(candidate).find((s) => s.media == null && s.hold == null && s.start <= at && at <= s.end);
  if (through) return [through.start, through.end];
  return [Math.max(0, at - HELD_REACH_SECS), Math.min(duration, at + HELD_REACH_SECS)];
}

export function neededAnalysis(candidate: Candidate, segment: Segment, source: SourceMetadata): Analysis {
  if (segment.media != null) return "none";
  const [start, end] = analysedRange(candidate, segment, source.duration);
  const layouts = new Set([candidate.layout, ...candidate.layout_overrides.filter((o) => start <= o.at && o.at <= end).map((o) => o.layout)]);
  if (!reframes(source)) return layouts.has("manual") ? "scenes" : "none";
  return layouts.size === 1 && layouts.has("manual") ? "scenes" : "faces";
}

// The saved analysis when it is of this range, tuning and face model, with its faces when wanted
// (saved_analysis, given the file's value).
export function savedAnalysisOf(
  saved: ClipAnalysis | null | undefined,
  start: number,
  end: number,
  tuning: ClipAnalysis["tuning"],
  model: string,
  faces = true,
): ClipAnalysis | null {
  if (!saved || !Array.isArray(saved.scenes)) return null;
  const same =
    saved.start === start && saved.end === end && saved.model === model && JSON.stringify(sortedKeys(saved.tuning)) === JSON.stringify(sortedKeys(tuning));
  if (!same || (faces && !saved.faces)) return null;
  return saved;
}

const sortedKeys = (value: object) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));

// The Transcript's Words from CAPTION_MARGIN_SECS before `start` to as long after `end`, in seconds into the range.
export function transcriptWords(transcript: Transcript, start: number, end: number, duration: number): Word[] {
  const lo = Math.max(0, start - CAPTION_MARGIN_SECS);
  const hi = Math.min(duration, end + CAPTION_MARGIN_SECS);
  return transcript.words
    .filter((word) => word.end > lo && word.start < hi)
    .map((word) => ({ text: word.text, start: pyRound(word.start - start, 3), end: pyRound(word.end - start, 3) }));
}

// The Words of each of the Candidate's Music Clips of the Source heard forwards, by its id.
export function musicWords(candidate: Candidate, wordsOf: (start: number, end: number) => Word[]): Record<string, Word[]> {
  const found: Record<string, Word[]> = {};
  for (const clip of candidate.music) {
    if (clip.media == null && !clip.muted && !clip.reverse) found[clip.id] = wordsOf(clip.offset, overlayTime(clip.offset, clip.secs, clip.speed).end);
  }
  return found;
}

// The Word Edits that can apply in `segment`, in seconds into its range.
export function shownEdits(edits: WordEdit[], segment: Segment): WordEdit[] {
  return edits
    .filter((edit) => editShown(edit, segment.media ?? null, segment.start, segment.end))
    .map((edit) => ({ ...edit, at: pyRound(edit.at - segment.start, 3) }));
}

// The Media Library images the plan's Backgrounds show: its Scenes' and its cut-out Segments'.
export function backdropImages(plan: RenderPlan): Set<string> {
  const images = new Set<string>();
  for (const scene of plan.scenes) if (scene.image) images.add(scene.image);
  for (const segment of plan.segments) if (segment.background?.image) images.add(segment.background.image);
  return images;
}

// The Media Library items a plan plays (its songs, videos and Overlays) and the images its Backgrounds show.
export function playedMedia(plan: RenderPlan): Set<string> {
  const used = new Set<string>();
  for (const event of plan.audio) if (event.media) used.add(event.media);
  for (const segment of plan.segments) if (segment.media) used.add(segment.media);
  for (const overlay of [...plan.overlays, ...plan.behind]) used.add(overlay.media);
  for (const image of backdropImages(plan)) used.add(image);
  return used;
}

// What the planner needs of the Media Library items that are there, by id (sorted, as _info looks them up).
export function mediaInfo(find: (mediaId: string) => MediaEntry | null, ids: Iterable<string>): Record<string, MediaInfo> {
  const info: Record<string, MediaInfo> = {};
  for (const id of [...new Set(ids)].sort()) {
    const item = find(id);
    if (item) info[item.id] = { width: item.width || 0, height: item.height || 0, duration: item.kind === "image" ? null : item.duration, has_audio: item.has_audio };
  }
  return info;
}

export class NothingToRender extends Error {}

// The styles a Candidate's Preset and overrides resolve to (PresetStore.styles).
export type StylesOf = (presetId: string | null, overrides: Candidate["style_overrides"]) => [CaptionStyle, HookStyle, WatermarkStyle];

export interface LogoFinder {
  find(logoId: string | null | undefined): { width: number; height: number } | null;
}

export interface MediaFinder {
  find(mediaId: string): MediaEntry | null;
}

// The Render Plan of the Candidate as it is (rendering.candidate_plan): each of its Segments captioned
// with its `words` (null: no captions) and framed by its `analyses`.
export function candidatePlan(
  candidate: Candidate,
  source: SourceMetadata,
  words: Word[][] | null,
  analyses: (ClipAnalysis | null)[],
  presets: StylesOf,
  camera: CameraTuning,
  logos: LogoFinder | null = null,
  media: MediaFinder | null = null,
  fps: number | null = null,
  captioned = true,
  music: Record<string, Word[]> | null = null,
): RenderPlan {
  const [captionStyle, hookStyle, watermarkStyle] = presets(candidate.preset_id, candidate.style_overrides);
  const logo = logos ? logos.find(watermarkStyle.logo) : null;
  const common = {
    layout: candidate.layout,
    framing: candidate.framing,
    hook: candidate.hook_text,
    camera,
    caption_style: captionStyle,
    hook_style: hookStyle,
    hook_start: candidate.hook_start,
    hook_secs: candidate.hook_secs,
    hook_kicker: candidate.hook_kicker,
    watermark_style: watermarkStyle,
    logo_size: logo ? ([logo.width, logo.height] as [number, number]) : null,
    text_layers: candidate.text_layers,
    shapes: candidate.shapes,
    music: candidate.music,
    source_volume: candidate.source_volume,
    overlays: candidate.overlays,
    media_info: mediaInfo((id) => (media ? media.find(id) : null), media ? candidateMediaIds(candidate) : []),
    cue_edits: candidate.cue_edits,
    fps,
    captioned,
    music_words: music,
    grade: candidate.grade,
    adjustment_layers: candidate.adjustment_layers,
    canvas: candidateCanvas(candidate),
  };
  // Faces are looked for only by a face detector, which the phone hasn't got: an analysis without
  // them plans as an unanalysed range's faces (None), never as "none found".
  const facesOf = (analysis: ClipAnalysis | null) => (analysis && analysis.faces ? analysis.frames : null);
  if (!candidate.segments.length) {
    const [analysis] = analyses;
    return planRender(candidate.start, candidate.end, source, {
      ...common,
      scenes: analysis ? analysis.scenes : null,
      faces: facesOf(analysis ?? null),
      words: words === null ? null : words[0],
      word_edits: candidate.word_edits.filter((edit) => edit.media == null).map((edit) => ({ ...edit, at: edit.at - candidate.start })),
      layout_overrides: candidate.layout_overrides.map((o) => ({ ...o, at: o.at - candidate.start })),
    });
  }
  const joins = new Map<string, Join>(
    candidate.transitions.map((t) => [t.after, { kind: t.kind, secs: t.secs, sound: t.sound, strength: t.strength, colour: t.colour } as Join]),
  );
  const inputs: SegmentInput[] = [];
  let before: string | null = null;
  mainTrack(candidate).forEach((segment, i) => {
    const analysis = analyses[i] ?? null;
    const join = before !== null ? (joins.get(before) ?? null) : null;
    before = segment.id;
    const played = segmentTime(segment);
    const shared = {
      volume: segment.volume,
      words: words === null ? null : words[i],
      word_edits: shownEdits(candidate.word_edits, segment),
      join,
      keys: segment.keys,
      id: segment.id,
      speed: played.speed,
      reverse: played.reverse,
      hold: played.hold,
      pitch: segment.pitch,
      fade_in: segment.fade_in,
      fade_out: segment.fade_out,
      muted: segment.muted,
      grade: segment.grade,
      audio_effects: segment.audio_effects,
      video_effects: segment.video_effects,
      background_removal: segment.background_removal,
    };
    if (segment.media != null) {
      const item = media ? media.find(segment.media) : null;
      if (item === null || item.width === null || item.height === null) {
        before = null;
        return;
      }
      inputs.push(
        segmentInput(segment.start, segment.end, {
          ...shared,
          media: segment.media,
          width: item.width,
          height: item.height,
          framing: segment.framing,
          silent: !item.has_audio,
        }),
      );
      return;
    }
    const [start, end] = analysedRange(candidate, segment, source.duration);
    inputs.push(
      segmentInput(segment.start, segment.end, {
        ...shared,
        scenes: analysis ? analysis.scenes : null,
        faces: facesOf(analysis),
        layout_overrides: candidate.layout_overrides.filter((o) => start <= o.at && o.at <= end).map((o) => ({ ...o, at: pyRound(o.at - start, 3) })),
        background: segment.background,
        analysed: [start, end],
      }),
    );
  });
  return planRender(candidate.start, candidate.end, source, { ...common, main_track: inputs });
}

// The Clips in their Candidates' order; any whose Candidate is gone last.
export { rankedClips } from "./clips.ts";
export { mainTrack };

// Candidate.source_segments(): the Segments of its Main Track that show the Source.
export const sourceSegments = (candidate: Candidate): Segment[] => mainTrack(candidate).filter((segment) => segment.media == null);
