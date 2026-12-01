// What an upload is, read from its own bytes as ffprobe reads it for the server (backend/app/media.py's
// `_kind`, `_describe`; logos.py's signatures): a video (MP4/MOV, or WebM of VP8, VP9 or AV1), a song
// (MP3, M4A, WAV or AAC) or a picture (PNG, JPEG or WebP), with its length, its picture's size, its
// frame rate and whether it has sound. The phone has no ffprobe: the containers' headers are parsed
// here, never the streams themselves. Pure (reads through a ByteReader), so node's tests run it.

export interface ByteReader {
  size: number;
  // Up to `length` bytes from `offset`: fewer at the end of the file.
  read(offset: number, length: number): Uint8Array;
}

export function bytesReader(bytes: Uint8Array): ByteReader {
  return { size: bytes.length, read: (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)) };
}

export type MediaKind = "video" | "audio" | "image";
export type ImageFormat = "png" | "jpeg" | "webp";

export interface Probed {
  kind: MediaKind;
  // The container, as ffprobe's format_name says it in short: what the stored file is.
  format: "mp4" | "webm" | "mp3" | "wav" | "aac" | ImageFormat;
  // In seconds; 0 for an image.
  duration: number;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  // A video's frames a second; null when its header doesn't say.
  fps: number | null;
}

export class BadMedia extends Error {}

export const ALLOWED = "Upload an MP4, MOV or WebM video, an MP3, M4A, WAV or AAC song, or a PNG, JPEG or WebP image";

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32le = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 2 ** 24;
const u64 = (b: Uint8Array, at: number) => u32(b, at) * 2 ** 32 + u32(b, at + 4);

// ---- Pictures ----

// A picture's format and size from its first bytes; null when it is none of PNG, JPEG or WebP.
export function imageSize(reader: ByteReader): { format: ImageFormat; width: number; height: number } | null {
  const head = reader.read(0, 64);
  if (head.length >= 24 && head[0] === 0x89 && ascii(head, 1, 4) === "PNG") {
    return { format: "png", width: u32(head, 16), height: u32(head, 20) };
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    const size = jpegSize(reader);
    return size && { format: "jpeg", ...size };
  }
  if (head.length >= 30 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") {
    const chunk = ascii(head, 12, 16);
    if (chunk === "VP8X") return { format: "webp", width: u24le(head, 24) + 1, height: u24le(head, 27) + 1 };
    if (chunk === "VP8L" && head[20] === 0x2f) {
      const bits = u32le(head, 21);
      return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 " && head[23] === 0x9d && head[24] === 0x01 && head[25] === 0x2a) {
      return { format: "webp", width: u16le(head, 26) & 0x3fff, height: u16le(head, 28) & 0x3fff };
    }
    return null;
  }
  return null;
}

function jpegSize(reader: ByteReader): { width: number; height: number } | null {
  let at = 2;
  while (at + 4 <= reader.size) {
    const marker = reader.read(at, 4);
    if (marker.length < 4 || marker[0] !== 0xff) return null;
    const code = marker[1];
    if (code === 0xff) {
      at += 1;
      continue;
    }
    if (code === 0xd8 || code === 0x01 || (code >= 0xd0 && code <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = u16(marker, 2);
    // A Start Of Frame (not DHT, JPG or DAC): its height then its width.
    if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
      const frame = reader.read(at + 5, 4);
      return frame.length === 4 ? { height: u16(frame, 0), width: u16(frame, 2) } : null;
    }
    if (code === 0xd9 || code === 0xda) return null;
    at += 2 + length;
  }
  return null;
}

// ---- ISO base media (MP4, MOV, M4A) ----

interface Box {
  type: string;
  start: number;
  // Of its contents.
  body: number;
  end: number;
}

function boxes(reader: ByteReader, start: number, end: number): Box[] {
  const found: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    const head = reader.read(at, 16);
    if (head.length < 8) break;
    let size = u32(head, 0);
    let body = at + 8;
    if (size === 1) {
      if (head.length < 16) break;
      size = u64(head, 8);
      body = at + 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < body - at) break;
    found.push({ type: ascii(head, 4, 8), start: at, body, end: Math.min(at + size, end) });
    at += size;
  }
  return found;
}

const child = (reader: ByteReader, box: Box | undefined, type: string) => (box ? boxes(reader, box.body, box.end).find((b) => b.type === type) : undefined);

interface Track {
  handler: string;
  codec: string;
  width: number;
  height: number;
  rotated: boolean;
  timescale: number;
  duration: number;
  samples: number;
}

function track(reader: ByteReader, trak: Box): Track | null {
  const tkhd = child(reader, trak, "tkhd");
  const mdia = child(reader, trak, "mdia");
  const hdlr = child(reader, mdia, "hdlr");
  const mdhd = child(reader, mdia, "mdhd");
  if (!hdlr || !mdhd) return null;
  const handler = ascii(reader.read(hdlr.body + 8, 4), 0, 4);
  const times = reader.read(mdhd.body, 32);
  const long = times[0] === 1;
  const timescale = long ? u32(times, 20) : u32(times, 12);
  const duration = long ? u64(times, 24) : u32(times, 16);
  const stbl = child(reader, child(reader, mdia, "minf"), "stbl");
  const stsd = child(reader, stbl, "stsd");
  let codec = "";
  let width = 0;
  let height = 0;
  if (stsd) {
    const entry = reader.read(stsd.body + 8, 36);
    codec = ascii(entry, 4, 8);
    if (handler === "vide" && entry.length >= 36) {
      width = u16(entry, 32);
      height = u16(entry, 34);
    }
  }
  let samples = 0;
  const stts = child(reader, stbl, "stts");
  if (stts) {
    const head = reader.read(stts.body, 8);
    const count = u32(head, 4);
    const entries = reader.read(stts.body + 8, Math.min(count, 1_000_000) * 8);
    for (let i = 0; i + 8 <= entries.length; i += 8) samples += u32(entries, i);
  }
  let rotated = false;
  if (tkhd) {
    const head = reader.read(tkhd.body, 96);
    // The display matrix's a and b: a quarter turn swaps the picture's sides.
    const matrixAt = head[0] === 1 ? 52 : 40;
    const a = (u32(head, matrixAt) | 0) / 65536;
    const b = (u32(head, matrixAt + 4) | 0) / 65536;
    rotated = Math.abs(a) < 0.5 && Math.abs(b) > 0.5;
  }
  return { handler, codec, width, height, rotated, timescale, duration, samples };
}

function probeMp4(reader: ByteReader): Probed {
  const top = boxes(reader, 0, reader.size);
  const moov = top.find((box) => box.type === "moov");
  if (!moov) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  const mvhd = child(reader, moov, "mvhd");
  const tracks = boxes(reader, moov.body, moov.end)
    .filter((box) => box.type === "trak")
    .map((trak) => track(reader, trak))
    .filter((found): found is Track => found !== null);
  let duration = 0;
  if (mvhd) {
    const head = reader.read(mvhd.body, 32);
    const long = head[0] === 1;
    const timescale = long ? u32(head, 20) : u32(head, 12);
    const length = long ? u64(head, 24) : u32(head, 16);
    if (timescale && length !== 0xffffffff) duration = length / timescale;
  }
  if (!duration) duration = Math.max(0, ...tracks.map((t) => (t.timescale ? t.duration / t.timescale : 0)));
  // A cover picture is kept in the metadata, never as a track: every video track is a moving picture.
  const picture = tracks.find((t) => t.handler === "vide" && t.width > 0 && t.height > 0);
  const hasAudio = tracks.some((t) => t.handler === "soun");
  if (!picture && !hasAudio) throw new BadMedia(tracks.length ? ALLOWED : `That file couldn't be read. ${ALLOWED}`);
  if (!picture) return { kind: "audio", format: "mp4", duration, width: null, height: null, hasAudio: true, fps: null };
  const seconds = picture.timescale ? picture.duration / picture.timescale : 0;
  const fps = picture.samples && seconds ? picture.samples / seconds : null;
  const [width, height] = picture.rotated ? [picture.height, picture.width] : [picture.width, picture.height];
  return { kind: "video", format: "mp4", duration, width, height, hasAudio, fps };
}

// ---- Matroska / WebM ----

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;

function vint(bytes: Uint8Array, at: number, keepMarker: boolean): { value: number; length: number } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (at + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let unknown = value === (0xff >> length);
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[at + i];
    if (bytes[at + i] !== 0xff) unknown = false;
  }
  return { value: !keepMarker && unknown ? -1 : value, length };
}

interface Element {
  id: number;
  body: number;
  end: number;
}

function elements(reader: ByteReader, start: number, end: number, stopAt?: number): Element[] {
  const found: Element[] = [];
  let at = start;
  while (at < end) {
    const head = reader.read(at, 12);
    const id = vint(head, 0, true);
    if (!id) break;
    const size = vint(head, id.length, false);
    if (!size) break;
    const body = at + id.length + size.length;
    const elementEnd = size.value < 0 ? end : Math.min(body + size.value, end);
    found.push({ id: id.value, body, end: elementEnd });
    if (id.value === stopAt) break;
    at = elementEnd;
  }
  return found;
}

function uintOf(reader: ByteReader, element: Element): number {
  const bytes = reader.read(element.body, Math.min(8, element.end - element.body));
  return bytes.reduce((value, byte) => value * 256 + byte, 0);
}

function floatOf(reader: ByteReader, element: Element): number {
  const bytes = reader.read(element.body, element.end - element.body);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return bytes.length === 4 ? view.getFloat32(0) : bytes.length === 8 ? view.getFloat64(0) : 0;
}

const MATROSKA_CODECS: Record<string, string> = { V_VP8: "vp8", V_VP9: "vp9", V_AV1: "av1" };

function probeWebm(reader: ByteReader): Probed {
  const top = elements(reader, 0, reader.size);
  const segment = top.find((element) => element.id === SEGMENT);
  if (!segment) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  const parts = elements(reader, segment.body, segment.end, CLUSTER);
  let scale = 1_000_000;
  let length = 0;
  const info = parts.find((element) => element.id === INFO);
  if (info) {
    for (const element of elements(reader, info.body, info.end)) {
      if (element.id === 0x2ad7b1) scale = uintOf(reader, element);
      if (element.id === 0x4489) length = floatOf(reader, element);
    }
  }
  const pictures: { codec: string; width: number; height: number; frameNs: number }[] = [];
  let hasAudio = false;
  const tracks = parts.find((element) => element.id === TRACKS);
  for (const entry of tracks ? elements(reader, tracks.body, tracks.end).filter((element) => element.id === 0xae) : []) {
    let type = 0;
    let codec = "";
    let width = 0;
    let height = 0;
    let frameNs = 0;
    for (const field of elements(reader, entry.body, entry.end)) {
      if (field.id === 0x83) type = uintOf(reader, field);
      else if (field.id === 0x86) codec = ascii(reader.read(field.body, field.end - field.body), 0, field.end - field.body).replace(/\0+$/, "");
      else if (field.id === 0x23e383) frameNs = uintOf(reader, field);
      else if (field.id === 0xe0) {
        for (const video of elements(reader, field.body, field.end)) {
          if (video.id === 0xb0) width = uintOf(reader, video);
          if (video.id === 0xba) height = uintOf(reader, video);
        }
      }
    }
    if (type === 1) pictures.push({ codec, width, height, frameNs });
    if (type === 2) hasAudio = true;
  }
  if (!pictures.length) throw new BadMedia(tracks ? ALLOWED : `That file couldn't be read. ${ALLOWED}`);
  const picture = pictures[0];
  if (!MATROSKA_CODECS[picture.codec]) throw new BadMedia(ALLOWED);
  return {
    kind: "video",
    format: "webm",
    duration: (length * scale) / 1e9,
    width: picture.width || null,
    height: picture.height || null,
    hasAudio,
    fps: picture.frameNs ? Math.round(1e12 / picture.frameNs) / 1000 : null,
  };
}

// ---- Songs: WAV, MP3, ADTS AAC ----

function probeWav(reader: ByteReader): Probed {
  let byteRate = 0;
  let data = 0;
  let at = 12;
  while (at + 8 <= reader.size) {
    const head = reader.read(at, 16);
    const id = ascii(head, 0, 4);
    const size = u32le(head, 4);
    if (id === "fmt ") byteRate = u32le(reader.read(at + 16, 4), 0);
    if (id === "data") data = Math.min(size, reader.size - at - 8);
    at += 8 + size + (size % 2);
  }
  if (!byteRate || !data) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  return { kind: "audio", format: "wav", duration: data / byteRate, width: null, height: null, hasAudio: true, fps: null };
}

const MP3_BITRATES: Record<string, number[]> = {
  // Version 1, layers I, II, III; version 2 and 2.5, layer I, then II and III (kb/s).
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

interface Mp3Frame {
  bitrate: number;
  rate: number;
  samples: number;
  version: number;
  mono: boolean;
}

function mp3Frame(head: Uint8Array, at: number): Mp3Frame | null {
  if (head[at] !== 0xff || (head[at + 1] & 0xe0) !== 0xe0) return null;
  const versionBits = (head[at + 1] >> 3) & 3;
  const layerBits = (head[at + 1] >> 1) & 3;
  const bitrateIndex = head[at + 2] >> 4;
  const rateIndex = (head[at + 2] >> 2) & 3;
  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const layer = 4 - layerBits;
  const v1 = versionBits === 3;
  const table = v1 ? MP3_BITRATES[`1-${layer}`] : MP3_BITRATES[layer === 1 ? "2-1" : "2-2"];
  const samples = layer === 1 ? 384 : layer === 2 || v1 ? 1152 : 576;
  return { bitrate: table[bitrateIndex] * 1000, rate: MP3_RATES[versionBits][rateIndex], samples, version: versionBits, mono: (head[at + 3] >> 6) === 3 };
}

function probeMp3(reader: ByteReader): Probed {
  let start = 0;
  const id3 = reader.read(0, 10);
  if (ascii(id3, 0, 3) === "ID3") start = 10 + ((id3[6] << 21) | (id3[7] << 14) | (id3[8] << 7) | id3[9]) + (id3[5] & 0x10 ? 10 : 0);
  // The first frame, within the first few kilobytes after the tag.
  const window = reader.read(start, 16384);
  let at = 0;
  let frame: Mp3Frame | null = null;
  for (; at + 4 <= window.length; at++) {
    frame = mp3Frame(window, at);
    if (frame) break;
  }
  if (!frame) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  const first = reader.read(start + at, 64);
  // A VBR file's Xing (or Info) header says how many frames it has.
  const side = frame.version === 3 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const tag = ascii(first, 4 + side, 8 + side);
  let duration: number;
  if ((tag === "Xing" || tag === "Info") && first[11 + side] & 1) {
    duration = (u32(first, 12 + side) * frame.samples) / frame.rate;
  } else if (ascii(first, 36, 40) === "VBRI") {
    duration = (u32(first, 50) * frame.samples) / frame.rate;
  } else {
    // A constant bitrate: its length from its size, as ffprobe estimates it.
    duration = ((reader.size - start - at) * 8) / frame.bitrate;
  }
  return { kind: "audio", format: "mp3", duration, width: null, height: null, hasAudio: true, fps: null };
}

const ADTS_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function probeAdts(reader: ByteReader): Probed {
  // Its length from its bitrate over its first frames, as ffprobe estimates an ADTS stream's.
  let at = 0;
  let frames = 0;
  let bytes = 0;
  let rate = 0;
  while (frames < 200 && at + 7 <= reader.size) {
    const head = reader.read(at, 7);
    if (head[0] !== 0xff || (head[1] & 0xf6) !== 0xf0) break;
    rate = ADTS_RATES[(head[2] >> 2) & 0xf] ?? 0;
    const length = ((head[3] & 3) << 11) | (head[4] << 3) | (head[5] >> 5);
    if (!rate || length < 7) break;
    frames++;
    bytes += length;
    at += length;
  }
  if (!frames || !rate) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  const bitrate = (bytes * 8) / ((frames * 1024) / rate);
  return { kind: "audio", format: "aac", duration: (reader.size * 8) / bitrate, width: null, height: null, hasAudio: true, fps: null };
}

// What the upload is, whatever its name says; BadMedia for anything but the formats taken.
export function probe(reader: ByteReader): Probed {
  const head = reader.read(0, 16);
  if (head.length < 4) throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
  const image = imageSize(reader);
  if (image) return { kind: "image", format: image.format, duration: 0, width: image.width, height: image.height, hasAudio: false, fps: null };
  if (["ftyp", "moov", "mdat", "free", "wide", "skip"].includes(ascii(head, 4, 8))) return probeMp4(reader);
  if (u32(head, 0) === EBML) return probeWebm(reader);
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE") return probeWav(reader);
  if (ascii(head, 0, 3) === "ID3") return probeMp3(reader);
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return probeAdts(reader);
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return probeMp3(reader);
  throw new BadMedia(`That file couldn't be read. ${ALLOWED}`);
}

// ---- The Media Library's rules (media.py) ----

// The largest upload of each kind, and the longest video.
export const MAX_BYTES: Record<MediaKind, number> = { video: 500 * 10 ** 6, audio: 50 * 10 ** 6, image: 5 * 2 ** 20 };
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(MAX_BYTES));
export const MAX_SECS: Partial<Record<MediaKind, number>> = { video: 180 };

const capitalized = (kind: string) => kind[0].toUpperCase() + kind.slice(1);

function minutes(secs: number): string {
  const count = Math.round(secs / 60);
  return `${count} minute${count !== 1 ? "s" : ""}`;
}

// BadMedia when an upload of `size` bytes, probed as `probed`, is too large or too long for its kind.
export function checkLimits(size: number, probed: Probed): void {
  if (size > MAX_UPLOAD_BYTES) throw new BadMedia(`A file can be ${Math.floor(MAX_UPLOAD_BYTES / 10 ** 6)} MB at most`);
  if (size > MAX_BYTES[probed.kind]) throw new BadMedia(`${capitalized(probed.kind)} can be ${Math.floor(MAX_BYTES[probed.kind] / 10 ** 6)} MB at most`);
  const longest = MAX_SECS[probed.kind];
  if (longest !== undefined && probed.duration > longest) throw new BadMedia(`${capitalized(probed.kind)} can be ${minutes(longest)} long at most`);
}

// The file's type, for the players and the pictures.
export const MIME_TYPES: Record<Probed["format"], string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  aac: "audio/aac",
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

// Its extension, kept on the stored file.
export const SUFFIXES: Record<Probed["format"], string> = {
  mp4: ".mp4",
  webm: ".webm",
  mp3: ".mp3",
  wav: ".wav",
  aac: ".aac",
  png: ".png",
  jpeg: ".jpg",
  webp: ".webp",
};

// The uploaded file's name without its extension (Path(filename).stem).
export function stem(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}
