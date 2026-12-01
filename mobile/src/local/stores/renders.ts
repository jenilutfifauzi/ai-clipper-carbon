// The render queue (backend/app/rendering.py's Renders) on the phone: Candidates asked to be rendered
// in review become Clips, rendered one at a time by the Worker (jobsPipeline.ts runs a `rendering`
// Job here). A request queues a Clip per Candidate in the Job's clips.json and puts the Job in
// `rendering`; the run transcribes the videos queued for their Media Words, then prepares the
// Candidates queued for the editor, then renders the queued Clips, the earliest asked for first, and
// puts the Job back in `review` when none is left. Each render uses the Candidate as it is when its
// render starts, and replaces its previous Clip once done.
//
// As on the server, a Clip is captioned from a fresh transcription of its own range and
// CAPTION_MARGIN_SECS either side (Whisper on the phone, whisper.ts), saved in words/ and reused while
// the range, language and model stay the same; and its range is analysed (ffmpeg's scdet) and saved
// in analysis/. The phone has no face detector yet (spec slice 5): its analyses hold Scenes only.

import type { Candidate, Clip, RenderedClip, Word } from "@/shared/api";

import { ffmpegRunner } from "../native/ffmpeg";
import { followJob } from "../native/work";
import { MEASURED_DIR } from "../render/audioEffects";
import { ANALYSIS_DIR, analysisFile, FACE_MODEL, faceSize, NO_FACE_MODEL, sceneCommand, scenesOf, type ClipAnalysis } from "../render/analysis";
import type { FrameFaces } from "../render/planner";
import { detectFaces } from "../native/faces";
import { captionFile, CAPTION_FORMATS, type CaptionFormat } from "../render/captionFiles";
import { mainTrack } from "../render/candidateModel";
import { captionPaths, clipFiles, CLIPS_DIR, putClip } from "../render/clips";
import { ANALYSIS_TUNING, CAMERA_TUNING, type AnalysisTuning } from "../render/config";
import { joinPath, renderIo } from "../render/io";
import { pyRound } from "../render/py";
import {
  analysedRange,
  CAPTION_MARGIN_SECS,
  candidatePlan,
  captionedMedia,
  mediaLanguage,
  mediaSegmentWords,
  musicWords,
  neededAnalysis,
  NothingToRender,
  RENDERABLE,
  savedAnalysisOf,
  savedWordsOf,
  sourceSegments,
  transcriptWords,
  wordsFile,
  type ClipWords,
  type MediaEntry,
} from "../render/rendering";
import { segmentTime, timeLength } from "../render/segmentTime";
import { nowIso, readJson, writeJson } from "../storage";
import { CandidateNotFound } from "./candidates";
import * as exportPresets from "./exportPresets";
import { jobs } from "./jobs";
import { hearMedia } from "./jobsPipeline";
import { JobConflict, type StoredJob } from "./jobsModel";
import * as media from "./media";
import { MediaWordsFailed, mediaWords } from "./mediaWords";
import { clipRenderer, drawingInputs, planContext, RenderStopped } from "./renderContext";
import { pathOf } from "./renderIo";
import { savedWhisperModel } from "./settings";
import { transcriber, TranscriptionStopped } from "./whisper";

export { NothingToRender };

const RENDERING: ReadonlySet<string> = new Set(["rendering"]);

// A Job's directory as a filesystem path, as ffmpeg is given its files.
export const jobPath = (jobId: string, ...parts: string[]): string => joinPath(pathOf(jobs.dir(jobId).uri), ...parts);

const whisperModelId = () => savedWhisperModel().id;
const asEntry = (item: media.MediaItem | null): MediaEntry | null => item as unknown as MediaEntry | null;

// ---- The queue ----

// Queue the Candidates' Clips: those of `candidateIds`, or the selected ones, with the Export Preset
// `exportPresetId` (the default when null). Returns whether the Job has just started rendering.
export function request(jobId: string, candidateIds: string[] | null, exportPresetId: string | null): boolean {
  const preset = exportPresetId === null ? exportPresets.defaultPreset() : exportPresets.get(exportPresetId);
  return jobs.changeClips(
    jobId,
    (job, clips) => {
      const candidates = jobs.loadCandidates(jobId) ?? [];
      const ids = candidateIds === null ? candidates.filter((c) => c.selected).map((c) => c.id) : [...new Set(candidateIds)];
      if (!ids.length) throw new NothingToRender("Select at least one Candidate to render");
      const known = new Set(candidates.map((candidate) => candidate.id));
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length) throw new CandidateNotFound(missing[0]);
      const now = nowIso();
      const byId = new Map(clips.map((clip) => [clip.candidate_id, clip]));
      for (const id of ids) {
        const old = byId.get(id);
        if (!old) byId.set(id, { candidate_id: id, status: "queued", requested_at: now, output: null, error: null, started_at: null, export_preset_id: preset.id });
        else if (old.status === "rendering") byId.set(id, { ...old, requested_at: now, export_preset_id: preset.id });
        else if (old.status === "queued") byId.set(id, { ...old, export_preset_id: preset.id });
        else byId.set(id, { ...old, status: "queued", requested_at: now, error: null, export_preset_id: preset.id });
      }
      const starting = job.status === "review";
      return [[...byId.values()], starting ? { status: "rendering", stage: "rendering" } : {}, starting];
    },
    RENDERABLE,
  );
}

// Queue the Candidate to be prepared for the editor. Returns whether the Job has just started rendering.
export function prepare(jobId: string, candidateId: string): boolean {
  return jobs.changeClips(
    jobId,
    (job, clips) => {
      const candidate = (jobs.loadCandidates(jobId) ?? []).find((c) => c.id === candidateId);
      if (!candidate) throw new CandidateNotFound(candidateId);
      if (job.preparing.includes(candidateId) || prepared(job, candidate)) return [clips, {}, false];
      for (const item of missingMediaWords(job, candidate)) mediaWords.queue(item.id, mediaLanguage(job.options.language, item), whisperModelId());
      const starting = job.status === "review";
      const changes: Partial<StoredJob> = { preparing: [...job.preparing, candidateId], ...(starting ? { status: "rendering" as const, stage: "rendering" as const } : {}) };
      return [clips, changes, starting];
    },
    RENDERABLE,
  );
}

// The saved Words of a Source range (saved_words).
export function savedWords(jobId: string, start: number, end: number, language: string, model: string): Word[] | null {
  try {
    return savedWordsOf(readJson<ClipWords>(jobs.file(jobId, ...wordsFile(start, end).split("/"))), start, end, language, model);
  } catch {
    return null;
  }
}

// Whether the phone has a face detector (native/faces.ts): unknown until an analysis asks it.
let facesOffered: boolean | null = null;

// The saved analysis of a Source range (saved_analysis): one made with the face model, with its faces
// when wanted; or, while the phone has no face detector, one of its Scenes alone (NO_FACE_MODEL),
// which a range that wants faces is framed by as an unanalysed range's faces are.
export function savedAnalysis(jobId: string, start: number, end: number, tuning: AnalysisTuning, faces: boolean): ClipAnalysis | null {
  let saved: ClipAnalysis | undefined;
  try {
    saved = readJson<ClipAnalysis>(jobs.file(jobId, ...analysisFile(start, end).split("/")));
  } catch {
    return null;
  }
  const found = savedAnalysisOf(saved, start, end, tuning, FACE_MODEL, faces);
  if (found !== null || facesOffered === true) return found;
  return savedAnalysisOf(saved, start, end, tuning, NO_FACE_MODEL, false);
}

// Whether the Candidate's Words (when captioned), its media Segments' Media Words and its analysis are saved.
export function prepared(job: StoredJob, candidate: Candidate): boolean {
  const source = job.source!;
  const words =
    !job.options.captions ||
    (sourceSegments(candidate)
      .filter((segment) => segment.hold == null && !segment.reverse)
      .every((segment) => savedWords(job.id, segment.start, segment.end, job.options.language, whisperModelId()) !== null) &&
      !missingMediaWords(job, candidate).length);
  const analysed = sourceSegments(candidate).every((segment) => {
    const wanted = neededAnalysis(candidate, segment, source.metadata);
    if (wanted === "none") return true;
    const [start, end] = analysedRange(candidate, segment, source.metadata.duration);
    return savedAnalysis(job.id, start, end, ANALYSIS_TUNING, wanted === "faces") !== null;
  });
  return words && analysed;
}

// The items of the Candidate's captioned media Segments whose Media Words aren't saved (nor failed).
export function missingMediaWords(job: StoredJob, candidate: Candidate): media.MediaItem[] {
  if (!job.options.captions) return [];
  const missing = new Map<string, media.MediaItem>();
  for (const segment of mainTrack(candidate)) {
    const item = segment.media ? media.find(segment.media) : null;
    if (item !== null && captionedMedia(segment, asEntry(item))) {
      const status = mediaWords.status(item.id, mediaLanguage(job.options.language, item), whisperModelId());
      if (status !== "ready" && status !== "failed") missing.set(item.id, item);
    }
  }
  return [...missing.values()];
}

// ---- The run ----

// Prepare the Job's queued Candidates, then render its queued Clips, one at a time, then put the Job
// back in review (Renders.run). A Clip left rendering by the app's last run is queued again first.
export async function runRenders(jobId: string): Promise<void> {
  recover(jobId);
  let count = 0;
  // Kept running in the background (the foreground service), showing the Job's progress.
  const work = followJob(jobId);
  try {
    for (;;) {
      const started = next(jobId, count);
      if (started === null) return;
      const [job, clip, item] = started;
      if ("kind" in item) {
        await transcribeMediaItem(job, item as media.MediaItem);
        continue;
      }
      const candidate = item as Candidate;
      if (clip === null) {
        await prepareCandidate(job, candidate);
        continue;
      }
      await render(job, clip, candidate);
      count += 1;
    }
  } finally {
    await transcriber.release(); // frees Whisper's memory, if a Clip was transcribed
    work.end();
  }
}

function recover(jobId: string): void {
  const job = jobs.find(jobId);
  if (job === null || job.status !== "rendering") return;
  jobs.changeClips(jobId, (_, clips) => [clips.map((clip) => (clip.status === "rendering" ? { ...clip, status: "queued" as const, started_at: null } : clip)), {}, null]);
}

type Next = [StoredJob, Clip | null, Candidate | media.MediaItem];

function next(jobId: string, count: number): Next | null {
  if (jobs.find(jobId) === null) return null;
  return jobs.changeClips(
    jobId,
    (job, clips): [Clip[], Partial<StoredJob>, Next | null] => {
      const items = job.transcribing.flatMap((id) => media.find(id) ?? []);
      if (items.length) {
        const [item] = items;
        mediaWords.queue(item.id, mediaLanguage(job.options.language, item), whisperModelId());
        const message = `Transcribing the video ${item.name} for its captions`;
        return [clips, { transcribing: items.map((each) => each.id), progress: 0, message }, [job, null, item]];
      }
      const candidates = new Map((jobs.loadCandidates(jobId) ?? []).map((candidate) => [candidate.id, candidate]));
      const preparing = job.preparing.filter((id) => candidates.has(id));
      if (preparing.length) {
        const candidate = candidates.get(preparing[0])!;
        const message = `Preparing ${candidate.title || `clip ${candidate.id}`} for the editor`;
        return [clips, { preparing, progress: 0, message }, [job, null, candidate]];
      }
      const queued = clips
        .map((clip, i) => ({ clip, i }))
        .filter(({ clip }) => clip.status === "queued")
        .sort((a, b) => Date.parse(a.clip.requested_at) - Date.parse(b.clip.requested_at) || a.i - b.i)
        .map(({ clip }) => clip);
      for (const clip of queued) {
        const candidate = candidates.get(clip.candidate_id);
        if (!candidate) {
          clips = putClip(clips, { ...clip, status: "error", error: "Its Candidate no longer exists" });
          continue;
        }
        const started: Clip = { ...clip, status: "rendering", error: null, started_at: nowIso() };
        const name = candidate.title || `clip ${candidate.id}`;
        const message = `Rendering clip ${count + 1} of ${count + queued.length}: ${name}`;
        return [putClip(clips, started), { progress: 0, message }, [job, started, candidate]];
      }
      const changes: Partial<StoredJob> = { status: "review", stage: null, progress: null, message: null, preparing: [], transcribing: [] };
      return [clips, changes, null];
    },
    RENDERING,
  );
}

async function transcribeMediaItem(job: StoredJob, item: media.MediaItem): Promise<void> {
  const language = mediaLanguage(job.options.language, item);
  try {
    if (job.options.captions) await mediaWordsOf(job, item);
  } catch (error) {
    if (error instanceof RenderStopped) throw error;
    if (!(error instanceof MediaWordsFailed)) throw error;
    console.warn(`local backend: Job ${job.id}: transcribing the video ${item.id} (${item.name}) failed: ${error.message}`);
  } finally {
    mediaWords.unqueue(item.id, language);
  }
  jobs.changeClips(job.id, (now, clips) => [clips, { transcribing: now.transcribing.filter((id) => id !== item.id) }, null]);
}

// A progress that shows whole percents as they are passed.
function shownProgress(jobId: string): { progress: (done: number) => void; shown: () => number } {
  let shown = 0;
  return {
    progress(done) {
      const percent = Math.floor(100 * done);
      if (percent > shown) {
        shown = percent;
        jobs.update(jobId, { progress: percent });
      }
    },
    shown: () => shown,
  };
}

async function prepareCandidate(job: StoredJob, candidate: Candidate): Promise<void> {
  const { progress } = shownProgress(job.id);
  let warning: string | null = null;
  try {
    if (job.options.captions) await allWords(job, candidate, (done) => progress(done / 2), () => []);
    await allAnalyses(job, candidate, (done) => progress(0.5 + done / 2));
  } catch (error) {
    if (error instanceof RenderStopped) throw error;
    console.error(`local backend: Job ${job.id}: preparing Candidate ${candidate.id} for the editor failed`, error);
    for (const item of missingMediaWords(job, candidate)) mediaWords.unqueue(item.id, mediaLanguage(job.options.language, item));
    warning = `Preparing ${candidate.title || `clip ${candidate.id}`} failed: ${(error as Error).message || String(error)}`;
  }
  jobs.changeClips(job.id, (now, clips) => {
    const changes: Partial<StoredJob> = { preparing: now.preparing.filter((id) => id !== candidate.id) };
    if (warning !== null) changes.warnings = [...now.warnings, { stage: "rendering", message: warning }];
    return [clips, changes, null];
  });
}

async function render(job: StoredJob, clip: Clip, candidate: Candidate): Promise<Clip> {
  const source = job.source!;
  jobs.dir(job.id);
  const [video, poster, planFile] = clipFiles(candidate.id);
  const { progress, shown } = shownProgress(job.id);
  const step = (share: number) => {
    const begin = shown() / 100;
    return (done: number) => progress(begin + share * done);
  };
  const began = Date.now();
  let outcome: Clip;
  try {
    const transcript = jobs.loadTranscript(job.id);
    const duration = source.metadata.duration;
    const { language } = job.options;
    const model = whisperModelId();
    const atHand = (start: number, end: number): Word[] =>
      savedWords(job.id, start, end, language, model) ?? (transcript ? transcriptWords(transcript, start, end, duration) : []);
    const words = job.options.captions
      ? await allWords(job, candidate, step(1 / 3))
      : mainTrack(candidate).map((segment) => (segment.media != null || segment.hold != null || segment.reverse ? [] : atHand(segment.start, segment.end)));
    const analyses = await allAnalyses(job, candidate, step(1 / 3));
    const preset = exportPresets.getOrDefault(clip.export_preset_id ?? null);
    const exportSettings = preset.settings;
    const context = await planContext();
    let plan = candidatePlan(
      candidate, source.metadata, words, analyses, context.presets, CAMERA_TUNING, context.logos, context.media,
      exportSettings.fps, job.options.captions, musicWords(candidate, atHand),
    );
    writeJson(jobs.file(job.id, ...planFile.split("/")), plan);
    // The Matte pieces it lacks take half of what is left, before its Retimed copies.
    const matting = plan.segments.some((segment) => segment.background_removal) ? step((1 - shown() / 100) / 2) : () => undefined;
    const inputs = await drawingInputs(plan, exportSettings, job, (copies) => step((1 - shown() / 100) / 2 / copies), matting);
    plan = inputs.plan;
    const renderer = clipRenderer();
    const encoded = await renderer.render(
      jobPath(job.id, source.video), plan, jobPath(job.id, video), jobPath(job.id, poster), step(1 - shown() / 100),
      inputs.logo, inputs.files, inputs.pictures, exportSettings, jobPath(job.id, MEASURED_DIR),
    );
    const probed = await probeDuration(jobPath(job.id, video));
    const subtitles: Partial<Record<CaptionFormat, string>> = job.options.captions ? captionPaths(candidate.id) : {};
    for (const format of CAPTION_FORMATS) {
      const file = subtitles[format];
      if (file) await renderIo().writeText(jobPath(job.id, file), captionFile(plan.captions, format));
    }
    const secs = (Date.now() - began) / 1000;
    const size = jobs.file(job.id, ...video.split("/")).size ?? 0;
    const output: RenderedClip = {
      start: candidate.start,
      end: candidate.end,
      hook_text: candidate.hook_text,
      layout: candidate.layout,
      framing: candidate.framing,
      video,
      poster,
      plan: planFile,
      duration: probed,
      size_bytes: size,
      encoder: encoded.encoder,
      render_secs: pyRound(secs, 1),
      at: nowIso(),
      preset_id: candidate.preset_id,
      style_overrides: candidate.style_overrides,
      word_edits: candidate.word_edits,
      hook_start: candidate.hook_start,
      hook_secs: candidate.hook_secs,
      layout_overrides: candidate.layout_overrides,
      caption_style: plan.caption_style,
      hook_style: plan.hook_style,
      hook_kicker: candidate.hook_kicker,
      watermark_style: plan.watermark_style,
      text_layers: candidate.text_layers,
      shapes: candidate.shapes,
      music: candidate.music,
      source_volume: candidate.source_volume,
      segments: candidate.segments,
      overlays: candidate.overlays,
      transitions: candidate.transitions,
      revision: candidate.revision,
      srt: subtitles.srt ?? null,
      vtt: subtitles.vtt ?? null,
      export_preset_id: preset.id,
      export: exportSettings,
      bitrate_fallback: encoded.bitrate_fallback,
      aspect: candidate.aspect,
    } as unknown as RenderedClip;
    console.info(`local backend: Job ${job.id}: rendered Candidate ${candidate.id} (${probed.toFixed(1)} s) in ${secs.toFixed(1)} s with ${encoded.encoder}, ${(size / 1e6).toFixed(1)} MB`);
    outcome = { ...clip, status: "done", output, error: null };
  } catch (error) {
    if (error instanceof RenderStopped || error instanceof TranscriptionStopped) throw error;
    console.error(`local backend: Job ${job.id}: rendering Candidate ${candidate.id} failed`, error);
    outcome = { ...clip, status: "error", error: (error as Error).message || String(error) };
  }
  return jobs.changeClips(job.id, (_, clips) => {
    const now = clips.find((each) => each.candidate_id === clip.candidate_id)!;
    const again = Date.parse(now.requested_at) > Date.parse(clip.requested_at);
    const ended: Clip = {
      ...outcome,
      status: again ? "queued" : outcome.status,
      requested_at: now.requested_at,
      started_at: null,
      export_preset_id: now.export_preset_id,
    };
    return [putClip(clips, ended), {}, ended];
  });
}

// The MP4's duration, as ffprobe reads it (video_source.probe's).
async function probeDuration(path: string): Promise<number> {
  const probed = await ffmpegRunner().ffprobe(["-v", "error", "-show_entries", "format=duration", "-of", "json", path]);
  const duration = Number((JSON.parse(probed.output || "{}") as { format?: { duration?: string } }).format?.duration);
  if (probed.code !== 0 || !Number.isFinite(duration)) throw new Error(`ffprobe couldn't read the Clip: ${probed.log ?? ""}`.trim());
  return duration;
}

// Each Segment's Words (`words`, or a video's from its item's Media Words), the progress shared by their lengths.
async function allWords(
  job: StoredJob,
  candidate: Candidate,
  progress: (done: number) => void,
  failed?: (item: media.MediaItem, error: MediaWordsFailed) => Word[],
): Promise<Word[][]> {
  const segments = mainTrack(candidate);
  const total = segments.reduce((sum, segment) => sum + timeLength(segmentTime(segment)), 0);
  let done = 0;
  const found: Word[][] = [];
  for (const segment of segments) {
    const share = total ? timeLength(segmentTime(segment)) / total : 0;
    if (segment.media != null) {
      const item = media.find(segment.media);
      let heard: Word[] = [];
      if (item !== null && captionedMedia(segment, asEntry(item))) {
        try {
          heard = mediaSegmentWords(await mediaWordsOf(job, item), segment);
        } catch (error) {
          if (!(error instanceof MediaWordsFailed)) throw error;
          if (!failed) {
            throw new Error(
              `The video ${item.name} couldn't be transcribed for its captions (${error.message}): retry it in the editor, or turn its Segment's captions off`,
            );
          }
          heard = failed(item, error);
        }
      }
      found.push(heard);
      done += share;
      progress(done);
      continue;
    }
    if (segment.hold != null || segment.reverse) {
      found.push([]);
      continue;
    }
    const before = done;
    found.push(await rangeWords(job, candidate, segment.start, segment.end, (d) => progress(before + share * d)));
    done += share;
  }
  return found;
}

// The Words of a Source range and CAPTION_MARGIN_SECS either side, in seconds into it: saved, or heard now and saved.
async function rangeWords(job: StoredJob, candidate: Candidate, clipStart: number, clipEnd: number, progress: (done: number) => void): Promise<Word[]> {
  const language = job.options.language;
  const model = savedWhisperModel();
  const saved = savedWords(job.id, clipStart, clipEnd, language, model.id);
  if (saved !== null) return saved;
  const start = Math.max(0, clipStart - CAPTION_MARGIN_SECS);
  const end = Math.min(job.source!.metadata.duration, clipEnd + CAPTION_MARGIN_SECS);
  const began = Date.now();
  await transcriber.prepare(model, () => undefined);
  const audio = await transcriber.decode(jobs.file(job.id, job.source!.video).uri, () => undefined, start, end);
  const heard = await transcriber.transcribe(audio, model, 0, audio.duration, language, progress);
  const words = heard.words.map((word) => ({ text: word.text, start: pyRound(word.start + start - clipStart, 3), end: pyRound(word.end + start - clipStart, 3) }));
  console.info(`local backend: Job ${job.id}: transcribed Candidate ${candidate.id}'s ${(end - start).toFixed(1)} s in ${((Date.now() - began) / 1000).toFixed(1)} s: ${words.length} words`);
  const kept: ClipWords = { start: clipStart, end: clipEnd, language, model: model.id, words };
  writeJson(jobs.file(job.id, ...wordsFile(clipStart, clipEnd).split("/")), kept);
  progress(1);
  return words;
}

// The item's Media Words for the Job: saved, or its whole sound heard now and saved.
function mediaWordsOf(job: StoredJob, item: media.MediaItem): Promise<Word[]> {
  const language = mediaLanguage(job.options.language, item);
  const model = savedWhisperModel();
  return mediaWords.transcribe(item.id, language, model.id, () => hearMedia(job.id, item, language, model), (error) => error instanceof TranscriptionStopped);
}

// Each Segment's analysis as it needs, the progress shared by their lengths.
async function allAnalyses(job: StoredJob, candidate: Candidate, progress: (done: number) => void): Promise<(ClipAnalysis | null)[]> {
  const metadata = job.source!.metadata;
  const total = sourceSegments(candidate).reduce((sum, segment) => sum + timeLength(segmentTime(segment)), 0);
  let done = 0;
  const found: (ClipAnalysis | null)[] = [];
  for (const segment of mainTrack(candidate)) {
    if (segment.media != null) {
      found.push(null);
      continue;
    }
    const share = timeLength(segmentTime(segment)) / total;
    const wanted = neededAnalysis(candidate, segment, metadata);
    if (wanted === "none") found.push(null);
    else {
      const [start, end] = analysedRange(candidate, segment, metadata.duration);
      found.push(await analysed(job, start, end, wanted === "faces", (d) => progress(done + share * d)));
    }
    done += share;
    progress(done);
  }
  return found;
}

// The Scenes and (with `faces`) faces of a Source range (Renders._analysis, Analyzer.analyze): saved,
// or found now and saved. Scenes by scdet; faces by the phone's face detector, when it has one.
async function analysed(job: StoredJob, start: number, end: number, faces: boolean, progress: (done: number) => void): Promise<ClipAnalysis> {
  const saved = savedAnalysis(job.id, start, end, ANALYSIS_TUNING, faces);
  if (saved !== null) return saved;
  const began = Date.now();
  const metadata = job.source!.metadata;
  const source = jobPath(job.id, job.source!.video);
  const duration = pyRound(end - start, 3);
  const folder = await renderIo().tempDir("scenes-");
  let scenes;
  try {
    const cuts = joinPath(folder, "cuts.txt");
    const run = await ffmpegRunner().ffmpeg(sceneCommand(source, start, duration, ANALYSIS_TUNING, cuts));
    if (run.code !== 0) {
      const said = run.log.trim().split("\n").slice(-3).join(" ");
      throw new Error(`ffmpeg couldn't analyse the Clip: ${said || `exit code ${run.code}`}`);
    }
    const printed = (await renderIo().exists(cuts)) ? await renderIo().readText(cuts) : "";
    scenes = scenesOf(`${printed}\n${run.log}`, duration);
  } finally {
    await renderIo().remove(folder);
  }
  let frames: FrameFaces[] = [];
  let model = FACE_MODEL;
  if (faces && facesOffered !== false) {
    const [width, height] = faceSize(ANALYSIS_TUNING, metadata.width, metadata.height);
    try {
      const found = await detectFaces(
        source,
        {
          width, height, sourceWidth: metadata.width, sourceHeight: metadata.height, start, duration,
          step: ANALYSIS_TUNING.face_step, stepSecs: ANALYSIS_TUNING.face_step / metadata.fps, confidence: ANALYSIS_TUNING.face_confidence,
        },
        progress,
      );
      frames = found.map(({ at, faces: boxes }) => ({ at, faces: boxes.map(([x, y, w, h, score]) => ({ x, y, width: w, height: h, score })) }));
      facesOffered = true;
    } catch (error) {
      if (!/isn't available/.test((error as Error).message ?? "")) throw error;
      facesOffered = false;
    }
  }
  const withFaces = faces && facesOffered === true;
  if (faces && !withFaces) model = NO_FACE_MODEL;
  progress(1);
  const analysis: ClipAnalysis = { start, end, tuning: ANALYSIS_TUNING, model, scenes, frames: withFaces ? frames : [], faces: withFaces };
  console.info(
    `local backend: Job ${job.id}: analysed ${start}-${end} in ${((Date.now() - began) / 1000).toFixed(1)} s: ${scenes.length} scenes` +
      (withFaces ? `, faces in ${frames.filter((frame) => frame.faces.length).length} of ${frames.length} sampled frames` : ", no face detector"),
  );
  writeJson(jobs.file(job.id, ANALYSIS_DIR, analysisFile(start, end).split("/")[1]), analysis);
  return analysis;
}

export { CLIPS_DIR, JobConflict };
