// Jobs as backend/app/jobs.py and app/events.py make them: a new Job, a change to one, its progress,
// a page of them, and the checks of a new Job's options. Pure, with no runtime imports, so that the
// unit tests (test/local-jobs.test.mjs) run it under node; the store (jobs.ts) keeps them on disk.

import type { Aspect, Job, JobOptions, JobProgress, JobStatus } from "@/shared/api";

// A Job as job.json holds it: what the API answers, with the backend's fields the app doesn't read.
export interface StoredJob extends Job {
  profile: { niche: string; audience: string; clip_style: string; avoid: string };
  transcribing: string[];
}

export const JOB_ID = /^[0-9a-f]{12}$/;
export const MASTER_FILE = "master";
const SUFFIX = /^\.[a-z0-9]{1,8}$/;
export const DEFAULT_LANGUAGE = "id";
export const DEFAULT_TEMPLATE = "default";
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/;
const TEMPLATE_ID = /^[a-z0-9-]{1,40}$/;
const ASPECTS: Aspect[] = ["9:16", "4:5", "1:1", "16:9"];

// The statuses in which a stage of the Job runs.
export const RUNNING: ReadonlySet<JobStatus> = new Set(["downloading", "transcribing", "analyzing"]);
// The statuses in which the owner can stop a Job: on its way to review.
export const STOPPABLE: ReadonlySet<JobStatus> = new Set(["queued", "waiting_quota", ...RUNNING]);
// The statuses a Job stays in until the owner acts: its event stream ends there.
export const SETTLED: ReadonlySet<JobStatus> = new Set(["review", "error", "stopped"]);
// The statuses in which the owner can change a Job's Candidates.
export const EDITABLE: ReadonlySet<JobStatus> = new Set(["review", "rendering"]);

export class JobNotFound extends Error {
  readonly id: string;
  constructor(id: string) {
    super(id);
    this.id = id;
  }
}

// The Job's status rules the change out.
export class JobConflict extends Error {}

export interface FieldError {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
}

// A request pydantic would refuse (422), with its errors.
export class InvalidFields extends Error {
  readonly errors: FieldError[];
  constructor(errors: FieldError[]) {
    super(errors.map((error) => error.msg).join("; "));
    this.errors = errors;
  }
}

export const DEFAULT_OPTIONS: JobOptions = {
  language: DEFAULT_LANGUAGE,
  min_secs: 20,
  max_secs: 90,
  captions: true,
  brief: null,
  transcribe_locally: false,
  template: DEFAULT_TEMPLATE,
  aspect: "9:16",
};

// JobOptions read from what was sent (`given`, an object; fields left out take their defaults), or
// InvalidFields with the errors located under `loc`.
export function checkedOptions(given: unknown, loc: (string | number)[] = []): JobOptions {
  const errors: FieldError[] = [];
  const fail = (field: string | null, type: string, msg: string, input: unknown) =>
    errors.push({ type, loc: field === null ? loc : [...loc, field], msg, input });
  if (given === null || typeof given !== "object" || Array.isArray(given)) {
    fail(null, "dataclass_type", "Input should be a dictionary or an instance of JobOptions", given);
    throw new InvalidFields(errors);
  }
  const sent = given as Record<string, unknown>;
  const options: JobOptions = { ...DEFAULT_OPTIONS };
  if ("language" in sent) {
    const value = sent.language;
    if (typeof value !== "string") fail("language", "string_type", "Input should be a valid string", value);
    else if (!LANGUAGE.test(value)) fail("language", "string_pattern_mismatch", `String should match pattern '${LANGUAGE.source}'`, value);
    else options.language = value;
  }
  for (const field of ["min_secs", "max_secs"] as const) {
    if (!(field in sent)) continue;
    const value = sent[field];
    if (typeof value !== "number" || !Number.isFinite(value)) fail(field, "float_type", "Input should be a valid number", value);
    else if (value <= 0) fail(field, "greater_than", "Input should be greater than 0", value);
    else options[field] = value;
  }
  for (const field of ["captions", "transcribe_locally"] as const) {
    if (!(field in sent)) continue;
    const value = sent[field];
    if (typeof value !== "boolean") fail(field, "bool_type", "Input should be a valid boolean", value);
    else options[field] = value;
  }
  if ("brief" in sent) {
    const value = sent.brief;
    if (value !== null && typeof value !== "string") fail("brief", "string_type", "Input should be a valid string", value);
    else options.brief = (value ?? "").trim() || null;
  }
  if ("template" in sent) {
    const value = sent.template;
    if (value !== null && typeof value !== "string") fail("template", "string_type", "Input should be a valid string", value);
    else if (typeof value === "string" && !TEMPLATE_ID.test(value)) {
      fail("template", "string_pattern_mismatch", `String should match pattern '${TEMPLATE_ID.source}'`, value);
    } else options.template = value;
  }
  if ("aspect" in sent) {
    const value = sent.aspect;
    if (!ASPECTS.includes(value as Aspect)) fail("aspect", "enum", "Input should be '9:16', '4:5', '1:1' or '16:9'", value);
    else options.aspect = value as Aspect;
  }
  if (!errors.length && options.min_secs >= options.max_secs) {
    fail(null, "value_error", "Value error, min_secs must be less than max_secs", given);
  }
  if (errors.length) throw new InvalidFields(errors);
  return options;
}

// A Project's videos, as sent in the upload's `project` field.
export function checkedProject(given: unknown, loc: (string | number)[] = []): { media: string[] } {
  const media = given && typeof given === "object" && !Array.isArray(given) ? (given as { media?: unknown }).media ?? [] : undefined;
  if (!Array.isArray(media)) {
    throw new InvalidFields([{ type: "list_type", loc: [...loc, "media"], msg: "Input should be a valid list", input: media }]);
  }
  const errors: FieldError[] = [];
  media.forEach((id, i) => {
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) {
      errors.push({ type: "string_pattern_mismatch", loc: [...loc, "media", i], msg: "String should match pattern '^[0-9a-f]{32}$'", input: id });
    }
  });
  if (errors.length) throw new InvalidFields(errors);
  return { media: media as string[] };
}

// A new queued Job (JobStore.create).
export function newJob(id: string, url: string, options: JobOptions, now: string, extra: Partial<StoredJob> = {}): StoredJob {
  return {
    id,
    url,
    options,
    created_at: now,
    updated_at: now,
    profile: { niche: "", audience: "", clip_style: "", avoid: "" },
    status: "queued",
    stage: null,
    error: null,
    progress: null,
    message: null,
    warnings: [],
    quota: null,
    upload: null,
    project: null,
    source: null,
    host: null,
    prompt_version: null,
    history: [{ status: "queued", at: now }],
    preparing: [],
    transcribing: [],
    ...extra,
  };
}

// The stored name of an uploaded master file: "master" and the extension it was picked with.
export function masterName(name: string): string {
  const dot = name.lastIndexOf(".");
  const suffix = dot > 0 ? name.slice(dot).toLowerCase() : "";
  return MASTER_FILE + (SUFFIX.test(suffix) ? suffix : "");
}

// The Job with `changes` applied at `now`; a status change is appended to its history (jobs._changed).
export function changed(job: StoredJob, changes: Partial<StoredJob>, now: string): StoredJob {
  const history = changes.status !== undefined && changes.status !== job.status ? [...job.history, { status: changes.status, at: now }] : job.history;
  return { ...job, ...changes, history, updated_at: now };
}

// What the Job page shows while a Job runs (events.JobProgress).
export function progressOf(job: Job): JobProgress {
  return {
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    message: job.message,
    error: job.error,
    warnings: job.warnings,
    retry_at: job.quota ? job.quota.retry_at : null,
  };
}

export const sameProgress = (a: JobProgress | null, b: JobProgress) => a !== null && JSON.stringify(a) === JSON.stringify(b);

// Pydantic's reading of a query's boolean.
export function queryBool(value: string): boolean | null {
  const lower = value.toLowerCase();
  if (["1", "true", "t", "yes", "y", "on"].includes(lower)) return true;
  if (["0", "false", "f", "no", "n", "off"].includes(lower)) return false;
  return null;
}

export interface Page {
  limit?: number;
  // A time with its zone, as a Job's created_at.
  before?: string;
  project?: boolean;
}

// A page of the Jobs, newest first (api.list_jobs): with `project`, only the Projects or only the others.
export function listed<T extends Job>(jobs: T[], page: Page): T[] {
  let found = [...jobs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (page.project !== undefined) found = found.filter((job) => (job.project !== null) === page.project);
  if (page.before !== undefined) {
    const before = Date.parse(page.before);
    found = found.filter((job) => Date.parse(job.created_at) < before);
  }
  return page.limit === undefined ? found : found.slice(0, page.limit);
}

// Decimal units, as the backend's upload messages count them.
export function gb(size: number): string {
  return size >= 1e8 ? `${(size / 1e9).toFixed(1)} GB` : `${(size / 1e6).toFixed(0)} MB`;
}

// Why an upload of `size` bytes doesn't fit (uploads.check_room), or null when it does.
export function roomMessage(size: number, reserve: number, free: number): string | null {
  if (free >= size + reserve) return null;
  return (
    `Not enough free disk space for this upload: it needs ${gb(size)}, plus ${gb(reserve)} to ` +
    `work with, and only ${gb(free)} is free. Delete old Jobs or free some space, then upload again.`
  );
}

export class TemplateNotFound extends Error {}

// The Template a Job's new Candidates get (templates.for_new_job): DEFAULT_TEMPLATE resolved to the
// default's id (or null), an id checked against the saved Templates' `ids` (TemplateNotFound).
export function resolvedTemplate(template: string | null, saved: { default: string | null; ids: string[] }): string | null {
  if (template === DEFAULT_TEMPLATE) return saved.default;
  if (template === null) return null;
  if (!saved.ids.includes(template)) throw new TemplateNotFound(`No Template ${template}`);
  return template;
}

// A codec's name as ffprobe gives it, from a video track's MIME type (Android's MediaFormat names).
export function codecOf(mimeType: string | null): string {
  const known: Record<string, string> = {
    "video/avc": "h264",
    "video/hevc": "hevc",
    "video/x-vnd.on2.vp9": "vp9",
    "video/x-vnd.on2.vp8": "vp8",
    "video/av01": "av1",
    "video/mp4v-es": "mpeg4",
    "video/3gpp": "h263",
    "video/dolby-vision": "hevc",
  };
  if (!mimeType) return "unknown";
  return known[mimeType.toLowerCase()] ?? mimeType.replace(/^video\//, "");
}
