import { NativeModule, requireNativeModule } from "expo";

import type { AudioDecoderModuleEvents, WavInfo } from "./AudioDecoder.types";

declare class AudioDecoderModule extends NativeModule<AudioDecoderModuleEvents> {
  // The first audio track of `sourceUri` (a file:// or content:// URI) from `startSec` to `endSec`
  // seconds (to its end when `endSec` isn't after `startSec`), mixed down to mono, resampled to
  // 16 kHz and written as a 16-bit PCM WAV at `destPath`. Rejects with E_CANCELLED once `cancel` is
  // called, E_NO_AUDIO for a file without sound.
  decodeToWavAsync(sourceUri: string, destPath: string, startSec: number, endSec: number): Promise<WavInfo>;
  // The samples of the mono 16-bit WAV at `sourcePath` in `ranges` (flat pairs of sample indices,
  // start inclusive, end exclusive), joined into a WAV at `destPath`.
  sliceWavAsync(sourcePath: string, destPath: string, ranges: number[]): Promise<WavInfo>;
  // Stop every decode and slice asked for so far.
  cancel(): void;
}

export default requireNativeModule<AudioDecoderModule>("AudioDecoder");
