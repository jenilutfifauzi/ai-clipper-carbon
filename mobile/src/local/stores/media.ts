// The Media Library (backend/app/media.py): videos, songs and images the owner uploads, kept in media/
// in the data directory with their index media/media.json. What an upload is comes from its own bytes,
// whatever its name says, by the server's rules (formats taken, sizes, a video's 3 minutes). The server
// then normalizes it with ffmpeg (H.264/AAC MP4 at 30 fps no larger than 1920, AAC M4A, RGBA PNG) and
// makes a proxy, a thumbnail, Filmstrips and Peaks; the phone has no ffmpeg, so the upload is kept as it
// is (its own container, size and frame rate, which Android's players read), and its item describes
// that file: its length, picture size, frame rate and sound read from its container's header
// (mediaProbe.ts), its size in bytes.

import { File } from "expo-file-system";

import { dataDir, dataFile, ensureDir, newHexId, nowIso, readJson, removeFile, writeJson } from "../storage";
import { BadMedia, MIME_TYPES, SUFFIXES, checkLimits, probe, stem, type ByteReader, type MediaKind, type Probed } from "./mediaProbe";

export const MEDIA_DIR = "media";
export const INDEX_FILE = "media.json";

export interface MediaItem {
  id: string;
  kind: MediaKind;
  name: string;
  size_bytes: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  created: string;
  language: string | null;
  fps: number | null;
}

export class MediaNotFound extends Error {}
export { BadMedia };

// The kept file's extension, by what it is, and each extension's type.
const SUFFIX_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".m4a": "audio/mp4",
  ".mp3": MIME_TYPES.mp3,
  ".wav": MIME_TYPES.wav,
  ".aac": MIME_TYPES.aac,
  ".png": MIME_TYPES.png,
  ".jpg": MIME_TYPES.jpeg,
  ".webp": MIME_TYPES.webp,
};

const suffixOf = (probed: Probed) => (probed.kind === "audio" && probed.format === "mp4" ? ".m4a" : SUFFIXES[probed.format]);

const index = () => dataFile(MEDIA_DIR, INDEX_FILE);

export function all(): MediaItem[] {
  return readJson<MediaItem[]>(index()) ?? [];
}

export function find(mediaId: string): MediaItem | null {
  return all().find((item) => item.id === mediaId) ?? null;
}

export function get(mediaId: string): MediaItem {
  const item = find(mediaId);
  if (!item) throw new MediaNotFound(mediaId);
  return item;
}

// The songs' and videos' lengths, in seconds, by id.
export function lengths(): Map<string, number> {
  return new Map(all().flatMap((item) => (item.duration === null ? [] : [[item.id, item.duration] as [string, number]])));
}

// The item's file, and its type.
export function file(mediaId: string): { uri: string; type: string } {
  const item = get(mediaId);
  for (const [suffix, type] of Object.entries(SUFFIX_TYPES)) {
    const kept = dataFile(MEDIA_DIR, `${item.id}${suffix}`);
    if (kept.exists) return { uri: kept.uri, type };
  }
  throw new MediaNotFound(mediaId);
}

// A file on the phone read at any offset, without reading all of it.
function fileReader(file: File): { reader: ByteReader; close: () => void } {
  const handle = file.open();
  const size = handle.size ?? file.size;
  return {
    reader: {
      size,
      read(offset, length) {
        if (offset >= size || length <= 0) return new Uint8Array(0);
        handle.offset = offset;
        return handle.readBytesSync(Math.min(length, size - offset));
      },
    },
    close: () => handle.close(),
  };
}

// Keep the picked file `uri`, uploaded as `filename`, as an item. BadMedia when it is too large or too
// long for its kind, or isn't a video, song or image the server takes.
export async function add(uri: string, filename: string, onProgress?: (loaded: number, total: number) => void): Promise<MediaItem> {
  const folder = ensureDir(dataDir(MEDIA_DIR));
  const mediaId = newHexId();
  const raw = new File(folder, `.${mediaId}.upload`);
  let kept: File | null = null;
  try {
    const picked = new File(uri);
    const total = picked.size ?? 0;
    onProgress?.(0, total);
    await picked.copy(raw);
    onProgress?.(total, total);
    const { reader, close } = fileReader(raw);
    let probed: Probed;
    try {
      probed = probe(reader);
    } finally {
      close();
    }
    const size = raw.size;
    checkLimits(size, probed);
    kept = new File(folder, `${mediaId}${suffixOf(probed)}`);
    raw.moveSync(kept);
    const kind = probed.kind;
    const item: MediaItem = {
      id: mediaId,
      kind,
      name: stem(filename).slice(0, 80) || kind[0].toUpperCase() + kind.slice(1),
      size_bytes: size,
      duration: kind === "image" ? null : Math.round(probed.duration * 1000) / 1000,
      width: kind === "audio" ? null : probed.width,
      height: kind === "audio" ? null : probed.height,
      has_audio: probed.hasAudio,
      created: nowIso(),
      language: null,
      fps: kind === "video" ? probed.fps : null,
    };
    writeJson(index(), [...all(), item]);
    return item;
  } catch (error) {
    if (kept) removeFile(kept);
    throw error;
  } finally {
    removeFile(raw);
  }
}

// Set the language the item's Media Words are transcribed in (null: each Job's).
export function setLanguage(mediaId: string, language: string | null): MediaItem {
  const items = all();
  const i = items.findIndex((item) => item.id === mediaId);
  if (i < 0) throw new MediaNotFound(mediaId);
  items[i] = { ...items[i], language };
  writeJson(index(), items);
  return items[i];
}

export function remove(mediaId: string): void {
  const items = all();
  const kept = items.filter((item) => item.id !== mediaId);
  if (kept.length === items.length) throw new MediaNotFound(mediaId);
  writeJson(index(), kept);
  const folder = dataDir(MEDIA_DIR);
  for (const entry of folder.exists ? folder.list() : []) {
    if (entry.name.startsWith(`${mediaId}.`)) entry.delete();
  }
}
