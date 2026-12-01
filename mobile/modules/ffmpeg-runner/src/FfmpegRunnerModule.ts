import { NativeModule, requireOptionalNativeModule } from "expo";

import type { FfmpegInfo, FfmpegRunnerModuleEvents, FfmpegRunResult, FfprobeRunResult } from "./FfmpegRunner.types";

declare class FfmpegRunnerModule extends NativeModule<FfmpegRunnerModuleEvents> {
  // Run ffmpeg with `args` (without the leading "ffmpeg") as `runId`, an id no other running run
  // has: its statistics come as onStatistics events with that id. Resolves when it ends, with code
  // 255 once `cancel(runId)` stopped it; rejects with E_FFMPEG_UNAVAILABLE when FFmpegKit can't load.
  ffmpegAsync(runId: string, args: string[]): Promise<FfmpegRunResult>;
  // Stop the run `runId`, if it is still running.
  cancel(runId: string): void;
  // Run ffprobe with `args`.
  ffprobeAsync(args: string[]): Promise<FfprobeRunResult>;
  // Register directories of font files (paths or file:// URIs) with fontconfig, for libass and drawtext.
  setFontDirectoriesAsync(directories: string[]): Promise<void>;
  infoAsync(): Promise<FfmpegInfo>;
}

// Null in a build without the module (Expo Go).
export default requireOptionalNativeModule<FfmpegRunnerModule>("FfmpegRunner");
