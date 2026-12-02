// A Job from a YouTube link on the phone: backend/app/video_source.py's YtDlpVideoSource, run by
// yt-dlp on the phone (modules/yt-dlp: youtubedl-android's Python and yt-dlp, as a child process),
// and transcript.py's parse_json3 for the captions it fetches. Pure logic, with no runtime imports
// but voices.ts's Python string rules, so that test/local-youtube.test.mjs runs it against the
// backend's own code (test/fixtures/make_youtube_fixture.py).
//
// yt-dlp is given the backend's options as command-line arguments: the same format and its sort, the
// same output name and auto-captions, no playlists, and the uploaded cookies file. The phone has no
// ffmpeg for yt-dlp (youtubedl-android's own would add 35 MB per ABI beside FFmpegKit), so yt-dlp
// downloads the video and audio formats it chose as separate files (`--no-abort-on-error`, the
// command line's default, makes "merging … but ffmpeg is not installed" a warning) and the app merges
// them with FFmpegKit, with the arguments yt-dlp's FFmpegMergerPP would run (`mergeArgs`); a single
// format is remuxed to mp4 as the backend's FFmpegVideoRemuxer does (`remuxArgs`). What a Python
// progress hook and a `before_dl` post-processor read on the server comes here as lines yt-dlp
// prints: the chosen formats (`--print before_dl:…`) and each progress report
// (`--progress-template`), read by `DownloadProgress` as the backend's reads its hook.
//
// A 32-bit phone is the exception: its APK carries youtubedl-android's ffmpeg (FFmpegKit isn't built
// for it; modules/ffmpeg-runner), which yt-dlp then finds and merges with itself, deleting the
// formats' files. The app keeps the source.mp4 it finds (jobsPipeline.ts's finishVideo).

import type { Segment, Transcript, Word } from "@/shared/api";

import { pyStrip } from "./voices.ts";

// The file the video is written to in the Job's directory (video_source.VIDEO_FILE).
export const VIDEO_FILE = "source.mp4";

// YtDlpVideoSource.fetch's format choice: at most 1080p, H.264 and m4a preferred.
export const FORMAT = "bv*[height<=1080]+ba/b[height<=1080]";
export const FORMAT_SORT = ["res:1080", "vcodec:h264", "acodec:m4a"];
export const MERGE_OUTPUT_FORMAT = "mp4";

// What pipeline.py adds to a failed download's error; the phone updates yt-dlp from Pengaturan.
export const DOWNLOAD_HINT = "If YouTube changed something, updating the downloader may fix it: update yt-dlp in Pengaturan, then retry.";

// The prefixes of the lines `ytDlpArgs` has yt-dlp print for the app.
export const FORMAT_LINE = "ytdlp-format ";
export const FORMATS_LINE = "ytdlp-formats ";
export const PROGRESS_LINE = "ytdlp-progress ";

// A format's fields the app reads (yt-dlp's info dict).
const FORMAT_FIELDS = "format_id,ext,protocol,acodec,vcodec,filesize,filesize_approx";

// The caption tracks to ask for, best first (_caption_languages).
export const captionLanguages = (language: string): string[] => [`${language}-orig`, language];

// Python's re.escape.
export const reEscape = (text: string): string => text.replace(/[()[\]{}?*+\-|^$\\.&~# \t\n\r\v\f]/g, "\\$&");

export interface ArgsOptions {
  // The Job's directory, as a path.
  dest: string;
  language: string;
  // The uploaded cookies file, as a path, when there is one.
  cookies: string | null;
}

// yt-dlp's arguments (before the URL) for YtDlpVideoSource.fetch's options: `_options` and fetch's
// own, then what the app reads its progress from. `--` ends them, so that a URL starting with "-"
// isn't read as an option. (youtubedl-android adds --cache-dir, --js-runtimes and --ffmpeg-location.)
export function ytDlpArgs({ dest, language, cookies }: ArgsOptions): string[] {
  return [
    "--output", `${dest}/source.%(ext)s`,
    "--write-auto-subs",
    "--sub-format", "json3",
    // Read as regexes, separated by commas.
    "--sub-langs", captionLanguages(language).map(reEscape).join(","),
    "--no-playlist",
    ...(cookies ? ["--cookies", cookies] : []),
    "--format", FORMAT,
    "--format-sort", FORMAT_SORT.join(","),
    "--merge-output-format", MERGE_OUTPUT_FORMAT,
    // Without ffmpeg, a format choice to merge is downloaded as separate files rather than refused.
    "--no-abort-on-error",
    // The lines the app reads, on stdout: `--print` would otherwise make yt-dlp quiet (no progress).
    "--no-quiet",
    "--no-simulate",
    "--newline",
    "--progress-delta", "0.5",
    "--print", `before_dl:${FORMAT_LINE}%(.{${FORMAT_FIELDS}})j`,
    "--print", `before_dl:${FORMATS_LINE}%(requested_formats.:.{${FORMAT_FIELDS}})j`,
    "--progress-template", `download:${PROGRESS_LINE}%(progress.{status,downloaded_bytes,total_bytes,total_bytes_estimate,filename,eta})j`,
    "--",
  ];
}

export interface PlannedFormat {
  format_id: string;
  ext: string;
  protocol?: string;
  acodec?: string;
  vcodec?: string;
  filesize?: number | null;
  filesize_approx?: number | null;
}

// What yt-dlp chose to download: the formats it downloads one after the other (the video's
// `requested_formats`, to merge), or the one format it downloads whole.
export interface Plan {
  formats: PlannedFormat[];
  merge: boolean;
}

export interface ProgressStatus {
  status: string;
  downloaded_bytes?: number | null;
  total_bytes?: number | null;
  total_bytes_estimate?: number | null;
  filename: string;
  eta?: number | null;
}

// video_source.DownloadProgress: the bytes yt-dlp has downloaded, of all the formats it fetches, as
// one fraction for `report`. The chosen formats' sizes come when the download starts (`plan`);
// without them, it goes by the sizes each download reports. The caption track yt-dlp fetches first,
// through the same reports, doesn't count.
export class DownloadProgress {
  expected: number | null = null;
  readonly files = new Map<string, [number, number]>();
  private readonly report: (done: number) => void;

  constructor(report: (done: number) => void) {
    this.report = report;
  }

  plan(plan: Plan): void {
    this.expected = plan.formats.reduce((sum, format) => sum + (format.filesize || format.filesize_approx || 0), 0);
  }

  hook(status: ProgressStatus): void {
    if (this.expected === null || (status.status !== "downloading" && status.status !== "finished")) return;
    const total = status.total_bytes || status.total_bytes_estimate || 0;
    // A file found complete on disk (a download resumed after a restart) is reported finished,
    // without downloaded bytes.
    const done = status.downloaded_bytes || (status.status === "finished" ? total : 0);
    this.files.set(status.filename, [done, total]);
    const values = [...this.files.values()];
    const expected = Math.max(this.expected, values.reduce((sum, [, size]) => sum + size, 0));
    if (expected) this.report(Math.min(1, values.reduce((sum, [got]) => sum + got, 0) / expected));
  }
}

// Reads yt-dlp's stdout line by line: the plan of the formats it downloads, and its progress, fed
// to `progress`. Returns the plan once it is known.
export class OutputReader {
  private format: PlannedFormat | null = null;
  plan: Plan | null = null;
  private readonly progress: DownloadProgress;

  constructor(progress: DownloadProgress) {
    this.progress = progress;
  }

  line(line: string): void {
    const text = line.trim();
    if (text.startsWith(FORMAT_LINE)) {
      this.format = JSON.parse(text.slice(FORMAT_LINE.length)) as PlannedFormat;
    } else if (text.startsWith(FORMATS_LINE)) {
      // A format downloaded whole has no requested_formats: yt-dlp prints an empty list (or NA).
      let requested: unknown = null;
      try {
        requested = JSON.parse(text.slice(FORMATS_LINE.length));
      } catch {
        // NA
      }
      const merge = Array.isArray(requested) && requested.length > 0;
      this.plan = { formats: merge ? (requested as PlannedFormat[]) : this.format ? [this.format] : [], merge };
      this.progress.plan(this.plan);
    } else if (text.startsWith(PROGRESS_LINE)) {
      this.progress.hook(JSON.parse(text.slice(PROGRESS_LINE.length)) as ProgressStatus);
    }
  }
}

// The files yt-dlp downloaded for the plan, in the Job's directory: `source.f<format id>.<ext>`
// for each format to merge (YoutubeDL.process_info's names), else `source.<ext>`.
export function downloadedFiles(plan: Plan): string[] {
  if (!plan.merge) return [`source.${plan.formats[0].ext}`];
  return plan.formats.map((format) => `source.f${format.format_id}.${format.ext}`);
}

// ffmpeg's arguments (without "ffmpeg") for a post-processor's run (FFmpegPostProcessor.real_run_ffmpeg):
// each input, then the output options with +faststart, then the output; `file:` before each path.
function ffmpegRun(inputs: string[], options: string[], output: string): string[] {
  return [
    "-y", "-loglevel", "repeat+info",
    ...inputs.flatMap((input) => ["-i", `file:${input}`]),
    ...options, "-movflags", "+faststart",
    `file:${output}`,
  ];
}

// Whether a format's audio is AAC (FFmpegPostProcessor.get_audio_codec, read from yt-dlp's info
// rather than probed).
const isAac = (format: PlannedFormat) => /^(mp4a|aac)/.test(format.acodec ?? "");

// FFmpegMergerPP: the downloaded formats' streams copied into one file, `output` (the merger writes
// `source.temp.mp4`, then renames it).
export function mergeArgs(dir: string, plan: Plan, output: string): string[] {
  const files = downloadedFiles(plan);
  const options = ["-c", "copy"];
  let audioStreams = 0;
  plan.formats.forEach((format, i) => {
    if (format.acodec !== "none") {
      options.push("-map", `${i}:a:0`);
      if ((format.protocol ?? "").startsWith("m3u8") && isAac(format)) options.push(`-bsf:a:${audioStreams}`, "aac_adtstoasc");
      audioStreams += 1;
    }
    if (format.vcodec !== "none") options.push("-map", `${i}:v:0`);
  });
  return ffmpegRun(files.map((file) => `${dir}/${file}`), options, output);
}

// FFmpegVideoRemuxerPP (preferedformat mp4): a single format other than mp4, its streams copied
// into `output` (source.mp4).
export function remuxArgs(input: string, output: string): string[] {
  return ffmpegRun([input], ["-map", "0", "-dn", "-ignore_unknown", "-c", "copy"], output);
}

// FFmpegFixupM3u8PP: an mp4 that yt-dlp's HLS downloader wrote (MPEG-TS in an mp4 name), its
// streams copied into a real mp4 (`output`, renamed over it after).
export function fixupM3u8Args(input: string, format: PlannedFormat, output: string): string[] {
  return ffmpegRun([input], ["-map", "0", "-dn", "-ignore_unknown", "-c", "copy", "-f", "mp4", ...(isAac(format) ? ["-bsf:a", "aac_adtstoasc"] : [])], output);
}

// What the downloaded files need to become source.mp4.
export type Finish =
  | { kind: "merge" }
  | { kind: "remux" }
  | { kind: "fixup" }
  | { kind: "none" };

export function finishOf(plan: Plan): Finish {
  if (plan.merge) return { kind: "merge" };
  const format = plan.formats[0];
  if (format.ext !== MERGE_OUTPUT_FORMAT) return { kind: "remux" };
  return (format.protocol ?? "").startsWith("m3u8") ? { kind: "fixup" } : { kind: "none" };
}

// The caption track yt-dlp wrote, the best language first, or null (video_source._caption_track).
export function captionTrack(exists: (name: string) => boolean, language: string): string | null {
  return captionLanguages(language).map((lang) => `source.${lang}.json3`).find(exists) ?? null;
}

// The error a failed run of yt-dlp gives: its first ERROR, as the backend's YoutubeDL raises it
// (DownloadError's message, "ERROR: [youtube] …"), with the lines that continue it; else its last
// line on stderr; else its exit code.
export function downloadError(stderr: string, code: number): string {
  const lines = stderr.split(/\r?\n/);
  const first = lines.findIndex((line) => line.startsWith("ERROR:"));
  if (first !== -1) {
    const message = [lines[first]];
    for (const line of lines.slice(first + 1)) {
      if (!line.trim() || /^(ERROR:|WARNING:|\[)/.test(line)) break;
      message.push(line);
    }
    return message.join("\n").trim();
  }
  const last = lines.map((line) => line.trim()).filter(Boolean).at(-1);
  return last ?? `yt-dlp ended with exit code ${code}`;
}

// The error pipeline.py records for a failed YouTube download: the error, then DOWNLOAD_HINT.
// Not when the phone's ffmpeg can't run (ffmpeg-runner's and native/ffmpeg.ts's errors): a newer yt-dlp doesn't help that.
export const withHint = (error: string): string => {
  const said = error.replace(/[. ]+$/, "");
  return /^ffmpeg (can't run|couldn't be loaded|couldn't be started|isn't available) /.test(said) ? `${said}.` : `${said}. ${DOWNLOAD_HINT}`;
};

// ---- transcript.py's parse_json3 ----

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: { utf8?: string; tOffsetMs?: number }[];
}

// Words from a json3 track, with one Segment per caption event that has words. A word starts at its
// event's start plus its offset, and ends at the next word's start, capped at its own event's end
// (or, without a duration, the next event's start). Whitespace-only segs (line breaks) are skipped.
export function parseJson3(data: string, language: string): Transcript {
  const lines: [number, number, string][][] = [];
  const events: Json3Event[] = (JSON.parse(data) as { events?: Json3Event[] }).events ?? [];
  events.forEach((event, i) => {
    const eventStart = event.tStartMs!;
    let eventEnd: number;
    if (event.dDurationMs !== undefined) eventEnd = eventStart + event.dDurationMs;
    else eventEnd = events.slice(i + 1).find((e) => e.tStartMs !== undefined)?.tStartMs ?? eventStart;
    const line: [number, number, string][] = [];
    for (const seg of event.segs ?? []) {
      const text = pyStrip(seg.utf8 ?? "");
      if (text) line.push([eventStart + (seg.tOffsetMs ?? 0), eventEnd, text]);
    }
    if (line.length) lines.push(line);
  });

  const timed = lines.flat();
  const words: Word[] = timed.map(([start, cap, text], i) => {
    const nextStart = i + 1 < timed.length ? timed[i + 1][0] : cap;
    return { text, start: start / 1000, end: Math.max(start, Math.min(nextStart, cap)) / 1000 };
  });

  const segments: Segment[] = [];
  let first = 0;
  for (const line of lines) {
    const lineWords = words.slice(first, first + line.length);
    first += line.length;
    segments.push({ text: lineWords.map((w) => w.text).join(" "), start: lineWords[0].start, end: lineWords.at(-1)!.end });
  }
  return { language, source: "youtube", words, segments };
}
