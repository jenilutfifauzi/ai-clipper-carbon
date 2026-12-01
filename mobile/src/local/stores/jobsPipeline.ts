// The Worker and the Pipeline (backend/app/worker.py, app/pipeline.py) for what the phone can run
// yet, one Job at a time, in the order they were queued: an uploaded master file's downloading stage
// (it is read, as UploadVideoSource does), its transcribing stage (Whisper on the phone, whisper.ts),
// its analyzing stage (Selection, selection.ts, with the LLM called from the phone, llm.ts), and a
// Project's opening (`_open_project`); and a Job `rendering`, whose queued Media Words, preparations
// and Clips the render queue runs (renders.ts, rendering.py's Renders). A Job from a YouTube link stays queued:
// it needs what a later slice brings (.scratch/mobile-offline/spec.md). A Job that finds the LLM's
// quota used up, or the LLM busy, waits in `waiting_quota` and is queued again when its wait is over.

import * as Crypto from "expo-crypto";

import type { Candidate, JobStatus, JobWarning, Source, Transcript, Word } from "@/shared/api";

import { newHexId } from "../storage";
import { projectCandidate, pyRound, type Episode } from "./candidates";
import { branded, gone, type Template } from "../render/templatesApply";
import * as templates from "./templates";
import { jobs, mediaItems, savedTemplates } from "./jobs";
import { probeVideo } from "./jobsMedia";
import { makePreview } from "../render/preview";
import { pathOf } from "./renderIo";
import { DEFAULT_TEMPLATE, JobConflict, RUNNING, STOPPABLE, type StoredJob } from "./jobsModel";
import { llmChoice, llmFor, llmName, Overloaded, PacedLlm, QuotaExceeded, requestInterval, sleep, type ScoreResponse } from "./llm";
import * as media from "./media";
import { MediaWordsFailed, mediaWords } from "./mediaWords";
import { keepReviewed, keptScores, quotaWait, reviewedCount, select, SELECTION, snap } from "./selection";
import { llmSettings, savedWhisperModel } from "./settings";
import {
  chunkProgress,
  DECODING_MESSAGE,
  downloadMessage,
  downloadProgress,
  transcribingMessage,
  transcriptOf,
  type WhisperModel,
} from "./transcription";
import { runRenders } from "./renders";
import { transcriber, TranscriptionStopped, type Decoded } from "./whisper";

export const URL_JOBS_UNAVAILABLE = "Making clips from a YouTube link isn't available on the phone yet: the Job waits here until it is.";
// The statuses in which a Job's videos' Media Words can be queued (rendering.RENDERABLE).
const RENDERABLE: ReadonlySet<string> = new Set(["review", "rendering"]);

class JobStopped extends Error {}

const queue: string[] = [];
let current: string | null = null;
// The Jobs the owner has asked to stop, until they are run again.
const stops = new Set<string>();
// What cuts the running Job's LLM request or wait short when it is asked to stop.
const aborts = new Map<string, AbortController>();
// The Jobs waiting for the LLM, each with the timer that queues it again (Worker._wake_later).
const wakes = new Map<string, ReturnType<typeof setTimeout>>();
// The LLM's requests, paced across Jobs (Pipeline.llm).
const paced = new PacedLlm();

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

// Queue again the Jobs the app was closed on: those queued, those cut short in a stage, and those
// whose videos' Media Words were queued (Worker._take_back).
export function resumeInterrupted(): void {
  for (const job of [...jobs.all()].reverse()) {
    if (job.status === "waiting_quota") wakeLater(job);
    else if (job.status === "queued" || job.status === "rendering" || RUNNING.has(job.status)) submit(job.id);
  }
}

// Queue the Job again once its wait for the LLM is over.
function wakeLater(job: StoredJob): void {
  clearTimeout(wakes.get(job.id));
  const delay = Math.max(0, Date.parse(job.quota!.retry_at) - Date.now());
  const wake = () => {
    wakes.delete(job.id);
    try {
      jobs.update(job.id, { status: "queued", stage: null, progress: null, message: null }, new Set(["waiting_quota"]));
    } catch {
      return; // deleted or stopped meanwhile
    }
    submit(job.id);
  };
  wakes.set(job.id, setTimeout(wake, delay));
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
    clearTimeout(wakes.get(jobId));
    wakes.delete(jobId);
    const index = queue.indexOf(jobId);
    if (index !== -1 && current !== jobId) queue.splice(index, 1);
    return jobs.update(jobId, { status: "stopped", progress: null, message: null, quota: null }, new Set(["queued", "waiting_quota"]));
  }
  const stopping = jobs.update(jobId, { message: "Stopping…" }, RUNNING);
  // A transcription is stopped at once, Whisper's memory freed (Pipeline.stop); so is an LLM request.
  if (current === jobId && job.status === "transcribing") transcriber.stop();
  aborts.get(jobId)?.abort();
  return stopping;
}

function stopped(jobId: string): StoredJob {
  return jobs.update(jobId, { status: "stopped", progress: null, message: null, quota: null });
}

type Stage = [StoredJob["status"], (job: StoredJob) => Promise<StoredJob>];

async function run(jobId: string): Promise<void> {
  let job = jobs.find(jobId);
  if (job?.status === "rendering") return runRenders(jobId);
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
          ["analyzing", analyze],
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
      if (stops.has(jobId) || error instanceof JobStopped || error instanceof TranscriptionStopped) {
        stopped(jobId);
        return;
      }
      if (error instanceof QuotaExceeded || error instanceof Overloaded) {
        await waitForLlm(jobId, error);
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
  if (stops.has(job.id)) throw new JobStopped();
  const metadata = { duration: probed.duration, fps: probed.fps, width: probed.width, height: probed.height, codec: probed.codec };
  // A video the phone's player can't play gets a preview copy it can (app/preview.py's make_preview),
  // as the server makes one the browser can play; Clips are still rendered from the master.
  const preview = probed.playable ? null : await playableCopy(job, name, metadata, `${probed.codec} video`);
  const source: Source = { video: name, caption_track: null, metadata, preview };
  return jobs.update(job.id, { source });
}

// Make the Job's preview copy (Pipeline._preview), its progress shown on the Job; stopped with the Job.
async function playableCopy(job: StoredJob, name: string, metadata: Source["metadata"], reason: string): Promise<string> {
  jobs.update(job.id, { progress: 0, message: `Making a preview copy the phone can play (the Source is ${reason}).` });
  const aborter = new AbortController();
  let reported = 0;
  const began = Date.now();
  try {
    const made = await makePreview(pathOf(jobs.file(job.id, name).uri), metadata, (done) => {
      if (stops.has(job.id)) aborter.abort();
      const percent = Math.floor(done * 100);
      if (percent !== reported) {
        reported = percent;
        jobs.update(job.id, { progress: percent / 100 });
      }
    }, undefined, aborter.signal);
    const elapsed = (Date.now() - began) / 1000;
    console.log(`local backend: Job ${job.id}: made the preview copy of ${metadata.duration.toFixed(0)} s of ${reason} in ${elapsed.toFixed(0)} s`);
    return made;
  } catch (error) {
    if (stops.has(job.id)) throw new JobStopped();
    throw error;
  }
}

// A whole-episode transcription on the phone (Pipeline._transcribe_locally; an upload has no caption
// track): Whisper's model fetched first if it isn't here, the sound decoded, then each chunk heard in
// turn. The Transcript is saved whole, as the stage's last step, so that a stopped or failed run
// starts over and a Retry after it skips the stage (`done`).
async function transcribe(job: StoredJob): Promise<StoredJob> {
  const source = job.source!;
  const model = savedWhisperModel();
  const parts: Word[][] = [];
  const began = Date.now();
  let audio: Decoded;
  try {
    let shown: string | null = null;
    await transcriber.prepare(model, (arrived, total) => {
      const message = downloadMessage(arrived, total);
      if (message === shown || stops.has(job.id)) return;
      shown = message;
      jobs.update(job.id, { progress: downloadProgress(arrived, total), message });
    });
    checkStop(job.id);
    jobs.update(job.id, { progress: 0, message: DECODING_MESSAGE });
    audio = await transcriber.decode(jobs.file(job.id, source.video).uri, reporter(job.id, (fraction) => 100 * fraction));
    checkStop(job.id);
    job = jobs.update(job.id, { progress: 0, message: transcribingMessage("an uploaded file has no captions") });
    for await (const [start, end] of transcriber.chunks(audio)) {
      checkStop(job.id);
      const duration = audio.duration;
      const heard = await transcriber.transcribe(audio, model, start, end, job.options.language, reporter(job.id, (fraction) => chunkProgress(start, end, fraction, duration)));
      parts.push(heard.words);
      job = jobs.update(job.id, { progress: chunkProgress(start, end, 1, duration) });
    }
  } finally {
    await transcriber.release(); // frees the model's memory for the stages after this one
  }
  // Saved even when a stop came after the last chunk: the run stops before the next stage.
  const transcript = transcriptOf(job.options.language, parts);
  jobs.saveTranscript(job.id, transcript);
  const elapsed = (Date.now() - began) / 1000;
  console.info(
    `local backend: Job ${job.id}: transcribed ${audio.duration.toFixed(0)} s with ${model.id} in ${elapsed.toFixed(0)} s ` +
      `(${(audio.duration / Math.max(elapsed, 1e-6)).toFixed(2)}x realtime), ${transcript.words.length} words`,
  );
  return job;
}

// Put the Job in `waiting_quota` until the LLM can be asked again, or in error once it has waited too
// long (Pipeline._wait_for_gemini).
async function waitForLlm(jobId: string, error: QuotaExceeded | Overloaded): Promise<void> {
  const job = jobs.get(jobId);
  const name = llmName(await llmSettings());
  const wait = quotaWait(job.quota, Object.keys(jobs.loadScores(jobId)).length, error, name, new Date());
  if ("error" in wait) {
    jobs.update(jobId, { status: "error", error: wait.error, message: null, quota: null });
    return;
  }
  console.warn(`local backend: Job ${jobId}: ${wait.message}`);
  wakeLater(jobs.update(jobId, { status: "waiting_quota", quota: wait.quota, message: wait.message }));
}

// Selection on the Job's Transcript (Pipeline._analyze), with the LLM chosen in Pengaturan. The Score
// pass's answers are kept as they come in, so that a run resumed after a quota wait or an error doesn't
// send the batches it already has again. There are no few-shot examples: they are made from the
// Reference Set's YouTube captions (fewshot.py), which the phone has neither of, and the backend too
// runs without them, saying nothing, when it has no Reference Set.
async function analyze(job: StoredJob): Promise<StoredJob> {
  const transcript = jobs.loadTranscript(job.id)!;
  const settings = await llmSettings();
  const choice = llmChoice(settings);
  const controller = new AbortController();
  aborts.set(job.id, controller);
  try {
    const progress = (message: string, percent?: number) => {
      checkStop(job.id);
      jobs.update(job.id, percent === undefined ? { message } : { message, progress: pyRound(percent, 1) });
    };
    const llm = paced.wrap(llmFor(settings, fetch, controller.signal), requestInterval(settings), controller.signal);
    const keeper = { load: () => jobs.loadScores(job.id), save: (answers: Record<string, ScoreResponse>) => jobs.saveScores(job.id, answers) };
    const sha256 = (text: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text);
    const selection = await select(keptScores(llm, keeper, choice, sha256, () => checkStop(job.id)), SELECTION, transcript, {
      duration: job.source!.metadata.duration,
      minSecs: job.options.min_secs,
      maxSecs: job.options.max_secs,
      profile: job.profile,
      brief: job.options.brief,
      progress,
      sleep: (secs) => sleep(secs, controller.signal),
      newId: () => newHexId(8),
    });
    // Its Candidates take the Job's Canvas Aspect (docs/adr/0022).
    let fresh = selection.candidates.map((candidate) => ({ ...candidate, aspect: job.options.aspect }));
    jobs.saveSelection(job.id, { ...selection, llm: choice, candidates: fresh });
    // Its new Candidates get the Job's Template before they are first saved (templates.branded).
    let template: Template | null;
    [job, template] = newCandidatesTemplate(job, "analyzing");
    if (template !== null) {
      const metadata = job.source!.metadata;
      const episode: Episode = {
        duration: metadata.duration, maxSecs: job.options.max_secs, aspect: job.options.aspect, source: [metadata.width, metadata.height], sizes: {},
        snap: (start, end) => snap(transcript, metadata.duration, SELECTION, start, end),
      };
      fresh = branded(template, fresh, episode, mediaLengths());
    }
    // A Job analyzed again keeps the owner's review work.
    const kept = jobs.changeCandidates(job.id, (_, previous) => [keepReviewed(previous, fresh, transcript), reviewedCount(previous)]);
    jobs.discardScores(job.id);
    console.info(
      `local backend: Job ${job.id}: ${fresh.length} Candidates from ${selection.windows.length} Windows ` +
        `(prompt ${selection.prompt_version}, ${choice.provider} ${choice.model}); kept ${kept} reviewed ones`,
    );
    return jobs.update(job.id, { prompt_version: selection.prompt_version });
  } finally {
    aborts.delete(job.id);
  }
}

// The Template the Job's new Candidates get (templates.for_new_candidates): DEFAULT_TEMPLATE resolved
// and kept for the Job's later Candidates; when it was deleted since, none, and the Job is told at `stage`.
function newCandidatesTemplate(job: StoredJob, stage: JobStatus): [StoredJob, Template | null] {
  if (job.options.template === DEFAULT_TEMPLATE) {
    job = jobs.update(job.id, { options: { ...job.options, template: savedTemplates().default } });
  }
  const templateId = job.options.template;
  if (templateId === null) return [job, null];
  const template = templates.all().find((each) => each.id === templateId);
  if (template) return [job, template as unknown as Template];
  const told: JobWarning = { stage, message: gone(templateId) };
  return [jobs.update(job.id, { warnings: [...job.warnings, told] }), null];
}

// The Media Library's songs' and videos' lengths, by id (MediaStore.lengths).
const mediaLengths = (): Record<string, number> => Object.fromEntries(media.lengths());

function checkStop(jobId: string): void {
  if (stops.has(jobId)) throw new JobStopped();
}

// A progress callback that records the Job's progress (`percent` of what it is told), only when the
// shown value (one decimal) changes; it is quiet once the Job is asked to stop.
function reporter(jobId: string, percent: (fraction: number) => number): (fraction: number) => void {
  let reported: number | null = null;
  return (fraction) => {
    const value = Math.round(10 * percent(fraction)) / 10;
    if (value === reported || stops.has(jobId)) return;
    reported = value;
    jobs.update(jobId, { progress: value });
  };
}

// ---- Media Words (rendering.py's Renders.transcribe_media, _next, _transcribe_media) ----

type MediaItem = media.MediaItem;

// The language the item's Media Words are transcribed in for the Job: its own, else the Job's.
export const mediaLanguage = (job: StoredJob, item: MediaItem) => item.language || job.options.language;

// Whether the item can have Media Words: a video with sound.
export const hasMediaWords = (item: MediaItem) => item.kind === "video" && item.has_audio;

// Queue the item's Media Words for the Job, in its turn on the Worker: a Retry, which forgets a
// failure; with `again`, Transcribe again, which replaces those saved. Nothing is queued when they are
// saved (without `again`). JobConflict unless the Job is in review or rendering with its captions on.
// A Job in review is `rendering` until they are done, as on the server.
export function transcribeMedia(jobId: string, item: MediaItem, again: boolean): void {
  const job = jobs.get(jobId);
  if (!RENDERABLE.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
  if (!job.options.captions) throw new JobConflict(`Job ${jobId}'s captions are off`);
  const language = mediaLanguage(job, item);
  const model = savedWhisperModel().id;
  mediaWords.retry(item.id, language, model, again);
  if (mediaWords.status(item.id, language, model) !== "pending") return;
  const starting = job.status === "review";
  jobs.update(jobId, {
    transcribing: [...new Set([...job.transcribing, item.id])],
    ...(starting ? { status: "rendering" as const, stage: "rendering" as const } : {}),
  });
  if (starting) submit(jobId);
}

// The item's whole sound heard by Whisper, in seconds into it (Renders._media_words's `hear`).
export async function hearMedia(jobId: string, item: MediaItem, language: string, model: WhisperModel): Promise<Word[]> {
  let shown: string | null = null;
  await transcriber.prepare(model, (arrived, total) => {
    const message = downloadMessage(arrived, total);
    if (message === shown) return;
    shown = message;
    jobs.update(jobId, { progress: downloadProgress(arrived, total), message });
  });
  jobs.update(jobId, { progress: 0, message: `Transcribing the video ${item.name} for its captions` });
  const audio = await transcriber.decode(media.file(item.id).uri, () => undefined);
  const parts: Word[][] = [];
  for await (const [start, end] of transcriber.chunks(audio)) {
    const heard = await transcriber.transcribe(audio, model, start, end, language, reporter(jobId, (fraction) => chunkProgress(start, end, fraction, audio.duration)));
    parts.push(heard.words);
  }
  return parts.flat();
}

// A Project's one Candidate: its whole Source, then each of its Media Library videos whole, fitted
// to the Canvas and uncaptioned; then its empty Transcript (Pipeline._open_project).
async function openProject(job: StoredJob): Promise<StoredJob> {
  const lengths = new Map(mediaItems().flatMap((item) => (item.duration !== null ? [[item.id, item.duration] as const] : [])));
  const media = job.project!.media;
  const missing = media.filter((id) => !lengths.has(id));
  if (missing.length) throw new Error(`Not in the Media Library any more: ${missing.join(", ")}`);
  const transcript: Transcript = { language: job.options.language, source: "whisper", words: [], segments: [] };
  let fresh: Candidate[] = [
    projectCandidate(newHexId(8), job.source!.metadata.duration, job.options.aspect, media.map((id) => ({ id, duration: lengths.get(id)! }))),
  ];
  let template: Template | null;
  [job, template] = newCandidatesTemplate(job, "transcribing");
  if (template !== null) {
    const metadata = job.source!.metadata;
    const episode: Episode = {
      duration: metadata.duration, maxSecs: Infinity, aspect: job.options.aspect, source: [metadata.width, metadata.height], sizes: {}, snap: null,
    };
    fresh = branded(template, fresh, episode, mediaLengths());
  }
  // One left by an earlier run (stopped or failed before the Transcript was written) is kept.
  jobs.changeCandidates(job.id, (_, previous) => [previous.length ? previous : fresh, null]);
  jobs.saveTranscript(job.id, transcript);
  return jobs.get(job.id);
}
