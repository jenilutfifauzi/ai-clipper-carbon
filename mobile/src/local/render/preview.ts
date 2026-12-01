// The preview proxy and stills (backend/app/preview.py): a 720p H.264 copy of a video the player
// can't play, and JPEG stills taken by ffmpeg's `thumbnail` filter. The same commands as the server's;
// progress comes from the runner's statistics in place of `-progress pipe:1`, which is still passed.

import { ffmpegRunner } from "../native/ffmpeg.ts";
import { PREVIEW_TUNING, type PreviewTuning } from "./config.ts";
import { baseName, renderIo, stem, suffix, withName, joinPath, parentDir } from "./io.ts";
import { fixed } from "./py.ts";

export const PREVIEW_FILE = "preview.mp4";
export const THUMBNAIL_FILE = "thumb.jpg";
export const STILLS_DIR = "stills";

export const PLAYABLE_SUFFIXES = new Set([".mp4", ".m4v", ".mov"]);
export const PLAYABLE_VIDEO = new Set(["h264", "vp9", "av1"]);
export const PLAYABLE_PIXELS = new Set(["yuv420p", "yuvj420p"]);
export const PLAYABLE_AUDIO = new Set(["aac", "mp3", "opus", "flac"]);

interface ProbedStream {
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
}

export const unplayableProbe = (video: string): string[] => [
  "-v", "error", "-of", "json", "-show_entries", "stream=codec_type,codec_name,pix_fmt:format=format_name", video,
];

// Why the player can't play `video` from ffprobe's answer to `unplayableProbe`; null when it can.
export function unplayableOf(video: string, output: string): string | null {
  const info = JSON.parse(output) as { streams: ProbedStream[]; format: { format_name: string } };
  const picture = info.streams.find((stream) => stream.codec_type === "video");
  if (!picture) throw new Error(`${baseName(video)} has no video stream`);
  const sound = info.streams.find((stream) => stream.codec_type === "audio");
  const ext = suffix(video).toLowerCase();
  if (!info.format.format_name.split(",").includes("mp4") || !PLAYABLE_SUFFIXES.has(ext)) {
    return `${suffix(video).replace(/^\./, "").toUpperCase() || info.format.format_name} container`;
  }
  if (!PLAYABLE_VIDEO.has(picture.codec_name)) return `${picture.codec_name} video`;
  if (!PLAYABLE_PIXELS.has(picture.pix_fmt ?? "")) return `${picture.codec_name} video in ${picture.pix_fmt ?? "None"}`;
  if (sound && !PLAYABLE_AUDIO.has(sound.codec_name)) return `${sound.codec_name} audio`;
  return null;
}

export async function unplayable(video: string): Promise<string | null> {
  const result = await ffmpegRunner().ffprobe(unplayableProbe(video));
  if (result.code) throw new Error(`ffprobe failed on ${baseName(video)}: ${result.output.trim()}`);
  return unplayableOf(video, result.output);
}

export interface VideoSize {
  width: number;
  height: number;
  duration: number;
}

// preview._command, without the binary.
export function proxyCommand(video: string, metadata: VideoSize, tuning: PreviewTuning, encoder: string, output: string): string[] {
  const size =
    metadata.width >= metadata.height
      ? `-2:${Math.floor(Math.min(tuning.short_side, metadata.height) / 2) * 2}`
      : `${Math.floor(Math.min(tuning.short_side, metadata.width) / 2) * 2}:-2`;
  const codec = encoder === "libx264" ? ["-c:v", "libx264", "-preset", tuning.x264_preset, "-crf", String(tuning.x264_crf)] : ["-c:v", encoder, "-b:v", tuning.bitrate];
  return [
    "-v", "error", "-nostdin", "-y", "-i", video,
    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
    "-vf", `scale=${size},setsar=1,format=yuv420p`,
    ...codec, "-profile:v", "high", "-force_key_frames", `expr:gte(t,n_forced*${tuning.keyframe_secs})`,
    "-c:a", "aac", "-b:a", tuning.audio_bitrate, "-ac", "2",
    "-movflags", "+faststart", "-map_metadata", "-1", "-map_chapters", "-1",
    "-progress", "pipe:1", "-nostats", output,
  ];
}

// Write the proxy of `video` next to it as PREVIEW_FILE (`name` to name it otherwise) and return its name.
export async function makePreview(
  video: string,
  metadata: VideoSize,
  progress: (done: number) => void = () => {},
  tuning: PreviewTuning = PREVIEW_TUNING,
  signal?: AbortSignal,
  name = PREVIEW_FILE,
): Promise<string> {
  const io = renderIo();
  const target = withName(video, name);
  const part = withName(video, `.${stem(target)}.part${suffix(target)}`);
  const failures: string[] = [];
  try {
    for (const encoder of tuning.encoders) {
      const result = await ffmpegRunner().ffmpeg(forRunner(proxyCommand(video, metadata, tuning, encoder, part)), {
        signal,
        onProgress: ({ seconds }) => progress(Math.min(1, seconds / metadata.duration)),
      });
      if (result.code === 0) {
        progress(1);
        await io.rename(part, target);
        return name;
      }
      if (signal?.aborted) throw abortError();
      const lines = (result.log.trim() || `exit code ${result.code}`).split("\n");
      failures.push(`${encoder}: ${lines[lines.length - 1]}`);
    }
  } finally {
    await io.remove(part);
  }
  throw new Error(`ffmpeg couldn't make a preview copy the browser can play (${failures.join("; ")})`);
}

// The command as the phone's runner takes it: its progress comes from FFmpegKit's statistics, which
// `-nostats` would turn off, in place of `-progress pipe:1`, which nothing reads there.
export function forRunner(command: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < command.length; i++) {
    if (command[i] === "-progress" && command[i + 1] === "pipe:1") i++;
    else if (command[i] !== "-nostats") out.push(command[i]);
  }
  return out;
}

function abortError(): Error {
  const error = new Error("Stopped");
  error.name = "AbortError";
  return error;
}

// take_still's command, without the binary.
export function stillCommand(video: string, at: number, width: number, frames: number, part: string): string[] {
  return [
    "-v", "error", "-nostdin", "-y", "-ss", fixed(at, 3), "-i", video,
    "-map", "0:v:0", "-vf", `thumbnail=${frames},scale=${width}:-2`, "-frames:v", "1", "-q:v", "4", "-f", "image2", part,
  ];
}

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// Write a JPEG still of `video` from `at` seconds in, `width` pixels wide, to `target`: the most
// typical of the `frames` frames from `at`. Written under a temporary name and renamed.
export async function takeStill(video: string, at: number, target: string, width: number, frames = 25): Promise<string> {
  const io = renderIo();
  await io.makeDir(parentDir(target));
  const part = withName(target, `.${stem(target)}.${randomHex()}.part${suffix(target)}`);
  try {
    const result = await ffmpegRunner().ffmpeg(stillCommand(video, at, width, frames, part));
    if (result.code || !(await io.exists(part))) throw new Error(`ffmpeg couldn't take a still of ${baseName(video)}: ${result.log.trim()}`);
    await io.rename(part, target);
  } finally {
    await io.remove(part);
  }
  return target;
}

// A still of `video` next to it as THUMBNAIL_FILE, a tenth of the way in (at most a minute).
export function makeThumbnail(video: string, duration: number): Promise<string> {
  return takeStill(video, Math.min(duration * 0.1, 60), joinPath(parentDir(video), THUMBNAIL_FILE), 480, 50);
}
