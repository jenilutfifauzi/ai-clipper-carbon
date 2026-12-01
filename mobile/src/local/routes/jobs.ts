// The Jobs, Candidates and Revisions routes of backend/app/api.py, their event streams, and the Job
// files the server serves under /media, answered by the local backend (src/local/stores/jobs*.ts,
// candidates.ts, revisions.ts, mediaWords.ts). What needs a later slice (the LLM, ffmpeg's renders and
// previews) answers 501 with what isn't available yet.

import { File, Paths } from "expo-file-system";

import type { Candidate, CandidateChange, NativeFile, Transcript } from "@/shared/api";

import { stream } from "../events";
import { del, get, HttpError, LOCAL_ORIGIN, LocalFile, patch, post, type Request } from "../http";
import {
  addManual,
  CandidateNotFound,
  checkedUpdate,
  InvalidEdit,
  InvalidRequest,
  pyRound,
  restoreChange,
  reviewUpdate,
  segmentTime,
  sourceAt,
  sourceSegments,
  StaleRevision,
  timeLength,
  type Episode,
} from "../stores/candidates";
import { editorNotices, jobChanges, jobs, mediaItems, mediaSizes, savedProfile, savedTemplates } from "../stores/jobs";
import { copyPicked, takeStill } from "../stores/jobsMedia";
import {
  checkedOptions,
  checkedProject,
  EDITABLE,
  InvalidFields,
  JobConflict,
  JobNotFound,
  listed,
  masterName,
  progressOf,
  queryBool,
  resolvedTemplate,
  roomMessage,
  sameProgress,
  SETTLED,
  TemplateNotFound,
  type FieldError,
  type StoredJob,
} from "../stores/jobsModel";
import { hasMediaWords, mediaLanguage, resume, resumeInterrupted, retry, stop, submit, transcribeMedia } from "../stores/jobsPipeline";
import * as media from "../stores/media";
import { SELECTION, snap } from "../stores/selection";
import { mediaWords } from "../stores/mediaWords";
import { savedWhisperModel } from "../stores/settings";
import * as exportPresets from "../stores/exportPresets";
import * as renders from "../stores/renders";
import { captionsFile, compareFrame, DEFAULT_EXPORT_SETTINGS, InvalidStyle, previewOf, saveAudio, saveFrame } from "../stores/renderContext";
import { captionFile, SUBTITLE_TYPES } from "../render/captionFiles";
import { captionsPending } from "../render/editor";
import type { AudioFormat } from "../render/exportFiles";
import { branded, gone, type Template } from "../render/templatesApply";
import * as templates from "../stores/templates";
import { changedParts, editOf, type Edit } from "../stores/revisions";
import { newHexId } from "../storage";
import { askAfterSave, sweepOnOpen, withPreviewMattes } from "../stores/mattes";

// The free space an upload leaves for the work after it. The server keeps 2 GB for ffmpeg's
// intermediate files; the phone makes none yet, and a phone's storage is smaller.
const UPLOAD_RESERVE_BYTES = 500 * 10 ** 6;
// How far into a Candidate its still is taken (settings.render.poster_secs).
const POSTER_SECS = 1;
// The Job thumbnail's and the Candidates' stills' names in the Job's directory (app/preview.py).
const THUMBNAIL_FILE = "thumb.jpg";
const STILLS_DIR = "stills";
// What /media serves from a Job's directory, and the types it serves them as.
const MEDIA_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".wav": "audio/x-wav",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt",
};

const invalid = (errors: FieldError[]) => new HttpError(422, errors);

function job(jobId: string): StoredJob {
  try {
    return jobs.get(jobId);
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    throw error;
  }
}

// A JSON body's fields, refused as FastAPI refuses a body that isn't an object.
function bodyObject(request: Request, optional = false): Record<string, unknown> | null {
  const body = request.body;
  if (body === undefined && optional) return null;
  if (body === undefined) throw invalid([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  if (body === null && optional) return null;
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid([{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: body }]);
  }
  return body as Record<string, unknown>;
}

// Extra fields refused, as a model with extra="forbid" refuses them.
function forbidExtra(body: Record<string, unknown>, allowed: string[]): FieldError[] {
  return Object.keys(body)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({ type: "extra_forbidden", loc: ["body", key], msg: "Extra inputs are not permitted", input: body[key] }));
}

function withTemplate(options: ReturnType<typeof checkedOptions>) {
  try {
    return { ...options, template: resolvedTemplate(options.template, savedTemplates()) };
  } catch (error) {
    if (error instanceof TemplateNotFound) throw new HttpError(404, error.message);
    throw error;
  }
}

function checkRoom(size: number): void {
  const message = roomMessage(size, UPLOAD_RESERVE_BYTES, Paths.availableDiskSpace);
  if (message) throw new HttpError(507, message);
}

const editBy = (request: Request): Edit => editOf(request.headers.get("X-Edit-Source"), request.headers.get("X-Edit-Tab"));

// ---- Jobs ----

get("/health", () => ({ status: "ok" }));

// Null: the Jobs' documents are files on this phone, which has all their media.
get("/machine", () => null);

post(
  "/jobs",
  (request) => {
    const body = bodyObject(request)!;
    const errors: FieldError[] = [];
    const url = typeof body.url === "string" ? body.url.trim() : null;
    if (!("url" in body)) errors.push({ type: "missing", loc: ["body", "url"], msg: "Field required", input: body });
    else if (url === null) errors.push({ type: "string_type", loc: ["body", "url"], msg: "Input should be a valid string", input: body.url });
    else if (!url) errors.push({ type: "string_too_short", loc: ["body", "url"], msg: "String should have at least 1 character", input: body.url });
    let options = null;
    try {
      options = checkedOptions(body.options ?? {}, ["body", "options"]);
    } catch (error) {
      if (!(error instanceof InvalidFields)) throw error;
      errors.push(...error.errors);
    }
    if (errors.length) throw invalid(errors);
    return jobs.create(url!, withTemplate(options!), { profile: savedProfile() }).then((created) => {
      submit(created.id);
      return created;
    });
  },
  201,
);

post(
  "/jobs/upload",
  async (request) => {
    const form = request.form;
    if (!form) throw new HttpError(400, "Send the file as multipart/form-data");
    let options;
    let project: { media: string[] } | null = null;
    try {
      options = checkedOptions(parsedField(form.get("options"), "{}"));
      if (form.has("project")) project = checkedProject(parsedField(form.get("project"), "null"));
    } catch (error) {
      if (error instanceof InvalidFields) throw invalid(error.errors);
      throw error;
    }
    const library = new Map(mediaItems().map((item) => [item.id, item]));
    for (const media of project?.media ?? []) {
      if (library.get(media)?.kind !== "video") throw new HttpError(422, `No video ${media} in the Media Library`);
    }
    options = withTemplate(options);
    const file = form.get("file");
    if (!file || typeof file === "string") throw new HttpError(400, "The upload has no file");
    const picked = file as NativeFile;
    checkRoom(picked.size ?? 0);
    const stored = masterName(picked.name);
    const created = await jobs.create("", options, { project, profile: savedProfile() }, async (dir) => {
      try {
        const size = await copyPicked(picked.uri, new File(dir, stored), picked.size ?? 0, request.onProgress, request.signal);
        return { upload: { name: picked.name, size, file: stored } };
      } catch (error) {
        if ((error as Error).name === "AbortError") throw new HttpError(400, "The upload was cut short: the browser stopped sending");
        throw error;
      }
    });
    submit(created.id);
    return created;
  },
  201,
);

// A form field's JSON (`fallback` when it is left out), or a 422 as pydantic's validate_json gives one.
function parsedField(value: string | NativeFile | undefined, fallback: string): unknown {
  const text = typeof value === "string" ? value || fallback : fallback;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new InvalidFields([{ type: "json_invalid", loc: [], msg: `Invalid JSON: ${(error as Error).message}`, input: text }]);
  }
}

get(
  "/jobs/upload/check",
  (request) => {
    const given = request.query.get("size");
    if (given === null) throw invalid([{ type: "missing", loc: ["query", "size"], msg: "Field required", input: null }]);
    if (!/^\s*[+-]?\d+\s*$/.test(given)) {
      throw invalid([{ type: "int_parsing", loc: ["query", "size"], msg: "Input should be a valid integer, unable to parse string as an integer", input: given }]);
    }
    const size = Number(given);
    if (size < 0) throw invalid([{ type: "greater_than_equal", loc: ["query", "size"], msg: "Input should be greater than or equal to 0", input: given }]);
    checkRoom(size);
    return undefined;
  },
  204,
);

get("/jobs", (request) => {
  const errors: FieldError[] = [];
  const page: { limit?: number; before?: string; project?: boolean } = {};
  const limit = request.query.get("limit");
  if (limit !== null) {
    if (!/^\s*[+-]?\d+\s*$/.test(limit)) {
      errors.push({ type: "int_parsing", loc: ["query", "limit"], msg: "Input should be a valid integer, unable to parse string as an integer", input: limit });
    } else if (Number(limit) < 1) {
      errors.push({ type: "greater_than_equal", loc: ["query", "limit"], msg: "Input should be greater than or equal to 1", input: limit });
    } else if (Number(limit) > 100) {
      errors.push({ type: "less_than_equal", loc: ["query", "limit"], msg: "Input should be less than or equal to 100", input: limit });
    } else page.limit = Number(limit);
  }
  const before = request.query.get("before");
  if (before !== null) {
    if (Number.isNaN(Date.parse(before))) {
      errors.push({ type: "datetime_from_date_parsing", loc: ["query", "before"], msg: "Input should be a valid datetime", input: before });
    } else if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(before.trim())) {
      errors.push({ type: "timezone_aware", loc: ["query", "before"], msg: "Input should have timezone info", input: before });
    } else page.before = before;
  }
  const project = request.query.get("project");
  if (project !== null) {
    const value = queryBool(project);
    if (value === null) errors.push({ type: "bool_parsing", loc: ["query", "project"], msg: "Input should be a valid boolean, unable to interpret input", input: project });
    else page.project = value;
  }
  if (errors.length) throw invalid(errors);
  return listed(jobs.all(), page);
});

get("/jobs/{job_id}", ({ params }) => {
  const found = job(params.job_id);
  // Once it is sent, its unused Matte pieces are swept (api.sweep_unused's Mattes).
  setTimeout(() => sweepOnOpen(found.id), 0);
  const candidates = jobs.loadCandidates(found.id);
  return { ...found, transcript: jobs.loadTranscript(found.id), candidates, clips: rankedClips(found.id, candidates ?? []) };
});

// The Job's Clips in their Candidates' order; any whose Candidate is gone last.
function rankedClips(jobId: string, candidates: Candidate[]) {
  const rank = new Map(candidates.map((candidate, i) => [candidate.id, i]));
  return jobs
    .loadClips(jobId)
    .map((clip, i) => ({ clip, i }))
    .sort((a, b) => (rank.get(a.clip.candidate_id) ?? rank.size) - (rank.get(b.clip.candidate_id) ?? rank.size) || a.i - b.i)
    .map(({ clip }) => clip);
}

get("/jobs/{job_id}/thumbnail", async ({ params }) => {
  const found = job(params.job_id);
  if (found.source === null) throw new HttpError(404, `Job ${found.id} has no Source yet`);
  const still = jobs.file(found.id, THUMBNAIL_FILE);
  if (!still.exists) {
    // A tenth of the way in, at most a minute: past a fade from black (preview.make_thumbnail).
    const at = Math.min(found.source.metadata.duration * 0.1, 60);
    await stillOr404(() => takeStill(jobs.file(found.id, found.source!.video), at, still));
  }
  return new LocalFile(still.uri, "image/jpeg");
});

get("/jobs/{job_id}/candidates/{candidate_id}/thumbnail", async ({ params }) => {
  const found = job(params.job_id);
  const candidate = (jobs.loadCandidates(found.id) ?? []).find((each) => each.id === params.candidate_id);
  if (!candidate) throw new HttpError(404, `No Candidate ${params.candidate_id} in Job ${found.id}`);
  if (found.source === null) throw new HttpError(404, `Job ${found.id} has no Source`);
  const first = segmentTime(sourceSegments(candidate)[0]);
  const at = sourceAt(first, Math.min(POSTER_SECS, timeLength(first) / 2));
  const still = jobs.file(found.id, STILLS_DIR, `${pyRound(at * 1000)}.jpg`);
  if (!still.exists) await stillOr404(() => takeStill(jobs.file(found.id, found.source!.video), at, still));
  return new LocalFile(still.uri, "image/jpeg");
});

async function stillOr404(take: () => Promise<unknown>): Promise<void> {
  try {
    await take();
  } catch (error) {
    throw new HttpError(404, (error as Error).message);
  }
}

post("/jobs/{job_id}/retry", ({ params }) =>
  conflictOr404(params.job_id, () => retry(params.job_id), "only a Job in error can be retried"),
);

post("/jobs/{job_id}/stop", ({ params }) =>
  conflictOr404(params.job_id, () => stop(params.job_id), "only a Job on its way to review can be stopped"),
);

post("/jobs/{job_id}/continue", ({ params }) =>
  conflictOr404(params.job_id, () => resume(params.job_id), "only a stopped Job can be continued"),
);

del("/jobs/{job_id}", ({ params }) => {
  conflictOr404(params.job_id, () => jobs.delete(params.job_id), "wait until its stage ends or fails, then delete it");
  return undefined;
});

function conflictOr404<T>(jobId: string, act: () => T, hint: string): T {
  try {
    return act();
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    if (error instanceof JobConflict) throw new HttpError(409, `${error.message}: ${hint}`);
    throw error;
  }
}

get("/jobs/{job_id}/clips", ({ params }) => {
  job(params.job_id);
  return rankedClips(params.job_id, jobs.loadCandidates(params.job_id) ?? []);
});

// ---- Candidates and their Revisions ----

// What a Job's edits are checked against (api._episode); `sizes` when a change of aspect needs them.
function episodeOf(found: StoredJob, transcript: Transcript, sizes: Record<string, [number, number]>): Episode {
  const metadata = found.source!.metadata;
  const project = found.project !== null;
  return {
    duration: metadata.duration,
    maxSecs: project ? Infinity : found.options.max_secs,
    aspect: found.options.aspect,
    source: [metadata.width, metadata.height],
    sizes,
    // A Project's ranges aren't snapped to Words (it has none) nor held to a longest clip.
    snap: project ? null : (start, end) => snap(transcript, metadata.duration, SELECTION, start, end),
  };
}

// Save the Candidates `change` makes (api._review), answering as the server does when it can't.
// Every save of a Candidate then asks for the Matte pieces its cut-out items lack (api._after_save).
function review<R extends Candidate>(jobId: string, change: (candidates: Candidate[], episode: Episode) => [Candidate[], R], edit: Edit, sizes = {}): R {
  try {
    const saved = jobs.changeCandidates(
      jobId,
      (found, candidates) => {
        const transcript = jobs.loadTranscript(found.id);
        if (found.source === null || transcript === null) throw new Error(`Job ${found.id} has no Source or Transcript`);
        return change(candidates, episodeOf(found, transcript, sizes));
      },
      { expect: EDITABLE, edit },
    );
    askAfterSave(jobId, [saved]);
    return saved;
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    if (error instanceof CandidateNotFound) throw new HttpError(404, `Job ${jobId} has no Candidate ${error.id}`);
    if (error instanceof JobConflict) throw new HttpError(409, `${error.message}: Candidates can be changed while it is in review`);
    if (error instanceof InvalidEdit) throw new HttpError(422, error.message);
    if (error instanceof StaleRevision) {
      const message = `${error.message}: it changed since this edit was made; merge the edit into it and save again`;
      throw new HttpError(409, { message, candidate: error.candidate });
    }
    throw error;
  }
}

function updateCandidate(jobId: string, candidateId: string, change: CandidateChange, edit: Edit): Candidate {
  // A change of aspect rescales the Overlays and media Segments by their pictures' sizes.
  const sizes = change.aspect !== undefined ? mediaSizes() : {};
  return review(jobId, (candidates, episode) => reviewUpdate(candidates, candidateId, change, episode), edit, sizes);
}

patch("/jobs/{job_id}/candidates/{candidate_id}", (request) => {
  let change: CandidateChange;
  try {
    change = checkedUpdate(request.body);
  } catch (error) {
    if (error instanceof InvalidRequest) throw invalid(error.errors);
    throw error;
  }
  return updateCandidate(request.params.job_id, request.params.candidate_id, change, editBy(request));
});

function history(found: StoredJob, candidateId: string) {
  if (!(jobs.loadCandidates(found.id) ?? []).some((candidate) => candidate.id === candidateId)) {
    throw new HttpError(404, `Job ${found.id} has no Candidate ${candidateId}`);
  }
  return jobs.revisionHistory(found.id, candidateId);
}

function entry(found: StoredJob, candidateId: string, given: string) {
  if (!/^\s*[+-]?\d+\s*$/.test(given)) {
    throw invalid([{ type: "int_parsing", loc: ["path", "revision"], msg: "Input should be a valid integer, unable to parse string as an integer", input: given }]);
  }
  const revision = Number(given);
  const kept = history(found, candidateId).find((each) => each.revision === revision);
  if (!kept) throw new HttpError(404, `Candidate ${candidateId} has no Revision ${revision} in its Revision History`);
  return kept;
}

get("/jobs/{job_id}/candidates/{candidate_id}/revisions", ({ params }) => ({
  revisions: history(job(params.job_id), params.candidate_id)
    .slice()
    .reverse()
    .map(({ candidate: _, ...rest }) => rest),
}));

get("/jobs/{job_id}/candidates/{candidate_id}/revisions/{revision}", ({ params }) => entry(job(params.job_id), params.candidate_id, params.revision));

post("/jobs/{job_id}/candidates/{candidate_id}/revisions/{revision}/restore", (request) => {
  const { job_id: jobId, candidate_id: candidateId } = request.params;
  const was = entry(job(jobId), candidateId, request.params.revision).candidate;
  const body = bodyObject(request, true);
  let revision: number | undefined;
  if (body) {
    const errors = forbidExtra(body, ["revision"]);
    if (body.revision !== undefined && body.revision !== null) {
      if (!Number.isInteger(body.revision)) errors.push({ type: "int_type", loc: ["body", "revision"], msg: "Input should be a valid integer", input: body.revision });
      else if ((body.revision as number) < 1) errors.push({ type: "greater_than_equal", loc: ["body", "revision"], msg: "Input should be greater than or equal to 1", input: body.revision });
      else revision = body.revision as number;
    }
    if (errors.length) throw invalid(errors);
  }
  const edit = { source: "restore", tab: editBy(request).tab };
  return updateCandidate(jobId, candidateId, restoreChange(was, revision), edit);
});

post(
  "/jobs/{job_id}/candidates",
  (request) => {
    const jobId = request.params.job_id;
    const found = job(jobId);
    const body = bodyObject(request)!;
    const errors = forbidExtra(body, ["start", "end"]);
    for (const field of ["start", "end"]) {
      const value = body[field];
      if (value === undefined) errors.push({ type: "missing", loc: ["body", field], msg: "Field required", input: body });
      else if (typeof value !== "number" || !Number.isFinite(value)) errors.push({ type: "finite_number", loc: ["body", field], msg: "Input should be a finite number", input: value });
    }
    if (errors.length) throw invalid(errors);
    // The Job's Template (templates.for_new_candidates), applied to the new Candidate (templates.branded).
    const templateId = found.options.template;
    const template = templateId === null ? null : ((templates.all().find((each) => each.id === templateId) as unknown as Template | undefined) ?? null);
    const notices = templateId !== null && template === null ? [gone(templateId)] : [];
    const added = review(
      jobId,
      (candidates, episode) => {
        let [all, fresh] = addManual(candidates, body.start as number, body.end as number, episode, newHexId(8));
        if (template !== null) {
          [fresh] = branded(template, [fresh], episode, Object.fromEntries(media.lengths()));
          all = all.map((candidate) => (candidate.id === fresh.id ? fresh : candidate));
        }
        return [all, fresh];
      },
      editBy(request),
    );
    told(jobId, notices);
    return added;
  },
  201,
);

// The Job warned of `notices` it hasn't been yet.
function told(jobId: string, notices: string[]): void {
  const warnings = jobs.get(jobId).warnings;
  const known = new Set(warnings.map((warning) => warning.message));
  const fresh = notices.filter((notice) => !known.has(notice));
  if (fresh.length) jobs.update(jobId, { warnings: [...warnings, ...fresh.map((message) => ({ stage: "analyzing" as const, message }))] });
}

// ---- A video's Media Words (api.media_words_of, transcribe_media_words) ----

function mediaWordsView(jobId: string, mediaId: string) {
  const found = job(jobId);
  const item = media.find(mediaId);
  if (item === null) throw new HttpError(404, `No media ${mediaId}`);
  if (!hasMediaWords(item)) throw new HttpError(422, `${item.name} isn't a video with sound: it has no Media Words`);
  const language = mediaLanguage(found, item);
  const model = savedWhisperModel().id;
  const status = mediaWords.status(item.id, language, model);
  return {
    media_id: item.id,
    language,
    status,
    error: mediaWords.error(item.id, language, model),
    words: status === "ready" ? mediaWords.saved(item.id, language, model) : null,
  };
}

get("/jobs/{job_id}/media/{media_id}/words", ({ params }) => mediaWordsView(params.job_id, params.media_id));

post(
  "/jobs/{job_id}/media/{media_id}/words",
  (request) => {
    const { job_id: jobId, media_id: mediaId } = request.params;
    const view = mediaWordsView(jobId, mediaId);
    const body = bodyObject(request, true);
    if (body) {
      const errors = forbidExtra(body, ["again"]);
      if (body.again !== undefined && typeof body.again !== "boolean") {
        errors.push({ type: "bool_type", loc: ["body", "again"], msg: "Input should be a valid boolean", input: body.again });
      }
      if (errors.length) throw invalid(errors);
    }
    try {
      transcribeMedia(jobId, media.get(view.media_id), body?.again === true);
    } catch (error) {
      if (error instanceof JobConflict) throw new HttpError(409, `${error.message}: its videos' Media Words can't be transcribed`);
      throw error;
    }
    return mediaWordsView(jobId, view.media_id);
  },
  202,
);

// ---- Event streams (app/events.py). A string's data is sent JSON-encoded, as FastAPI's are. ----

stream("/jobs/{job_id}/events", (params, emit) => {
  const jobId = params.job_id;
  let sent: ReturnType<typeof progressOf> | null = null;
  let closed = false;
  const close = () => {
    closed = true;
    stopListening();
  };
  const send = (now: StoredJob | null) => {
    if (closed) return;
    if (now === null) {
      emit("end", JSON.stringify("deleted"));
      return close();
    }
    const progress = progressOf(now);
    if (!sameProgress(sent, progress)) {
      emit("job", progress);
      sent = progress;
    }
    if (SETTLED.has(now.status)) {
      emit("end", JSON.stringify(now.status));
      close();
    }
  };
  const stopListening = jobChanges.listen(({ id, job: now }) => id === jobId && send(now));
  send(jobs.find(jobId));
  return close;
});

stream("/jobs/{job_id}/candidates/events", (params, emit) => {
  const jobId = params.job_id;
  let closed = false;
  let sent = new Map<string, Candidate>();
  const read = () => (jobs.find(jobId) === null ? null : (jobs.loadCandidates(jobId) ?? []));
  const close = () => {
    closed = true;
    stopJobs();
    stopNotices();
  };
  const deleted = () => {
    emit("deleted", JSON.stringify(jobId));
    close();
  };
  const check = () => {
    if (closed) return;
    const candidates = read();
    if (candidates === null) return deleted();
    for (const candidate of candidates) {
      const old = sent.get(candidate.id);
      if (old && candidate.revision <= old.revision) continue;
      const edit = jobs.editOf(jobId, candidate.id, candidate.revision);
      emit("candidate", { candidate, source: edit.source, tab: edit.tab, parts: old ? changedParts(old, candidate) : [] });
    }
    const ids = new Set(candidates.map((candidate) => candidate.id));
    for (const gone of sent.keys()) if (!ids.has(gone)) emit("removed", { id: gone });
    sent = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  };
  const stopJobs = jobChanges.listen(({ id }) => id === jobId && check());
  const stopNotices = editorNotices.listen(({ kind, ids }) => {
    if (closed) return;
    emit(kind, { ids });
    check();
  });
  const candidates = read();
  if (candidates === null) deleted();
  else {
    emit("ready", { candidates });
    sent = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  }
  return close;
});

// ---- A Job's files, as the server serves them under /media on its origin (api.media_file) ----

// Registered with its whole local:// URL: it is on the origin, not under /api, so `find` matches it
// as given (src/local/http.ts strips only the /api root).
get(`${LOCAL_ORIGIN}/media/{job_id}/{path:path}`, ({ params }) => {
  const jobId = params.job_id;
  let dir;
  try {
    dir = jobs.dir(jobId);
  } catch {
    throw new HttpError(404, `No Job ${jobId}`);
  }
  const path = params.path;
  const parts = path.split("/");
  const dot = path.lastIndexOf(".");
  const type = dot === -1 ? undefined : MEDIA_TYPES[path.slice(dot).toLowerCase()];
  const inside = parts.every((part) => part && part !== "." && part !== "..");
  const file = inside ? jobs.file(jobId, ...parts) : null;
  if (!dir.exists || !type || !file?.exists) throw new HttpError(404, `No media '${path}' in Job ${jobId}`);
  return new LocalFile(file.uri, type);
});

// ---- Rendering: Clips, the editor's Preview Plan, Export files (api.py; stores/renders.ts) ----

// An Export Preset by id, the default's when null; 422 for an unknown one (api._export_preset).
function exportPreset(presetId: string | null | undefined) {
  try {
    return presetId == null ? exportPresets.defaultPreset() : exportPresets.get(presetId);
  } catch (error) {
    if (error instanceof exportPresets.ExportPresetNotFound) throw new HttpError(422, `No Export Preset ${presetId}`);
    throw error;
  }
}

// A string id or null, as a `str | None` field checks it.
function optionalString(body: Record<string, unknown>, field: string, errors: FieldError[]): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") errors.push({ type: "string_type", loc: ["body", field], msg: "Input should be a valid string", input: value });
  return typeof value === "string" ? value : null;
}

// `at`: a finite number of seconds, at least 0.
function atOf(body: Record<string, unknown>, errors: FieldError[]): number {
  const value = body.at;
  if (value === undefined) errors.push({ type: "missing", loc: ["body", "at"], msg: "Field required", input: body });
  else if (typeof value !== "number" || !Number.isFinite(value)) errors.push({ type: "finite_number", loc: ["body", "at"], msg: "Input should be a finite number", input: value });
  else if (value < 0) errors.push({ type: "greater_than_equal", loc: ["body", "at"], msg: "Input should be greater than or equal to 0", input: value });
  return value as number;
}

function draftOf(given: unknown): CandidateChange | null {
  if (given === undefined || given === null) return null;
  try {
    return checkedUpdate(given);
  } catch (error) {
    if (error instanceof InvalidRequest) throw invalid(error.errors.map((each) => ({ ...each, loc: ["body", "draft", ...each.loc.slice(1)] })));
    throw error;
  }
}

// The Job, its Transcript and the Candidate as `draft` would make it, not saved (api._drafted).
function drafted(jobId: string, candidateId: string, draft: CandidateChange | null) {
  const found = job(jobId);
  const transcript = jobs.loadTranscript(jobId);
  const candidates = jobs.loadCandidates(jobId);
  if (found.source === null || transcript === null || candidates === null) throw new HttpError(409, `Job ${jobId} has no Candidates yet`);
  const sizes = draft?.aspect !== undefined ? mediaSizes() : {};
  try {
    // Nothing is saved, so the draft's Revision is no reason to refuse it.
    const [, candidate] = reviewUpdate(candidates, candidateId, { ...(draft ?? {}), revision: undefined }, episodeOf(found, transcript, sizes));
    return { job: found, transcript, candidate };
  } catch (error) {
    if (error instanceof CandidateNotFound) throw new HttpError(404, `Job ${jobId} has no Candidate ${error.id}`);
    if (error instanceof InvalidEdit) throw new HttpError(422, error.message);
    throw error;
  }
}

async function planned(jobId: string, candidateId: string, draft: CandidateChange | null, fps: number | null = null) {
  const { job: found, transcript, candidate } = drafted(jobId, candidateId, draft);
  try {
    return { job: found, candidate, preview: await previewOf(found, transcript, candidate, fps) };
  } catch (error) {
    if (error instanceof InvalidEdit) throw new HttpError(422, error.message);
    if (error instanceof InvalidStyle) throw new HttpError(422, `Invalid style overrides: ${error.message}`);
    throw error;
  }
}

post("/jobs/{job_id}/candidates/{candidate_id}/preview-plan", async (request) => {
  const body = bodyObject(request, true);
  const draft = draftOf(body);
  const { job: found, candidate, preview } = await planned(request.params.job_id, request.params.candidate_id, draft);
  // A draft asks for the pieces its cut-out items lack, as a save does (api.ask_mattes).
  if (draft !== null) askAfterSave(found.id, [candidate]);
  return withPreviewMattes(found, preview);
});

post("/jobs/{job_id}/candidates/{candidate_id}/frame", async (request) => {
  const body = bodyObject(request)!;
  const errors = forbidExtra(body, ["at", "draft", "export_preset_id"]);
  const at = atOf(body, errors);
  const presetId = optionalString(body, "export_preset_id", errors);
  if (errors.length) throw invalid(errors);
  const settings = exportPreset(presetId).settings;
  const { job: found, preview } = await planned(request.params.job_id, request.params.candidate_id, draftOf(body.draft), settings.fps);
  try {
    return await saveFrame(found, request.params.candidate_id, preview.plan as never, at, settings);
  } catch (error) {
    throw new HttpError(500, (error as Error).message);
  }
});

post("/jobs/{job_id}/candidates/{candidate_id}/compare-frame", async (request) => {
  const body = bodyObject(request)!;
  const errors = forbidExtra(body, ["at", "draft"]);
  const at = atOf(body, errors);
  if (errors.length) throw invalid(errors);
  const jobId = request.params.job_id;
  const asked = jobs.loadClips(jobId).find((clip) => clip.candidate_id === request.params.candidate_id)?.export_preset_id ?? null;
  const settings = { ...DEFAULT_EXPORT_SETTINGS, fps: exportPresets.getOrDefault(asked).settings.fps };
  const { job: found, preview } = await planned(jobId, request.params.candidate_id, draftOf(body.draft), settings.fps);
  try {
    return new LocalFile(await compareFrame(found, preview.plan as never, at, settings), "image/png");
  } catch (error) {
    throw new HttpError(500, (error as Error).message);
  }
});

post("/jobs/{job_id}/candidates/{candidate_id}/audio", async (request) => {
  const body = bodyObject(request, true) ?? {};
  const errors = forbidExtra(body, ["format", "export_preset_id"]);
  const format = body.format ?? "wav";
  if (format !== "wav" && format !== "m4a") {
    errors.push({ type: "literal_error", loc: ["body", "format"], msg: "Input should be 'wav' or 'm4a'", input: format });
  }
  const presetId = optionalString(body, "export_preset_id", errors);
  if (errors.length) throw invalid(errors);
  const jobId = request.params.job_id;
  const found = job(jobId);
  const candidates = jobs.loadCandidates(jobId);
  if (found.source === null || candidates === null) throw new HttpError(409, `Job ${jobId} has no Candidates yet`);
  const candidate = candidates.find((each) => each.id === request.params.candidate_id);
  if (!candidate) throw new HttpError(404, `Job ${jobId} has no Candidate ${request.params.candidate_id}`);
  const settings = exportPreset(presetId).settings;
  return saveAudio(found, jobs.loadTranscript(jobId), candidate, format as AudioFormat, settings);
});

get("/jobs/{job_id}/candidates/{candidate_id}/captions/{format}", async ({ params }) => {
  const format = params.format;
  if (format !== "srt" && format !== "vtt") {
    throw invalid([{ type: "enum", loc: ["path", "format"], msg: "Input should be 'srt' or 'vtt'", input: format }]);
  }
  const found = job(params.job_id);
  const transcript = jobs.loadTranscript(found.id);
  const candidates = jobs.loadCandidates(found.id);
  if (found.source === null || transcript === null || candidates === null) throw new HttpError(409, `Job ${found.id} has no Candidates yet`);
  if (!found.options.captions) throw new HttpError(409, `Job ${found.id} has captions off: it has no caption files`);
  const candidate = candidates.find((each) => each.id === params.candidate_id);
  if (!candidate) throw new HttpError(404, `Job ${found.id} has no Candidate ${params.candidate_id}`);
  const preview = await previewOf(found, transcript, candidate);
  if (captionsPending(preview)) throw new HttpError(409, "Its captions are still being transcribed: ask again once they are ready");
  return new LocalFile(await captionsFile(found.id, candidate.id, captionFile(preview.plan.captions, format), format), SUBTITLE_TYPES[format]);
});

post(
  "/jobs/{job_id}/candidates/{candidate_id}/prepare",
  ({ params }) => {
    try {
      if (renders.prepare(params.job_id, params.candidate_id)) submit(params.job_id);
      return jobs.get(params.job_id);
    } catch (error) {
      if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${params.job_id}`);
      if (error instanceof CandidateNotFound) throw new HttpError(404, `Job ${params.job_id} has no Candidate ${error.id}`);
      if (error instanceof JobConflict) throw new HttpError(409, `${error.message}: Candidates can be prepared once it is in review`);
      throw error;
    }
  },
  202,
);

post("/jobs/{job_id}/render", (request) => {
  const jobId = request.params.job_id;
  const body = bodyObject(request, true);
  let candidateIds: string[] | null = null;
  let presetId: string | null = null;
  if (body) {
    const errors = forbidExtra(body, ["candidate_ids", "export_preset_id"]);
    if (body.candidate_ids !== undefined && body.candidate_ids !== null) {
      if (!Array.isArray(body.candidate_ids)) errors.push({ type: "list_type", loc: ["body", "candidate_ids"], msg: "Input should be a valid list", input: body.candidate_ids });
      else {
        body.candidate_ids.forEach((id, i) => {
          if (typeof id !== "string") errors.push({ type: "string_type", loc: ["body", "candidate_ids", i], msg: "Input should be a valid string", input: id });
        });
        candidateIds = body.candidate_ids as string[];
      }
    }
    presetId = optionalString(body, "export_preset_id", errors);
    if (errors.length) throw invalid(errors);
  }
  const preset = exportPreset(presetId);
  try {
    if (renders.request(jobId, candidateIds, preset.id)) submit(jobId);
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    if (error instanceof CandidateNotFound) throw new HttpError(404, `Job ${jobId} has no Candidate ${error.id}`);
    if (error instanceof JobConflict) throw new HttpError(409, `${error.message}: Candidates can be rendered once it is in review`);
    if (error instanceof renders.NothingToRender) throw new HttpError(422, error.message);
    throw error;
  }
  return rankedClips(jobId, jobs.loadCandidates(jobId) ?? []);
});

// The Jobs the app was closed on run again once the routes are in place.
setTimeout(resumeInterrupted, 0);
