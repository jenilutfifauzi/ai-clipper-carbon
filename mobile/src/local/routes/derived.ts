// The Job-side routes of backend/app/api.py for what is derived from a Job's media: its Source's
// Filmstrip and Peaks chunks (app/derived.py), its picture layers' pictures (app/layer_pictures.py),
// the preview's Retimed copies of its Source (app/retimed.py), and Templates applied to its Candidates
// and captured from one (app/templates.py), with a Template's poster. Registered before routes/
// unavailable.ts, whose 501s they replace.

import type { Candidate, CandidateChange, Transcript } from "@/shared/api";

import { get, HttpError, LocalFile, post, type Request } from "../http";
import { joinPath, renderIo } from "../render/io";
import { framesIn, makePeaks, makeStrip, PEAKS_FORMAT, STRIP_FORMAT } from "../render/derived";
import { PICTURES_DIR } from "../render/layerPictures";
import { copyAt, makeRetime, retimeNamed, type Copies } from "../render/retimed";
import { apply, capture, InvalidTemplate, type AnchorOverride, type Template } from "../render/templatesApply";
import { fmtG } from "../render/py";
import {
  CandidateNotFound,
  checkedUpdate,
  InvalidEdit,
  InvalidRequest,
  reviewUpdate,
  StaleRevision,
  type Episode,
} from "../stores/candidates";
import { jobs, mediaSizes } from "../stores/jobs";
import { EDITABLE, JobConflict, JobNotFound, type StoredJob } from "../stores/jobsModel";
import { workerBusy } from "../stores/jobsPipeline";
import { provideTemplateCapture, provideTemplatePoster, type Captured } from "../stores/libraryUses";
import * as media from "../stores/media";
import { editOf } from "../stores/revisions";
import { mediaCopies, sourceCopies } from "../stores/retimedCopies";
import { pathOf } from "../stores/renderIo";
import { SELECTION, snap } from "../stores/selection";
import * as templates from "../stores/templates";
import { DEFAULT_EXPORT_SETTINGS, drawFrame, previewOf } from "../stores/renderContext";
import { ffmpegRunner } from "../native/ffmpeg";
import { EFFECTED_DIR, NoCopy } from "../render/effected";
import { NoItem, NoSound, SOUND_KINDS, type SoundOf } from "../render/itemSound";
import { InvalidStyle } from "../render/styles";
import { effectedCopy, saveItemSound } from "../stores/soundCopies";
import { askAfterSave } from "../stores/mattes";

// The Template poster's size (api.POSTER_SIZE): a card's.
const POSTER_SIZE: [number, number] = [270, 480];

type FieldError = { type: string; loc: (string | number)[]; msg: string; input: unknown };
const invalid = (errors: FieldError[]) => new HttpError(422, errors);

function job(jobId: string): StoredJob {
  try {
    return jobs.get(jobId);
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    throw error;
  }
}

const jobPath = (jobId: string, ...parts: string[]) => joinPath(pathOf(jobs.dir(jobId).uri), ...parts);

// A path parameter FastAPI reads as an int: 422 otherwise.
function intParam(value: string, name: string): number {
  if (!/^\s*[+-]?\d+\s*$/.test(value)) {
    throw invalid([{ type: "int_parsing", loc: ["path", name], msg: "Input should be a valid integer, unable to parse string as an integer", input: value }]);
  }
  return Number(value);
}

// ---- Filmstrips and Peaks of a Job's Source ----

get("/jobs/{job_id}/filmstrip/v1/{start}.jpg", async ({ params }) => {
  const found = job(params.job_id);
  const start = intParam(params.start, "start");
  const source = found.source;
  const frames = source ? framesIn(start, source.metadata.duration) : 0;
  if (source === null || !frames) throw new HttpError(404, `No Filmstrip of Job ${found.id} from ${start} s`);
  const chunk = jobPath(found.id, "strips", STRIP_FORMAT, `${start}.jpg`);
  try {
    await makeStrip(jobPath(found.id, source.preview ?? source.video), start, source.metadata.duration, chunk, () => (workerBusy() ? 1 : 0));
  } catch (error) {
    throw new HttpError(404, (error as Error).message);
  }
  return new LocalFile(`file://${encodeURI(chunk)}`, "image/jpeg");
});

get("/jobs/{job_id}/peaks/v1/{start}.peaks", async ({ params }) => {
  const found = job(params.job_id);
  const start = intParam(params.start, "start");
  const source = found.source;
  if (source === null || !framesIn(start, source.metadata.duration)) throw new HttpError(404, `No Peaks of Job ${found.id} from ${start} s`);
  const chunk = jobPath(found.id, "peaks", PEAKS_FORMAT, `${start}.peaks`);
  try {
    await makePeaks(jobPath(found.id, source.preview ?? source.video), start, chunk);
  } catch (error) {
    // A Source without sound, or gone from the phone.
    throw new HttpError(404, (error as Error).message);
  }
  return new LocalFile(`file://${encodeURI(chunk)}`, "application/octet-stream");
});

// A picture layer's picture, by the name its event in a Preview Plan gives.
get("/jobs/{job_id}/texts/{name}", async ({ params }) => {
  const found = job(params.job_id);
  const name = params.name;
  const picture = jobPath(found.id, PICTURES_DIR, name);
  if (!name.endsWith(".png") || name.startsWith(".") || name.includes("/") || !(await renderIo().exists(picture))) {
    throw new HttpError(404, `No picture ${name} in Job ${found.id}`);
  }
  return new LocalFile(`file://${encodeURI(picture)}`, "image/png");
});

// ---- Retimed copies for the preview (api._ask_retimed) ----

interface RetimedRequest {
  start: number;
  end: number;
  reverse: boolean;
  speed: number;
  pitch: boolean;
}

export function retimedRequest(body: unknown): RetimedRequest {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid([{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: body ?? null }]);
  }
  const given = body as Record<string, unknown>;
  const errors: FieldError[] = [];
  const number = (key: string, required: boolean, fallback: number, bounds: { ge?: number; le?: number } = {}): number => {
    const value = given[key];
    if (value === undefined) {
      if (required) errors.push({ type: "missing", loc: ["body", key], msg: "Field required", input: given });
      return fallback;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({ type: "finite_number", loc: ["body", key], msg: "Input should be a finite number", input: value });
      return fallback;
    }
    if (bounds.ge !== undefined && value < bounds.ge) errors.push({ type: "greater_than_equal", loc: ["body", key], msg: `Input should be greater than or equal to ${bounds.ge}`, input: value });
    if (bounds.le !== undefined && value > bounds.le) errors.push({ type: "less_than_equal", loc: ["body", key], msg: `Input should be less than or equal to ${bounds.le}`, input: value });
    return value;
  };
  const flag = (key: string, fallback: boolean): boolean => {
    const value = given[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") errors.push({ type: "bool_type", loc: ["body", key], msg: "Input should be a valid boolean", input: value });
    return value === true;
  };
  const request = {
    start: number("start", true, 0, { ge: 0 }),
    end: number("end", true, 0),
    reverse: flag("reverse", true),
    speed: number("speed", false, 1.0, { ge: 0.0625, le: 16.0 }),
    pitch: flag("pitch", false),
  };
  for (const key of Object.keys(given)) {
    if (!(key in request)) errors.push({ type: "extra_forbidden", loc: ["body", key], msg: "Extra inputs are not permitted", input: given[key] });
  }
  if (errors.length) throw invalid(errors);
  return request;
}

export async function askRetimed(copies: Copies, duration: number, what: string, body: RetimedRequest, folder: string) {
  if (!(body.start < body.end && body.end <= duration + 0.05)) {
    throw new HttpError(422, `No range ${fmtG(body.start)}–${fmtG(body.end)} s in ${what} (${fmtG(duration)} s)`);
  }
  if (!body.reverse && body.speed === 1) throw new HttpError(422, `A copy forwards at 1× is ${what} itself`);
  const retime = makeRetime(body.start, Math.min(body.end, duration), body.reverse, body.speed, body.pitch);
  const making = await copies.ask("preview", retime, () => (workerBusy() ? 1 : 0));
  if (making.copy === null) return { progress: making.progress, url: null, at: null, error: making.error };
  const name = making.copy.path.slice(making.copy.path.lastIndexOf("/") + 1);
  return { progress: 1, url: `${folder}/${name}`, at: copyAt(making.copy, retime.start, retime.end), error: null };
}

post("/jobs/{job_id}/retimed", async (request) => {
  const found = job(request.params.job_id);
  const body = retimedRequest(request.body);
  if (found.source === null) throw new HttpError(404, `Job ${found.id} has no Source`);
  // Served from the Job's directory (/media/<job>/retimed/<name>), as the server serves it.
  return askRetimed(sourceCopies(found), found.source.metadata.duration, "the Source", body, `/media/${found.id}/retimed`);
});

// A Media Library item's: in its own folder, served by GET /media/{id}/retimed/{name}.
export async function mediaRetimed(mediaId: string, given: unknown) {
  const item = media.find(mediaId);
  let copies: Copies;
  try {
    if (!item) throw new media.MediaNotFound(mediaId);
    copies = mediaCopies(mediaId);
  } catch (error) {
    if (error instanceof media.MediaNotFound) throw new HttpError(404, `No video or song ${mediaId}`);
    throw error;
  }
  const body = retimedRequest(given);
  const what = item!.kind === "audio" ? "the song" : "the video";
  return askRetimed(copies, item!.duration ?? 0, what, body, `/api/media/${mediaId}/retimed`);
}

export async function mediaRetimedFile(mediaId: string, name: string): Promise<LocalFile> {
  let copies: Copies;
  try {
    copies = mediaCopies(mediaId);
  } catch (error) {
    if (error instanceof media.MediaNotFound) throw new HttpError(404, `No video or song ${mediaId}`);
    throw error;
  }
  const file = joinPath(copies.folder, name);
  if (name.includes("/") || retimeNamed(name) === null || !(await renderIo().exists(file))) throw new HttpError(404, `No copy ${name} of ${mediaId}`);
  return new LocalFile(`file://${encodeURI(file)}`, "video/mp4");
}

// ---- Templates (api.apply_template, _captured, _poster) ----

// What a Job's edits are checked against (api._episode); `sizes` when a change of aspect needs them.
function episodeOf(found: StoredJob, transcript: Transcript, sizes: Record<string, [number, number]> = {}): Episode {
  const metadata = found.source!.metadata;
  const project = found.project !== null;
  return {
    duration: metadata.duration,
    maxSecs: project ? Infinity : found.options.max_secs,
    aspect: found.options.aspect,
    source: [metadata.width, metadata.height],
    sizes,
    snap: project ? null : (start, end) => snap(transcript, metadata.duration, SELECTION, start, end),
  };
}

// The Job, its Transcript and the Candidate as `edits` would make it, not saved (api._drafted).
function drafted(jobId: string, candidateId: string, edits: unknown): { job: StoredJob; transcript: Transcript; candidate: Candidate } {
  const found = job(jobId);
  const transcript = jobs.loadTranscript(jobId);
  const candidates = jobs.loadCandidates(jobId);
  if (found.source === null || transcript === null || candidates === null) throw new HttpError(409, `Job ${jobId} has no Candidates yet`);
  let change: CandidateChange = {};
  if (edits !== null && edits !== undefined) {
    try {
      change = checkedUpdate(edits);
    } catch (error) {
      if (error instanceof InvalidRequest) throw invalid(error.errors.map((each) => ({ ...each, loc: ["body", "edits", ...each.loc.slice(1)] })) as FieldError[]);
      throw error;
    }
  }
  const sizes = change.aspect !== undefined ? mediaSizes() : {};
  try {
    const [, candidate] = reviewUpdate(candidates, candidateId, { ...change, revision: undefined }, episodeOf(found, transcript, sizes));
    return { job: found, transcript, candidate };
  } catch (error) {
    if (error instanceof CandidateNotFound) throw new HttpError(404, `Job ${jobId} has no Candidate ${error.id}`);
    if (error instanceof InvalidEdit) throw new HttpError(422, error.message);
    throw error;
  }
}

provideTemplateCapture((request) => {
  const { candidate } = drafted(request.job_id, request.candidate_id, request.edits);
  try {
    return capture(candidate, request.anchors as AnchorOverride[]) as unknown as Captured;
  } catch (error) {
    if (error instanceof InvalidTemplate) throw new HttpError(422, error.message);
    throw error;
  }
});

// Draw the Template's poster from the request's draft at `at`, as api._poster: the frame drawn at the
// smallest Export size (720), made a card's size; what the owner is told when it couldn't be.
provideTemplatePoster(async (request, at, target) => {
  const { job: found, transcript, candidate } = drafted(request.job_id, request.candidate_id, request.edits);
  const io = renderIo();
  const folder = await io.tempDir(".poster-");
  try {
    const preview = await previewOf(found, transcript, candidate);
    const frame = joinPath(folder, "frame.png");
    const card = joinPath(folder, "poster.png");
    await drawFrame(found, preview.plan as unknown as Parameters<typeof drawFrame>[1], at, frame, { ...DEFAULT_EXPORT_SETTINGS, resolution: 720 });
    const [width, height] = POSTER_SIZE;
    const done = await ffmpegRunner().ffmpeg(["-v", "error", "-y", "-i", frame, "-vf", `scale=${width}:${height}:flags=lanczos`, card]);
    if (done.code !== 0) throw new Error(`The poster couldn't be made: ${done.log.trim()}`);
    await io.rename(card, target);
    return [];
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return [`Its poster couldn't be made: ${(error as Error).message}`];
  } finally {
    await io.remove(folder);
  }
});

function templateApplyBody(request: Request): { template_id: string | null; candidate_ids: string[]; dry_run: boolean } {
  const body = request.body;
  if (body === undefined) throw invalid([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid([{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: body }]);
  }
  const given = body as Record<string, unknown>;
  const errors: FieldError[] = [];
  if (!("template_id" in given)) errors.push({ type: "missing", loc: ["body", "template_id"], msg: "Field required", input: given });
  else if (given.template_id !== null && typeof given.template_id !== "string") {
    errors.push({ type: "string_type", loc: ["body", "template_id"], msg: "Input should be a valid string", input: given.template_id });
  }
  const ids = given.candidate_ids;
  if (ids === undefined) errors.push({ type: "missing", loc: ["body", "candidate_ids"], msg: "Field required", input: given });
  else if (!Array.isArray(ids)) errors.push({ type: "list_type", loc: ["body", "candidate_ids"], msg: "Input should be a valid list", input: ids });
  else {
    if (ids.length < 1) errors.push({ type: "too_short", loc: ["body", "candidate_ids"], msg: "List should have at least 1 item after validation, not 0", input: ids });
    if (ids.length > 500) errors.push({ type: "too_long", loc: ["body", "candidate_ids"], msg: `List should have at most 500 items after validation, not ${ids.length}`, input: ids });
    ids.forEach((id, i) => {
      if (typeof id !== "string") errors.push({ type: "string_type", loc: ["body", "candidate_ids", i], msg: "Input should be a valid string", input: id });
    });
  }
  if (given.dry_run !== undefined && typeof given.dry_run !== "boolean") {
    errors.push({ type: "bool_type", loc: ["body", "dry_run"], msg: "Input should be a valid boolean", input: given.dry_run });
  }
  for (const key of Object.keys(given)) {
    if (!["template_id", "candidate_ids", "dry_run"].includes(key)) errors.push({ type: "extra_forbidden", loc: ["body", key], msg: "Extra inputs are not permitted", input: given[key] });
  }
  if (errors.length) throw invalid(errors);
  return { template_id: (given.template_id as string | null) ?? null, candidate_ids: ids as string[], dry_run: given.dry_run === true };
}

// api._edits_of: a change as a review edit sends it, the fields it sets.
function editsOf(change: CandidateChange): Record<string, unknown> {
  return Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined && value !== null));
}

post("/jobs/{job_id}/templates/apply", (request) => {
  const jobId = request.params.job_id;
  const body = templateApplyBody(request);
  const named = Object.fromEntries(templates.all().map((template) => [template.id, template as unknown as Template]));
  if (body.template_id !== null && !(body.template_id in named)) throw new HttpError(404, `No Template ${body.template_id}`);
  const template = body.template_id === null ? null : named[body.template_id];
  const lengths = Object.fromEntries(media.lengths());
  // The Candidates the change saves, which then ask for their Matte pieces (api._after_save).
  const changed: Candidate[] = [];
  const change = (candidates: Candidate[], episode: Episode): [Candidate[], unknown[]] => {
    const results = [];
    for (const candidateId of [...new Set(body.candidate_ids)]) {
      const current = candidates.find((candidate) => candidate.id === candidateId);
      if (!current) throw new CandidateNotFound(candidateId);
      const applied = apply(template, current, named, lengths);
      let saved: Candidate;
      [candidates, saved] = reviewUpdate(candidates, candidateId, applied.change, episode);
      changed.push(saved);
      results.push({ candidate_id: candidateId, revision: body.dry_run ? current.revision : saved.revision, edits: editsOf(applied.change), notices: applied.notices });
    }
    return [candidates, results];
  };
  const edit = editOf(request.headers.get("X-Edit-Source"), request.headers.get("X-Edit-Tab"));
  try {
    if (body.dry_run) {
      const found = jobs.get(jobId);
      if (!EDITABLE.has(found.status)) throw new JobConflict(`Job ${jobId} is ${found.status}`);
      const transcript = jobs.loadTranscript(jobId);
      if (found.source === null || transcript === null) throw new JobConflict(`Job ${jobId} has no Candidates yet`);
      return { candidates: change(jobs.loadCandidates(jobId) ?? [], episodeOf(found, transcript))[1] };
    }
    const results = jobs.changeCandidates(
      jobId,
      (found, candidates) => {
        const transcript = jobs.loadTranscript(found.id);
        if (found.source === null || transcript === null) throw new Error(`Job ${found.id} has no Source or Transcript`);
        return change(candidates, episodeOf(found, transcript));
      },
      { expect: EDITABLE, edit },
    );
    askAfterSave(jobId, changed);
    return { candidates: results };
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
});

// ---- An item's sound alone, and its Effected copy (api.save_sound, api.effected) ----

function soundKind(value: string): SoundOf {
  if (!(SOUND_KINDS as string[]).includes(value)) {
    throw invalid([{ type: "enum", loc: ["path", "kind"], msg: "Input should be 'segment', 'music' or 'overlay'", input: value }]);
  }
  return value as SoundOf;
}

// The body a draft route takes: a CandidateUpdate, or none.
const draftBody = (request: Request): unknown => (request.body === undefined ? null : request.body);

post("/jobs/{job_id}/candidates/{candidate_id}/sound/{kind}/{item_id}", async (request) => {
  const { job_id: jobId, candidate_id: candidateId, item_id: itemId } = request.params;
  const kind = soundKind(request.params.kind);
  const { job: found, candidate } = drafted(jobId, candidateId, draftBody(request));
  // One at a time per Job, in place of the last: the server's is removed once it is sent.
  const folder = jobPath(jobId, ".sound");
  await renderIo().remove(folder);
  const wav = joinPath(folder, "sound.wav");
  try {
    await saveItemSound(found, candidate, kind, itemId, wav);
  } catch (error) {
    if (error instanceof NoItem) throw new HttpError(404, `Candidate ${candidateId} has ${error.message}`);
    if (error instanceof NoSound) throw new HttpError(422, error.message);
    if (error instanceof InvalidStyle) throw new HttpError(422, `Invalid style overrides: ${error.message}`);
    throw error;
  }
  return new LocalFile(`file://${encodeURI(wav)}`, "audio/wav");
});

post("/jobs/{job_id}/candidates/{candidate_id}/effected/{kind}/{item_id}", async (request) => {
  const { job_id: jobId, candidate_id: candidateId, item_id: itemId } = request.params;
  const kind = soundKind(request.params.kind);
  const { job: found, candidate } = drafted(jobId, candidateId, draftBody(request));
  try {
    const path = await effectedCopy(found, candidate, kind, itemId);
    return { url: `/media/${jobId}/${EFFECTED_DIR}/${path.slice(path.lastIndexOf("/") + 1)}`, why: null };
  } catch (error) {
    if (error instanceof NoItem) throw new HttpError(404, `Candidate ${candidateId} has ${error.message}`);
    if (error instanceof NoCopy) return { url: null, why: error.message };
    if (error instanceof InvalidStyle) throw new HttpError(422, `Invalid style overrides: ${error.message}`);
    throw new HttpError(500, (error as Error).message);
  }
});
