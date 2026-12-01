// The phone's face detector (spec slice 5): analysis.py's Face Detector, MediaPipe's BlazeFace (full
// range, as the backend's) on every `step`-th frame of a range, decoded by ffmpeg at `width` x
// `height` (src/local/vision/faces.ts, modules/vision). Each sampled frame's time (seconds into the
// range, rounded as detect_faces rounds it) and its faces as boxes on the Source (x, y, width,
// height, rounded to 0.1 px) with their scores (to 0.001). In a build without modules/vision it
// throws FACES_UNAVAILABLE ("… isn't available …").

import { Directory, Paths } from "expo-file-system";

import Vision from "../../../modules/vision";
import { ensureDir } from "../storage";
import { detectFacesWith, type DetectedFrame, type FaceOptions } from "../vision/faces";
import { VisionUnavailable, type VisionNative } from "../vision/native";
import { ffmpegRunner } from "./ffmpeg";
import { filePath } from "./ffmpegRunner";

export type { DetectedFrame, FaceOptions };

export const FACES_UNAVAILABLE = "The face detector isn't available in this build of the app (Expo Go, or a build without modules/vision)";

// Where the runs' pipes are made: the app's cache.
export const pipeDir = (): string => filePath(ensureDir(new Directory(Paths.cache, "vision")).uri).replace(/\/$/, "");

export async function detectFaces(
  source: string,
  options: FaceOptions,
  onProgress?: (done: number) => void,
  signal?: AbortSignal,
): Promise<DetectedFrame[]> {
  if (!Vision) throw new VisionUnavailable(FACES_UNAVAILABLE);
  return detectFacesWith(Vision as unknown as VisionNative, ffmpegRunner(), pipeDir(), filePath(source), options, onProgress, signal);
}
