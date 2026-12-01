export type YtDlpModuleEvents = {
  onLine: (params: LineEvent) => void;
};

/** A line yt-dlp printed on stdout (its progress lines one by one, as `--newline` prints them). */
export type LineEvent = {
  /** The id the run was started with. */
  runId: string;
  line: string;
};

export type YtDlpRunResult = {
  /** yt-dlp's exit code: 0 when it succeeded (-1 when cancelled). */
  code: number;
  /** Whether `cancel(runId)` stopped it. */
  cancelled: boolean;
  /** What it printed on stderr: its warnings and errors. */
  error: string;
};

export type YtDlpVersion = {
  /** `yt-dlp --version`: the release the phone runs, as 2025.11.12. */
  version: string;
  /** The release tag of the last update made in the app, or null while it runs the bundled one. */
  updated: string | null;
};

/** What an update did. */
export type YtDlpUpdateStatus = "DONE" | "ALREADY_UP_TO_DATE";
