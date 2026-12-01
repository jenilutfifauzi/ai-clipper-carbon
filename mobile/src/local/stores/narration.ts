// The Narration runner (backend/app/narration.py; GLOSSARY.md, Narration; docs/adr/0019): typed words
// read aloud by a Voice into a Media Library item. Pure (the engines, ffmpeg, the files and the Media
// Library are handed in), so node's tests run it against the backend's own code.
//
// One Narration at a time for the app, refused while one runs (NarrationBusy). The script is split into
// sentences, each read alone by the engine (stores/voices.ts) at the Speed asked, natively by an engine
// that takes one, else read at 1× and retimed with `atempo`; they are resampled to 48 kHz mono, joined
// with the pause's silence (none before the first or after the last), levelled to a fixed loudness for
// speech with loudnorm's two passes, and the WAV is added to the Media Library, named "Narration <voice>
// <date time>". What the runner made of a Narration is told as events: `progress` (the stage, and
// sentences read out of sentences), then `done` with the item, `failed` with the message or
// `cancelled`; its work folder goes whichever. A cloud engine's passing failure (TransientSpeechError)
// on a sentence is read again once, after the service's Retry-After or RETRY_WAIT_SECS. A cancel is
// heard between sentences, and before levelling and saving.
//
// A Voice's sample is a fixed sentence or two in the Job's language, read at 1× with no Style and
// levelled as a Narration is, made through the same one-at-a-time lock and kept per engine, Voice and
// language.

import { lastLines } from "../render/rendererDraw.ts";
import { fixed, fmtG, sha256Hex, utf8 } from "../render/py.ts";
import { loudnormJson, runnerArgs, speedFilters } from "../render/renderer.ts";
import { pyRepr } from "./libraryValidation.ts";
import { Cancelled, PY_SPACE, pyStrip, SpeechError, TransientSpeechError, primaryLanguage, type Voice, type VoiceEngine } from "./voices.ts";

// In the data directory: a folder per Narration being made; and the Voice samples kept.
export const NARRATIONS_DIR = "narrations";
export const VOICE_SAMPLES_DIR = "voice-samples";
// What a Voice's sample reads, per language; a language with none is read the English one.
export const SAMPLE_TEXTS: Record<string, string> = {
  id: "Halo, ini suara saya. Beginilah narasi Anda akan terdengar.",
  en: "Hi, this is my voice. This is how your narration will sound.",
};
export const SAMPLE_FALLBACK = "en";
// The longest script, in characters once trimmed.
export const MAX_CHARS = 5_000;
export const DEFAULT_PAUSE_SECS = 0.3;
export const MAX_PAUSE_SECS = 1.5;
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2.0;
export const DEFAULT_SPEED = 1.0;
// Every Voice comes out at this loudness (integrated LUFS, true peak dBTP), as the server prints them.
const LUFS = "-16.0";
const TRUE_PEAK_DB = "-1.5";
const LOUDNESS_RANGE = "11.0";
export const RATE = 48_000;
// How many finished Narrations are remembered, for a stream opened late.
const KEPT = 20;
// The wait before a sentence's one retry when the service didn't say how long.
export const RETRY_WAIT_SECS = 2.0;
export const LOADING = "Loading the voice";
export const READING = "Reading";
export const LEVELLING = "Levelling";
export const SAVING = "Saving";
const ENDS = new Set(["done", "failed", "cancelled"]);

// The request can't be narrated: its script, engine, Voice, Speed or Style.
export class NarrationRefused extends Error {}
// Another Narration (or a sample) is being made.
export class NarrationBusy extends Error {}
export class NarrationNotFound extends Error {}
// The Narration has ended already: there is nothing to cancel.
export class NarrationFinished extends Error {}

export interface NarrationRequest {
  text: string;
  engine: string;
  voice: string;
  pauses: number;
  style: string | null;
  speed: number;
}

// str.splitlines()'s line ends.
const LINE_ENDS = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
// A sentence ends at . ! ? or … (a run of them), followed by space, or at a line's end: the server
// splits at `(?<=[.!?…])\s+`, its space Python's.
const SENTENCE_END = new RegExp(`[.!?…][${PY_SPACE}]+`, "gu");
const ALNUM = /[\p{L}\p{N}]/u;

// `line` split at the spaces after a sentence's mark.
function splitSentences(line: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    parts.push(line.slice(from, match.index + 1));
    from = match.index + match[0].length;
  }
  parts.push(line.slice(from));
  return parts;
}

// The script's sentences, each with its mark: split at . ! ? … and newlines, a run of blank lines one
// break, and a sentence with no letter or digit dropped.
export function sentences(text: string): string[] {
  return text
    .split(LINE_ENDS)
    .flatMap(splitSentences)
    .map(pyStrip)
    .filter((sentence) => ALNUM.test(sentence));
}

// `name` as a file name: kept when it is plain letters, digits, - and _, else made so and told apart
// from another made the same by a short hash of it.
export function safeName(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9_-]/gu, "_");
  return plain === name && name ? plain : `${plain}-${sha256Hex(utf8(name)).slice(0, 8)}`;
}

// What of `speed` the engine reads itself: the nearest in its speedRange, 1 for one that takes no Speed.
export function nativeSpeed(engine: Pick<VoiceEngine, "takesSpeed" | "speedRange">, speed: number): number {
  if (!engine.takesSpeed) return 1.0;
  const [low, high] = engine.speedRange;
  return Math.min(Math.max(speed, low), high);
}

// f"{n:,}".
const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// The two ffmpeg runs that join the sentences (`parts`, `lengths` seconds long) at 48 kHz mono, each
// retimed to `speed` with its pitch kept and padded or cut to its length at it, with `pauses` seconds
// of silence between them, and level them to LUFS (narration.py's `_join`): the measuring run's
// arguments, and a function from its measurement to the levelling run's. Without the leading ffmpeg.
export function joinCommands(parts: string[], lengths: number[], pauses: number, speed: number, out: string) {
  const inputs = parts.flatMap((part) => ["-i", part]);
  const tempo = speedFilters(speed, false, RATE).map((stage) => `,${stage}`).join("");
  const last = parts.length - 1;
  let graph = "";
  lengths.forEach((secs, i) => {
    const whole = fixed(secs / speed + (i < last ? pauses : 0), 6);
    graph += `[${i}:a]aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=mono${tempo},apad=whole_dur=${whole},atrim=duration=${whole}[s${i}];`;
  });
  const joined = `${graph}${parts.map((_, i) => `[s${i}]`).join("")}concat=n=${parts.length}:v=0:a=1`;
  const target = `loudnorm=I=${LUFS}:TP=${TRUE_PEAK_DB}:LRA=${LOUDNESS_RANGE}`;
  const base = ["-hide_banner", "-nostdin", "-nostats", ...inputs];
  const measure = [...base, "-v", "info", "-filter_complex", `${joined},${target}:print_format=json`, "-f", "null", "-"];
  const level = (loudness: Record<string, string>): string[] => {
    const levelled = Number.isFinite(Number(loudness.input_i))
      ? `${target}:measured_I=${loudness.input_i}:measured_TP=${loudness.input_tp}` +
        `:measured_LRA=${loudness.input_lra}:measured_thresh=${loudness.input_thresh}` +
        `:offset=${loudness.target_offset}:linear=true,aresample=${RATE}`
      : "anull";
    return [...base, "-v", "error", "-y", "-filter_complex", `${joined},${levelled}`, "-ac", "1", "-c:a", "pcm_s16le", out];
  };
  return { measure, level };
}

// The files the runner works in: plain paths.
export interface NarrationFiles {
  mkdirs(path: string): void;
  // shutil.rmtree(path, ignore_errors=True).
  removeTree(path: string): void;
  isFile(path: string): boolean;
  // Path.replace: `from` moved to `to`, replacing it.
  replace(from: string, to: string): void;
}

export interface NarrationDeps<Item> {
  // The engines offered now (the cloud ones set up in Pengaturan, and Kokoro).
  engines: () => Promise<VoiceEngine[]>;
  // ffmpeg with `args` (without the leading "ffmpeg"): its exit code and its log.
  ffmpeg: (args: string[]) => Promise<{ code: number; log: string }>;
  files: NarrationFiles;
  // The WAV at `path` added to the Media Library as `name`.
  addMedia: (path: string, name: string) => Promise<Item>;
  workDir: string;
  samplesDir: string;
  now?: () => Date;
  newId?: () => string;
}

export type NarrationEvent = [name: string, data: unknown];

interface Narration {
  id: string;
  sent: NarrationEvent[];
  listeners: Set<(event: NarrationEvent) => void>;
  // Set by a cancel; the reading stops at the next sentence. `wake` ends a retry's wait.
  cancelled: boolean;
  wake: (() => void) | null;
}

const finished = (narration: Narration) => narration.sent.length > 0 && ENDS.has(narration.sent[narration.sent.length - 1][0]);

const randomHex = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

const pad = (n: number) => String(n).padStart(2, "0");
// strftime('%Y-%m-%d %H.%M.%S'), in the phone's time.
export const stamp = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;

// A cancel's token for a wait: `cancelled` once set, `wake` to stop the wait.
interface Cancel {
  cancelled: boolean;
  wake: (() => void) | null;
}

export class NarrationRunner<Item> {
  private busy = false;
  private narrations = new Map<string, Narration>();
  private now: () => Date;
  private newId: () => string;
  private deps: NarrationDeps<Item>;

  constructor(deps: NarrationDeps<Item>) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomHex;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  private async readyVoice(engineId: string, voiceId: string): Promise<[VoiceEngine, Voice]> {
    const engine = (await this.deps.engines()).find((each) => each.id === engineId);
    if (!engine) throw new NarrationRefused(`No speech engine ${pyRepr(engineId)} is set up`);
    const voice = (await engine.voices()).find((each) => each.id === voiceId);
    if (!voice) throw new NarrationRefused(`${engine.label} has no Voice ${pyRepr(voiceId)}`);
    if (!(await engine.ready())) throw new NarrationRefused(`${engine.label} isn't ready`);
    return [engine, voice];
  }

  // The WAV of the Voice reading SAMPLE_TEXTS in `language` (its first part), made the first time and
  // kept: its path. NarrationRefused for an unknown engine or Voice or an engine that isn't ready;
  // NarrationBusy while a Narration or another sample is being made; SpeechError when the engine fails.
  async sample(engineId: string, voiceId: string, language: string | null): Promise<string> {
    const [engine, voice] = await this.readyVoice(engineId, voiceId);
    const primary = primaryLanguage(language);
    const lang = primary in SAMPLE_TEXTS ? primary : SAMPLE_FALLBACK;
    const keptDir = `${this.deps.samplesDir}/${safeName(engine.id)}`;
    const kept = `${keptDir}/${safeName(voice.id)}.${lang}.wav`;
    const { files } = this.deps;
    if (files.isFile(kept)) return kept;
    if (this.busy) throw new NarrationBusy("A Narration is being made: play the sample once it is done");
    this.busy = true;
    const folder = `${this.deps.workDir}/sample-${randomHex()}`;
    try {
      files.mkdirs(folder);
      const read = sentences(SAMPLE_TEXTS[lang]);
      const [parts, lengths] = await this.readAll({ cancelled: false, wake: null }, engine, read, voice.id, null, DEFAULT_SPEED, folder);
      const made = await this.join(parts, lengths, DEFAULT_PAUSE_SECS, DEFAULT_SPEED, `${folder}/sample.wav`);
      files.mkdirs(keptDir);
      files.replace(made, kept);
      return kept;
    } finally {
      files.removeTree(folder);
      this.busy = false;
    }
  }

  // Run `body` holding the runner, so that no Narration or sample starts meanwhile: NarrationBusy,
  // saying `busy`, while one is being made.
  async idle<T>(busy: string, body: () => Promise<T> | T): Promise<T> {
    if (this.busy) throw new NarrationBusy(busy);
    this.busy = true;
    try {
      return await body();
    } finally {
      this.busy = false;
    }
  }

  // Delete the samples kept of the engine's Voices.
  forgetSamples(engineId: string): void {
    this.deps.files.removeTree(`${this.deps.samplesDir}/${safeName(engineId)}`);
  }

  // Start making a Narration: its id. NarrationRefused for an empty or too long script, an unknown
  // engine or Voice, an engine that isn't ready, a Speed outside 0.5–2, or a Style for an engine that
  // takes none (a blank one is none); NarrationBusy while another is being made.
  async start(request: NarrationRequest): Promise<string> {
    const text = pyStrip(request.text);
    if (!text) throw new NarrationRefused("Type a script to narrate");
    const chars = [...text].length;
    if (chars > MAX_CHARS) throw new NarrationRefused(`A script can be ${grouped(MAX_CHARS)} characters at most; this one has ${grouped(chars)}`);
    const [engine, voice] = await this.readyVoice(request.engine, request.voice);
    if (!(MIN_SPEED <= request.speed && request.speed <= MAX_SPEED)) {
      throw new NarrationRefused(`The Speed can be ${fmtG(MIN_SPEED)}–${fmtG(MAX_SPEED)}×; this one is ${fmtG(request.speed)}×`);
    }
    const style = pyStrip(request.style ?? "") || null;
    if (style && !engine.takesStyle) throw new NarrationRefused(`${engine.label} takes no Style`);
    const read = sentences(text);
    if (!read.length) throw new NarrationRefused("The script has no words to read");
    if (this.busy) throw new NarrationBusy("Another Narration is being made: wait for it to finish");
    this.busy = true;
    const narration: Narration = { id: this.newId(), sent: [], listeners: new Set(), cancelled: false, wake: null };
    this.narrations.set(narration.id, narration);
    const done = [...this.narrations.values()].filter(finished);
    for (const old of done.slice(0, Math.max(0, done.length - KEPT))) this.narrations.delete(old.id);
    void this.run(narration, engine, voice, read, request.pauses, style, request.speed);
    return narration.id;
  }

  // Follow the Narration's events, those sent already and then as they come, until `done`, `failed` or
  // `cancelled`: what stops following it. NarrationNotFound for an unknown one.
  listen(narrationId: string, listener: (event: NarrationEvent) => void): () => void {
    const narration = this.narrations.get(narrationId);
    if (!narration) throw new NarrationNotFound(narrationId);
    let stopped = false;
    const heard = (event: NarrationEvent) => {
      if (stopped) return;
      listener(event);
      if (ENDS.has(event[0])) stop();
    };
    const stop = () => {
      stopped = true;
      narration.listeners.delete(heard);
    };
    for (const event of [...narration.sent]) {
      heard(event);
      if (stopped) return stop;
    }
    narration.listeners.add(heard);
    return stop;
  }

  // Stop the Narration at its next sentence and discard it. NarrationNotFound for an unknown one,
  // NarrationFinished for one that has ended.
  cancel(narrationId: string): void {
    const narration = this.narrations.get(narrationId);
    if (!narration) throw new NarrationNotFound(narrationId);
    if (finished(narration)) {
      const made = narration.sent[narration.sent.length - 1][0] === "done";
      throw new NarrationFinished(`The Narration has ${made ? "been made" : "ended"} already`);
    }
    narration.cancelled = true;
    narration.wake?.();
  }

  exists(narrationId: string): boolean {
    return this.narrations.has(narrationId);
  }

  private send(narration: Narration, name: string, data: unknown): void {
    const event: NarrationEvent = [name, data];
    narration.sent.push(event);
    for (const listener of [...narration.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("narration listener", error);
      }
    }
  }

  private async run(narration: Narration, engine: VoiceEngine, voice: Voice, read: string[], pauses: number, style: string | null, speed: number): Promise<void> {
    const folder = `${this.deps.workDir}/${narration.id}`;
    const stage = (name: string, done: number) => {
      if (narration.cancelled) throw new Cancelled();
      this.send(narration, "progress", { stage: name, done, of: read.length });
    };
    // The end is sent once the Narration's slot is free again, so that whoever sees it can start the next.
    let ending: NarrationEvent;
    try {
      this.deps.files.mkdirs(folder);
      stage(LOADING, 0);
      await engine.load();
      stage(READING, 0);
      const [parts, lengths] = await this.readAll(narration, engine, read, voice.id, style, speed, folder, (done) => stage(READING, done));
      stage(LEVELLING, read.length);
      const narrated = await this.join(parts, lengths, pauses, speed / nativeSpeed(engine, speed), `${folder}/narration.wav`);
      stage(SAVING, read.length);
      const name = `Narration ${voice.name} ${stamp(this.now())}.wav`;
      ending = ["done", await this.deps.addMedia(narrated, name)];
    } catch (error) {
      if (error instanceof Cancelled) ending = ["cancelled", {}];
      else if (error instanceof SpeechError) ending = ["failed", { message: error.message }];
      else ending = ["failed", { message: `The Narration couldn't be made: ${error instanceof Error ? error.message : String(error)}` }];
    } finally {
      try {
        this.deps.files.removeTree(folder);
      } catch (error) {
        console.warn("narration: its folder wasn't removed", error);
      }
      this.busy = false;
    }
    this.send(narration, ...ending);
  }

  // Each sentence of `read` read alone into a WAV of `folder`, `each` told how many are read after each:
  // the WAVs and their lengths in seconds.
  private async readAll(
    cancel: Cancel,
    engine: VoiceEngine,
    read: string[],
    voice: string,
    style: string | null,
    speed: number,
    folder: string,
    each: (done: number) => void = () => {},
  ): Promise<[string[], number[]]> {
    const parts: string[] = [];
    const lengths: number[] = [];
    for (let i = 0; i < read.length; i++) {
      const wav = `${folder}/${i}.wav`;
      lengths.push(await this.read(cancel, engine, read[i], voice, style, speed, wav));
      parts.push(wav);
      each(i + 1);
    }
    return [parts, lengths];
  }

  // The sentence read (at what of `speed` an engine that takes one reads), once more after a passing
  // failure: after its Retry-After, or RETRY_WAIT_SECS, unless a cancel comes meanwhile.
  private async read(cancel: Cancel, engine: VoiceEngine, sentence: string, voice: string, style: string | null, speed: number, wav: string): Promise<number> {
    const once = () => engine.read(sentence, voice, style, engine.takesSpeed ? nativeSpeed(engine, speed) : 1.0, wav);
    try {
      return await once();
    } catch (error) {
      if (!(error instanceof TransientSpeechError)) throw error;
      const wait = error.retryAfter === null ? RETRY_WAIT_SECS : error.retryAfter;
      if (await waitOrCancel(cancel, wait)) throw new Cancelled();
      return once();
    }
  }

  private async join(parts: string[], lengths: number[], pauses: number, speed: number, out: string): Promise<string> {
    const { measure, level } = joinCommands(parts, lengths, pauses, speed, out);
    const measured = await this.ffmpeg(measure);
    const loudness = loudnormJson(measured);
    if (loudness === null) throw new Error("ffmpeg didn't measure the sentences' loudness");
    await this.ffmpeg(level(loudness));
    return out;
  }

  private async ffmpeg(args: string[]): Promise<string> {
    const result = await this.deps.ffmpeg(runnerArgs(args));
    if (result.code) throw new Error(`ffmpeg couldn't join the sentences: ${lastLines(result.log)}`);
    return result.log;
  }
}

// Wait `secs`, or less if `cancel` comes meanwhile: whether it came.
function waitOrCancel(cancel: Cancel, secs: number): Promise<boolean> {
  if (cancel.cancelled) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cancel.wake = null;
      resolve(false);
    }, secs * 1000);
    cancel.wake = () => {
      clearTimeout(timer);
      cancel.wake = null;
      resolve(true);
    };
  });
}
