// Export files (backend/app/export_files.py): a frame (PNG) or a Candidate's sound alone (WAV or M4A)
// saved on request in its Job's exports/, overwritten when saved again under its name.

import { floorDiv } from "./py.ts";

export const EXPORTS_DIR = "exports";

export type AudioFormat = "wav" | "m4a";

// renderer.shown_frame: the frame of a Clip `duration` long at `fps` that shows at `at` seconds into
// it, the last that starts by then, within the Clip.
export function shownFrame(at: number, fps: number, duration: number): number {
  return Math.max(0, Math.min(Math.floor(at * fps + 1e-6), Math.ceil(duration * fps - 1e-6) - 1));
}

// `<candidate>-<mm.ss.ff>.png`, ff its frame within the second.
export function frameName(candidateId: string, at: number, fps: number, duration: number): string {
  const number = shownFrame(at, fps, duration);
  const secs = Math.floor(number / fps + 1e-6);
  const frames = number - Math.ceil(secs * fps - 1e-6);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${candidateId}-${two(floorDiv(secs, 60))}.${two(secs % 60)}.${two(frames)}.png`;
}

export const audioName = (candidateId: string, format: AudioFormat): string => `${candidateId}.${format}`;

// The URL a saved Export file is served at from the Job's directory, with its time (saved_export).
export const exportUrl = (jobId: string, relative: string, mtimeNs: number): string => `/media/${jobId}/${relative}?v=${mtimeNs}`;
