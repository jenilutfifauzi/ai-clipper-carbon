// The app's Mattes (backend/app/matte.py, api.py's matte routes, rendering.py's source_mattes,
// media_mattes and matte_wanted) over the phone's stores: the Source's in `jobs/<id>/mattes/`, a Media
// Library video's or image's in `media/<id>.mattes/`, made by the MatteRunner (vision/mattes.ts) with
// modules/vision and FFmpegKit once the person model (stores/personModel.ts) is downloaded.
//
// For the render (stores/renders.ts, renderContext.ts): `wantedOf` and `runner.make` are what
// rendering.py's matte_wanted and MatteRunner.make are; `sourceMattes` and `mediaMattes` give each
// item's Mattes, whose `path` names a piece's file.

import type { Candidate, PreviewPlan } from "@/shared/api";

import Vision from "../../../modules/vision";
import { HttpError, LocalFile } from "../http";
import { pipeDir } from "../native/faces";
import { ffmpegRunner } from "../native/ffmpeg";
import { beginWork } from "../native/work";
import { joinPath, renderIo } from "../render/io";
import { candidateMediaIds, mainTrack } from "../render/candidateModel";
import { dataDir } from "../storage";
import type { RenderPlan } from "../render/planner";
import { matteWanted, MATTES_DIR, MatteBusy, MatteRunner, Mattes, previewMattes, type MatteStatus, type Wanted } from "../vision/mattes";
import { VisionUnavailable, type VisionNative } from "../vision/native";
import { jobs } from "./jobs";
import type { StoredJob } from "./jobsModel";
import * as media from "./media";
import * as personModel from "./personModel";
import { pathOf } from "./renderIo";

export { MatteBusy };

const MATTER_UNAVAILABLE = "Background removal isn't available in this build of the app (Expo Go, or a build without modules/vision)";

// renders.jobPath, here so that the render can import this module.
const jobPath = (jobId: string, ...parts: string[]): string => joinPath(pathOf(jobs.dir(jobId).uri), ...parts);

export const runner = new MatteRunner(
  personModel.installed,
  () => {
    if (!Vision) throw new VisionUnavailable(MATTER_UNAVAILABLE);
    return { native: Vision as unknown as VisionNative, ffmpeg: ffmpegRunner(), pipeDir: pipeDir(), model: pathOf(personModel.modelFile().uri) };
  },
  () => beginWork("mattes", "Removing the background"),
);

// source_mattes: the Matte pieces of the Job's Source, made from its video.
export function sourceMattes(job: StoredJob): Mattes {
  const metadata = job.source!.metadata;
  return new Mattes(jobPath(job.id, MATTES_DIR), jobPath(job.id, job.source!.video), [metadata.width, metadata.height, metadata.fps], metadata.duration);
}

const mediaFolder = (mediaId: string): string => joinPath(pathOf(dataDir(media.MEDIA_DIR).uri), `${mediaId}.mattes`);

// MediaStore.mattes, as media_mattes looks it up: a video's or an image's Matte, made from its file;
// null for a song or an item that isn't there.
export function mediaMattes(mediaId: string): Mattes | null {
  const item = media.find(mediaId);
  if (!item || item.kind === "audio" || !item.width || !item.height) return null;
  let file: string;
  try {
    file = pathOf(media.file(mediaId).uri);
  } catch {
    return null;
  }
  return new Mattes(mediaFolder(mediaId), file, [item.width, item.height, item.fps ?? 0], item.duration ?? 0, item.kind === "image");
}

// matte_wanted for a saved Candidate (or a state of one) of the Job.
export function wantedOf(job: StoredJob, candidate: Candidate): Map<string, Wanted[]> {
  return matteWanted(mainTrack(candidate) as never, (candidate.overlays ?? []) as never, sourceMattes(job), mediaMattes);
}

const part = (status: MatteStatus) => ({ state: status.state, progress: status.progress, error: status.error });

// POST /jobs/{job_id}/candidates/{candidate_id}/matte: how the Matte of the saved Candidate's cut-out
// Segments and Overlays is coming along; the pieces missing are asked for now, latest first. With
// `retry`, their failures are forgotten and they are made again.
export async function candidateMatte(jobId: string, candidateId: string, retry: boolean) {
  const job = jobs.find(jobId);
  if (job === null) throw new HttpError(404, `No Job ${jobId}`);
  const candidate = (jobs.loadCandidates(jobId) ?? []).find((c) => c.id === candidateId);
  if (!candidate || !job.source) throw new HttpError(404, `Job ${jobId} has no Candidate ${candidateId}`);
  const wanted = wantedOf(job, candidate);
  const pieces = [...wanted.values()].flat();
  await (retry ? runner.retry(pieces) : runner.ask(pieces));
  const overlays = new Set((candidate.overlays ?? []).map((overlay) => overlay.id));
  const segments: Record<string, ReturnType<typeof part>> = {};
  const overlaid: Record<string, ReturnType<typeof part>> = {};
  for (const [id, item] of wanted) (overlays.has(id) ? overlaid : segments)[id] = part(await runner.status(item));
  return { ...part(await runner.status(pieces)), segments, overlays: overlaid };
}

// api.ask_mattes: ask for the pieces the saved `candidate`'s cut-out items lack (a save, a draft).
export async function askMattes(jobId: string, candidate: Candidate): Promise<void> {
  const job = jobs.find(jobId);
  if (job?.source) await runner.ask([...wantedOf(job, candidate).values()].flat());
}

// After a save of the Job's Candidates (api._after_save), or a draft's Preview Plan: their missing
// pieces asked for, in the background.
export function askAfterSave(jobId: string, saved: Candidate[]): void {
  for (const candidate of saved) {
    askMattes(jobId, candidate).catch((error: unknown) => console.warn(`local backend: asking for a Matte failed: ${(error as Error).message}`));
  }
}

// The Preview Plan with the Matte pieces and reversed copies its cut-out pictures read, by the
// runner's version, where they are served (editor.preview_mattes; the preview-plan route's).
export async function withPreviewMattes(job: StoredJob, preview: PreviewPlan): Promise<PreviewPlan> {
  const listed = await previewMattes(preview.plan as unknown as RenderPlan, job.id, runner.version, sourceMattes(job), mediaMattes);
  return { ...preview, ...listed };
}

// When a Job is opened (api.get_job): its unused Matte pieces swept, in the background.
export function sweepOnOpen(jobId: string): void {
  sweepMattes(jobId).catch((error: unknown) => console.warn(`local backend: sweeping Mattes failed: ${(error as Error).message}`));
}

// GET /media/{media_id}/mattes/{name:path}: a video's or an image's Matte piece, or a reversed copy of
// it; 404 until it is made.
export async function mediaMatteFile(mediaId: string, name: string): Promise<LocalFile> {
  const mattes = mediaMattes(mediaId);
  if (mattes === null) throw new HttpError(404, `No video or image ${mediaId}`);
  const parts = name.split("/");
  const suffix = name.slice(name.lastIndexOf("."));
  const inside = parts.every((p) => p !== "" && p !== "." && p !== "..");
  const file = joinPath(mattes.folder, name);
  if (!inside || ![".mp4", ".png"].includes(suffix) || parts[parts.length - 1].startsWith(".") || !(await renderIo().exists(file))) {
    throw new HttpError(404, `No Matte ${name} of ${mediaId}`);
  }
  return new LocalFile(`file://${encodeURI(file)}`, suffix === ".png" ? "image/png" : "video/mp4");
}

// DELETE /models/person: the person model removed, and with it every Matte (every Job's MATTES_DIR,
// every Media Library item's). 409 while a Matte is being made, or the model is being downloaded.
export async function removePersonModel(): Promise<void> {
  try {
    await runner.idle("A Matte is being made: remove the person model once it is done", async () => {
      Vision?.releaseModel();
      personModel.remove();
      const io = renderIo();
      for (const job of jobs.all()) await io.remove(jobPath(job.id, MATTES_DIR));
      const library = pathOf(dataDir(media.MEDIA_DIR).uri);
      for (const name of await io.list(library)) if (name.endsWith(".mattes")) await io.remove(joinPath(library, name));
    });
  } catch (error) {
    if (error instanceof MatteBusy || error instanceof personModel.PersonModelBusy) throw new HttpError(409, error.message);
    throw error;
  }
}

// sweep_unused's Mattes: the pieces and reversed copies none of the Job's Candidates nor any state in
// their Revision History reads, of its Source and of every video and image no other Job's Candidates
// use. Called when the Job is opened.
export async function sweepMattes(jobId: string): Promise<void> {
  const job = jobs.find(jobId);
  if (!job?.source) return;
  const states: Candidate[] = [];
  for (const candidate of jobs.loadCandidates(jobId) ?? []) {
    states.push(candidate, ...jobs.revisionHistory(jobId, candidate.id).map((entry) => entry.candidate as Candidate));
  }
  const read = new Set<string>();
  for (const state of states) {
    for (const wanted of wantedOf(job, state).values()) for (const [mattes, subject, piece] of wanted) read.add(await mattes.path(subject, runner.version, piece));
  }
  const source = sourceMattes(job);
  await runner.sweep(source.folder, read);
  const elsewhere = new Set<string>();
  for (const other of jobs.all()) {
    if (other.id === jobId) continue;
    for (const candidate of jobs.loadCandidates(other.id) ?? []) for (const id of candidateMediaIds(candidate)) elsewhere.add(id);
  }
  for (const item of media.all()) {
    if (item.kind === "audio" || elsewhere.has(item.id)) continue;
    const folder = mediaFolder(item.id);
    if (await renderIo().exists(folder)) await runner.sweep(folder, read);
  }
}
