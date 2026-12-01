// Mattes (backend/app/matte.py; GLOSSARY.md, Matte; docs/adr/0015) on the phone: the subject's mask of
// every frame of a video, made by the person model (Robust Video Matting's MobileNetV3, through
// onnxruntime in modules/vision) and read by Background removal. The same pieces as the server's, by
// the same names, in the same folders: PIECE_SECS-second pieces of a Source's Matte in
// `jobs/<id>/mattes/`, a Media Library video's in `media/<id>.mattes/`, an image's one PNG; written
// under a temporary name and renamed once whole; a failure kept beside its piece (`.failed`) until a
// Retry. The version is the server's (`rvm-mnv3-2`): the model runs on the CPU, as the server's does
// where CoreML can't be had, which makes the same Matte.
//
// Where the server pipes frames through subprocesses (decoder → numpy → encoder), here ffmpeg decodes
// into a named pipe that modules/vision reads, runs the model on, and writes the alphas into another
// pipe that a second ffmpeg encodes (vision/native.ts). A reversed copy joins its pieces with one
// ffmpeg (the concat demuxer, the frames timed one after another at the item's rate, as the server's
// rawvideo pipe times them) rather than through a pipe, then reverses it as the server does.
//
// The editor's pieces are made by the MatteRunner one at a time, latest request first, their progress
// kept for the editor to poll; a render makes the pieces it lacks itself (`make`). Written over the
// render port's files (render/io.ts) and the runner's seams, with no runtime imports
// (test/local-vision.test.mjs).

import type { FfmpegRunner } from "../native/ffmpeg.ts";
import { lastLines } from "../render/derived.ts";
import { baseName, joinPath, parentDir, renderIo, stem } from "../render/io.ts";
import { MATTES_DIR, matteRate, mattePieces, PIECE_SECS } from "../render/matte.ts";
import { overlayEventTime, type MatteRead, type OverlayEvent, type RenderPlan, type SegmentPlan } from "../render/planner.ts";
import { fixed, fmtG, pyRound } from "../render/py.ts";
import { copyAt, Copies, makeRetime, pieceSecs, retimeName, retimeNamed, reverseInPieces, sweep as sweepCopies, type Copy } from "../render/retimed.ts";
import { overlayTime } from "../render/segmentTime.ts";
import { runOnPipes, VisionStopped, type VisionNative } from "./native.ts";

export { MATTES_DIR, PIECE_SECS };
// How long before its start each piece's run starts, so that the model's recurrent state has settled.
export const WARM_UP_SECS = 1.0;
// The longest side of a Matte's frames (and of the frames the model is given).
export const MATTE_SIDE = 1280;
// RvmMatter.version: what the person model makes.
export const MATTER_VERSION = "rvm-mnv3-2";
// A piece has a keyframe each second, so that the preview's seeks in it are quick.
export const MATTE_ENCODE = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-force_key_frames", "expr:gte(t,n_forced)"];

export type Subject = string;

// A reversed copy of a Matte's range (a reversed Segment's, docs/adr/0009).
export interface Reversed {
  start: number;
  end: number;
}

export type PieceOrCopy = number | Reversed;

export const isReversed = (piece: PieceOrCopy): piece is Reversed => typeof piece !== "number";

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// str(Fraction(value).limit_denominator(max)): the float's exact value, then the closest fraction
// with a denominator no larger than `max` ("30000/1001", "25").
export function rateText(value: number, max = 1001): string {
  let [n, d] = exactFraction(value);
  const denominator = d;
  let p: bigint;
  let q: bigint;
  if (d <= BigInt(max)) {
    [p, q] = [n, d];
  } else {
    let [p0, q0, p1, q1] = [0n, 1n, 1n, 0n];
    for (;;) {
      const a = floorDiv(n, d);
      const q2 = q0 + a * q1;
      if (q2 > BigInt(max)) break;
      [p0, q0, p1, q1] = [p1, q1, p0 + a * p1, q2];
      [n, d] = [d, n - a * d];
    }
    const k = floorDiv(BigInt(max) - q0, q1);
    // The bound closer to the value (p1/q1 on a tie), as Python 3.12 compares them.
    if (2n * d * (q0 + k * q1) <= denominator) [p, q] = [p1, q1];
    else [p, q] = [p0 + k * p1, q0 + k * q1];
  }
  return q === 1n ? String(p) : `${p}/${q}`;
}

function floorDiv(a: bigint, b: bigint): bigint {
  const quotient = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? quotient - 1n : quotient;
}

// A float's exact value as a fraction in lowest terms.
function exactFraction(value: number): [bigint, bigint] {
  if (!Number.isFinite(value)) throw new Error(`No fraction of ${value}`);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const negative = bits >> 63n === 1n;
  const exponent = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & 0xfffffffffffffn;
  let power: number;
  if (exponent === 0) {
    power = -1074;
  } else {
    mantissa |= 1n << 52n;
    power = exponent - 1075;
  }
  let numerator = negative ? -mantissa : mantissa;
  let denominator = 1n;
  if (power >= 0) numerator <<= BigInt(power);
  else denominator <<= BigInt(-power);
  while (numerator % 2n === 0n && denominator % 2n === 0n && denominator > 1n) {
    numerator /= 2n;
    denominator /= 2n;
  }
  return [numerator, denominator];
}

// Path.with_suffix(".failed") of a piece's file.
const failedOf = (path: string): string => joinPath(parentDir(path), `${stem(path)}.failed`);

// The Matte pieces of one item (the Source, or a Media Library video or image), in `folder`, made
// from its `video`, whose picture is `frame` (width, height, frames a second: its Matte's,
// `matteRate`), `duration` seconds long. With `still`, the item is an image whose Matte is one PNG.
export class Mattes {
  readonly folder: string;
  readonly video: string;
  readonly frame: [number, number, number];
  readonly duration: number;
  readonly still: boolean;

  constructor(folder: string, video: string, frame: [number, number, number], duration: number, still = false) {
    this.folder = folder;
    this.video = video;
    this.frame = [frame[0], frame[1], matteRate(frame[2])];
    this.duration = duration;
    this.still = still;
  }

  pieces(start: number, end: number): number[] {
    return this.still ? [0] : mattePieces(start, end, this.duration, this.frame[2]);
  }

  // The Matte's frames' width and height: the item's, no larger than MATTE_SIDE on the long edge, even.
  size(): [number, number] {
    const [width, height] = this.frame;
    const scale = Math.min(1.0, MATTE_SIDE / Math.max(width, height));
    return [Math.max(2, 2 * pyRound((width * scale) / 2)), Math.max(2, 2 * pyRound((height * scale) / 2))];
  }

  // A piece's file (an image's, its one PNG).
  piecePath(subject: Subject, version: string, piece: number): string {
    if (this.still) return joinPath(this.folder, `${subject}-${version}.png`);
    return joinPath(this.folder, `${subject}-${version}-${piece}.mp4`);
  }

  // A piece's file; a reversed copy's, the one serving it.
  async path(subject: Subject, version: string, piece: PieceOrCopy): Promise<string> {
    return isReversed(piece) ? (await this.reversedCopy(subject, version, piece))[0] : this.piecePath(subject, version, piece);
  }

  copies(subject: Subject, version: string): string {
    return joinPath(this.folder, `${subject}-${version}`);
  }

  // The reversed copy serving `part`: the smallest there is of a range holding it, else the one it is
  // made as; and seconds into it where it shows `part`'s range.
  async reversedCopy(subject: Subject, version: string, part: Reversed): Promise<[string, number]> {
    const folder = this.copies(subject, version);
    const retime = makeRetime(part.start, part.end);
    let copy: Copy | null = await new Copies(folder, {}, null).find("full", retime);
    if (copy === null) {
      const name = retimeName(retime, "full");
      copy = { path: joinPath(folder, name), size: "full", retime: retimeNamed(name)![1] };
    }
    return [copy.path, copyAt(copy, part.start, part.end)];
  }

  async failure(subject: Subject, version: string, piece: PieceOrCopy): Promise<string | null> {
    const failed = failedOf(await this.path(subject, version, piece));
    const io = renderIo();
    return (await io.exists(failed)) ? io.readText(failed) : null;
  }

  async retry(subject: Subject, version: string, pieces: PieceOrCopy[]): Promise<void> {
    for (const piece of pieces) await renderIo().remove(failedOf(await this.path(subject, version, piece)));
  }

  // How many frames the piece from `piece` holds, and how many warm-up frames its run starts with.
  frames(piece: number): [number, number] {
    const fps = this.frame[2];
    const start = piece;
    const end = Math.min(piece + PIECE_SECS, this.duration);
    const warm = Math.max(0.0, start - WARM_UP_SECS);
    return [Math.max(1, pyRound(end * fps) - pyRound(start * fps)), pyRound(start * fps) - pyRound(warm * fps)];
  }

  // _made's decoder, writing to `pipe` (its stdout on the server).
  decodeCommand(piece: number, pipe: string): string[] {
    const [width, height] = this.size();
    const start = Math.max(0.0, piece - WARM_UP_SECS);
    const end = Math.min(piece + PIECE_SECS, this.duration);
    return [
      "-hide_banner", "-nostdin", "-v", "error", "-y",
      "-ss", fixed(start, 6), "-t", fixed(end - start, 6), "-i", this.video, "-map", "0:v:0",
      "-vf", `scale=${width}:${height},format=rgb24`, "-fps_mode", "passthrough", "-f", "rawvideo", pipe,
    ];
  }

  // _made's encoder, reading from `pipe` (its stdin on the server).
  encodeCommand(pipe: string, part: string): string[] {
    const [width, height] = this.size();
    return [
      "-hide_banner", "-nostdin", "-v", "error", "-y",
      "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-framerate", rateText(this.frame[2]),
      "-i", pipe, ...MATTE_ENCODE, "-movflags", "+faststart", "-f", "mp4", part,
    ];
  }

  // _still's decoder and encoder, over files.
  stillCommands(picture: string, alpha: string, part: string): [string[], string[]] {
    const [width, height] = this.size();
    const base = ["-hide_banner", "-nostdin", "-v", "error", "-y"];
    return [
      [...base, "-i", this.video, "-frames:v", "1", "-vf", `scale=${width}:${height},format=rgb24`, "-f", "rawvideo", picture],
      [...base, "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-i", alpha, "-frames:v", "1", "-c:v", "png", "-f", "image2", part],
    ];
  }

  // _reversed's join of the pieces `pieces` (the listing `listing`) with the item's sound from
  // `shift`, into `joined`: the frames one after another at the Matte's rate, losslessly.
  joinCommand(pieces: number[], listing: string, joined: string): string[] {
    const fps = this.frame[2];
    const shift = pyRound(pieces[0] * fps) / fps;
    const count = pieces.reduce((sum, piece) => sum + this.frames(piece)[0], 0);
    const [num, den] = rateText(fps).split("/").concat("1");
    return [
      "-hide_banner", "-nostdin", "-v", "error", "-y",
      "-f", "concat", "-safe", "0", "-i", listing, "-ss", fixed(shift, 6), "-i", this.video, "-map", "0:v:0", "-map", "1:a:0?",
      "-vf", `format=yuv420p,setpts=N*${den}/${num}/TB`, "-fps_mode", "passthrough",
      "-t", fixed(count / fps, 6), "-c:v", "ffv1", "-c:a", "pcm_s16le", joined,
    ];
  }

  // The piece from `piece`, made now by the person model `model` if it isn't there, its `progress`
  // reported from 0 to 1; or a reversed copy, made from its pieces (PiecesMissing until they are all
  // there). A failure is remembered beside it and thrown; a stop (`signal`) isn't remembered.
  async make(seams: MatteSeams, subject: Subject, piece: PieceOrCopy, progress: (done: number) => void = () => {}, signal?: AbortSignal): Promise<string> {
    const io = renderIo();
    const target = await this.path(subject, MATTER_VERSION, piece);
    if (await io.exists(target)) return target;
    if (isReversed(piece)) {
      const missing: number[] = [];
      for (const p of mattePieces(piece.start, piece.end, this.duration, this.frame[2])) {
        if (!(await io.exists(this.piecePath(subject, MATTER_VERSION, p)))) missing.push(p);
      }
      if (missing.length) throw new PiecesMissing(`the Matte's pieces from ${missing.map((p) => `${p} s`).join(", ")} aren't made yet`);
    }
    try {
      if (isReversed(piece)) await this.reversed(seams, subject, piece, target, progress, signal);
      else if (this.still) await this.madeStill(seams, target, progress);
      else await this.made(seams, piece, target, progress, signal);
    } catch (error) {
      if (error instanceof VisionStopped || signal?.aborted) throw new VisionStopped();
      const message = (error as Error).message || (error as Error).name || String(error);
      await io.makeDir(parentDir(target));
      await io.writeText(failedOf(target), message);
      throw new Error(message);
    }
    return target;
  }

  private async made(seams: MatteSeams, piece: number, target: string, progress: (done: number) => void, signal?: AbortSignal): Promise<void> {
    const io = renderIo();
    const [width, height] = this.size();
    const [count, warm] = this.frames(piece);
    const start = Math.max(0.0, piece - WARM_UP_SECS);
    await io.makeDir(parentDir(target));
    const part = joinPath(parentDir(target), `.${stem(target)}.${randomHex()}.part.mp4`);
    try {
      const ran = await runOnPipes(
        seams.native,
        seams.ffmpeg,
        "matte",
        seams.pipeDir,
        ["rgb", "gray"],
        ([frames, alphas]) => [
          { args: this.decodeCommand(piece, frames), pipe: 0 },
          { args: this.encodeCommand(alphas, part), pipe: 1 },
        ],
        (runId, [frames, alphas]) => seams.native.matteAsync(runId, seams.model, frames, alphas, { width, height, count, warm }),
        // The decoder is stopped once the piece has its frames, as matte.py kills it.
        { progress: (written) => progress(written / (count + 1)), signal, stopAfter: [0] },
      );
      if (signal?.aborted) throw new VisionStopped();
      const [decoded, encoded] = ran.ffmpegs;
      if ("error" in decoded) throw decoded.error;
      if ("error" in encoded) throw encoded.error;
      if (encoded.result.code) throw new Error(`ffmpeg couldn't write the Matte: ${lastLines(encoded.result.log, 1) || "no message"}`);
      if ("error" in ran.work) throw ran.work.error;
      if (!ran.work.value.read) {
        throw new Error(`ffmpeg couldn't read ${baseName(this.video)} at ${fmtG(start)} s: ${lastLines(decoded.result.log, 1) || "no message"}`);
      }
      await io.rename(part, target);
    } finally {
      await io.remove(part);
    }
    progress(1.0);
  }

  private async madeStill(seams: MatteSeams, target: string, progress: (done: number) => void): Promise<void> {
    const io = renderIo();
    const [width, height] = this.size();
    const work = await io.tempDir("matte-");
    const part = joinPath(parentDir(target), `.${stem(target)}.${randomHex()}.part.png`);
    try {
      const picture = joinPath(work, "picture.rgb");
      const alpha = joinPath(work, "alpha.gray");
      const [decode, encode] = this.stillCommands(picture, alpha, part);
      const read = await seams.ffmpeg.ffmpeg(decode);
      if (read.code || !(await io.exists(picture)) || (await io.readBytes(picture)).length !== width * height * 3) {
        throw new Error(`ffmpeg couldn't read ${baseName(this.video)}: ${lastLines(read.log, 1) || "no message"}`);
      }
      await seams.native.matteStillAsync(seams.model, picture, alpha, width, height);
      await io.makeDir(parentDir(target));
      const written = await seams.ffmpeg.ffmpeg(encode);
      if (written.code || !(await io.exists(part))) throw new Error(`ffmpeg couldn't write the Matte: ${lastLines(written.log, 1) || "no message"}`);
      await io.rename(part, target);
    } finally {
      await io.remove(part);
      await io.remove(work);
    }
    progress(1.0);
  }

  private async reversed(seams: MatteSeams, subject: Subject, part: Reversed, target: string, progress: (done: number) => void, signal?: AbortSignal): Promise<void> {
    const io = renderIo();
    const fps = this.frame[2];
    const pieces = mattePieces(part.start, part.end, this.duration, fps);
    const shift = pyRound(pieces[0] * fps) / fps;
    const work = await io.tempDir("matte-reversed-");
    try {
      const listing = joinPath(work, "pieces.txt");
      await io.writeText(listing, pieces.map((p) => `file '${this.piecePath(subject, MATTER_VERSION, p).replace(/'/g, "'\\''")}'\n`).join(""));
      const joined = joinPath(work, "joined.mkv");
      const result = await seams.ffmpeg.ffmpeg(this.joinCommand(pieces, listing, joined), { signal });
      if (signal?.aborted) throw new VisionStopped();
      if (result.code) throw new Error(`ffmpeg couldn't join the Matte's pieces: ${lastLines(result.log, 1) || "no message"}`);
      const retime = makeRetime(Math.max(0.0, part.start - shift), part.end - shift);
      await reverseInPieces(joined, retime, "full", target, fps, pieceSecs(...this.frame), progress, 0, MATTE_ENCODE, signal);
    } finally {
      await io.remove(work);
    }
  }
}

export class PiecesMissing extends Error {}
export class ModelAbsent extends Error {}
export class MatteBusy extends Error {}

// What making a piece needs: the module, ffmpeg, where the pipes go and the person model's file.
export interface MatteSeams {
  native: VisionNative;
  ffmpeg: FfmpegRunner;
  pipeDir: string;
  model: string;
}

export type PieceState = "ready" | "making" | "queued" | "missing" | "failed";

export interface MatteStatus {
  state: "ready" | "making" | "waiting" | "failed" | "missing";
  progress: number;
  error: string | null;
}

export type Wanted = [Mattes, Subject, PieceOrCopy];

// One at a time, in the order asked (threading.Lock).
class Lock {
  private held = false;
  private waiting: (() => void)[] = [];

  get locked(): boolean {
    return this.held;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.held) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.held = true;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.held = false;
    }
  }
}

// The app's Matte maker (matte.py's MatteRunner): the pieces the editor asks for, one at a time, in the
// background, latest request first; and those a render needs, made in its turn. `installed()` says
// whether the person model is downloaded; `seams()` gives what making needs (or throws why it can't);
// `work()`, when given, is begun while the asked-for pieces are made and ended once none is left (the
// app's foreground service, native/work.ts; a render's pieces are made under the render's).
// What the MatteRunner tells of the pieces it makes in the background: how far the one being made is.
export interface MatteWork {
  progress(done: number): void;
  end(): void;
}

export class MatteRunner {
  readonly version = MATTER_VERSION;
  private requests: Wanted[][] = [];
  private making: [string, number] | null = null;
  private running = false;
  private one = new Lock();
  private writing = new Set<string>();

  private readonly installed: () => boolean;
  private readonly seams: () => MatteSeams;
  private readonly work: () => MatteWork;

  constructor(installed: () => boolean, seams: () => MatteSeams, work: () => MatteWork = () => ({ progress: () => {}, end: () => {} })) {
    this.installed = installed;
    this.seams = seams;
    this.work = work;
  }

  ready(): boolean {
    return this.installed();
  }

  async state(mattes: Mattes, subject: Subject, piece: PieceOrCopy): Promise<[PieceState, number, string | null]> {
    const target = await mattes.path(subject, this.version, piece);
    if (await renderIo().exists(target)) return ["ready", 1.0, null];
    const failure = await mattes.failure(subject, this.version, piece);
    if (failure !== null) return ["failed", 0.0, failure];
    if (this.making !== null && this.making[0] === target) return ["making", this.making[1], null];
    for (const request of this.requests) {
      for (const [m, s, p] of request) if ((await m.path(s, this.version, p)) === target) return ["queued", 0.0, null];
    }
    return ["missing", 0.0, null];
  }

  async status(wanted: Wanted[]): Promise<MatteStatus> {
    const states = [];
    for (const piece of wanted) states.push(await this.state(...piece));
    if (!states.length) return { state: "ready", progress: 1.0, error: null };
    const progress = pyRound(states.reduce((sum, [, done]) => sum + done, 0) / states.length, 3);
    const failed = states.find(([state]) => state === "failed");
    if (failed) return { state: "failed", progress, error: failed[2] };
    if (states.every(([state]) => state === "ready")) return { state: "ready", progress: 1.0, error: null };
    if (states.some(([state]) => state === "making" || state === "queued")) return { state: "making", progress, error: null };
    return { state: this.ready() ? "missing" : "waiting", progress, error: null };
  }

  // Queue the pieces `wanted` that are missing as the latest request, ahead of those asked before
  // (which lose them). Nothing waits for the person model: it is asked again once there is one.
  async ask(wanted: Wanted[]): Promise<void> {
    if (!this.ready()) return;
    const missing: Wanted[] = [];
    for (const piece of wanted) {
      const [state] = await this.state(...piece);
      if (state === "missing" || state === "queued") missing.push(piece);
    }
    if (!missing.length) return;
    const targets = new Set<string>();
    for (const [m, s, p] of missing) targets.add(await m.path(s, this.version, p));
    const kept: Wanted[][] = [];
    for (const request of this.requests) {
      const left: Wanted[] = [];
      for (const piece of request) if (!targets.has(await piece[0].path(piece[1], this.version, piece[2]))) left.push(piece);
      if (left.length) kept.push(left);
    }
    this.requests = [...kept, missing];
    if (!this.running) {
      this.running = true;
      void this.run();
    }
  }

  async retry(wanted: Wanted[]): Promise<void> {
    for (const [mattes, subject, piece] of wanted) await mattes.retry(subject, this.version, [piece]);
    await this.ask(wanted);
  }

  // The pieces `wanted`, in order, made now where they aren't there (a render's), one at a time with
  // the runner. ModelAbsent without the person model; an Error with the message of a piece that
  // fails, now or before a Retry.
  async make(wanted: Wanted[], progress: (done: number) => void = () => {}, signal?: AbortSignal): Promise<string[]> {
    const io = renderIo();
    const missing: Wanted[] = [];
    for (const piece of wanted) if (!(await io.exists(await piece[0].path(piece[1], this.version, piece[2])))) missing.push(piece);
    for (let i = 0; i < missing.length; i++) {
      const [mattes, subject, piece] = missing[i];
      const failure = await mattes.failure(subject, this.version, piece);
      if (failure !== null) throw new Error(failure);
      const target = await mattes.path(subject, this.version, piece);
      await this.one.run(async () => {
        this.writing.add(target);
        try {
          await mattes.make(this.need(), subject, piece, (done) => progress((i + done) / missing.length), signal);
        } finally {
          this.writing.delete(target);
        }
      });
    }
    progress(1.0);
    const paths = [];
    for (const [mattes, subject, piece] of wanted) paths.push(await mattes.path(subject, this.version, piece));
    return paths;
  }

  // Run `body` while no piece is asked for or being made (removing the person model): MatteBusy,
  // saying `busy`, otherwise.
  async idle<T>(busy: string, body: () => Promise<T> | T): Promise<T> {
    if (this.making !== null || this.requests.some((request) => request.length) || this.writing.size || this.one.locked) throw new MatteBusy(busy);
    return this.one.run(async () => body());
  }

  // Remove the pieces and reversed copies in `folder` (an item's MATTES_DIR) that aren't `used` (their
  // paths), with unused failures and the parts left there, never one being made. The paths removed.
  async sweep(folder: string, used: Set<string>): Promise<string[]> {
    const io = renderIo();
    const removed: string[] = [];
    for (const name of (await io.list(folder)).sort()) {
      const path = joinPath(folder, name);
      // A folder: a version's reversed copies (`person-rvm-mnv3-2`), named without a suffix.
      if (!name.startsWith(".") && !/\.(mp4|png|failed)$/.test(name)) {
        if (name.endsWith(`-${this.version}`)) {
          const kept = [...used].filter((p) => parentDir(p) === path).map((p) => retimeNamed(baseName(p))).filter((n) => n !== null).map((n) => n!);
          removed.push(...(await sweepCopies(path, kept)));
          for (const inner of (await io.list(path)).sort()) {
            if (!inner.endsWith(".failed")) continue;
            const failed = joinPath(path, inner);
            const piece = joinPath(path, `${inner.slice(0, -".failed".length)}.mp4`);
            if (!used.has(piece) && !this.writing.has(piece)) {
              await io.remove(failed);
              removed.push(failed);
            }
          }
        } else {
          // Another version's: never read.
          await io.remove(path);
          removed.push(path);
        }
        continue;
      }
      if (name.startsWith(".") && (name.endsWith(".part.mp4") || name.endsWith(".part.png"))) {
        const suffix = name.slice(-4);
        const inner = name.slice(1, -".part.mp4".length);
        const piece = joinPath(folder, inner.slice(0, inner.lastIndexOf(".")) + suffix);
        if (this.writing.has(piece)) continue;
      } else if (name.startsWith(".") || !/\.(mp4|png|failed)$/.test(name)) {
        continue;
      } else {
        const of = name.endsWith(".failed") ? [joinPath(folder, `${name.slice(0, -7)}.mp4`), joinPath(folder, `${name.slice(0, -7)}.png`)] : [path];
        if (of.some((p) => used.has(p) || this.writing.has(p))) continue;
      }
      await io.remove(path);
      removed.push(path);
    }
    return removed;
  }

  private need(): MatteSeams {
    if (!this.installed()) throw new ModelAbsent("the person model isn't downloaded: download it in the Inspector's Remove background section");
    return this.seams();
  }

  // Make the pieces asked for, latest request first, until none is left.
  private async run(): Promise<void> {
    const work = this.work();
    try {
      for (;;) {
        while (this.requests.length && !this.requests[this.requests.length - 1].length) this.requests.pop();
        if (!this.requests.length) return;
        const [mattes, subject, piece] = this.requests[this.requests.length - 1].shift()!;
        const target = await mattes.path(subject, this.version, piece);
        this.making = [target, 0.0];
        work.progress(0);
        const report = (done: number) => {
          if (this.making !== null && this.making[0] === target) this.making = [target, pyRound(done, 3)];
          work.progress(done);
        };
        try {
          await this.one.run(async () => {
            this.writing.add(target);
            try {
              if (!(await renderIo().exists(target)) && (await mattes.failure(subject, this.version, piece)) === null) {
                await mattes.make(this.need(), subject, piece, report);
              }
            } finally {
              this.writing.delete(target);
            }
          });
        } catch (error) {
          // Removed meanwhile: what was asked waits for it again. Otherwise remembered beside the
          // piece until a Retry.
          if (error instanceof ModelAbsent) this.requests = [];
          else console.warn(`local backend: a Matte piece failed: ${(error as Error).message}`);
        } finally {
          this.making = null;
        }
      }
    } finally {
      this.running = false;
      work.end();
    }
  }
}

// ---- What a Candidate's cut-out items read (app/rendering.py) ----

interface Removal {
  subject: Subject;
}

interface CutSegment {
  id: string;
  start: number;
  end: number;
  media?: string | null;
  reverse?: boolean | null;
  hold?: number | null;
  background_removal?: Removal | null;
}

interface CutOverlay {
  id: string;
  media: string;
  offset: number;
  secs: number;
  speed?: number | null;
  reverse?: boolean | null;
  background_removal?: Removal | null;
}

// pieces_and_copy: what a cut-out picture of an item playing `start` to `end` (backwards when
// `reverse`, or its first frame held when `hold`) reads of its Matte.
export function piecesAndCopy(mattes: Mattes, start: number, end: number, reverse: boolean, hold: number | null): PieceOrCopy[] {
  const held = hold !== null;
  const pieces: PieceOrCopy[] = mattes.pieces(start, held ? start : end);
  return reverse && !held && !mattes.still ? [...pieces, { start, end }] : pieces;
}

// matte_wanted: the Matte pieces (and reversed copies) each of the Candidate's cut-out items reads,
// by its id: its Source Segments' of the Source's Matte, its videos' Segments' and its Overlays' of
// their items' (`media`, an item without one left out).
export function matteWanted(
  segments: CutSegment[],
  overlays: CutOverlay[],
  source: Mattes,
  media: (mediaId: string) => Mattes | null = () => null,
): Map<string, Wanted[]> {
  const wanted = new Map<string, Wanted[]>();
  for (const segment of segments) {
    const removal = segment.background_removal;
    const own = segment.media == null ? source : media(segment.media);
    if (removal != null && own !== null) {
      const parts = piecesAndCopy(own, segment.start, segment.end, Boolean(segment.reverse), segment.hold ?? null);
      wanted.set(segment.id, parts.map((part) => [own, removal.subject, part]));
    }
  }
  for (const overlay of overlays) {
    const removal = overlay.background_removal;
    const own = removal == null ? null : media(overlay.media);
    if (removal == null || own === null) continue;
    const time = overlayTime(overlay.offset, overlay.secs, overlay.speed ?? 1.0, Boolean(overlay.reverse), own.still ? Infinity : own.duration);
    const parts = piecesAndCopy(own, time.start, time.end, Boolean(overlay.reverse), null);
    wanted.set(overlay.id, parts.map((part) => [own, removal.subject, part]));
  }
  return wanted;
}

// ---- What a plan's cut-out pictures read (rendering.matte_reads, matted; editor.preview_mattes) ----

export type MatteKind = "segment" | "overlay" | "behind";

// A cut-out picture of the plan: its kind, its place among its kind, the item and what it reads.
export interface MatteReadOf {
  kind: MatteKind;
  place: number;
  item: SegmentPlan | OverlayEvent;
  mattes: Mattes;
  parts: PieceOrCopy[];
}

// matte_reads: the plan's cut-out pictures (its Segments', its Overlays', those behind too) and what
// each reads of its item's Matte: a Segment of the Source of `source`, a video's Segment and an
// Overlay of their items' (`media`; one without is left out, and isn't cut). In the server's order.
export function matteReads(plan: RenderPlan, source: Mattes, media: (mediaId: string) => Mattes | null = () => null): MatteReadOf[] {
  const reads: MatteReadOf[] = [];
  plan.segments.forEach((segment, place) => {
    const own = segment.media == null ? source : media(segment.media);
    if (segment.background_removal != null && own !== null) {
      const parts = piecesAndCopy(own, segment.source_start, segment.source_end, Boolean(segment.reverse), segment.hold ?? null);
      reads.push({ kind: "segment", place, item: segment, mattes: own, parts });
    }
  });
  for (const [kind, events] of [["overlay", plan.overlays], ["behind", plan.behind]] as const) {
    events.forEach((event, place) => {
      const own = event.background_removal == null ? null : media(event.media);
      if (own === null) return;
      const time = overlayEventTime(event);
      reads.push({ kind, place, item: event, mattes: own, parts: piecesAndCopy(own, time.start, time.end, Boolean(event.reverse), null) });
    });
  }
  return reads;
}

// What can make a plan's pieces: MatteRunner.make, and the version the pieces are made by.
export interface PieceMaker {
  version: string;
  make(wanted: Wanted[], progress?: (done: number) => void, signal?: AbortSignal): Promise<string[]>;
}

// rendering.matted: the plan with each cut-out picture reading its Matte (MatteRead: its pieces and
// their files, its first frame that far into them, and a reversed one its reversed copy from where it
// shows its range), made now where they aren't there (`progress` from 0 to 1 over them all). An Error
// naming the item and the cause when one can't be had.
export async function matted(
  plan: RenderPlan,
  source: Mattes,
  runner: PieceMaker | null,
  progress: (done: number) => void = () => {},
  media: (mediaId: string) => Mattes | null = () => null,
  signal?: AbortSignal,
): Promise<RenderPlan> {
  const reads = matteReads(plan, source, media);
  if (!reads.length) return plan;
  const total = reads.reduce((sum, read) => sum + read.parts.length, 0);
  let done = 0;
  const found = new Map<string, MatteRead>();
  for (const { kind, place, item, mattes, parts } of reads) {
    const subject = item.background_removal!.subject as Subject;
    const wanted: Wanted[] = parts.map((part) => [mattes, subject, part]);
    let paths: string[];
    try {
      if (runner === null) throw new ModelAbsent("the person model isn't offered here");
      const before = done;
      paths = await runner.make(wanted, (d) => progress((before + d * wanted.length) / total), signal);
    } catch (error) {
      if (error instanceof VisionStopped) throw error;
      const what = kind === "segment" ? `Segment ${item.id}` : `Overlay ${item.id}`;
      throw new Error(`${what}'s background couldn't be removed: ${(error as Error).message}`);
    }
    done += wanted.length;
    const pieces = parts.filter((part): part is number => !isReversed(part));
    const start = kind === "segment" ? (item as SegmentPlan).source_start : overlayEventTime(item as OverlayEvent).start;
    const fps = mattes.frame[2];
    let read: MatteRead = {
      pieces,
      files: paths.filter((_, i) => !isReversed(parts[i])),
      at: mattes.still ? 0.0 : pyRound(Math.max(0.0, start - pyRound(pieces[0] * fps) / fps), 6),
      copy: null,
      copy_at: 0.0,
    };
    const reversedPart = parts.find(isReversed);
    if (reversedPart !== undefined) {
      const [path, at] = await mattes.reversedCopy(subject, runner!.version, reversedPart);
      read = { ...read, copy: path, copy_at: at };
    }
    found.set(`${kind}:${place}`, read);
  }
  const reading = <T extends SegmentPlan | OverlayEvent>(kind: MatteKind) => (item: T, place: number): T => {
    const read = found.get(`${kind}:${place}`);
    return read === undefined ? item : { ...item, matte: read };
  };
  return {
    ...plan,
    segments: plan.segments.map(reading<SegmentPlan>("segment")),
    overlays: plan.overlays.map(reading<OverlayEvent>("overlay")),
    behind: plan.behind.map(reading<OverlayEvent>("behind")),
  };
}

export interface PreviewMattePiece {
  start: number;
  url: string;
  media: string | null;
  fps: number;
  piece_secs: number;
}

export interface PreviewMatteCopy {
  start: number;
  end: number;
  url: string;
  at: number;
  media: string | null;
}

// editor.preview_mattes: the Matte pieces `plan`'s cut-out pictures read, made by the matter
// `version`, in order, each once, and the reversed copies its reversed ones read, each once; and
// where they are served: the Job's media (the Source's), or the Media Library's.
export async function previewMattes(
  plan: RenderPlan,
  jobId: string,
  version: string,
  source: Mattes,
  media: (mediaId: string) => Mattes | null = () => null,
): Promise<{ mattes: PreviewMattePiece[]; matte_copies: PreviewMatteCopy[] }> {
  const pieces = new Map<string, [[string, number, string], PreviewMattePiece]>();
  const copies = new Map<string, PreviewMatteCopy>();
  for (const { kind, place, item, mattes, parts } of matteReads(plan, source, media)) {
    const subject = item.background_removal!.subject as Subject;
    const mediaId = kind === "segment" ? (plan.segments[place].media ?? null) : (item as OverlayEvent).media;
    const served = mediaId === null ? `/media/${jobId}/` : `/api/media/${mediaId}/mattes/`;
    const base = mediaId === null ? parentDir(mattes.folder) : mattes.folder;
    for (const part of parts) {
      const path = await mattes.path(subject, version, part);
      const url = served + path.slice(base.replace(/\/+$/, "").length + 1);
      if (isReversed(part)) {
        copies.set(JSON.stringify([mediaId, part.start, part.end]), {
          start: part.start, end: part.end, url, at: (await mattes.reversedCopy(subject, version, part))[1], media: mediaId,
        });
      } else {
        const key = JSON.stringify([mediaId, subject, part]);
        pieces.set(key, [[mediaId ?? "", part, subject], { start: part, url, media: mediaId, fps: mattes.frame[2], piece_secs: PIECE_SECS }]);
      }
    }
  }
  const ordered = [...pieces.values()].sort(([a], [b]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0)));
  return { mattes: ordered.map(([, piece]) => piece), matte_copies: [...copies.values()] };
}
