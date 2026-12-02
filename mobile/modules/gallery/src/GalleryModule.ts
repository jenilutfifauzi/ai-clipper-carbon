import { NativeModule, requireNativeModule } from "expo";

declare class GalleryModule extends NativeModule {
  // Whether `saveVideoAsync` works on this phone: Android 10 and later, where an app adds its own
  // videos to the gallery without a permission.
  readonly supported: boolean;
  // Copy the video file at `path` (or file:// URI) into the gallery (DCIM) as `name`. Rejects with
  // E_NO_SPACE when the phone's storage is full, E_SAVE with the reason otherwise; nothing is left
  // in the gallery then.
  saveVideoAsync(path: string, name: string): Promise<void>;
}

export default requireNativeModule<GalleryModule>("Gallery");
