// What the local backend reads from and makes of a Job's video on the phone, in place of the
// backend's ffprobe and ffmpeg: a picked file copied into the Job's directory with its progress, the
// video's metadata, and a JPEG still of it.
//
// The metadata (video_source.probe) comes from Android's own player: expo-video's VideoPlayer, made
// with createVideoPlayer and never shown, loads the file with ExoPlayer, and its `sourceLoad` event
// gives the duration and the video track (its coded width and height as ffprobe gives them, its
// frame rate, its MIME type, and whether this phone can decode it). The player is released at once.
// Stills come from expo-video-thumbnails (Android's MediaMetadataRetriever), copied where the
// backend keeps them in the Job's directory.

import { File } from "expo-file-system";
import { createVideoPlayer, type VideoTrack } from "expo-video";
import { getThumbnailAsync } from "expo-video-thumbnails";

import { codecOf } from "./jobsModel";

export interface Probed {
  duration: number;
  fps: number;
  width: number;
  height: number;
  codec: string;
  // Whether this phone can decode its video: what the backend's preview proxy is for (app/preview.py).
  playable: boolean;
}

// The frame rate when the file doesn't say one, as some containers don't: ExoPlayer then gives none.
const UNKNOWN_FPS = 30;
const PROBE_TIMEOUT_MS = 30_000;

// The video's metadata, as video_source.probe reads it with ffprobe; rejects when the phone's player
// can't open it or finds no video in it.
export function probeVideo(uri: string, name: string): Promise<Probed> {
  return new Promise((resolve, reject) => {
    const player = createVideoPlayer(uri);
    let done = false;
    const finish = (outcome: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      loaded.remove();
      status.remove();
      player.release();
      outcome();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`The phone's player couldn't open ${name}`))), PROBE_TIMEOUT_MS);
    const loaded = player.addListener("sourceLoad", ({ duration, availableVideoTracks }) => {
      const track: VideoTrack | undefined = availableVideoTracks[0];
      finish(() => {
        if (!track) return reject(new Error(`${name} has no video stream`));
        if (!(duration > 0)) return reject(new Error(`The phone's player found no duration in ${name}`));
        resolve({
          duration,
          fps: track.frameRate && track.frameRate > 0 ? Math.round(track.frameRate * 1000) / 1000 : UNKNOWN_FPS,
          width: track.size.width,
          height: track.size.height,
          codec: codecOf(track.mimeType),
          playable: track.isSupported,
        });
      });
    });
    const status = player.addListener("statusChange", ({ status: now, error }) => {
      if (now === "error") finish(() => reject(new Error(`The phone's player couldn't open ${name}: ${error?.message ?? "unknown error"}`)));
    });
  });
}

// Write a JPEG still of the video at `at` seconds to `target` (preview.take_still), and return it.
export async function takeStill(video: File, at: number, target: File): Promise<File> {
  const still = await getThumbnailAsync(video.uri, { time: Math.max(0, Math.round(at * 1000)), quality: 0.8 });
  const taken = new File(still.uri);
  if (!target.parentDirectory.exists) target.parentDirectory.create({ intermediates: true, idempotent: true });
  if (target.exists) target.delete();
  taken.moveSync(target);
  return target;
}

const CHUNK_BYTES = 4 * 1024 * 1024;

function aborted(): Error {
  const error = new Error("The upload was cancelled");
  error.name = "AbortError";
  return error;
}

// Copy the picked file at `uri` to `target`, telling `onProgress` the bytes copied as it goes;
// stopped (AbortError, nothing left behind) when `signal` aborts. A source that can't be read in
// chunks (some content:// providers) is copied whole by the system, its progress told at the end.
export async function copyPicked(
  uri: string,
  target: File,
  total: number,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<number> {
  const source = new File(uri);
  const part = new File(target.parentDirectory, `.${target.name}.part`);
  if (part.exists) part.delete();
  try {
    let copied = 0;
    let reader: ReturnType<File["open"]> | null = null;
    try {
      reader = source.open();
    } catch {
      reader = null;
    }
    if (reader) {
      part.create();
      const writer = part.open();
      try {
        for (;;) {
          if (signal?.aborted) throw aborted();
          const bytes = await reader.readBytes(CHUNK_BYTES);
          if (!bytes.length) break;
          await writer.writeBytes(bytes);
          copied += bytes.length;
          onProgress?.(copied, Math.max(total, copied));
        }
      } finally {
        writer.close();
        reader.close();
      }
    } else {
      onProgress?.(0, total);
      await source.copy(part);
      if (signal?.aborted) throw aborted();
      copied = part.size ?? total;
      onProgress?.(copied, Math.max(total, copied));
    }
    if (target.exists) target.delete();
    part.moveSync(target);
    return copied;
  } catch (error) {
    if (part.exists) part.delete();
    throw error;
  }
}
