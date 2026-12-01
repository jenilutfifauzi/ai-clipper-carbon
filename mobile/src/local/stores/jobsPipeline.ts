// The Worker and the Pipeline (backend/app/worker.py, app/pipeline.py) for what the phone can run
// yet: an uploaded master file's downloading stage (it is read, as UploadVideoSource does) and a
// Project's opening (`_open_project`), one Job at a time, in the order they were queued. A Job from a
// YouTube link stays queued, and an upload that isn't a Project stops in error at its transcribing
// stage: both need what later slices bring (.scratch/mobile-offline/spec.md).

import type { Candidate, JobWarning, Source, Transcript } from "@/shared/api";

import { newHexId } from "../storage";
import { projectCandidate } from "./candidates";
import { jobs, mediaItems, savedTemplates } from "./jobs";
import { probeVideo } from "./jobsMedia";
import { DEFAULT_TEMPLATE, JobConflict, RUNNING, STOPPABLE, type StoredJob } from "./jobsModel";

export const URL_JOBS_UNAVAILABLE = "Making clips from a YouTube link isn't available on the phone yet: the Job waits here until it is.";
export const TRANSCRIPTION_UNAVAILABLE = "Transcribing isn't available on the phone yet: open the video as a Project to edit it.";

class JobStopped extends Error {}

const queue: string[] = [];
let current: string | null = null;
// The Jobs the owner has asked to stop, until they are run again.
const stops = new Set<string>();

// Whether the Worker is running a Job (settings can't change meanwhile, as on the server).
export const workerBusy = (): boolean => current !== null;

export function submit(jobId: string): void {
  if (!queue.includes(jobId)) queue.push(jobId);
  // Run after the request that queued it has answered, as the server's worker does.
  setTimeout(() => void drain(), 0);
}

async function drain(): Promise<void> {
  if (current !== null) return;
  while (queue.length) {
    current = queue.shift()!;
    try {
      await run(current);
    } catch (error) {
      console.error("local backend: Job", current, error);
    } finally {
      stops.delete(current);
      current = null;
    }
  }
}

// Queue again the Jobs the app was closed on: those queued, and those cut short in a stage.
export function resumeInterrupted(): void {
  for (const job of [...jobs.all()].reverse()) {
    if (job.status === "queued" || RUNNING.has(job.status)) submit(job.id);
  }
}

// Queue a Job in error again; it resumes from the stage it failed in.
export function retry(jobId: string): StoredJob {
  stops.delete(jobId);
  const job = jobs.update(jobId, { status: "queued", stage: null, error: null, progress: null, message: null }, new Set(["error"]));
  submit(jobId);
  return job;
}

// Queue a stopped Job again; it resumes from the stage it stopped in.
export function resume(jobId: string): StoredJob {
  stops.delete(jobId);
  const job = jobs.update(jobId, { status: "queued", stage: null, error: null, progress: null, message: null }, new Set(["stopped"]));
  submit(jobId);
  return job;
}

// Stop a Job on its way to review: one queued or waiting at once, a running one when its stage ends.
export function stop(jobId: string): StoredJob {
  const job = jobs.get(jobId);
  if (!STOPPABLE.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
  stops.add(jobId);
  if (job.status === "queued" || job.status === "waiting_quota") {
    const index = queue.indexOf(jobId);
    if (index !== -1 && current !== jobId) queue.splice(index, 1);
    return jobs.update(jobId, { status: "stopped", progress: null, message: null, quota: null }, new Set(["queued", "waiting_quota"]));
  }
  return jobs.update(jobId, { message: "Stopping…" }, RUNNING);
}

function stopped(jobId: string): StoredJob {
  return jobs.update(jobId, { status: "stopped", progress: null, message: null, quota: null });
}

type Stage = [StoredJob["status"], (job: StoredJob) => Promise<StoredJob>];

async function run(jobId: string): Promise<void> {
  let job = jobs.find(jobId);
  if (job === null || !(job.status === "queued" || RUNNING.has(job.status))) return;
  if (job.upload === null) {
    if (job.message !== URL_JOBS_UNAVAILABLE) jobs.update(jobId, { message: URL_JOBS_UNAVAILABLE });
    return;
  }
  const stages: Stage[] =
    job.project !== null
      ? [
          ["downloading", download],
          ["transcribing", openProject],
        ]
      : [
          ["downloading", download],
          ["transcribing", transcribe],
        ];
  const first = stages.findIndex(([stage]) => !done(job!, stage));
  for (const [stage, runStage] of first === -1 ? [] : stages.slice(first)) {
    if (stops.has(jobId)) {
      stopped(jobId);
      return;
    }
    job = jobs.update(jobId, {
      status: stage,
      stage,
      error: null,
      progress: null,
      message: null,
      warnings: job!.warnings.filter((warning) => warning.stage !== stage),
    });
    try {
      job = await runStage(job);
    } catch (error) {
      if (stops.has(jobId) || error instanceof JobStopped) {
        stopped(jobId);
        return;
      }
      const message = (error instanceof Error && error.message) || String(error);
      jobs.update(jobId, { status: "error", error: message, message: null, quota: null });
      return;
    }
  }
  if (stops.has(jobId)) {
    stopped(jobId);
    return;
  }
  jobs.update(jobId, { status: "review", stage: null, progress: null, message: null, quota: null });
}

// Whether a stage's output is complete, so that a run skips it (Pipeline._done).
function done(job: StoredJob, stage: StoredJob["status"]): boolean {
  if (stage === "downloading") {
    return job.source !== null && [job.source.video, job.source.caption_track, job.source.preview].every((name) => !name || jobs.file(job.id, name).exists);
  }
  if (stage === "transcribing") return jobs.hasTranscript(job.id);
  return false;
}

// The uploaded master file, read for its metadata: the Job's Source.
async function download(job: StoredJob): Promise<StoredJob> {
  const name = job.upload!.file;
  const video = jobs.file(job.id, name);
  if (!video.exists) throw new Error(`The uploaded file ${name} is missing: upload it again in a new Job`);
  const probed = await probeVideo(video.uri, name);
  if (!probed.playable) {
    // The backend makes a preview copy the browser can play (app/preview.py); the phone can't yet.
    throw new Error(`This phone can't play ${probed.codec} video, and making a playable copy isn't available on the phone yet`);
  }
  if (stops.has(job.id)) throw new JobStopped();
  const source: Source = {
    video: name,
    caption_track: null,
    metadata: { duration: probed.duration, fps: probed.fps, width: probed.width, height: probed.height, codec: probed.codec },
    preview: null,
  };
  return jobs.update(job.id, { source });
}

async function transcribe(): Promise<StoredJob> {
  throw new Error(TRANSCRIPTION_UNAVAILABLE);
}

// A Project's one Candidate: its whole Source, then each of its Media Library videos whole, fitted
// to the Canvas and uncaptioned; then its empty Transcript (Pipeline._open_project).
async function openProject(job: StoredJob): Promise<StoredJob> {
  const lengths = new Map(mediaItems().flatMap((item) => (item.duration !== null ? [[item.id, item.duration] as const] : [])));
  const media = job.project!.media;
  const missing = media.filter((id) => !lengths.has(id));
  if (missing.length) throw new Error(`Not in the Media Library any more: ${missing.join(", ")}`);
  const transcript: Transcript = { language: job.options.language, source: "whisper", words: [], segments: [] };
  const fresh: Candidate[] = [
    projectCandidate(newHexId(8), job.source!.metadata.duration, job.options.aspect, media.map((id) => ({ id, duration: lengths.get(id)! }))),
  ];
  const templates = savedTemplates();
  if (job.options.template === DEFAULT_TEMPLATE) {
    job = jobs.update(job.id, { options: { ...job.options, template: templates.default } });
  }
  const template = job.options.template;
  if (template !== null) {
    const notice = templates.ids.includes(template)
      ? `Template ${template} can't be applied on the phone yet: new Candidates are made without it.`
      : `Template ${template} was deleted: new Candidates are made without it.`;
    const told: JobWarning = { stage: "transcribing", message: notice };
    job = jobs.update(job.id, { warnings: [...job.warnings, told] });
  }
  // One left by an earlier run (stopped or failed before the Transcript was written) is kept.
  jobs.changeCandidates(job.id, (_, previous) => [previous.length ? previous : fresh, null]);
  jobs.saveTranscript(job.id, transcript);
  return jobs.get(job.id);
}
