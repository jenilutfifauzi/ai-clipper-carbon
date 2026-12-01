import { NativeModule, requireOptionalNativeModule } from "expo";

import type { FaceRunOptions, MatteRunOptions, MatteRunResult, VisionModuleEvents } from "./Vision.types";

declare class VisionModule extends NativeModule<VisionModuleEvents> {
  // Make a run's named pipes (paths), before its ffmpegs are started on them.
  makeRun(runId: string, pipes: string[]): void;
  // The ffmpeg on `pipe` has ended: the pipe ends once what it wrote is read.
  ended(runId: string, pipe: string): void;
  // Stop the run at its next frame: its promise rejects with E_CANCELLED.
  cancel(runId: string): void;
  // Forget the run and delete its pipes, once its ffmpegs and its work have ended.
  releaseRun(runId: string): void;
  // MediaPipe's BlazeFace (full range) on each frame an ffmpeg writes into `pipe`: each frame's faces
  // on the decoded frame, five numbers a face (left, top, width, height, score).
  detectFacesAsync(runId: string, pipe: string, options: FaceRunOptions): Promise<number[][]>;
  // Robust Video Matting (the model file `model`) on the frames an ffmpeg writes into `input`, the
  // alphas written into `output`, which another ffmpeg encodes.
  matteAsync(runId: string, model: string, input: string, output: string, options: MatteRunOptions): Promise<MatteRunResult>;
  // An image's alpha: the rgb24 picture in the file `input` to the gray file `output`.
  matteStillAsync(model: string, input: string, output: string, width: number, height: number): Promise<null>;
  // Forget the loaded person model (its file is being removed).
  releaseModel(): void;
}

// Null in a build without the module (Expo Go).
export default requireOptionalNativeModule<VisionModule>("Vision");
