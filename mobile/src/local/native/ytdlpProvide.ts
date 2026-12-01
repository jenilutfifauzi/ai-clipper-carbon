// The phone's yt-dlp (ytdlp.ts) from modules/yt-dlp; null-safe in a build without it.

import YtDlpModule from "../../../modules/yt-dlp";
import { nativeYtDlp, type YtDlpNative } from "./ytdlp";

export const ytDlp = nativeYtDlp(YtDlpModule as YtDlpNative | null);
