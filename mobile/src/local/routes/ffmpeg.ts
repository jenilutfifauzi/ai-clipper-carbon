// The phone's ffmpeg (native/ffmpeg.ts), provided here, and GET /system/ffmpeg: a self-check the owner
// opens on a device to see that ffmpeg loads and has what the renderer needs (libass, x264, …).

import { get } from "../http";
import { ffmpegRunner } from "../native/ffmpeg";
import { ffmpegInfo } from "../native/ffmpegProvide";
import {
  CHECKED_ENCODERS,
  CHECKED_FILTERS,
  enabledLibraries,
  firstLines,
  listed,
  UNAVAILABLE_MESSAGE,
} from "../native/ffmpegRunner";

get("/system/ffmpeg", async () => {
  const native = await ffmpegInfo();
  if (!native?.available) {
    return { available: false, reason: native ? native.reason : UNAVAILABLE_MESSAGE, native };
  }
  const ffmpeg = ffmpegRunner();
  // The listings are printed whole by ffprobe (ffmpeg's log is kept only in part).
  const text = async (option: string) => {
    const result = await ffmpeg.ffprobe(["-hide_banner", option]);
    return `${result.output}\n${result.log ?? ""}`;
  };
  const version = await text("-version");
  const buildconf = await text("-buildconf");
  const filters = await text("-filters");
  const encoders = await text("-encoders");
  let fontsDir: string | null = null;
  let fontsError: string | null = null;
  try {
    fontsDir = await ffmpeg.fontsDir();
  } catch (error) {
    fontsError = error instanceof Error ? error.message : String(error);
  }
  return {
    available: true,
    native,
    version: firstLines(version, 3),
    libraries: enabledLibraries(buildconf),
    filters: listed(filters, CHECKED_FILTERS),
    encoders: listed(encoders, CHECKED_ENCODERS),
    fonts_dir: fontsDir,
    fonts_error: fontsError,
  };
});

