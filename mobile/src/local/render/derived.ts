// Media derived for the Advanced Edit's Timeline (backend/app/derived.py): Filmstrips and Peaks, made
// per 30-second chunk of a Source or a Media Library item (docs/adr/0005). The same chunks, the same
// paths and the same ffmpeg commands as the server's, but for the output: ffmpeg writes the Peaks'
// PCM to a file (the phone's ffmpeg has no pipe), which is folded here over typed arrays, and runs at
// the app's priority (no `nice`).

import { ffmpegRunner } from "../native/ffmpeg.ts";
import { baseName, joinPath, parentDir, renderIo, stem, suffix, withName } from "./io.ts";
import { pyRound } from "./py.ts";

export const CHUNK_SECS = 30;
export const STRIP_HEIGHT = 112;
export const STRIP_FORMAT = "v1-1fps-h112";
export const STRIP_VERSION = "v1";
const STRIP_QUALITY = "5";
const STRIP_SCALE = `scale='2*round(${STRIP_HEIGHT}*dar/2)':${STRIP_HEIGHT},setsar=1`;
const STRIP_FRAMES = `tpad=stop_mode=clone:stop_duration=1,fps=1,${STRIP_SCALE}`;

export const PEAKS_FORMAT = "v1-b1000";
export const PEAKS_VERSION = "v1";
export const BUCKETS_PER_SECOND = 1000;
export const PEAK_RATE = 48_000;
const BUCKET = Math.floor(PEAK_RATE / BUCKETS_PER_SECOND);
const PEAK_SCALE = 127;
export const PEAKS_PCM = ["-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(PEAK_RATE), "-c:a", "pcm_s16le", "-f", "s16le"];
const SAMPLE_BYTES = 2;
const PEAKS_PREROLL = 1;

// A lock handed, when let go, to the request that began waiting for it last (_LatestFirst).
export class LatestFirst {
  private heldNow = false;
  private waiting: (() => void)[] = [];

  async held<T>(work: () => Promise<T>): Promise<T> {
    if (this.heldNow) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.heldNow = true;
    try {
      return await work();
    } finally {
      const next = this.waiting.pop();
      if (next) next();
      else this.heldNow = false;
    }
  }
}

const onDemandLock = new LatestFirst();

// The starts of the chunks of media `duration` seconds long.
export function chunkStarts(duration: number): number[] {
  const starts: number[] = [];
  for (let start = 0; start < Math.ceil(pyRound(duration, 3)); start += CHUNK_SECS) starts.push(start);
  return starts;
}

// How many frames the chunk from `start` holds; 0 for a start off the grid or outside the media.
export function framesIn(start: number, duration: number): number {
  if (start < 0 || start % CHUNK_SECS) return 0;
  return Math.max(0, Math.min(CHUNK_SECS, Math.ceil(pyRound(duration - start, 3))));
}

export interface StripOutputs {
  graph: string;
  args: string[];
  parts: [string, string][];
}

// Every chunk of the Filmstrip of the stream labelled `source`, from the one decode.
export async function stripOutputs(source: string, duration: number, folder: string): Promise<StripOutputs> {
  const starts = chunkStarts(duration);
  await renderIo().makeDir(folder);
  let graph = `[${source}]${STRIP_FRAMES},split=${starts.length}${starts.map((start) => `[strip${start}in]`).join("")}`;
  const args: string[] = [];
  const parts: [string, string][] = [];
  for (const start of starts) {
    const frames = framesIn(start, duration);
    graph += `;[strip${start}in]trim=start_frame=${start}:end_frame=${start + frames},tile=${frames}x1[strip${start}]`;
    const target = joinPath(folder, `${start}.jpg`);
    const part = partOf(target);
    args.push("-map", `[strip${start}]`, "-frames:v", "1", "-q:v", STRIP_QUALITY, "-f", "image2", part);
    parts.push([part, target]);
  }
  return { graph, args, parts };
}

// StripOutputs.keep: rename the chunks written into place.
export async function keepStrips(outputs: StripOutputs): Promise<void> {
  const io = renderIo();
  for (const [part, target] of outputs.parts) if (await io.exists(part)) await io.rename(part, target);
}

// make_strip's command (without the binary), decoding on `threads` threads (0: as many as ffmpeg likes).
export function stripCommand(video: string, start: number, duration: number, threads: number, part: string): string[] {
  const frames = framesIn(start, duration);
  return [
    "-hide_banner", "-nostdin", "-v", "error", "-y", "-threads", String(threads),
    "-ss", String(start), "-t", String(frames), "-i", video,
    "-map", "0:v:0", "-vf", `${STRIP_FRAMES},tile=${frames}x1`, "-frames:v", "1",
    "-q:v", STRIP_QUALITY, "-threads", "1", "-f", "image2", part,
  ];
}

// The chunk of the Filmstrip of `video` from `start`, at `target`: made now if it isn't there yet.
export function makeStrip(video: string, start: number, duration: number, target: string, threads: () => number = () => 1): Promise<string> {
  return onDemand(target, async (part) => {
    await run(stripCommand(video, start, duration, threads(), part), `a Filmstrip of ${baseName(video)}`);
  });
}

// A Peaks chunk of `samples` (mono little-endian 16-bit at PEAK_RATE): each bucket's lowest and highest
// sample, seeded at zero, a trailing partial bucket counted. [u16 buckets/s][u32 count][i8 min…][i8 max…].
export function foldPeaks(samples: Uint8Array): Uint8Array {
  const length = Math.floor(samples.length / SAMPLE_BYTES);
  const view = new DataView(samples.buffer, samples.byteOffset, samples.byteLength);
  const count = Math.ceil(length / BUCKET);
  const out = new Uint8Array(6 + 2 * count);
  const head = new DataView(out.buffer);
  head.setUint16(0, BUCKETS_PER_SECOND, true);
  head.setUint32(2, count, true);
  for (let bucket = 0; bucket < count; bucket++) {
    let low = 0;
    let high = 0;
    const end = Math.min(length, (bucket + 1) * BUCKET);
    for (let i = bucket * BUCKET; i < end; i++) {
      const sample = view.getInt16(i * SAMPLE_BYTES, true);
      if (sample < low) low = sample;
      if (sample > high) high = sample;
    }
    head.setInt8(6 + bucket, pyRound((low * PEAK_SCALE) / 32768));
    head.setInt8(6 + count + bucket, pyRound((high * PEAK_SCALE) / 32768));
  }
  return out;
}

export interface PeaksOutputs {
  args: string[];
  pcm: string;
  folder: string;
}

// Every chunk of the Peaks of the first sound of an ffmpeg command's input, from the one decode.
export async function peaksOutputs(folder: string): Promise<PeaksOutputs> {
  await renderIo().makeDir(folder);
  const pcm = partOf(joinPath(folder, "sound.pcm"));
  return { args: [...PEAKS_PCM, pcm], pcm, folder };
}

// PeaksOutputs.keep: fold the decoded sound into its chunks, and remove it.
export async function keepPeaks(outputs: PeaksOutputs): Promise<void> {
  const io = renderIo();
  const size = CHUNK_SECS * PEAK_RATE * SAMPLE_BYTES;
  try {
    const pcm = await io.readBytes(outputs.pcm);
    for (const start of chunkStarts(pcm.length / SAMPLE_BYTES / PEAK_RATE)) {
      const at = start * PEAK_RATE * SAMPLE_BYTES;
      const target = joinPath(outputs.folder, `${start}.peaks`);
      const part = partOf(target);
      await io.writeBytes(part, foldPeaks(pcm.subarray(at, at + size)));
      await io.rename(part, target);
    }
  } finally {
    await io.remove(outputs.pcm);
  }
}

export class NoSound extends Error {}

const NO_SOUND = "no-sound";

// make_peaks's command (without the binary), the PCM written to `output`.
export function peaksCommand(media: string, start: number, output: string): string[] {
  const preroll = Math.min(start, PEAKS_PREROLL);
  const seek = start ? ["-ss", String(start - preroll)] : [];
  return [
    "-hide_banner", "-nostdin", "-v", "error", "-threads", "1",
    ...seek, "-i", media, "-ss", String(preroll), "-t", String(CHUNK_SECS),
    ...PEAKS_PCM, "-threads", "1", "-y", output,
  ];
}

// The chunk of the Peaks of the sound of `media` from `start`, at `target`: made now if it isn't
// there yet. NoSound when `media` has none (found once, then remembered).
export async function makePeaks(media: string, start: number, target: string): Promise<string> {
  const io = renderIo();
  const noSound = withName(target, NO_SOUND);
  if (await io.exists(noSound)) throw new NoSound(`${baseName(media)} has no sound`);
  return onDemand(target, async (part) => {
    const pcm = `${part}.pcm`;
    try {
      await run(peaksCommand(media, start, pcm), `the Peaks of ${baseName(media)}`);
      await io.writeBytes(part, foldPeaks(await io.readBytes(pcm)));
    } catch (error) {
      if (!String((error as Error).message).includes("matches no streams")) throw error;
      await io.writeText(noSound, "");
      throw new NoSound(`${baseName(media)} has no sound`);
    } finally {
      await io.remove(pcm);
    }
  });
}

// `target`, made by `make` (given the temporary file to write) if it isn't there yet, under the
// on-demand lock; a request that waited looks again before making anything.
export async function onDemand(target: string, make: (part: string) => Promise<void>): Promise<string> {
  const io = renderIo();
  if (await io.exists(target)) return target;
  return onDemandLock.held(async () => {
    if (await io.exists(target)) return target;
    await io.makeDir(parentDir(target));
    const part = partOf(target);
    try {
      await make(part);
      await io.rename(part, target);
    } finally {
      await io.remove(part);
    }
    return target;
  });
}

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

export const partOf = (target: string): string => withName(target, `.${stem(target)}.${randomHex()}.part${suffix(target)}`);

// renderer.last_lines: the last `count` lines of what ffmpeg said, on one line, for an error message.
export function lastLines(text: string, count = 3): string {
  const lines = text.trim().split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  return lines.slice(-count).join(" ");
}

async function run(command: string[], what: string): Promise<void> {
  const result = await ffmpegRunner().ffmpeg(command);
  if (result.code) throw new Error(`ffmpeg couldn't make ${what}: ${result.log.trim()}`);
}
