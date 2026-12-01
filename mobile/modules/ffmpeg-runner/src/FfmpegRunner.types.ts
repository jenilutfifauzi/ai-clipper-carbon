export type FfmpegRunnerModuleEvents = {
  onStatistics: (params: StatisticsEvent) => void;
};

/** FFmpegKit's statistics of a run, about twice a second. */
export type StatisticsEvent = {
  /** The id the run was started with. */
  runId: string;
  /** Seconds of output written so far. */
  seconds: number;
  /** Seconds written per second of work. */
  speed: number;
};

export type FfmpegRunResult = {
  /** ffmpeg's exit code: 0 when it succeeded, 255 when cancelled, -1 when it failed to run at all. */
  code: number;
  /** The last 32,000 characters of its log, from the start of a line. */
  log: string;
};

export type FfprobeRunResult = {
  code: number;
  /** What ffprobe printed (its stdout). */
  output: string;
  /** Its log (stderr), whole. */
  log: string;
};

export type FfmpegInfo =
  | { available: true; ffmpegVersion: string; kitVersion: string; buildDate: string; abi: string; abis: string[] }
  | { available: false; reason: string; abis: string[] };
