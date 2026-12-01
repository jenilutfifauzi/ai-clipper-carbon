// Kokoro on the phone (backend/app/kokoro.py, model_download.py; GLOSSARY.md, Voice): its model,
// downloaded on first use into the data directory's models/, and the engine that reads with it through
// sherpa-onnx (modules/kokoro-tts).
//
// The model is sherpa-onnx's Kokoro int8 multi-language v1.0 archive, the server's, its URL, size and
// SHA-256 pinned (the archive sherpa-onnx publishes now: it was re-uploaded on 2026-10-26 with a 54th
// speaker, em_santa, after the server pinned the earlier upload; speakers 0–52, the English Voices
// among them, are unchanged). It is fetched into a `.part` file, taken up after an interruption where
// it stopped, checked against the digest (a mismatch deletes it and fails), unpacked into a staging
// folder and renamed into place, so that a torn download or unpack never looks installed, and an
// archive with a member whose path or link leads out of its folder installs nothing. Its state is told
// as absent, downloading (bytes done of total), ready or failed (with the message); a cancel keeps the
// `.part` for the next download, and a download asked while a cancelled one is still stopping is
// refused (KokoroBusy), so that two never write the `.part`.
//
// KokoroSpeech reads its English Voices (American and British, each a speaker id of the model's), Speed
// sent to it natively, no Style. The engine is loaded by `load` (the Narration's "Loading the voice"
// stage), else on the first read, and kept until the model is removed. Without the native module (Expo
// Go) Kokoro isn't ready.

import { Directory, DownloadTask, File } from "expo-file-system";

import KokoroTts from "../../../modules/kokoro-tts";
import { beginWork, type WorkHandle } from "../native/work";
import { dataDir, ensureDir, removeDir } from "../storage";
import { KOKORO_VOICES, KOKORO_VOICE_LIST, noKokoroVoice, SpeechError, type Voice, type VoiceEngine } from "./voices";

export const KOKORO_FOLDER = "kokoro-int8-multi-lang-v1_0";
export const KOKORO_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${KOKORO_FOLDER}.tar.bz2`;
export const KOKORO_SHA256 = "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653";
export const KOKORO_BYTES = 132_353_410;

const NAME = "Kokoro";

export type DownloadState = "absent" | "downloading" | "ready" | "failed";

export interface KokoroInfo {
  state: DownloadState;
  done: number;
  total: number;
  message: string | null;
}

// Kokoro's model is being downloaded, or a cancelled download is still stopping.
export class KokoroBusy extends Error {}

// The download can't become the model; its message says why. The `.part` is deleted.
class Refused extends Error {}

class Stopped extends Error {}

// Where the models are kept (model_download.py's MODELS_DIR).
const modelsDir = () => dataDir("models");
const folder = () => new Directory(modelsDir(), KOKORO_FOLDER);
const part = () => new File(modelsDir(), `${KOKORO_FOLDER}.tar.bz2.part`);
const staging = () => new Directory(modelsDir(), `.${KOKORO_FOLDER}.staging`);

const nativeCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Download {
  cancelled: boolean;
  aborter: AbortController;
  running: boolean;
  // Keeps the download, check and unpacking running in the background (native/work.ts).
  work?: WorkHandle;
}

class KokoroModel {
  private download: Download | null = null;
  private stateNow: DownloadState | null = null;
  private done = 0;
  private message: string | null = null;
  private staged = false;

  get installed(): boolean {
    return folder().exists;
  }

  // Whether its engine can be loaded here: the native module is in this build.
  get loadable(): boolean {
    return KokoroTts !== null;
  }

  // What an unpack cut short left: nothing was installed from it.
  private sweep(): void {
    if (this.staged) return;
    this.staged = true;
    try {
      removeDir(staging());
    } catch (error) {
      console.warn("kokoro: the staging folder wasn't removed", error);
    }
  }

  state(): KokoroInfo {
    this.sweep();
    const downloading = this.stateNow === "downloading";
    const state: DownloadState = downloading ? "downloading" : this.installed ? "ready" : this.stateNow === "failed" ? "failed" : "absent";
    const done = state === "ready" ? KOKORO_BYTES : state === "downloading" ? this.done : 0;
    return { state, done, total: KOKORO_BYTES, message: state === "failed" ? this.message : null };
  }

  // Start fetching the model, in the background, taken up from the `.part` a cancelled one left;
  // nothing when it is installed or being fetched. KokoroBusy while a cancelled download is still
  // stopping.
  startDownload(): void {
    this.sweep();
    if (this.installed || this.stateNow === "downloading") return;
    if (this.download?.running) throw new KokoroBusy(`${NAME}'s cancelled download is still stopping: download it again in a moment`);
    const run: Download = { cancelled: false, aborter: new AbortController(), running: true };
    this.download = run;
    this.stateNow = "downloading";
    this.done = 0;
    this.message = null;
    void this.run(run).finally(() => (run.running = false));
  }

  // Stop the download, its `.part` kept for the next; absent at once.
  cancel(): void {
    if (!this.download || this.stateNow !== "downloading") return;
    this.download.cancelled = true;
    this.download.aborter.abort();
    this.stateNow = "absent";
    this.done = 0;
  }

  // Delete the model, and a `.part` left; KokoroBusy while it is being downloaded.
  async remove(): Promise<void> {
    if (this.stateNow === "downloading" || this.download?.running) throw new KokoroBusy(`${NAME} is being downloaded: cancel the download first`);
    await this.unload();
    removeDir(folder());
    const left = part();
    if (left.exists) left.delete();
    this.stateNow = "absent";
    this.done = 0;
    this.message = null;
  }

  // Load the engine, unless it is loaded. SpeechError without the model or the native module, or when
  // the model doesn't load.
  async load(): Promise<void> {
    const native = this.native();
    try {
      await native.loadAsync(folder().uri);
    } catch (error) {
      throw this.speechError(error);
    }
  }

  // `text` read by speaker `sid` at `speed` into a WAV at `wav`: its length in seconds.
  async generate(text: string, sid: number, speed: number, wav: string): Promise<number> {
    const native = this.native();
    let read;
    try {
      read = await native.generateAsync(folder().uri, text, sid, speed, wav);
    } catch (error) {
      throw this.speechError(error);
    }
    return read.samples / read.sampleRate;
  }

  // Let the loaded engine go (after a read in progress); the next read loads it again.
  async unload(): Promise<void> {
    await KokoroTts?.unloadAsync();
  }

  private native(): NonNullable<typeof KokoroTts> {
    if (!this.installed) throw new SpeechError(`${NAME}'s model isn't on this phone: download it in the Narrate tab`);
    if (!KokoroTts) throw new SpeechError("Kokoro isn't part of this build of the app (Expo Go): install the app's own build to read with it");
    return KokoroTts;
  }

  private speechError(error: unknown): Error {
    const code = nativeCode(error);
    if (code === "E_MISSING" || code === "E_LOAD" || code === "E_NO_AUDIO") return new SpeechError(messageOf(error));
    return error instanceof Error ? error : new Error(String(error));
  }

  private end(run: Download, state: DownloadState, message: string | null = null): void {
    if (this.download === run && this.stateNow === "downloading") {
      this.stateNow = state;
      this.message = message;
    }
  }

  private progress(run: Download, done: number): void {
    if (this.download === run && this.stateNow === "downloading") this.done = done;
    run.work?.progress(done / KOKORO_BYTES);
  }

  private async run(run: Download): Promise<void> {
    run.work = beginWork("kokoro", "Downloading Kokoro");
    try {
      ensureDir(modelsDir());
      await this.fetch(run);
      run.work.progress(null, "Checking and unpacking");
      await this.check();
      if (run.cancelled) throw new DownloadCancelled();
      await this.install();
      const done = part();
      if (done.exists) done.delete();
      this.end(run, "ready");
    } catch (error) {
      if (error instanceof DownloadCancelled || run.cancelled) this.end(run, "absent");
      else if (error instanceof Refused) {
        const left = part();
        if (left.exists) left.delete();
        this.end(run, "failed", error.message);
      } else if (error instanceof Stopped) this.end(run, "failed", error.message);
      else this.end(run, "failed", `${NAME} couldn't be downloaded: ${messageOf(error)}`);
    } finally {
      try {
        removeDir(staging());
      } catch (error) {
        console.warn("kokoro: the staging folder wasn't removed", error);
      }
      run.work.end();
    }
  }

  // The model into the `.part`, taken up from its size with a Range request (whisper.ts's way).
  private async fetch(run: Download): Promise<void> {
    const file = part();
    let have = file.exists ? (file.size ?? 0) : 0;
    if (have > KOKORO_BYTES) {
      file.delete();
      have = 0;
    }
    this.progress(run, have);
    if (have === KOKORO_BYTES) return;
    const options = { onProgress: ({ bytesWritten }: { bytesWritten: number }) => this.progress(run, bytesWritten), signal: run.aborter.signal };
    try {
      if (have > 0) {
        await DownloadTask.fromSavable({ url: KOKORO_URL, fileUri: file.uri, isDirectory: false, resumeData: String(have) }, options).resumeAsync();
      } else {
        await File.createDownloadTask(KOKORO_URL, file, options).downloadAsync();
      }
    } catch (error) {
      if (run.cancelled || run.aborter.signal.aborted) throw new DownloadCancelled();
      throw new Stopped(`${NAME}'s download stopped (${messageOf(error) || "an error"}): Download it again to take it up where it stopped`);
    }
    if (run.cancelled) throw new DownloadCancelled();
  }

  private async check(): Promise<void> {
    if (!KokoroTts) throw new Error("the app's own build is needed to check and unpack it (Expo Go has no Kokoro)");
    const digest = await KokoroTts.sha256Async(part().uri);
    if (digest !== KOKORO_SHA256) throw new Refused(`${NAME}'s download didn't match its checksum, so it was deleted: Download it again`);
  }

  // The `.part` unpacked into the staging folder, its every member checked, and the model's folder
  // renamed into place.
  private async install(): Promise<void> {
    const native = KokoroTts!;
    const stage = staging();
    removeDir(stage);
    ensureDir(stage);
    try {
      await native.unpackAsync(part().uri, stage.uri);
    } catch (error) {
      if (nativeCode(error) === "E_OUTSIDE") {
        throw new Refused(`${NAME}'s archive has a file outside its folder (${messageOf(error)}), so nothing was installed`);
      }
      if (nativeCode(error) === "E_UNPACK") throw new Refused(`${NAME}'s archive couldn't be unpacked (${messageOf(error)}), so it was deleted: Download it again`);
      throw error;
    }
    const unpacked = new Directory(stage, KOKORO_FOLDER);
    const hasModel = unpacked.exists && unpacked.list().some((entry) => entry instanceof File && entry.name.endsWith(".onnx"));
    if (!hasModel) throw new Refused(`${NAME}'s archive had no Kokoro model in it, so nothing was installed`);
    await this.unload();
    removeDir(folder());
    unpacked.moveSync(folder());
  }
}

class DownloadCancelled extends Error {}

export const kokoroModel = new KokoroModel();

// Kokoro, read on the phone: its words never leave it. Listed in the engine picker as on the phone, its
// download offered beside it, and ready once its model is installed (and the native module is here).
export class KokoroSpeech implements VoiceEngine {
  readonly id = "kokoro";
  readonly label = "Kokoro";
  readonly service = null;
  readonly local = true;
  readonly takesStyle = false;
  readonly takesSpeed = true;
  readonly speedRange: [number, number] = [0.5, 2.0];

  constructor(private model: KokoroModel = kokoroModel) {}

  async ready(): Promise<boolean> {
    return this.model.installed && this.model.loadable;
  }

  load(): Promise<void> {
    return this.model.load();
  }

  async voices(): Promise<Voice[]> {
    return KOKORO_VOICE_LIST;
  }

  async read(text: string, voice: string, _style: string | null, speed: number, wav: string): Promise<number> {
    const sid = KOKORO_VOICES.get(voice);
    if (sid === undefined) throw noKokoroVoice(voice);
    return this.model.generate(text, sid, speed, wav);
  }
}

export const kokoroSpeech = new KokoroSpeech();
