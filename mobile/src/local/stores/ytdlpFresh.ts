// Updating the phone's yt-dlp once before its first download (jobsPipeline's fetchYoutube), so that a
// Stop doesn't have to wait for it. youtubedl-android's update is one blocking call that can't be
// cancelled: the Job stops waiting on it at once, the update runs on, and until it has finished
// yt-dlp counts as busy (no other update, no download starts on files that are being replaced).
// Written with no runtime imports, so that the unit tests run it with a fake yt-dlp.

export class FreshenAborted extends Error {}

export interface UpdatableYtDlp {
  version(): Promise<{ version: string; updated: string | null }>;
  update(channel: "stable" | "nightly"): Promise<"DONE" | "ALREADY_UP_TO_DATE">;
}

export interface YtDlpFreshener {
  // Update yt-dlp if the phone still runs the bundled one. Never fails for an update that failed
  // (the download then tries with the yt-dlp there is); throws FreshenAborted when `signal` aborts.
  freshen(signal: AbortSignal, onUpdating: () => void): Promise<void>;
  // Whether an update is still running, though no Job waits on it.
  updating(): boolean;
}

export function ytDlpFreshener(ytDlp: UpdatableYtDlp, warn: (message: string, error: unknown) => void): YtDlpFreshener {
  let pending: Promise<void> | null = null;

  const waitFor = (signal: AbortSignal, work: Promise<void>): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new FreshenAborted());
      const abort = () => reject(new FreshenAborted());
      signal.addEventListener("abort", abort, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });

  return {
    updating: () => pending !== null,
    async freshen(signal, onUpdating) {
      try {
        if (!pending) {
          const { updated } = await ytDlp.version();
          if (updated || signal.aborted) {
            if (signal.aborted) throw new FreshenAborted();
            return;
          }
          onUpdating();
          // Never rejects: a failure is told, and the download goes on.
          const run: Promise<void> = ytDlp.update("stable").then(
            () => undefined,
            (error: unknown) => warn("couldn't update yt-dlp", error),
          );
          const tracked: Promise<void> = run.finally(() => {
            if (pending === tracked) pending = null;
          });
          pending = tracked;
        }
        await waitFor(signal, pending);
      } catch (error) {
        if (error instanceof FreshenAborted) throw error;
        warn("couldn't update yt-dlp", error);
      }
    },
  };
}
