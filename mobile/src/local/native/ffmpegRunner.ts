// The FfmpegRunner (ffmpeg.ts) over the native module modules/ffmpeg-runner: each ffmpeg run gets an
// id of its own, by which its statistics are told from other runs' and it is cancelled. Written with
// no runtime imports, so that the unit tests (test/local-ffmpeg.test.mjs) run it with a fake module.

import type { FfmpegProgress, FfmpegResult, FfmpegRunner, RunOptions } from "./ffmpeg";

export interface StatisticsEvent {
  runId: string;
  seconds: number;
  speed: number;
}

// What the runner needs of the native module (modules/ffmpeg-runner/src/FfmpegRunnerModule.ts).
export interface FfmpegNative {
  ffmpegAsync(runId: string, args: string[]): Promise<{ code: number; log: string }>;
  cancel(runId: string): void;
  ffprobeAsync(args: string[]): Promise<{ code: number; output: string; log: string }>;
  addListener(event: "onStatistics", listener: (event: StatisticsEvent) => void): { remove(): void };
}

// ffmpeg's code for a cancelled run.
export const CANCELLED = 255;

export class FfmpegUnavailable extends Error {}

export const UNAVAILABLE_MESSAGE =
  "ffmpeg isn't part of this build of the app (Expo Go, or a build without modules/ffmpeg-runner): install the app's own build to render on the phone";

let runs = 0;

// The runner over `native` (null when the app was built without it: every call then fails with
// FfmpegUnavailable). `fontsDir` makes the fonts directory and registers it.
export function nativeFfmpegRunner(native: FfmpegNative | null, fontsDir: () => Promise<string>): FfmpegRunner {
  const need = (): FfmpegNative => {
    if (!native) throw new FfmpegUnavailable(UNAVAILABLE_MESSAGE);
    return native;
  };
  let fonts: Promise<string> | null = null;

  return {
    async ffmpeg(args: string[], options: RunOptions = {}): Promise<FfmpegResult> {
      const module = need();
      const { onProgress, signal } = options;
      if (signal?.aborted) return { code: CANCELLED, log: "Cancelled" };
      runs += 1;
      const runId = `ffmpeg-${Date.now().toString(36)}-${runs}`;
      const subscription = onProgress
        ? module.addListener("onStatistics", (event) => {
            if (event.runId === runId) onProgress({ seconds: event.seconds, speed: event.speed } satisfies FfmpegProgress);
          })
        : null;
      const cancel = () => module.cancel(runId);
      signal?.addEventListener("abort", cancel);
      try {
        return await module.ffmpegAsync(runId, args);
      } finally {
        signal?.removeEventListener("abort", cancel);
        subscription?.remove();
      }
    },

    async ffprobe(args: string[]) {
      return need().ffprobeAsync(args);
    },

    // Made once a launch; made again after a failure.
    fontsDir(): Promise<string> {
      if (!native) return Promise.reject(new FfmpegUnavailable(UNAVAILABLE_MESSAGE));
      fonts ??= fontsDir().catch((error: unknown) => {
        fonts = null;
        throw error;
      });
      return fonts;
    },
  };
}

// A file:// URI as the path ffmpeg reads; a path as it is.
export function filePath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  return decodeURIComponent(uri.slice("file://".length).replace(/^\/*/, "/"));
}

// The self-check of GET /system/ffmpeg: the libraries the renderer leans on, as `-buildconf` lists
// them, and the filters and encoders it uses, as `-filters` and `-encoders` list them.
export const CHECKED_LIBRARIES = ["libass", "libfreetype", "libfontconfig", "libfribidi", "libharfbuzz", "libx264", "libzimg"];
export const CHECKED_FILTERS = ["subtitles", "ass", "drawtext", "overlay", "scale", "gblur", "loudnorm", "zscale"];
export const CHECKED_ENCODERS = ["libx264", "aac", "png"];

export function enabledLibraries(buildconf: string, names: string[] = CHECKED_LIBRARIES): Record<string, boolean> {
  return Object.fromEntries(names.map((name) => [name, new RegExp(`--enable-${name}(?![\\w-])`).test(buildconf)]));
}

// Whether a `-filters` or `-encoders` listing has `name`: a line of flags, then the name.
export function listed(listing: string, names: string[]): Record<string, boolean> {
  return Object.fromEntries(
    names.map((name) => [name, new RegExp(`^\\s*[A-Z.|]+\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s`, "m").test(listing)]),
  );
}

// The first `count` lines of `text` that say something.
export function firstLines(text: string, count: number): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, count);
}
