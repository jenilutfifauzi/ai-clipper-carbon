// The phone's yt-dlp (modules/yt-dlp), which the server has no route for: its version, and an update
// to its latest release from GitHub, from Pengaturan. On the server, yt-dlp is updated with
// `make update-ytdlp` (pipeline.DOWNLOAD_HINT); on the phone the hint points here.

import { get, HttpError, post } from "../http";
import { YtDlpUnavailable } from "../native/ytdlp";
import { ytDlp } from "../native/ytdlpProvide";
import { ytDlpBusy } from "../stores/jobsPipeline";

export interface YtDlpView {
  available: boolean;
  // `yt-dlp --version`, as 2025.11.12; null when it isn't available.
  version: string | null;
  // Why it isn't available.
  reason: string | null;
}

// Asked once a launch, and again after an update.
let known: Promise<YtDlpView> | null = null;

function view(): Promise<YtDlpView> {
  known ??= ytDlp.version().then(
    ({ version }): YtDlpView => ({ available: true, version, reason: null }),
    (error: unknown): YtDlpView => {
      known = null;
      const reason = error instanceof Error ? error.message : String(error);
      return { available: false, version: null, reason };
    },
  );
  return known;
}

get("/system/yt-dlp", () => view());

post("/system/yt-dlp/update", async (request) => {
  const body = (request.body && typeof request.body === "object" ? request.body : {}) as { channel?: unknown };
  const channel = body.channel === "nightly" ? "nightly" : "stable";
  if (ytDlpBusy()) throw new HttpError(409, "yt-dlp is downloading a Job's video: update it once the download is done.");
  let status: "DONE" | "ALREADY_UP_TO_DATE";
  try {
    status = await ytDlp.update(channel);
  } catch (error) {
    if (error instanceof YtDlpUnavailable) throw new HttpError(501, error.message);
    throw new HttpError(502, `yt-dlp couldn't be updated: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    known = null;
  }
  return { status, ...(await view()) };
});
