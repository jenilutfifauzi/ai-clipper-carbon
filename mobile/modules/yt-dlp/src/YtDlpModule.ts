import { NativeModule, requireOptionalNativeModule } from "expo";

import type { YtDlpModuleEvents, YtDlpRunResult, YtDlpUpdateStatus, YtDlpVersion } from "./YtDlp.types";

declare class YtDlpModule extends NativeModule<YtDlpModuleEvents> {
  // Run yt-dlp with `args`, then `url`, as `runId` (an id no other running run has): its stdout
  // comes line by line as onLine events with that id. Resolves when it ends, `cancelled` once
  // `cancel(runId)` stopped it; rejects only when it couldn't be run.
  downloadAsync(runId: string, url: string, args: string[]): Promise<YtDlpRunResult>;
  // Kill the run `runId`'s process, if it is still running.
  cancel(runId: string): void;
  versionAsync(): Promise<YtDlpVersion>;
  // Replace yt-dlp with the latest GitHub release of the channel.
  updateAsync(channel: "stable" | "nightly"): Promise<YtDlpUpdateStatus>;
}

// Null in a build without the module (Expo Go).
export default requireOptionalNativeModule<YtDlpModule>("YtDlp");
