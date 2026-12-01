// An item's sound alone (backend/app/item_sound.py: Save sound as WAV) and its Effected copy
// (app/effected.py), made on the phone: the Candidate planned as a render plans it (uncaptioned,
// unframed), the item's sound kept alone (render/itemSound.ts, render/effected.ts) and made by the
// Renderer's own sound chains, a reversed item read from its full-size Retimed copy.

import { File } from "expo-file-system";

import type { Candidate } from "@/shared/api";

import { MEASURED_DIR } from "../render/audioEffects";
import { CAMERA_TUNING, RENDER_TUNING } from "../render/config";
import { copiesUsed, copyKey, EFFECTED_DIR, unvolumed } from "../render/effected";
import { joinPath, renderIo } from "../render/io";
import { alone, soundFileName, type SoundOf } from "../render/itemSound";
import type { RenderPlan } from "../render/planner";
import { Renderer } from "../render/renderer";
import { candidatePlan, mainTrack } from "../render/rendering";
import { readFromCopies } from "../render/retimed";
import type { StoredJob } from "./jobsModel";
import * as media from "./media";
import { planContext, type PlanContext } from "./renderContext";
import { jobPath } from "./renders";
import { pathOf, uriOf } from "./renderIo";
import { fullCopyOf } from "./retimedCopies";

const soundMedia = { find: (mediaId: string) => media.find(mediaId) };

// The Candidate's plan as a render plans it, uncaptioned and unframed: its sounds are all a copy needs.
function planned(job: StoredJob, candidate: Candidate, context: PlanContext): RenderPlan {
  const count = mainTrack(candidate).length;
  return candidatePlan(candidate, job.source!.metadata, null, new Array(count).fill(null), context.presets, CAMERA_TUNING, context.logos, context.media);
}

// Write the sound of `heard`, a plan of one item's sound, to `wav` (item_sound.sound_of).
async function soundOf(job: StoredJob, heard: RenderPlan, wav: string): Promise<void> {
  const files: Record<string, string> = {};
  const items = new Set([...heard.audio.map((event) => event.media), ...heard.segments.map((segment) => segment.media)]);
  for (const item of items) if (item) files[item] = pathOf(media.file(item).uri);
  const [read, played] = await readFromCopies(heard, files, fullCopyOf(job));
  await new Renderer().saveSound(jobPath(job.id, job.source!.video), read, wav, played, jobPath(job.id, MEASURED_DIR));
}

// Save sound as WAV: the sound of the Candidate's item to `wav`, and the name to save it under.
// NoItem, NoSound (render/itemSound.ts) as the server raises them.
export async function saveItemSound(job: StoredJob, candidate: Candidate, kind: SoundOf, itemId: string, wav: string): Promise<string> {
  const plan = planned(job, candidate, await planContext());
  const [heard, what] = alone(plan, candidate, kind, itemId, soundMedia);
  await soundOf(job, heard, wav);
  return soundFileName(candidate, what);
}

// The copies being made, by path: a request for one waits on that one.
const making = new Map<string, Promise<string>>();

// The Effected copy of the Candidate's item: the one there, the one being made, or made now. NoItem
// for an item it hasn't; NoCopy (render/effected.ts) for one with no copy.
export async function effectedCopy(job: StoredJob, candidate: Candidate, kind: SoundOf, itemId: string): Promise<string> {
  const heard = unvolumed(planned(job, candidate, await planContext()), candidate, kind, itemId, soundMedia);
  const path = jobPath(job.id, EFFECTED_DIR, `${copyKey(heard, job.source!.video, RENDER_TUNING.audio_rate)}.wav`);
  const io = renderIo();
  if (await io.exists(path)) return path;
  const pending = making.get(path);
  if (pending) return pending;
  const made = (async () => {
    // Written aside and renamed whole, so that a copy cut short is never served nor swept as one.
    const folder = await io.tempDir(".effected-");
    try {
      const part = joinPath(folder, "copy.wav");
      await soundOf(job, heard, part);
      await io.makeDir(jobPath(job.id, EFFECTED_DIR));
      await io.rename(part, path);
      return path;
    } finally {
      await io.remove(folder);
    }
  })();
  making.set(path, made);
  try {
    return await made;
  } finally {
    making.delete(path);
  }
}

// When the file at `path` was last written, in ms (expo gives it in ms, or in s on some versions).
function modifiedMs(path: string): number {
  const time = new File(uriOf(path)).info().modificationTime ?? Date.now();
  return time < 1e11 ? time * 1000 : time;
}

// Remove the Job's Effected copies none of `candidates` uses, but those made since `before` (ms) and
// those being made (effected.sweep after a save).
export async function sweepEffected(job: StoredJob, candidates: Candidate[], before: number): Promise<string[]> {
  if (job.source === null) return [];
  const context = await planContext();
  const used = copiesUsed(candidates, (candidate) => planned(job, candidate, context), soundMedia, job.source.video, RENDER_TUNING.audio_rate);
  const io = renderIo();
  const folder = jobPath(job.id, EFFECTED_DIR);
  const removed: string[] = [];
  for (const name of (await io.list(folder)).sort()) {
    const path = joinPath(folder, name);
    if (!name.endsWith(".wav") || used.has(name) || making.has(path)) continue;
    if (modifiedMs(path) >= before) continue;
    await io.remove(path);
    removed.push(path);
  }
  return removed;
}
