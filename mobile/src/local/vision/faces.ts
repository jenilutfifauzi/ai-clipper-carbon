// The phone's Face Detector (backend/app/analysis.py's Analyzer.detect_faces): ffmpeg decodes every
// `step`-th frame of a range at `width`×`height` as rgb24, into a named pipe (the backend's stdout),
// which modules/vision reads and gives, frame by frame, to MediaPipe's FaceDetector (the same release
// and the same BlazeFace full-range model as the backend, VIDEO mode, timestamps round(at × 1000)).
// The boxes it finds on the decoded frames are scaled to the Source, clamped and rounded here as
// detect_faces does. Written with no runtime imports (test/local-vision.test.mjs).

import type { FfmpegRunner } from "../native/ffmpeg.ts";
import { lastLines } from "../render/derived.ts";
import { fixed, pyRound } from "../render/py.ts";
import { runOnPipes, VisionStopped, type VisionNative } from "./native.ts";

export interface FaceOptions {
  // The decoded frames' size, and the Source's.
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  // The range, in seconds of the Source.
  start: number;
  duration: number;
  // Every `step`-th frame is read, `stepSecs` seconds apart (face_step / fps).
  step: number;
  stepSecs: number;
  // MediaPipe's min_detection_confidence.
  confidence: number;
}

export type DetectedFace = [x: number, y: number, w: number, h: number, score: number];
export type DetectedFrame = { at: number; faces: DetectedFace[] };

// detect_faces's ffmpeg, writing the frames to `pipe` (its stdout on the server; -y, since the pipe is
// there already).
export function faceCommand(source: string, options: FaceOptions, pipe: string): string[] {
  return [
    "-hide_banner", "-nostdin", "-nostats", "-v", "error",
    "-ss", fixed(options.start, 3), "-t", fixed(options.duration, 3), "-i", source, "-an", "-sn", "-dn",
    "-vf", `framestep=${options.step},scale=${options.width}:${options.height}`,
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-y", pipe,
  ];
}

// Each frame's time and faces, from what the detector found on each decoded frame (five numbers a
// face: left, top, width, height in whole pixels of the decoded frame, and score), as detect_faces
// keeps them: each box scaled to the Source and clamped to it, dropped when nothing is left of it,
// rounded to 0.1 px; its score to 0.001; the frame's time round(index × step_secs, 3).
export function facesOf(found: number[][], options: FaceOptions): DetectedFrame[] {
  const scaleX = options.sourceWidth / options.width;
  const scaleY = options.sourceHeight / options.height;
  return found.map((flat, index) => {
    const faces: DetectedFace[] = [];
    for (let i = 0; i + 4 < flat.length; i += 5) {
      const [left, top, width, height, score] = flat.slice(i, i + 5);
      const x0 = Math.max(0.0, left * scaleX);
      const y0 = Math.max(0.0, top * scaleY);
      const x1 = Math.min(options.sourceWidth, (left + width) * scaleX);
      const y1 = Math.min(options.sourceHeight, (top + height) * scaleY);
      if (x1 > x0 && y1 > y0) faces.push([pyRound(x0, 1), pyRound(y0, 1), pyRound(x1 - x0, 1), pyRound(y1 - y0, 1), pyRound(score, 3)]);
    }
    return { at: pyRound(index * options.stepSecs, 3), faces };
  });
}

// detect_faces's progress: frames read of the frames expected, max(1, duration / step_secs).
export const facesProgress = (done: number, options: FaceOptions): number => Math.min(1.0, done / Math.max(1.0, options.duration / options.stepSecs));

// The faces of `source`'s range, through `native` and `runner`, the pipe in `pipeDir`.
export async function detectFacesWith(
  native: VisionNative,
  runner: FfmpegRunner,
  pipeDir: string,
  source: string,
  options: FaceOptions,
  onProgress?: (done: number) => void,
  signal?: AbortSignal,
): Promise<DetectedFrame[]> {
  const ran = await runOnPipes(
    native,
    runner,
    "faces",
    pipeDir,
    ["rgb"],
    ([pipe]) => [{ args: faceCommand(source, options, pipe), pipe: 0 }],
    (runId, [pipe]) =>
      native.detectFacesAsync(runId, pipe, { width: options.width, height: options.height, stepSecs: options.stepSecs, confidence: options.confidence }),
    { progress: onProgress && ((done) => onProgress(facesProgress(done, options))), signal },
  );
  if (signal?.aborted) throw new VisionStopped();
  const decoded = ran.ffmpegs[0];
  // An ffmpeg that couldn't run at all; else what the detector threw, as the server's read() raising
  // inside _run does (its ffmpeg then stopped); else ffmpeg's failure.
  if ("error" in decoded) throw decoded.error;
  if ("error" in ran.work) throw ran.work.error;
  if (decoded.result.code) {
    throw new Error(`ffmpeg couldn't analyse the Clip: ${lastLines(decoded.result.log, 3) || `exit code ${decoded.result.code}`}`);
  }
  const frames = facesOf(ran.work.value, options);
  onProgress?.(facesProgress(frames.length, options));
  return frames;
}
