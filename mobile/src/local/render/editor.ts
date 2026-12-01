// The clip editor's Preview Plan (backend/app/editor.py): the Render Plan of a Candidate, or of an
// unsaved draft of its edits, planned as a render does from what is at hand without transcribing or
// analysing: the Clip's own Words and analysis when saved for its range, otherwise the episode
// Transcript's Words and a single Scene. Pure: the store gives it what is saved.

import type { Candidate, PreviewPlan, PreviewWord, SourceMetadata, Transcript, Word, WordsStatus } from "@/shared/api";

import type { ClipAnalysis } from "./analysis.ts";
import type { CameraTuning } from "./config.ts";
import { matchEdits } from "./plannerText.ts";
import { pyRound } from "./py.ts";
import {
  analysedRange,
  candidatePlan,
  captionedMedia,
  mediaLanguage,
  mainTrack,
  mediaSegmentWords,
  musicWords,
  neededAnalysis,
  transcriptWords,
  type LogoFinder,
  type MediaFinder,
  type StylesOf,
} from "./rendering.ts";
import { segmentTime, timeLength, timeOffsetOf, timeSpan } from "./segmentTime.ts";

export type MediaWordsStatus = "ready" | "pending" | "failed" | "none";

// What the editor's preview reads of a Job and what is saved for it.
export interface PreviewJob {
  id: string;
  options: { captions: boolean; language: string };
  preparing: string[];
  transcribing: string[];
  metadata: SourceMetadata;
}

export interface PreviewSaved {
  // The Clip's own Words saved for a Source range (its language and Whisper model), or null.
  words(start: number, end: number): Word[] | null;
  // The analysis saved for a Source range, with faces when wanted, or null.
  analysis(start: number, end: number, faces: boolean): ClipAnalysis | null;
  // Words at hand of a Source range (saved_words, else the Transcript's): what ducks the music.
  atHand(start: number, end: number): Word[];
}

export interface MediaWordsLookup {
  status(mediaId: string, language: string): MediaWordsStatus;
  saved(mediaId: string, language: string): Word[] | null;
  error(mediaId: string, language: string): string | null;
}

// Whether a captioned Segment's Words are still being transcribed.
export const captionsPending = (preview: PreviewPlan): boolean => Object.values(preview.words_status).includes("pending");

export function previewPlan(
  job: PreviewJob,
  transcript: Transcript,
  candidate: Candidate,
  saved: PreviewSaved,
  presets: StylesOf,
  camera: CameraTuning,
  logos: LogoFinder | null = null,
  media: MediaFinder | null = null,
  mediaWords: MediaWordsLookup | null = null,
  fps: number | null = null,
): PreviewPlan {
  const source = job.metadata;
  const segments = mainTrack(candidate);
  const found: (Word[] | null)[] = segments.map((segment) =>
    segment.media != null || segment.hold != null || segment.reverse ? [] : saved.words(segment.start, segment.end),
  );
  const wordsSource = found.every((words) => words !== null) ? "clip" : "transcript";
  const status: Record<string, WordsStatus> = {};
  const errors: Record<string, string> = {};
  segments.forEach((segment, i) => {
    if (!job.options.captions || segment.hold != null || segment.reverse) {
      status[segment.id] = "none";
      return;
    }
    if (segment.media == null) {
      status[segment.id] = found[i] === null ? "transcript" : "clip";
      return;
    }
    if (segment.captions === false) {
      status[segment.id] = "off";
      return;
    }
    const item = media ? media.find(segment.media) : null;
    if (item === null || mediaWords === null || !captionedMedia(segment, item)) {
      status[segment.id] = "none";
      return;
    }
    const language = mediaLanguage(job.options.language, item);
    const state = mediaWords.status(item.id, language);
    const heard = mediaWords.saved(item.id, language);
    if (heard !== null) found[i] = mediaSegmentWords(heard, segment);
    if (state === "failed") {
      status[segment.id] = "failed";
      errors[segment.id] = mediaWords.error(item.id, language) || "Transcribing it failed";
    } else if (state === "pending" || (heard === null && job.preparing.includes(candidate.id)) || job.transcribing.includes(item.id)) {
      status[segment.id] = "pending";
    } else {
      status[segment.id] = heard !== null ? "media" : "none";
    }
  });
  const words = segments.map((segment, i) => found[i] ?? transcriptWords(transcript, segment.start, segment.end, source.duration));
  const needed = segments.map((segment) => neededAnalysis(candidate, segment, source));
  const analyses = segments.map((segment, i) => {
    if (needed[i] === "none") return null;
    const [start, end] = analysedRange(candidate, segment, source.duration);
    return saved.analysis(start, end, needed[i] === "faces");
  });
  const music = musicWords(candidate, saved.atHand);
  const plan = candidatePlan(candidate, source, words, analyses, presets, camera, logos, media, fps, job.options.captions, music);
  const shown: PreviewWord[] = [];
  let at = 0;
  segments.forEach((segment, i) => {
    const played = segmentTime(segment);
    const ordered = [...words[i]].sort((a, b) => a.start - b.start);
    const own = candidate.word_edits.filter((edit) => (edit.media ?? null) === (segment.media ?? null));
    const shifted = own.map((edit) => ({ ...edit, at: edit.at - segment.start }));
    const matched = matchEdits(ordered, shifted);
    ordered.forEach((word, j) => {
      const middle = (word.start + word.end) / 2;
      if (!(0 <= middle && middle < timeSpan(played))) return;
      const edit = matched[j];
      shown.push({
        text: word.text,
        start: pyRound(timeOffsetOf(played, word.start) + at, 3),
        end: pyRound(timeOffsetOf(played, word.end) + at, 3),
        edit: edit == null ? null : own[shifted.indexOf(edit)],
        at: pyRound(segment.start + middle, 3),
        media: segment.media ?? null,
      });
    });
    at += timeLength(played);
  });
  const analysed = analyses.every((analysis, i) => needed[i] === "none" || analysis !== null);
  return { plan, words: shown, words_source: wordsSource, words_status: status, words_errors: errors, analysed, mattes: [], matte_copies: [] } as PreviewPlan;
}
