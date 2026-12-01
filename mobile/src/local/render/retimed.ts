// Retimed copies (backend/app/retimed.py, docs/adr/0009): a range of a Source or a Media Library video
// played backwards (or at a Speed), made in short pieces each reversed and encoded on its own, then
// joined by the concat demuxer, kept beside their item and named by their kind, size and range. The
// same names and the same ffmpeg commands as the server's (no `nice` on the phone).

import { audioEventTime, overlayEventTime, segmentPlanTime, type AudioEvent, type OverlayEvent, type RenderPlan, type SegmentPlan } from "./planner.ts";
import { ffmpegRunner } from "../native/ffmpeg.ts";
import { lastLines, LatestFirst } from "./derived.ts";
import { baseName, joinPath, renderIo, stem, parentDir } from "./io.ts";
import { fixed, fmtG, pyRound } from "./py.ts";
import { speedFilters } from "./renderer.ts";
import { overlayTime, segmentTimeOf, type SegmentTime } from "./segmentTime.ts";

export const RETIMED_DIR = "retimed";
export const PLAYABLE_SPEEDS: [number, number] = [0.25, 4.0];
export const PREVIEW_SIDE = 1280;
export const PIECE_BYTES = 128 * 2 ** 20;
export const PIECE_SECS: [number, number] = [0.5, 10.0];
export const AUDIO_RATE = 48_000;
const ENCODE: Record<CopySize, string[]> = {
  preview: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-force_key_frames", "expr:gte(t,n_forced)"],
  full: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16"],
};
const AUDIO_BITRATE: Record<CopySize, string> = { preview: "128k", full: "192k" };

export type CopySize = "preview" | "full";
export const COPY_SIZES: CopySize[] = ["preview", "full"];

export interface Retime {
  start: number;
  end: number;
  reverse: boolean;
  speed: number;
  pitch: boolean;
}

export const makeRetime = (start: number, end: number, reverse = true, speed = 1.0, pitch = false): Retime => ({ start, end, reverse, speed, pitch });

export const retimeKind = (retime: Retime): string => (retime.speed === 1 ? "reversed" : "retimed");

// Retime.name: the copy's file name.
export function retimeName(retime: Retime, size: CopySize): string {
  const first = Math.floor(pyRound(retime.start * 1000, 3));
  const last = Math.ceil(pyRound(retime.end * 1000, 3));
  const timed = retime.speed === 1 ? "" : `-x${fmtG(retime.speed)}${retime.pitch ? "-pitch" : ""}${retime.reverse ? "-reversed" : ""}`;
  return `${retimeKind(retime)}-${size}-${first}-${last}${timed}.mp4`;
}

const pyIntOf = (text: string): number | null => (/^\s*[+-]?\d+\s*$/.test(text) ? Number(text) : null);
function pyFloatOf(text: string): number | null {
  const trimmed = text.trim().toLowerCase();
  if (/^[+-]?(inf|infinity)$/.test(trimmed)) return trimmed.startsWith("-") ? -Infinity : Infinity;
  if (/^[+-]?nan$/.test(trimmed)) return NaN;
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(trimmed) ? Number(trimmed) : null;
}

// Retime.named: the size and retiming a copy's file name gives; null for any other file.
export function retimeNamed(name: string): [CopySize, Retime] | null {
  const parts = name.replace(/\.mp4$/, "").split("-");
  if (!name.endsWith(".mp4") || parts.length < 4 || !["reversed", "retimed"].includes(parts[0]) || !COPY_SIZES.includes(parts[1] as CopySize)) return null;
  const first = pyIntOf(parts[2]);
  const last = pyIntOf(parts[3]);
  if (first === null || last === null) return null;
  let speed = 1.0;
  if (parts[0] === "retimed") {
    if (parts.length < 5) return null;
    const parsed = pyFloatOf(parts[4].slice(1));
    if (parsed === null) return null;
    speed = parsed;
  }
  const rest = parts.slice(5);
  const reverse = parts[0] === "reversed" || rest.includes("reversed");
  return [parts[1] as CopySize, makeRetime(first / 1000, last / 1000, reverse, speed, rest.includes("pitch"))];
}

// Retime.covers: whether a copy of `retime` serves `other`.
export function retimeCovers(retime: Retime, other: Retime): boolean {
  const alike = retime.reverse === other.reverse && retime.speed === other.speed && retime.pitch === other.pitch;
  return alike && retime.start <= other.start + 0.0005 && retime.end >= other.end - 0.0005;
}

export interface Copy {
  path: string;
  size: CopySize;
  retime: Retime;
}

// Copy.at: seconds into the copy where it shows `start..end` of its item.
export function copyAt(copy: Copy, start: number, end: number): number {
  const into = copy.retime.reverse ? copy.retime.end - end : start - copy.retime.start;
  return pyRound(Math.max(0, into) / copy.retime.speed, 6);
}

// Copy.read: how a copy at 1× plays what `time` shows of its item.
export function copyRead(copy: Copy, time: SegmentTime): SegmentTime {
  const at = copyAt(copy, time.start, time.end);
  return segmentTimeOf(at, at + (time.end - time.start), time.speed);
}

export interface Making {
  progress: number;
  copy: Copy | null;
  error: string | null;
}

const asked = new Map<string, Making>();
const retiming = new LatestFirst();
const writing = new Set<string>();

// The copies of one item in `folder`, made from `videos` (by size), its full-size frame `frame`
// (width, height, fps; null for a song's, sound alone).
export class Copies {
  folder: string;
  videos: Partial<Record<CopySize, string>>;
  frame: [number, number, number] | null;

  constructor(folder: string, videos: Partial<Record<CopySize, string>>, frame: [number, number, number] | null) {
    this.folder = folder;
    this.videos = videos;
    this.frame = frame;
  }

  // The smallest complete copy of `size` that serves `retime`, if any.
  async find(size: CopySize, retime: Retime): Promise<Copy | null> {
    let best: Copy | null = null;
    const names = (await renderIo().list(this.folder)).sort();
    for (const name of names) {
      if (!name.includes(`-${size}-`) || !name.endsWith(".mp4") || name.startsWith(".")) continue;
      const named = retimeNamed(name);
      if (named === null || named[0] !== size || !retimeCovers(named[1], retime)) continue;
      const found = { path: joinPath(this.folder, name), size, retime: named[1] };
      if (best === null || found.retime.end - found.retime.start < best.retime.end - best.retime.start) best = found;
    }
    return best;
  }

  // A copy of `size` serving `retime`: one there is, or one made now (a render's).
  async make(size: CopySize, retime: Retime, progress: (done: number) => void = () => {}, threads: () => number = () => 0, signal?: AbortSignal): Promise<Copy> {
    const found = await this.find(size, retime);
    if (found) return found;
    const path = joinPath(this.folder, retimeName(retime, size));
    const video = this.videos[size];
    if (!video) throw new Error(`No ${size} video to make a copy from`);
    const frame = this.frameOf(size);
    const [fps, piece] = frame ? [frame[2], pieceSecs(frame[0], frame[1], frame[2])] : [null, PIECE_SECS[1]];
    await reverseInPieces(video, retime, size, path, fps, piece, progress, threads(), undefined, signal);
    return { path, size, retime: retimeNamed(baseName(path))![1] };
  }

  // How the copy of `size` serving `retime` is coming along (the editor's, polled): made in the
  // background under the lock, latest ask first. A failure is told once; the next ask tries again.
  async ask(size: CopySize, retime: Retime, threads: () => number = () => 1): Promise<Making> {
    const found = await this.find(size, retime);
    if (found) return { progress: 1.0, copy: found, error: null };
    for (const [target, making] of asked) {
      const named = retimeNamed(baseName(target));
      if (parentDir(target) !== this.folder.replace(/\/+$/, "") || named === null || named[0] !== size || !retimeCovers(named[1], retime)) continue;
      if (making.error !== null) asked.delete(target);
      return making;
    }
    const target = joinPath(this.folder, retimeName(retime, size));
    asked.set(target, { progress: 0, copy: null, error: null });
    const report = (done: number) => asked.set(target, { progress: pyRound(done, 3), copy: null, error: null });
    void retiming
      .held(() => this.make(size, retime, report, threads))
      .then(
        () => asked.delete(target),
        (error: Error) => asked.set(target, { progress: 0, copy: null, error: error.message }),
      );
    return { progress: 0, copy: null, error: null };
  }

  frameOf(size: CopySize): [number, number, number] | null {
    if (this.frame === null) return null;
    const [width, height, fps] = this.frame;
    if (size === "preview" && Math.max(width, height) > PREVIEW_SIDE) {
      const scale = PREVIEW_SIDE / Math.max(width, height);
      return [pyRound(width * scale), pyRound(height * scale), fps];
    }
    return [width, height, fps];
  }
}

// How long the pieces of a copy of a `width`×`height` picture at `fps` are.
export function pieceSecs(width: number, height: number, fps: number): number {
  const held = PIECE_BYTES / (width * height * 1.5 * Math.max(fps, 1.0));
  return Math.min(PIECE_SECS[1], Math.max(PIECE_SECS[0], pyRound(held, 3)));
}

// library.shrink
export function shrink(side: number, even = false): string {
  const divisible = even ? ":force_divisible_by=2" : "";
  return `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease${divisible}`;
}

// read_from_copies: the plan as the renderer reads it, each reversed item played forwards from the
// full-size copy `copyOf` gives for its item (null: the Source) and range, and its files.
export async function readFromCopies(
  plan: RenderPlan,
  files: Record<string, string>,
  copyOf: (media: string | null, time: SegmentTime) => Promise<Copy>,
): Promise<[RenderPlan, Record<string, string>]> {
  const out = { ...files };
  const read = async (media: string | null, time: SegmentTime): Promise<[string, SegmentTime]> => {
    const copy = await copyOf(media, time);
    out[copy.path] = copy.path;
    return [copy.path, copyRead(copy, time)];
  };
  const segments: SegmentPlan[] = [];
  for (const segment of plan.segments) {
    if (!segment.reverse || segment.hold !== null) {
      segments.push(segment);
      continue;
    }
    const [path, played] = await read(segment.media, segmentPlanTime(segment));
    const reads = segment.media !== null ? { media: path } : { read_from: path };
    segments.push({ ...segment, ...reads, source_start: played.start, source_end: played.end, reverse: false });
  }
  const forwards = async <E extends OverlayEvent | AudioEvent>(event: E, time: (event: E) => SegmentTime): Promise<E> => {
    if (!event.reverse) return event;
    const [path, played] = await read(event.media, time(event));
    return { ...event, media: path, offset: played.start, reverse: false };
  };
  const overlays: OverlayEvent[] = [];
  for (const event of plan.overlays) overlays.push(await forwards(event, overlayEventTime));
  const behind: OverlayEvent[] = [];
  for (const event of plan.behind) behind.push(await forwards(event, overlayEventTime));
  const audio: AudioEvent[] = [];
  for (const event of plan.audio) audio.push(await forwards(event, audioEventTime));
  return [{ ...plan, segments, overlays, behind, audio }, out];
}

// preview_copy: what the preview copy of an item plays; null for one played from its own file.
export function previewCopy(start: number, end: number, speed = 1.0, reverse = false, pitch = false): Retime | null {
  if (!(PLAYABLE_SPEEDS[0] <= speed && speed <= PLAYABLE_SPEEDS[1])) return makeRetime(start, end, reverse, speed, pitch);
  return reverse ? makeRetime(start, end) : null;
}

// copies_played: the Retimed copies an item plays from, by size.
export function copiesPlayed(start: number, end: number, speed = 1.0, reverse = false, pitch = false): [CopySize, Retime][] {
  const played: [CopySize, Retime][] = reverse ? [["full", makeRetime(start, end)]] : [];
  const preview = previewCopy(start, end, speed, reverse, pitch);
  return preview === null ? played : [...played, ["preview", preview]];
}

interface CopiesCandidate {
  start: number;
  end: number;
  segments: { start: number; end: number; speed: number; reverse: boolean; pitch: boolean; hold: number | null; media: string | null }[];
  overlays: { media: string; start: number; offset: number; secs: number; speed: number; reverse: boolean; pitch: boolean }[];
  music: { media: string | null; start: number; offset: number; secs: number; speed: number; reverse: boolean; pitch: boolean }[];
}

// copies_used: the Retimed copies `candidates` play from, by item ("" key: null, the Source).
// `duration(candidate)` is Candidate.duration (its Timeline's length).
export function copiesUsed(
  candidates: Iterable<CopiesCandidate>,
  durations: Record<string, number>,
  duration: (candidate: CopiesCandidate) => number,
): Map<string | null, [CopySize, Retime][]> {
  const used = new Map<string | null, [CopySize, Retime][]>();
  const add = (media: string | null, copies: [CopySize, Retime][]) => used.set(media, [...(used.get(media) ?? []), ...copies]);
  for (const candidate of candidates) {
    const track = candidate.segments.length
      ? candidate.segments
      : [{ start: candidate.start, end: candidate.end, speed: 1, reverse: false, pitch: false, hold: null, media: null }];
    for (const segment of track) {
      if (segment.hold === null) add(segment.media, copiesPlayed(segment.start, segment.end, segment.speed, segment.reverse, segment.pitch));
    }
    const length = duration(candidate);
    for (const overlay of candidate.overlays) {
      if (!(overlay.media in durations)) continue;
      const time = overlayTime(overlay.offset, overlay.secs, overlay.speed, overlay.reverse, durations[overlay.media], length - overlay.start);
      add(overlay.media, copiesPlayed(time.start, time.end, overlay.speed, overlay.reverse, overlay.pitch));
    }
    for (const clip of candidate.music) {
      if (clip.media !== null && !(clip.media in durations)) continue;
      const songLength = clip.media === null ? Infinity : durations[clip.media];
      const time = overlayTime(clip.offset, clip.secs, clip.speed, clip.reverse, songLength, length - clip.start);
      add(clip.media, copiesPlayed(time.start, time.end, clip.speed, clip.reverse, clip.pitch));
    }
  }
  return used;
}

// Remove the copies in `folder` that serve none of `used`, and parts and pieces cut short.
export async function sweep(folder: string, used: [CopySize, Retime][]): Promise<string[]> {
  const io = renderIo();
  const removed: string[] = [];
  for (const name of (await io.list(folder)).sort()) {
    const path = joinPath(folder, name);
    if (writing.has(path)) continue;
    const named = retimeNamed(name);
    if (named === null) {
      if (!(name.startsWith(".") && (name.endsWith(".part.mp4") || name.endsWith(".pieces")))) continue;
    } else if (used.some(([size, retime]) => size === named[0] && retimeCovers(named[1], retime))) continue;
    await io.remove(path);
    removed.push(path);
  }
  return removed;
}

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// The commands that make the copy (_reverse_in_pieces): one per piece, then the join. `pieceOut(i)` is
// each piece's file, `listing` the concat listing, `part` the joined copy.
export function retimeCommands(
  video: string,
  retime: Retime,
  size: CopySize,
  fps: number | null,
  piece: number,
  threads: number,
  paths: { work: string; part: string },
  encode?: string[],
): { pieces: string[][]; outs: string[]; listing: string; listingText: string; join: string[] } {
  const span = retime.end - retime.start;
  const count = Math.max(1, Math.ceil(span / piece - 1e-9));
  const length = span / count;
  const base = ["-hide_banner", "-nostdin", "-v", "error", "-y", "-threads", String(threads)];
  const picture = [...(size === "preview" ? [shrink(PREVIEW_SIDE, true)] : []), "format=yuv420p"];
  const sound: string[] = [];
  if (retime.reverse) {
    picture.push("reverse");
    sound.push("areverse");
  }
  if (retime.speed !== 1 && fps) {
    picture.push("settb=AVTB", `setpts=PTS/${fmtG(retime.speed, 6)}-${fmtG(0.001 / fps, 6)}/TB`, `fps=${fmtG(fps, 6)}:round=up`);
  }
  if (retime.speed !== 1) {
    const played = length / retime.speed;
    sound.push(...speedFilters(retime.speed, retime.pitch, AUDIO_RATE), `apad=whole_dur=${fixed(played, 6)}`, `atrim=duration=${fixed(played, 6)}`);
  }
  const pieces: string[][] = [];
  const outs: string[] = [];
  for (let i = 0; i < count; i++) {
    const out = joinPath(paths.work, `${i}.mov`);
    const shown = fps ? ["-map", "0:v:0", "-vf", picture.join(","), ...(encode ?? ENCODE[size])] : [];
    pieces.push([
      ...base, "-ss", fixed(retime.start + i * length, 6), "-t", fixed(length, 6), "-i", video,
      ...shown, "-map", "0:a:0?", ...(sound.length ? ["-af", sound.join(",")] : []),
      "-threads", String(threads), "-c:a", "pcm_s16le", "-ar", String(AUDIO_RATE), out,
    ]);
    outs.push(out);
  }
  const listing = joinPath(paths.work, "pieces.txt");
  const joined = retime.reverse ? [...outs].reverse() : outs;
  const listingText = joined.map((out) => `file '${baseName(out)}'\nduration ${fixed(length / retime.speed, 6)}\n`).join("");
  const join = [
    ...base, "-f", "concat", "-safe", "0", "-i", listing,
    ...(fps ? ["-map", "0:v:0", "-c:v", "copy"] : []), "-map", "0:a:0?", "-c:a", "aac", "-b:a", AUDIO_BITRATE[size],
    "-movflags", "+faststart", "-f", "mp4", paths.part,
  ];
  return { pieces, outs, listing, listingText, join };
}

// Write the copy of `video` that `retime` says to `target` (_reverse_in_pieces).
export async function reverseInPieces(
  video: string,
  retime: Retime,
  size: CopySize,
  target: string,
  fps: number | null,
  piece: number,
  progress: (done: number) => void,
  threads: number,
  encode?: string[],
  signal?: AbortSignal,
): Promise<void> {
  const io = renderIo();
  await io.makeDir(parentDir(target));
  const work = joinPath(parentDir(target), `.${stem(target)}.${randomHex()}.pieces`);
  const part = joinPath(parentDir(target), `.${stem(target)}.${randomHex()}.part.mp4`);
  const made = retimeCommands(video, retime, size, fps, piece, threads, { work, part }, encode);
  for (const path of [target, work, part]) writing.add(path);
  try {
    await io.makeDir(work);
    for (let i = 0; i < made.pieces.length; i++) {
      await run(made.pieces[i], `piece ${i + 1} of ${made.pieces.length} of a copy of ${baseName(video)}`, signal);
      progress((i + 1) / (made.pieces.length + 1));
    }
    await io.writeText(made.listing, made.listingText);
    await run(made.join, `a copy of ${baseName(video)}`, signal);
    await io.rename(part, target);
    progress(1.0);
  } finally {
    await io.remove(part);
    await io.remove(work);
    for (const path of [target, work, part]) writing.delete(path);
  }
}

async function run(command: string[], what: string, signal?: AbortSignal): Promise<void> {
  const result = await ffmpegRunner().ffmpeg(command, { signal });
  if (result.code) throw new Error(`ffmpeg couldn't make ${what}: ${lastLines(result.log, 1)}`);
}
