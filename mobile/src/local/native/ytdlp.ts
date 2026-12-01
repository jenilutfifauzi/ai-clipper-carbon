// yt-dlp on the phone over the native module modules/yt-dlp (youtubedl-android): each run gets an id
// of its own, by which its stdout lines are told from other runs' and it is cancelled. Written with no
// runtime imports, so that the unit tests run it with a fake module.

export interface YtDlpNative {
  downloadAsync(runId: string, url: string, args: string[]): Promise<{ code: number; cancelled: boolean; error: string }>;
  cancel(runId: string): void;
  versionAsync(): Promise<{ version: string; updated: string | null }>;
  updateAsync(channel: "stable" | "nightly"): Promise<"DONE" | "ALREADY_UP_TO_DATE">;
  addListener(event: "onLine", listener: (event: { runId: string; line: string }) => void): { remove(): void };
}

export const YTDLP_UNAVAILABLE =
  "yt-dlp isn't part of this build of the app (Expo Go, or a build without modules/yt-dlp): install the app's own build to make clips from YouTube links";

export class YtDlpUnavailable extends Error {}

export interface YtDlpResult {
  code: number;
  cancelled: boolean;
  // Its stderr: warnings and errors.
  error: string;
}

export interface YtDlp {
  // Run yt-dlp with `args` then `url`, each line it prints on stdout given to `onLine`; cancelled
  // when `signal` aborts.
  run(url: string, args: string[], onLine: (line: string) => void, signal?: AbortSignal): Promise<YtDlpResult>;
  version(): Promise<{ version: string; updated: string | null }>;
  update(channel: "stable" | "nightly"): Promise<"DONE" | "ALREADY_UP_TO_DATE">;
}

let runs = 0;

export function nativeYtDlp(native: YtDlpNative | null): YtDlp {
  const need = (): YtDlpNative => {
    if (!native) throw new YtDlpUnavailable(YTDLP_UNAVAILABLE);
    return native;
  };
  return {
    async run(url, args, onLine, signal) {
      const module = need();
      if (signal?.aborted) return { code: -1, cancelled: true, error: "" };
      runs += 1;
      const runId = `ytdlp-${Date.now().toString(36)}-${runs}`;
      const subscription = module.addListener("onLine", (event) => {
        if (event.runId === runId) onLine(event.line);
      });
      const cancel = () => module.cancel(runId);
      signal?.addEventListener("abort", cancel);
      try {
        return await module.downloadAsync(runId, url, args);
      } finally {
        signal?.removeEventListener("abort", cancel);
        subscription.remove();
      }
    },
    async version() {
      return need().versionAsync();
    },
    async update(channel) {
      return need().updateAsync(channel);
    },
  };
}
