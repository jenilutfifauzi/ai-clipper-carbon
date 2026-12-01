// Clips (backend/app/clips.py): the rendered outputs of a Job's Candidates, one per Candidate, kept in
// its clips.json; and rendering.py's ordering of them.

import type { Candidate, Clip } from "@/shared/api";

import type { CaptionFormat } from "./captionFiles.ts";

export const CLIPS_DIR = "clips";

// A Candidate's Clip files, relative to the Job's directory: the MP4, the poster and the Render Plan.
export function clipFiles(candidateId: string): [string, string, string] {
  const stem = `${CLIPS_DIR}/${candidateId}`;
  return [`${stem}.mp4`, `${stem}.jpg`, `${stem}.plan.json`];
}

// A Candidate's Clip's caption files, relative to the Job's directory, beside its MP4.
export function captionPaths(candidateId: string): Record<CaptionFormat, string> {
  return { srt: `${CLIPS_DIR}/${candidateId}.srt`, vtt: `${CLIPS_DIR}/${candidateId}.vtt` };
}

// The Clips in their Candidates' order (by score, then the manual ones); any whose Candidate is gone last.
export function rankedClips(clips: Clip[], candidates: Candidate[]): Clip[] {
  const rank = new Map(candidates.map((candidate, i) => [candidate.id, i]));
  return clips
    .map((clip, i) => ({ clip, i }))
    .sort((a, b) => (rank.get(a.clip.candidate_id) ?? rank.size) - (rank.get(b.clip.candidate_id) ?? rank.size) || a.i - b.i)
    .map(({ clip }) => clip);
}

// `clips` with `fresh` in place of the Clip of its Candidate.
export const putClip = (clips: Clip[], fresh: Clip): Clip[] => clips.map((clip) => (clip.candidate_id === fresh.candidate_id ? fresh : clip));
