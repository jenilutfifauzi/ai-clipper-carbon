import { NativeModule, requireOptionalNativeModule } from "expo";

import type { KokoroLoaded, KokoroRead } from "./KokoroTts.types";

declare class KokoroTtsModule extends NativeModule {
  // The SHA-256 of the file at `path` (a path or file:// URI), in lower-case hex.
  sha256Async(path: string): Promise<string>;
  // The .tar.bz2 at `archivePath` unpacked into `folderPath`. Rejects with E_OUTSIDE (its message the
  // member's name) for a member whose path or link leads out of the folder, or that isn't a file, folder
  // or link; with E_UNPACK for an archive that can't be read. What was unpacked before is left: the
  // caller unpacks into a staging folder it deletes.
  unpackAsync(archivePath: string, folderPath: string): Promise<void>;
  // sherpa-onnx's Kokoro loaded from the model's folder, unless it is loaded from it. Rejects with
  // E_MISSING for a folder missing a file, E_LOAD for a model that doesn't load (messages for the owner).
  loadAsync(folderPath: string): Promise<KokoroLoaded>;
  // `text` read by speaker `sid` at `speed` into a mono 16-bit WAV at `wavPath`, the engine loaded first
  // if it isn't (rejecting as loadAsync). Rejects with E_NO_AUDIO when Kokoro gives no audio.
  generateAsync(folderPath: string, text: string, sid: number, speed: number, wavPath: string): Promise<KokoroRead>;
  // Let the loaded engine go, after a read in progress.
  unloadAsync(): Promise<void>;
}

// Null in a build without the module (Expo Go).
export default requireOptionalNativeModule<KokoroTtsModule>("KokoroTts");
