// The phone's ffmpeg and ffprobe: what the backend runs as subprocesses (`settings.ffmpeg_bin`,
// `ffprobe_bin`), run in-process by FFmpegKit (modules/ffmpeg-runner). The render port
// (stores/render*.ts) builds the same argument lists as backend/app/renderer.py and runs them here.
//
// Contract between the native runner and its callers; the implementation lives in
// modules/ffmpeg-runner (Kotlin) and is reached through `requireNativeModule("FfmpegRunner")`.

export interface FfmpegResult {
  // ffmpeg's exit code: 0 when it succeeded; 255 when cancelled.
  code: number;
  // The last lines of its log (stderr), for error messages, as the backend keeps `stderr[-…:]`.
  log: string;
}

export interface FfmpegProgress {
  // Seconds of output written so far (from FFmpegKit's statistics `time`), and the speed.
  seconds: number;
  speed: number;
}

export interface RunOptions {
  onProgress?: (progress: FfmpegProgress) => void;
  signal?: AbortSignal;
}

export interface FfmpegRunner {
  // Run ffmpeg with `args` (without the leading "ffmpeg"), as subprocess.run([ffmpeg, *args]).
  ffmpeg(args: string[], options?: RunOptions): Promise<FfmpegResult>;
  // Run ffprobe with `args`; its stdout (e.g. -print_format json) and exit code, and its stderr as
  // `log` (for error messages) when the runner has it.
  ffprobe(args: string[]): Promise<{ code: number; output: string; log?: string }>;
  // Directory of fonts libass and drawtext see (the bundled faces, copied to files), for
  // `subtitles=…:fontsdir=` and `fontfile=`.
  fontsDir(): Promise<string>;
}

let runner: FfmpegRunner | null = null;

export function provideFfmpeg(implementation: FfmpegRunner): void {
  runner = implementation;
}

export function ffmpegRunner(): FfmpegRunner {
  if (!runner) throw new Error("ffmpeg isn't available on this phone");
  return runner;
}
