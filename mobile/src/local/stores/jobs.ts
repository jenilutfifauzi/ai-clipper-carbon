// The Job store (backend/app/jobs.py's JobStore over FileDocuments): one directory per Job under
// DATA/jobs, holding its media and its documents (job.json, transcript.json, candidates.json,
// clips.json, revisions/<candidate id>.json), each written whole. The app runs one JavaScript thread,
// so each method's reads and writes happen with no other change in between, as under the backend's
// lock; listeners are told once a change is saved.

import { Directory, File } from "expo-file-system";

import type { Candidate, Clip, JobOptions, Transcript } from "@/shared/api";

import type { ScoreResponse } from "./llm";
import type { ChannelProfile } from "./prompts";
import type { Selection } from "./selection";

import { Topic } from "../events";
import { dataDir, dataFile, ensureDir, newHexId, nowIso, readJson, readNamed, removeDir, removeFile, writeJson } from "../storage";
import { changed, JOB_ID, JobConflict, JobNotFound, newJob, RUNNING, type StoredJob } from "./jobsModel";
import { NO_EDIT, recorded, type Edit, type HistoryEntry } from "./revisions";

export const STATE_FILE = "job.json";
export const TRANSCRIPT_FILE = "transcript.json";
export const CANDIDATES_FILE = "candidates.json";
export const CLIPS_FILE = "clips.json";
export const SELECTION_FILE = "selection.json";
// The Score pass's answers so far, while the analyzing stage runs (selection.ts keptScores).
export const SCORES_FILE = "scores.json";
export const REVISIONS_DIR = "revisions";

// Told the Job's id and its new state each time the store saves it, or null once it is deleted.
export const jobChanges = new Topic<{ id: string; job: StoredJob | null }>();

// Told when the Faces or the Text Presets change, so that an open editor's Candidate events say so
// (`fonts`, `text_presets`). The stores that keep them (src/local/stores/library*) tell it.
export const editorNotices = new Topic<{ kind: "fonts" | "text_presets"; ids: string[] }>();

class JobStore {
  // Who saved each Candidate's latest Revision in this run of the app, and when.
  private edits = new Map<string, { revision: number; edit: Edit; at: string }>();

  // The Job's directory; JobNotFound for an id no Job could have.
  dir(jobId: string): Directory {
    if (!JOB_ID.test(jobId)) throw new JobNotFound(jobId);
    return dataDir("jobs", jobId);
  }

  file(jobId: string, ...path: string[]): File {
    return new File(this.dir(jobId), ...path);
  }

  // A new queued Job, its directory made; `prepare` puts its files there (an uploaded master file)
  // before it is saved, so that no Job is ever without them, and gives what they add to it. A
  // `prepare` that fails leaves nothing behind.
  async create(
    url: string,
    options: JobOptions,
    fields: Partial<StoredJob> = {},
    prepare?: (dir: Directory) => Promise<Partial<StoredJob>>,
  ): Promise<StoredJob> {
    let job = newJob(newHexId(12), url, options, nowIso(), fields);
    const dir = ensureDir(this.dir(job.id));
    if (prepare) {
      try {
        job = { ...job, ...(await prepare(dir)) };
      } catch (error) {
        removeDir(dir);
        throw error;
      }
    }
    this.save(job);
    return job;
  }

  get(jobId: string): StoredJob {
    const job = readJson<StoredJob>(this.file(jobId, STATE_FILE));
    if (job === undefined) throw new JobNotFound(jobId);
    // A Job made before Templates has none.
    if (job.options.template === undefined) job.options.template = null;
    return job;
  }

  find(jobId: string): StoredJob | null {
    try {
      return this.get(jobId);
    } catch (error) {
      if (error instanceof JobNotFound) return null;
      throw error;
    }
  }

  // Every Job, newest first.
  all(): StoredJob[] {
    const jobs = [...readNamed<StoredJob>(dataDir("jobs"), STATE_FILE).values()];
    return jobs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }

  // Apply `changes` to the stored Job; with `expect`, only if its status is one of those.
  update(jobId: string, changes: Partial<StoredJob>, expect?: ReadonlySet<string>): StoredJob {
    const job = this.get(jobId);
    if (expect && !expect.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
    const next = changed(job, changes, nowIso());
    this.save(next);
    return next;
  }

  // Remove the Job's directory with all its files; refused while one of its stages runs.
  delete(jobId: string): void {
    const job = this.get(jobId);
    if (RUNNING.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
    removeDir(this.dir(jobId));
    for (const key of [...this.edits.keys()]) if (key.startsWith(`${jobId}/`)) this.edits.delete(key);
    jobChanges.tell({ id: jobId, job: null });
  }

  loadTranscript(jobId: string): Transcript | null {
    return readJson<Transcript>(this.file(jobId, TRANSCRIPT_FILE)) ?? null;
  }

  saveTranscript(jobId: string, transcript: Transcript): void {
    writeJson(this.file(jobId, TRANSCRIPT_FILE), transcript);
  }

  hasTranscript(jobId: string): boolean {
    return this.file(jobId, TRANSCRIPT_FILE).exists;
  }

  saveSelection(jobId: string, selection: Selection): void {
    writeJson(this.file(jobId, SELECTION_FILE), selection);
  }

  // The kept Score answers; none before the first.
  loadScores(jobId: string): Record<string, ScoreResponse> {
    return readJson<Record<string, ScoreResponse>>(this.file(jobId, SCORES_FILE)) ?? {};
  }

  saveScores(jobId: string, scores: Record<string, ScoreResponse>): void {
    writeJson(this.file(jobId, SCORES_FILE), scores);
  }

  discardScores(jobId: string): void {
    removeFile(this.file(jobId, SCORES_FILE));
  }

  loadCandidates(jobId: string): Candidate[] | null {
    return readJson<Candidate[]>(this.file(jobId, CANDIDATES_FILE)) ?? null;
  }

  // Save the Candidates `change` makes of the Job's, and return what else it returns (JobStore
  // .change_candidates): each Candidate it gives a new Revision is recorded in its Revision History
  // as saved by `edit`, the Job's `updated_at` moves, and listeners are told.
  changeCandidates<R>(
    jobId: string,
    change: (job: StoredJob, candidates: Candidate[]) => [Candidate[], R],
    options: { expect?: ReadonlySet<string>; edit?: Edit } = {},
  ): R {
    const job = this.get(jobId);
    if (options.expect && !options.expect.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
    const edit = options.edit ?? NO_EDIT;
    const before = this.loadCandidates(jobId) ?? [];
    const [candidates, result] = change(job, before);
    writeJson(this.file(jobId, CANDIDATES_FILE), candidates);
    const previous = new Map(before.map((candidate) => [candidate.id, candidate]));
    const now = new Date();
    for (const candidate of candidates) {
      const old = previous.get(candidate.id);
      if (old && old.revision === candidate.revision) continue;
      if (old) {
        const history = recorded(this.revisionHistory(jobId, old.id), old, candidate, edit, this.saved(jobId, old), now);
        writeJson(this.file(jobId, REVISIONS_DIR, `${old.id}.json`), history);
      }
      this.edits.set(`${jobId}/${candidate.id}`, { revision: candidate.revision, edit, at: now.toISOString() });
    }
    this.save({ ...job, updated_at: now.toISOString() });
    return result;
  }

  // The Candidate's Revision History, oldest first; empty until it is first changed.
  revisionHistory(jobId: string, candidateId: string): HistoryEntry[] {
    return readJson<HistoryEntry[]>(this.file(jobId, REVISIONS_DIR, `${candidateId}.json`)) ?? [];
  }

  // Who saved this Revision of the Candidate: unknown when it wasn't saved in this run of the app.
  editOf(jobId: string, candidateId: string, revision: number): Edit {
    const saved = this.edits.get(`${jobId}/${candidateId}`);
    return saved && saved.revision === revision ? saved.edit : NO_EDIT;
  }

  private saved(jobId: string, candidate: Candidate): { edit: Edit; at: string | null } {
    const saved = this.edits.get(`${jobId}/${candidate.id}`);
    return saved && saved.revision === candidate.revision ? { edit: saved.edit, at: saved.at } : { edit: NO_EDIT, at: null };
  }

  loadClips(jobId: string): Clip[] {
    return readJson<Clip[]>(this.file(jobId, CLIPS_FILE)) ?? [];
  }

  // Save the Clips `change` makes of the Job's, apply the changes to the Job it also returns (as
  // `update`), and return what else it returns (JobStore.change_clips). With `expect`, as `update`.
  changeClips<R>(
    jobId: string,
    change: (job: StoredJob, clips: Clip[]) => [Clip[], Partial<StoredJob>, R],
    expect?: ReadonlySet<string>,
  ): R {
    const job = this.get(jobId);
    if (expect && !expect.has(job.status)) throw new JobConflict(`Job ${jobId} is ${job.status}`);
    const [clips, changes, result] = change(job, this.loadClips(jobId));
    writeJson(this.file(jobId, CLIPS_FILE), clips);
    this.save(changed(job, changes, nowIso()));
    return result;
  }

  private save(job: StoredJob): void {
    writeJson(this.file(job.id, STATE_FILE), job);
    jobChanges.tell({ id: job.id, job });
  }
}

export const jobs = new JobStore();

// ---- What the Job store reads of the stores beside it (their documents, as the backend lays them out) ----

interface MediaEntry {
  id: string;
  kind: "video" | "audio" | "image";
  duration: number | null;
  width: number | null;
  height: number | null;
}

// The Media Library's items (DATA/media/media.json, a list in upload order).
export function mediaItems(): MediaEntry[] {
  return readJson<MediaEntry[]>(dataFile("media", "media.json")) ?? [];
}

// The Media Library's pictures' sizes, by id (MediaStore.sizes).
export function mediaSizes(): Record<string, [number, number]> {
  return Object.fromEntries(mediaItems().flatMap((item) => (item.width && item.height ? [[item.id, [item.width, item.height]]] : [])));
}

// The saved Templates' ids and the default's (DATA/templates.json).
export function savedTemplates(): { default: string | null; ids: string[] } {
  const saved = readJson<{ templates?: { id: string }[]; default?: string | null }>(dataFile("templates.json"));
  return { default: saved?.default ?? null, ids: (saved?.templates ?? []).map((template) => template.id) };
}

// The Channel Profile (DATA/profile.json), which each new Job keeps a snapshot of.
export function savedProfile(): ChannelProfile {
  return { niche: "", audience: "", clip_style: "", avoid: "", ...readJson<Partial<ChannelProfile>>(dataFile("profile.json")) };
}
