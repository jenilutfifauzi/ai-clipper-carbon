// The Voices and Narrations routes of backend/app/api.py, answered on the phone: the speech engines and
// their Voices (the cloud ones set up in Pengaturan, and Kokoro), Kokoro's download and removal, a
// Voice's sample, and Narrations with their events and cancel (stores/narration.ts). And the phone's own
// PUT /settings/voices, for the speech services the server's environment sets.

import { Directory, File } from "expo-file-system";

import { stream } from "../events";
import { HttpError, LocalFile, del, get, post, put, type Request } from "../http";
import { ffmpegRunner } from "../native/ffmpeg";
import { beginWork } from "../native/work";
import { dataDir } from "../storage";
import { Invalid, bool, float, language, nullable, object, optional, required, str, validate, type Schema } from "../stores/libraryValidation";
import { KokoroBusy, kokoroModel, kokoroSpeech } from "../stores/kokoro";
import * as media from "../stores/media";
import {
  DEFAULT_PAUSE_SECS,
  DEFAULT_SPEED,
  MAX_PAUSE_SECS,
  MAX_SPEED,
  MIN_SPEED,
  NARRATIONS_DIR,
  NarrationBusy,
  NarrationFinished,
  NarrationNotFound,
  NarrationRefused,
  NarrationRunner,
  READING,
  VOICE_SAMPLES_DIR,
} from "../stores/narration";
import { pathOf, uriOf } from "../stores/renderIo";
import { saveVoiceSettings, ttsSettings } from "../stores/settings";
import { SpeechError, cloudEngines, defaultEngine, wavBytes, type SpeechDeps, type VoiceEngine } from "../stores/voices";

const folderPath = (directory: Directory) => pathOf(directory.uri).replace(/\/$/, "");

const speechDeps: SpeechDeps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now() / 1000,
  writeWav(path, pcm) {
    const file = new File(uriOf(path));
    if (file.exists) file.delete();
    file.create({ intermediates: true });
    file.write(wavBytes(pcm));
  },
};

// The engines offered now, in the engine picker's order: the cloud ones set up in Pengaturan, then Kokoro.
async function engines(): Promise<VoiceEngine[]> {
  return [...cloudEngines(await ttsSettings(), speechDeps), kokoroSpeech];
}

const narrations = new NarrationRunner<media.MediaItem>({
  engines,
  ffmpeg: (args) => ffmpegRunner().ffmpeg(args),
  files: {
    mkdirs(path) {
      const directory = new Directory(uriOf(path));
      if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
    },
    removeTree(path) {
      const directory = new Directory(uriOf(path));
      if (directory.exists) directory.delete();
    },
    isFile: (path) => new File(uriOf(path)).exists,
    replace(from, to) {
      const target = new File(uriOf(to));
      if (target.exists) target.delete();
      new File(uriOf(from)).moveSync(target);
    },
  },
  addMedia: (path, name) => media.add(uriOf(path), name),
  workDir: folderPath(dataDir(NARRATIONS_DIR)),
  samplesDir: folderPath(dataDir(VOICE_SAMPLES_DIR)),
});

// ---- Requests ----

function body<T>(request: Request, schema: Schema<T>): T {
  if (request.body === undefined) throw new HttpError(422, [{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  try {
    return validate(schema, request.body);
  } catch (error) {
    if (error instanceof Invalid) throw new HttpError(422, error.errors);
    throw error;
  }
}

// An optional query parameter in a Job's language's form: null when it is left out; 422 otherwise.
function languageQuery(request: Request, name: string): string | null {
  const asked = request.query.get(name);
  if (asked === null) return null;
  try {
    return validate(language(), asked, ["query", name]);
  } catch (error) {
    if (error instanceof Invalid) throw new HttpError(422, error.errors);
    throw error;
  }
}

// api.py's NarrationBody.
const narrationBody = object(
  "NarrationBody",
  {
    text: required(str()),
    engine: required(str()),
    voice: required(str()),
    pauses: optional(float({ ge: 0, le: MAX_PAUSE_SECS }), DEFAULT_PAUSE_SECS),
    speed: optional(float({ ge: MIN_SPEED, le: MAX_SPEED }), DEFAULT_SPEED),
    style: optional(nullable(str({ max: 200 })), null),
  },
  { kind: "model", forbid: true },
);

const voiceSettingsBody = object(
  "VoiceSettingsUpdate",
  {
    tts_base_url: optional(nullable(str()), null),
    tts_model: optional(nullable(str({ max: 160 })), null),
    tts_api_key: optional(nullable(str()), null),
    elevenlabs_api_key: optional(nullable(str()), null),
    remove_tts_api_key: optional(bool(), false),
    remove_elevenlabs_api_key: optional(bool(), false),
  },
  { kind: "model", forbid: true },
);

// ---- Voices ----

// The speech engines set up, each with its Voices, the one a Job in `language` starts with (Indonesian
// the first ready cloud engine, English a ready one on the phone first), and Kokoro's download state:
// polled while it downloads.
get("/voices", async (request) => {
  const asked = languageQuery(request, "language");
  const offered = await engines();
  const ready = await Promise.all(offered.map((engine) => engine.ready()));
  const listed = await Promise.all(
    offered.map(async (engine, i) => ({
      id: engine.id,
      label: engine.label,
      service: engine.service,
      local: engine.local,
      ready: ready[i],
      takes_style: engine.takesStyle,
      voices: (await engine.voices()).map((voice) => ({ id: voice.id, name: voice.name, detail: voice.detail, language: voice.language })),
    })),
  );
  return { engines: listed, default: defaultEngine(offered, ready, asked), kokoro: kokoroModel.state() };
});

// Start downloading Kokoro's model (about 132 MB) in the background, taken up from what an earlier
// download left; nothing when it is here or being downloaded. 409 while a cancelled download is still
// stopping. Its progress is in GET /voices.
post(
  "/voices/kokoro/download",
  () => {
    try {
      kokoroModel.startDownload();
    } catch (error) {
      if (error instanceof KokoroBusy) throw new HttpError(409, error.message);
      throw error;
    }
    return kokoroModel.state();
  },
  202,
);

// Cancel the download: it is told absent at once and stops, what it fetched kept for the next download.
del("/voices/kokoro/download", () => {
  kokoroModel.cancel();
});

// Remove Kokoro's model from the phone, its loaded engine and its Voices' samples. 409 while a
// Narration or a sample is being made, or the model is being downloaded.
del("/voices/kokoro", async () => {
  try {
    await narrations.idle("A Narration is being made: remove Kokoro once it is done", async () => {
      await kokoroModel.remove();
      narrations.forgetSamples("kokoro");
    });
  } catch (error) {
    if (error instanceof NarrationBusy || error instanceof KokoroBusy) throw new HttpError(409, error.message);
    throw error;
  }
});

// The Voice reading a fixed sentence in `lang` (English for a language with none), as WAV: made the
// first time and kept per engine, Voice and language. 422 for an unknown engine or Voice or an engine
// that isn't ready; 409 while a Narration or another sample is being made; 502 when the engine fails.
get("/voices/{engine}/{voice}/sample", async (request) => {
  const lang = languageQuery(request, "lang");
  try {
    return new LocalFile(uriOf(await narrations.sample(request.params.engine, request.params.voice, lang)), "audio/wav");
  } catch (error) {
    if (error instanceof NarrationRefused) throw new HttpError(422, error.message);
    if (error instanceof NarrationBusy) throw new HttpError(409, error.message);
    if (error instanceof SpeechError) throw new HttpError(502, error.message);
    throw error;
  }
});

// ---- Narrations ----

// Start reading `text` (at most 5,000 characters) aloud by `voice` of `engine` into a Media Library
// item; follow it at /narrations/{id}/events. 422 for a script, engine, Voice, Speed or Style that can't
// be narrated; 409 while another Narration is being made.
post(
  "/narrations",
  async (request) => {
    const asked = body(request, narrationBody);
    try {
      const id = await narrations.start(asked);
      followNarration(id);
      return { id };
    } catch (error) {
      if (error instanceof NarrationRefused) throw new HttpError(422, error.message);
      if (error instanceof NarrationBusy) throw new HttpError(409, error.message);
      throw error;
    }
  },
  202,
);

// A Work (native/work.ts) while the Narration is made, so that it goes on in the background: "Narrating
// · 40%" as its sentences are read, its stage under it.
function followNarration(id: string): void {
  const work = beginWork(`narration-${id}`, "Narrating");
  try {
    narrations.listen(id, ([name, data]) => {
      if (name === "progress") {
        const { stage, done, of } = data as { stage: string; done: number; of: number };
        work.progress(stage === READING && of > 0 ? done / of : null, stage);
      } else {
        work.end();
      }
    });
  } catch (error) {
    work.end();
    throw error;
  }
}

// The Narration's progress, then its outcome (`done` with its Media Library item, `failed` with the
// message, or `cancelled`), and the stream ends. Opened late, it still tells it all. An unknown one is
// the server's 404.
stream("/narrations/{narration_id}/events", (params, emit) => {
  try {
    return narrations.listen(params.narration_id, ([name, data]) => emit(name, data));
  } catch (error) {
    if (error instanceof NarrationNotFound) return null;
    throw error;
  }
});

// Cancel the Narration being made: it stops before its next sentence and leaves nothing. 404 for an
// unknown one, 409 for one that has ended.
del("/narrations/{narration_id}", (request) => {
  try {
    narrations.cancel(request.params.narration_id);
  } catch (error) {
    if (error instanceof NarrationNotFound) throw new HttpError(404, `No Narration ${request.params.narration_id}`);
    if (error instanceof NarrationFinished) throw new HttpError(409, error.message);
    throw error;
  }
});

// ---- Settings: the speech services (the phone's own) ----

put("/settings/voices", (request) => saveVoiceSettings(body(request, voiceSettingsBody)));
