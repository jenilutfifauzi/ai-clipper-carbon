// What the render port (src/local/render, pure) is given by the app: the Faces it measures and draws
// text with (render/fonts.ts), the Looks it grades with (render/grading.ts), the style Presets, Logos
// and Media Library items it plans with; and what it draws from (rendering.drawing_inputs): the files
// a plan plays, its Logo, its reversed items' Retimed copies and its picture layers' pictures. Also the
// editor's Preview Plan and the Export files (app/editor.py, app/export_files.py) over them.

import type { Candidate, PreviewPlan, SavedExport, Transcript, Word } from "@/shared/api";

import { ffmpegRunner } from "../native/ffmpeg";
import { MEASURED_DIR } from "../render/audioEffects";
import { ANALYSIS_TUNING, CAMERA_TUNING } from "../render/config";
import { previewPlan, type PreviewJob } from "../render/editor";
import { EXPORT_SETTINGS, type ExportSettings } from "../render/encoding";
import { audioName, EXPORTS_DIR, exportUrl, frameName, type AudioFormat } from "../render/exportFiles";
import { metricsOf, setFaces, type FontMetrics, type RenderFace } from "../render/fonts";
import { LookNotFound, lookTables, mixedCubeText, mixedCubeName, provideLooks, type LookInfo } from "../render/grading";
import { joinPath, renderIo } from "../render/io";
import { makePictures, PICTURES_DIR } from "../render/layerPictures";
import { renderPlanDuration, renderPlanPictureLayers, type RenderPlan } from "../render/planner";
import { pictureLayouts, Renderer, RenderStopped } from "../render/renderer";
import { candidatePlan, mainTrack, musicWords, playedMedia, transcriptWords, type MediaEntry, type StylesOf } from "../render/rendering";
import { readFromCopies } from "../render/retimed";
import { InvalidStyle, resolvedStyles } from "../render/styles";
import { dataDir, dataFile } from "../storage";
import * as fonts from "./fonts";
import { jobs } from "./jobs";
import type { StoredJob } from "./jobsModel";
import * as logos from "./logos";
import * as looks from "./looks";
import { parseCube } from "./looksCube";
import * as media from "./media";
import { mediaWords } from "./mediaWords";
import { jobPath, savedAnalysis, savedWords } from "./renders";
import { pathOf } from "./renderIo";
import { fullCopyOf } from "./retimedCopies";
import { savedWhisperModel } from "./settings";
import * as styles from "./styles";

export { InvalidStyle, RenderStopped };
export const DEFAULT_EXPORT_SETTINGS: ExportSettings = EXPORT_SETTINGS;

// ---- Faces ----

// Measures read from Face files, by id and file hash: a Face's file never changes under its hash.
const measured = new Map<string, FontMetrics>();

// Every Face (bundled, imported, the fallback) with its file's path and measures, given to the port.
async function loadFaces(): Promise<void> {
  const bundledDir = await ffmpegRunner().fontsDir();
  const given: RenderFace[] = [];
  for (const face of [...fonts.all(), fonts.find(fonts.FALLBACK_FACE)!]) {
    const path =
      face.file === null || !fonts.hasFile(face)
        ? null
        : face.bundled
          ? joinPath(bundledDir, face.file)
          : pathOf(dataFile(fonts.IMPORTED_DIR, face.file).uri);
    let metrics: FontMetrics | null = null;
    if (path !== null) {
      const key = `${face.id}/${face.sha256}`;
      metrics = measured.get(key) ?? null;
      if (metrics === null) {
        metrics = metricsOf(await renderIo().readBytes(path));
        measured.set(key, metrics);
      }
    }
    given.push({ id: face.id, path, metrics, sha256: face.sha256, label: face.label, family: face.family, bundled: face.bundled } as RenderFace);
  }
  setFaces(given);
}

// ---- Looks ----

const LOOKS_DIR = () => pathOf(dataDir(looks.IMPORTED_DIR).uri).replace(/\/$/, "");

provideLooks({
  find(lookId): LookInfo | null {
    try {
      const look = looks.get(lookId);
      return { id: look.id, adjust: look.adjust as unknown as LookInfo["adjust"], has_table: look.has_table, fit: look.fit as unknown as LookInfo["fit"] };
    } catch {
      return null;
    }
  },
  table(lookId, intensity) {
    if (!dataFile(looks.IMPORTED_DIR, `${lookId}.cube`).exists) throw new LookNotFound(lookId);
    return joinPath(LOOKS_DIR(), tableName(lookId, intensity));
  },
});

const tableName = (lookId: string, intensity: number) => mixedCubeName(lookId, intensity);

// The Imported Looks' tables at the intensities `plan` grades with, made now when they aren't there
// (ImportedLooks.table mixes them on demand; the port's grading only names them).
async function makeLookTables(plan: RenderPlan): Promise<void> {
  const grades = [plan.grade, ...plan.segments.map((segment) => segment.grade), ...plan.overlays.map((overlay) => overlay.grade), ...plan.behind.map((overlay) => overlay.grade)]
    .filter(Boolean) as Parameters<typeof lookTables>[0];
  for (const table of lookTables(grades)) {
    const path = joinPath(LOOKS_DIR(), table.name);
    if (await renderIo().exists(path)) continue;
    const full = joinPath(LOOKS_DIR(), `${table.look}.cube`);
    const { table: cube } = parseCube(await renderIo().readText(full));
    await renderIo().writeText(path, mixedCubeText(cube.size, cube.values, table.intensity));
  }
}

// ---- Planning ----

const asEntry = (item: media.MediaItem | null): MediaEntry | null => item as unknown as MediaEntry | null;

export interface PlanContext {
  presets: StylesOf;
  logos: { find(logoId: string | null | undefined): { width: number; height: number } | null };
  media: { find(mediaId: string): MediaEntry | null };
}

// What planning reads, the Faces and Looks given to the port first.
export async function planContext(): Promise<PlanContext> {
  await loadFaces();
  const presets = styles.all();
  return {
    presets: (presetId, overrides) => resolvedStyles(presets as never, presetId, overrides as never),
    logos: { find: (logoId) => logos.find(logoId) },
    media: { find: (mediaId) => asEntry(media.find(mediaId)) },
  };
}

// ---- What a render draws from (rendering.drawing_inputs) ----

export class BackgroundRemovalUnavailable extends Error {}

export interface DrawingInputs {
  plan: RenderPlan;
  logo: string | null;
  files: Record<string, string>;
  pictures: Record<string, string>;
}

// `plan` reading its reversed items from their full-size Retimed copies (made now if need be, each
// copy's progress from `copies(count)`), its Logo's file, the files of the Media Library items it
// plays, and its picture layers' pictures at the export's size. A cut-out picture (Background
// removal) needs the person model, which the phone hasn't got: it fails as the server's does without it.
export async function drawingInputs(
  plan: RenderPlan,
  exportSettings: ExportSettings,
  job: StoredJob,
  copies: (count: number) => (done: number) => void = () => () => undefined,
): Promise<DrawingInputs> {
  const cut = [
    ...plan.segments.map((item) => ["Segment", item] as const),
    ...plan.overlays.map((item) => ["Overlay", item] as const),
    ...plan.behind.map((item) => ["Overlay", item] as const),
  ].find(([, item]) => item.background_removal != null);
  if (cut) throw new BackgroundRemovalUnavailable(`${cut[0]} ${cut[1].id}'s background couldn't be removed: the person model isn't offered here`);
  const logoId = plan.watermark?.logo ?? null;
  const logo = logoId ? pathOf(logos.file(logoId).uri) : null;
  const files: Record<string, string> = {};
  for (const mediaId of playedMedia(plan)) files[mediaId] = pathOf(media.file(mediaId).uri);
  const count =
    plan.segments.filter((segment) => segment.reverse && segment.hold == null).length +
    [...plan.overlays, ...plan.behind, ...plan.audio].filter((event) => event.reverse).length;
  const [read, played] = await readFromCopies(plan, files, fullCopyOf(job, copies(Math.max(count, 1))));
  await makeLookTables(read);
  const pictures = await makePictures(pictureLayouts(read, exportSettings), jobPath(job.id, PICTURES_DIR));
  return { plan: read, logo, files: played, pictures };
}

export const clipRenderer = (): Renderer => new Renderer();

// ---- The editor's Preview Plan (app/editor.py) ----

export async function previewOf(job: StoredJob, transcript: Transcript, candidate: Candidate, fps: number | null = null): Promise<PreviewPlan> {
  const context = await planContext();
  const source = job.source!;
  const { language } = job.options;
  const model = savedWhisperModel().id;
  const duration = source.metadata.duration;
  const previewJob: PreviewJob = { id: job.id, options: job.options, preparing: job.preparing, transcribing: job.transcribing, metadata: source.metadata };
  const preview = previewPlan(
    previewJob,
    transcript,
    candidate,
    {
      words: (start, end) => savedWords(job.id, start, end, language, model),
      analysis: (start, end, faces) => savedAnalysis(job.id, start, end, ANALYSIS_TUNING, faces),
      atHand: (start, end) => savedWords(job.id, start, end, language, model) ?? transcriptWords(transcript, start, end, duration),
    },
    context.presets,
    CAMERA_TUNING,
    context.logos,
    context.media,
    {
      status: (mediaId, lang) => mediaWords.status(mediaId, lang, model),
      saved: (mediaId, lang) => mediaWords.saved(mediaId, lang, model),
      error: (mediaId, lang) => mediaWords.error(mediaId, lang, model),
    },
    fps,
  );
  // Its picture layers' pictures, which the preview shows: made now if they aren't there.
  await makePictures(
    renderPlanPictureLayers(preview.plan as unknown as RenderPlan).map((event) => event.layout),
    jobPath(job.id, PICTURES_DIR),
  );
  return preview;
}

// ---- Export files (app/export_files.py) ----

async function savedExport(job: StoredJob, relative: string): Promise<SavedExport> {
  const file = jobs.file(job.id, ...relative.split("/"));
  const modified = file.info().modificationTime ?? Date.now();
  return { path: pathOf(file.uri), name: file.name, url: exportUrl(job.id, relative, Math.round(modified * 1e6)) };
}

// Draw the frame of `plan` shown at `at` seconds into it, at the export's size, as a PNG at `path`.
export async function drawFrame(job: StoredJob, plan: RenderPlan, at: number, path: string, exportSettings: ExportSettings): Promise<void> {
  const drawn = await drawingInputs(plan, exportSettings, job);
  await clipRenderer().frame(jobPath(job.id, job.source!.video), drawn.plan, at, path, drawn.logo, drawn.files, drawn.pictures, exportSettings);
}

// Save the frame shown at `at` in the Job's exports/ as its frame_name.
export async function saveFrame(job: StoredJob, candidateId: string, plan: RenderPlan, at: number, exportSettings: ExportSettings): Promise<SavedExport> {
  const relative = `${EXPORTS_DIR}/${frameName(candidateId, at, plan.fps, renderPlanDuration(plan))}`;
  await drawFrame(job, plan, at, jobPath(job.id, relative), exportSettings);
  return savedExport(job, relative);
}

// Compare render: the frame drawn outside the Job, never kept (a fresh file each time).
export async function compareFrame(job: StoredJob, plan: RenderPlan, at: number, exportSettings: ExportSettings): Promise<string> {
  const folder = await renderIo().tempDir("compare-");
  const path = joinPath(folder, "frame.png");
  await drawFrame(job, plan, at, path, exportSettings);
  return `file://${encodeURI(path)}`;
}

// Save the Candidate's sound alone at the export's loudness as its audio_name (export_files.save_audio).
export async function saveAudio(
  job: StoredJob,
  transcript: Transcript | null,
  candidate: Candidate,
  format: AudioFormat,
  exportSettings: ExportSettings,
): Promise<SavedExport> {
  const source = job.source!;
  const duration = source.metadata.duration;
  const { language } = job.options;
  const model = savedWhisperModel().id;
  const atHand = (start: number, end: number): Word[] =>
    savedWords(job.id, start, end, language, model) ?? (transcript ? transcriptWords(transcript, start, end, duration) : []);
  const words = mainTrack(candidate).map((segment) => (segment.media != null || segment.hold != null || segment.reverse ? [] : atHand(segment.start, segment.end)));
  const context = await planContext();
  const plan = candidatePlan(
    candidate, source.metadata, words, mainTrack(candidate).map(() => null), context.presets, CAMERA_TUNING, null, context.media,
    null, false, musicWords(candidate, atHand),
  );
  // Its picture isn't drawn: an Overlay's sound is among the plan's audio, so its picture needs no copy.
  const files: Record<string, string> = {};
  const unpictured = { ...plan, overlays: [] };
  for (const mediaId of playedMedia(unpictured)) files[mediaId] = pathOf(media.file(mediaId).uri);
  const [read, played] = await readFromCopies(unpictured, files, fullCopyOf(job));
  const relative = `${EXPORTS_DIR}/${audioName(candidate.id, format)}`;
  await clipRenderer().renderAudio(
    jobPath(job.id, source.video), read, jobPath(job.id, relative), format, exportSettings.loudness, played, jobPath(job.id, MEASURED_DIR),
  );
  return savedExport(job, relative);
}

// A caption file written where the route serves it from (the server answers its text).
export async function captionsFile(jobId: string, candidateId: string, text: string, format: string): Promise<string> {
  const folder = await renderIo().tempDir("captions-");
  const path = joinPath(folder, `${candidateId}.${format}`);
  await renderIo().writeText(path, text);
  return `file://${encodeURI(path)}`;
}
