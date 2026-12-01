// The Transcriber on the phone (backend/app/transcriber.py, whisper_worker.py, whisper_model.py):
// whisper.cpp through whisper.rn, on audio the audio-decoder module (mobile/modules/audio-decoder)
// reads out of the video as a 16 kHz WAV. One transcription at a time, the Worker's.
//
// As the server does: Whisper's model is fetched first, as a step the Job shows; the sound is cut into
// chunks of about CHUNK_SECS at pauses (audio.chunks); in each, Silero VAD finds the speech, silences
// of 2 s or more are cut out, Whisper hears the rest, and its Words are put back on the media's
// timeline (whisper_worker.restore). `stop` aborts at once what runs (the download, the decode,
// Whisper) and `release` frees the model's memory, between Jobs as the server's worker exits.
// Unlike the server there is no watchdog: whisper.cpp runs in this process and doesn't stall as a
// separate MLX worker can, and it is stopped by `stop`.

import { Directory, DownloadTask, File, Paths } from "expo-file-system";
// whisper.rn's package exports name no "." entry, only "./*": "whisper.rn/index" is its index for
// Metro (its src) and, through tsconfig's paths, for tsc (its built types; its src doesn't typecheck
// under this app's settings).
import type { WhisperContext, WhisperVadContext } from "whisper.rn/index";

import type { Word } from "@/shared/api";

import AudioDecoder from "../../../modules/audio-decoder";
import { beginWork, type WorkHandle } from "../native/work";
import { dataDir, ensureDir, removeDir } from "../storage";
import {
  chunkProgress,
  CHUNK_SECS,
  needsCut,
  partAction,
  pauseNear,
  restore,
  SAMPLE_RATE,
  searchWindow,
  speechRanges,
  VAD_MODEL,
  VAD_PAUSES,
  VAD_SPEECH,
  whisperLanguage,
  wordsOfPieces,
  type WhisperModel,
} from "./transcription";

// Where the models are kept: DATA/models (model_download.py's MODELS_DIR), in a folder of their own.
export const modelsDir = () => dataDir("models", "whisper");
export const modelFile = (model: WhisperModel) => new File(modelsDir(), `${model.id}.bin`);

// How many times a download that fails is taken up again before the Job fails (whisper_model.ATTEMPTS).
const ATTEMPTS = 3;
// From `prepare` to `release` a Work (native/work.ts) keeps the app running with the screen off or in
// the background: the foreground service and its partial wake lock. The screen isn't kept on any more:
// whisper.cpp runs on the CPU (no GPU), which the wake lock keeps awake, and a dark screen saves the
// battery and heat a long transcription costs.

// whisper.rn, loaded on first use: the app opens whatever becomes of its native side.
const whisperRn = () => import("whisper.rn/index");

// The owner stopped the Job (or the transcription was given up): what runs is aborted.
export class TranscriptionStopped extends Error {
  constructor() {
    super("The transcription was stopped");
  }
}

// The episode's sound, decoded: a 16 kHz mono 16-bit WAV.
export interface Decoded {
  file: File;
  samples: number;
  duration: number;
}

export interface Heard {
  words: Word[];
  // Seconds of speech Whisper heard.
  speech: number;
}

const stoppedError = (error: unknown) =>
  error instanceof TranscriptionStopped ||
  (typeof error === "object" && error !== null && ((error as { code?: string }).code === "E_CANCELLED" || (error as { name?: string }).name === "AbortError"));

class PhoneTranscriber {
  private whisper: { model: string; context: WhisperContext } | null = null;
  private vad: WhisperVadContext | null = null;
  // Raised by each stop: what was started before it throws TranscriptionStopped.
  private generation = 0;
  private download: AbortController | null = null;
  private abortWhisper: (() => Promise<void>) | null = null;
  private scratch: Directory | null = null;
  // Begun by `prepare`, ended by `release`; it shows the step running and is idle between steps.
  private work: WorkHandle | null = null;

  // Have Whisper's model and the VAD's at hand, downloading what isn't (whisper_model.fetch): into a
  // `.part` file, taken up where it stopped after a failure, a stop or a restart, and installed once
  // it has all its bytes. `downloading` is told the bytes arrived and the total.
  async prepare(model: WhisperModel, downloading: (arrived: number, total: number | null) => void): Promise<void> {
    const generation = this.generation;
    this.work ??= beginWork("whisper", "Transcribing");
    const work = this.work;
    try {
      await this.fetch(VAD_MODEL, () => undefined, generation);
      await this.fetch(model, (arrived, total) => {
        work.update({ title: "Downloading the Whisper model", fraction: total ? arrived / total : null, text: null });
        downloading(arrived, total);
      }, generation);
    } finally {
      work.idle();
    }
  }

  // Whether the model is downloaded whole.
  has(model: WhisperModel): boolean {
    const file = modelFile(model);
    return file.exists && file.size === model.bytes;
  }

  private async fetch(model: WhisperModel, downloading: (arrived: number, total: number | null) => void, generation: number): Promise<File> {
    const file = modelFile(model);
    if (this.has(model)) return file;
    ensureDir(modelsDir());
    const part = new File(modelsDir(), `${model.id}.bin.part`);
    let failure = "";
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      this.check(generation);
      const action = partAction(part.exists ? part.size : null, model.bytes);
      if (action !== "whole") {
        if (action === "start" && part.exists) part.delete();
        const controller = new AbortController();
        this.download = controller;
        const options = { onProgress: ({ bytesWritten }: { bytesWritten: number }) => downloading(bytesWritten, model.bytes), signal: controller.signal };
        try {
          if (action === "resume") {
            const size = part.size;
            downloading(size, model.bytes);
            await DownloadTask.fromSavable({ url: model.url, fileUri: part.uri, isDirectory: false, resumeData: String(size) }, options).resumeAsync();
          } else {
            await File.createDownloadTask(model.url, part, options).downloadAsync();
          }
        } catch (error) {
          if (controller.signal.aborted || stoppedError(error)) throw new TranscriptionStopped();
          failure = error instanceof Error ? error.message : String(error);
          console.warn(`local backend: downloading ${model.id} failed (attempt ${attempt}): ${failure}`);
          continue;
        } finally {
          this.download = null;
        }
      }
      this.check(generation);
      if (part.exists && part.size === model.bytes) {
        if (file.exists) file.delete();
        part.moveSync(file);
        return file;
      }
      failure = `it has ${part.exists ? part.size : 0} of its ${model.bytes} bytes`;
    }
    throw new Error(
      `Couldn't download the Whisper model ${model.id}: it stalled or failed ${ATTEMPTS} times (${failure}). ` +
        "Check the internet connection, then retry the Job (the download resumes).",
    );
  }

  // The sound of the media at `uri` (from `start` to `end` seconds, or all of it), as a WAV in the
  // cache, with how far the decode has got (0 to 1).
  async decode(uri: string, onProgress: (fraction: number) => void, start = 0, end = 0): Promise<Decoded> {
    const generation = this.generation;
    const scratch = this.scratchDir();
    const file = new File(scratch, "audio.wav");
    const work = this.work;
    work?.update({ title: "Transcribing", fraction: 0, text: "Reading the sound" });
    const subscription = AudioDecoder.addListener("onDecodeProgress", ({ progress }) => {
      work?.progress(progress);
      onProgress(progress);
    });
    try {
      const decoded = await AudioDecoder.decodeToWavAsync(uri, file.uri, start, end);
      this.check(generation);
      return { file, samples: decoded.samples, duration: decoded.duration };
    } catch (error) {
      if (stoppedError(error) || generation !== this.generation) throw new TranscriptionStopped();
      if ((error as { code?: string }).code === "E_NO_AUDIO") throw new Error("This video has no sound to transcribe.");
      throw error;
    } finally {
      subscription.remove();
      work?.idle();
    }
  }

  // Consecutive (start, end) ranges covering the sound, each about CHUNK_SECS long, every cut in the
  // middle of the pause nearest to it (audio.chunks), found lazily.
  async *chunks(audio: Decoded): AsyncGenerator<[number, number]> {
    const generation = this.generation;
    let start = 0;
    while (needsCut(start, audio.duration)) {
      const target = start + CHUNK_SECS;
      const [from, to] = searchWindow(target);
      const first = Math.round(from * SAMPLE_RATE);
      const last = Math.min(Math.round(to * SAMPLE_RATE), audio.samples);
      const window = await this.slice(audio, "window.wav", [first, last], generation);
      const vad = await this.vadContext(generation);
      const segments = await this.guard(generation, vad.detectSpeech(window.uri, VAD_PAUSES));
      const end = pauseNear(speechRanges(segments, last - first), last - first, first / SAMPLE_RATE, target);
      yield [start, end];
      start = end;
    }
    yield [start, audio.duration];
  }

  // The Words of the sound from `start` to `end` seconds, on its timeline (a whisper_worker request):
  // the speech Silero VAD finds, silences of 2 s or more cut out, heard by Whisper `model` in
  // `language` (the Job's: "auto" or one Whisper doesn't know is detected), with how far it has got
  // (0 to 1).
  async transcribe(audio: Decoded, model: WhisperModel, start: number, end: number, language: string, onProgress: (fraction: number) => void): Promise<Heard> {
    const generation = this.generation;
    const first = Math.round(start * SAMPLE_RATE);
    const last = Math.min(Math.round(end * SAMPLE_RATE), audio.samples);
    if (last <= first) return { words: [], speech: 0 };
    const chunk = await this.slice(audio, "chunk.wav", [first, last], generation);
    const vad = await this.vadContext(generation);
    const segments = await this.guard(generation, vad.detectSpeech(chunk.uri, VAD_SPEECH));
    const speech = speechRanges(segments, last - first);
    if (!speech.length) return { words: [], speech: 0 };
    const joined = await this.slice(audio, "speech.wav", speech.flatMap(([begin, finish]) => [first + begin, first + finish]), generation);
    const work = this.work;
    // How far into the whole sound (the episode, or the Clip's) Whisper has got.
    const shown = (fraction: number) => work?.update({ title: "Transcribing", fraction: chunkProgress(start, end, fraction, audio.duration) / 100, text: null });
    shown(0);
    let result;
    try {
      const context = await this.whisperContext(model, generation);
      const task = context.transcribe(joined.uri, {
        language: whisperLanguage(language),
        // One token per result segment, each with its own times (whisper.cpp's word timestamps):
        // wordsOfPieces joins the tokens into Words.
        maxLen: 1,
        tokenTimestamps: true,
        onProgress: (percent) => {
          shown(percent / 100);
          onProgress(percent / 100);
        },
      });
      this.abortWhisper = task.stop;
      result = await this.guard(generation, task.promise);
    } finally {
      this.abortWhisper = null;
      work?.idle();
    }
    if (result.isAborted) throw new TranscriptionStopped();
    return {
      words: restore(wordsOfPieces(result.segments), speech, start),
      speech: speech.reduce((sum, [begin, finish]) => sum + finish - begin, 0) / SAMPLE_RATE,
    };
  }

  // Abort what runs: the download (its `.part` is kept), the decode, Whisper. What was started before
  // throws TranscriptionStopped. Then free the models' memory.
  stop(): void {
    this.generation++;
    this.download?.abort();
    AudioDecoder.cancel();
    const abort = this.abortWhisper;
    if (abort) abort().catch(() => undefined);
    void this.release();
  }

  // Free Whisper's and the VAD's memory (the server's worker exits between Jobs) and the decoded
  // sound. The next transcription loads them again.
  async release(): Promise<void> {
    const whisper = this.whisper;
    const vad = this.vad;
    this.whisper = null;
    this.vad = null;
    this.work?.end();
    this.work = null;
    if (this.scratch) {
      try {
        removeDir(this.scratch);
      } catch (error) {
        console.warn("local backend: the decoded sound wasn't deleted", error);
      }
      this.scratch = null;
    }
    // Releasing a context aborts what runs on it and waits for that to end (whisper.rn).
    await Promise.all([whisper?.context.release(), vad?.release()].map((release) => release?.catch((error: unknown) => console.warn("local backend: releasing Whisper", error))));
  }

  private check(generation: number): void {
    if (generation !== this.generation) throw new TranscriptionStopped();
  }

  // What `work` gives, unless a stop came meanwhile: then (and for whatever a stop makes it throw, a
  // cancelled decode, a released context) TranscriptionStopped.
  private async guard<T>(generation: number, work: Promise<T>): Promise<T> {
    let value: T;
    try {
      value = await work;
    } catch (error) {
      if (stoppedError(error) || generation !== this.generation) throw new TranscriptionStopped();
      throw error;
    }
    this.check(generation);
    return value;
  }

  private scratchDir(): Directory {
    if (!this.scratch) this.scratch = ensureDir(new Directory(Paths.cache, "ai-clipper", "transcribe"));
    return this.scratch;
  }

  private async slice(audio: Decoded, name: string, ranges: number[], generation: number): Promise<File> {
    const file = new File(this.scratchDir(), name);
    await this.guard(generation, AudioDecoder.sliceWavAsync(audio.file.uri, file.uri, ranges));
    return file;
  }

  private async vadContext(generation: number): Promise<WhisperVadContext> {
    if (!this.vad) {
      const { initWhisperVad } = await whisperRn();
      const vad = await initWhisperVad({ filePath: modelFile(VAD_MODEL).uri, useGpu: false, nThreads: 1 });
      if (generation !== this.generation) {
        await vad.release();
        throw new TranscriptionStopped();
      }
      this.vad = vad;
    }
    return this.vad;
  }

  private async whisperContext(model: WhisperModel, generation: number): Promise<WhisperContext> {
    if (this.whisper?.model !== model.id) {
      await this.whisper?.context.release();
      this.whisper = null;
      const { initWhisper } = await whisperRn();
      const context = await initWhisper({ filePath: modelFile(model).uri, useGpu: false });
      if (generation !== this.generation) {
        await context.release();
        throw new TranscriptionStopped();
      }
      this.whisper = { model: model.id, context };
    }
    return this.whisper.context;
  }
}

export const transcriber = new PhoneTranscriber();
