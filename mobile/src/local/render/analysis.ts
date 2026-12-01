// Clip analysis (backend/app/analysis.py): the Scene Detector, ffmpeg's scdet over a range, and what the
// Face Detector (native/faces.ts, spec slice 5) is asked for, as the render and a preparation run them.
// Without a face detector, an analysis holds Scenes only (`faces` false, no frames, NO_FACE_MODEL)
// and plans as an unanalysed range's faces do.

import type { AnalysisTuning } from "./config.ts";
import type { FrameFaces, Scene } from "./planner.ts";
import { filterValue } from "./ass.ts";
import { fixed, pyRound } from "./py.ts";

export const ANALYSIS_DIR = "analysis";
// The face model's file name an analysis with faces is made with (config.BLAZE_FACE_MODEL.name), and
// the one an analysis of Scenes alone is recorded with when there is no face detector.
export const FACE_MODEL = "blaze_face_full_range.tflite";
export const NO_FACE_MODEL = "";

export interface ClipAnalysis {
  start: number;
  end: number;
  tuning: AnalysisTuning;
  model: string;
  scenes: Scene[];
  frames: FrameFaces[];
  faces: boolean;
}

// The cached analysis of the Clip from `start` to `end` on the Source, relative to the Job's directory.
export const analysisFile = (start: number, end: number): string => `${ANALYSIS_DIR}/${pyRound(start * 1000)}-${pyRound(end * 1000)}.json`;

const range = (start: number, duration: number) => ["-ss", fixed(start, 3), "-t", fixed(duration, 3)];

// detect_scenes's command (without the binary): scdet's scene changes, reported in its log. With
// `cuts` (the phone), they are also printed to that file by a `metadata` filter after scdet: the
// phone's runner keeps only the end of the log, which would lose the first cuts of a long range.
export function sceneCommand(source: string, start: number, duration: number, tuning: AnalysisTuning, cuts: string | null = null): string[] {
  const printed = cuts === null ? "" : `,metadata=mode=print:key=lavfi.scd.time:file=${filterValue(cuts)}`;
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "info",
    ...range(start, duration), "-i", source, "-an", "-sn", "-dn",
    "-vf", `scdet=threshold=${tuning.scene_threshold}${printed}`, "-f", "null", "-",
  ];
}

// scdet's log lines ("lavfi.scd.time: 2.4") and the metadata filter's ("lavfi.scd.time=2.4").
const SCENE_CUT = /lavfi\.scd\.time[:=]\s*([\d.]+)/g;

// The shots of a range `duration` long, split where scdet's `output` reports a scene change.
export function scenesOf(output: string, duration: number): Scene[] {
  const cuts = [...new Set([...output.matchAll(SCENE_CUT)].map((match) => pyRound(Number(match[1]), 3)))].filter((cut) => cut !== 0).sort((a, b) => a - b);
  const edges = [0, ...cuts.filter((cut) => cut < duration), duration];
  return edges.slice(1).map((end, i) => ({ start: edges[i], end }));
}

// What detect_faces decodes a range at: at most face_width wide, even, the Source's shape kept.
export function faceSize(tuning: AnalysisTuning, sourceWidth: number, sourceHeight: number): [number, number] {
  const width = Math.floor(Math.min(tuning.face_width, sourceWidth) / 2) * 2;
  const height = Math.max(2, pyRound((sourceHeight * width) / sourceWidth / 2) * 2);
  return [width, height];
}
