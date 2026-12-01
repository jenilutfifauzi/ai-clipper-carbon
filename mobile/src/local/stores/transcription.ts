// Transcribing on the phone, the part that is plain logic (backend/app/pipeline.py's
// `_transcribe_locally`, whisper_worker.py, audio.py's chunks, whisper_model.py): which Whisper model
// and language whisper.cpp is given, the Words it hears turned into a Transcript as faster-whisper's
// `word_timestamps=True` gives them, the cuts between chunks, and what the Job says meanwhile. Pure,
// with no runtime imports, so that the unit tests (test/local-transcription.test.mjs) run it under
// node; whisper.ts runs it with whisper.rn and the audio-decoder module.

import type { Segment, Transcript, Word } from "@/shared/api";

// What Whisper hears: 16 kHz mono (audio.py's SAMPLE_RATE).
export const SAMPLE_RATE = 16_000;

// ---- Models ----

export const WHISPER_CPP_MODELS = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
export const WHISPER_VAD_MODELS = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/";

// A ggml model of whisper.cpp, pinned by its size (model_download.py's ModelSource also pins a
// SHA-256, which the phone has no way to check on a file of hundreds of MB yet).
export interface WhisperModel {
  id: string;
  // How the Settings screen names it.
  label: string;
  url: string;
  bytes: number;
}

const ggml = (id: string, label: string, bytes: number): WhisperModel => ({ id, label, url: `${WHISPER_CPP_MODELS}${id}.bin`, bytes });

// The multilingual models a phone can run, quantized (whisper.cpp's q5 files are a third of the
// f16 ones, with little loss): smallest first. The owner speaks Indonesian, so none is English-only.
export const WHISPER_MODELS: WhisperModel[] = [
  ggml("ggml-tiny-q5_1", "Tiny", 32_152_673),
  ggml("ggml-base-q5_1", "Base", 59_707_625),
  ggml("ggml-small-q5_1", "Small", 190_085_487),
  ggml("ggml-medium-q5_0", "Medium", 539_212_467),
  ggml("ggml-large-v3-turbo-q5_0", "Large v3 Turbo", 574_041_195),
];

// Small: the smallest whose Indonesian is good enough to cut clips by (Tiny and Base garble it),
// at 190 MB. Medium and Large v3 Turbo (the server's model) hear better but are three times the size
// and several times slower on a phone's CPU, where whisper.cpp runs.
export const DEFAULT_WHISPER_MODEL = "ggml-small-q5_1";

// Silero VAD for whisper.cpp (the server runs Silero's ONNX model through onnxruntime).
export const VAD_MODEL: WhisperModel = {
  id: "ggml-silero-v6.2.0",
  label: "Silero VAD",
  url: `${WHISPER_VAD_MODELS}ggml-silero-v6.2.0.bin`,
  bytes: 885_098,
};

// The model a Whisper model's name stands for on the phone: one of WHISPER_MODELS by its id, or a
// name as the server's WHISPER_MODEL gives one ("mlx-community/whisper-large-v3-turbo",
// "deepdml/faster-whisper-large-v3-turbo-ct2", "small", "openai/whisper-base") by its size. Null for
// a name that is none of them (an English-only model, a size the phone doesn't offer).
export function whisperModelFor(name: string | null | undefined): WhisperModel | null {
  if (!name) return null;
  const exact = WHISPER_MODELS.find((model) => model.id === name);
  if (exact) return exact;
  const size = name
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/^(ggml-|faster-whisper-|distil-whisper-|whisper-)/, "")
    .replace(/(-q\d_\d|-ct2|-mlx|-int8|-fp16|-f16|\.bin)+$/g, "");
  const sizes: Record<string, string> = {
    tiny: "ggml-tiny-q5_1",
    base: "ggml-base-q5_1",
    small: "ggml-small-q5_1",
    medium: "ggml-medium-q5_0",
    "large-v3-turbo": "ggml-large-v3-turbo-q5_0",
    turbo: "ggml-large-v3-turbo-q5_0",
  };
  return WHISPER_MODELS.find((model) => model.id === sizes[size]) ?? null;
}

// The model to transcribe with: the saved one, else the default.
export const whisperModel = (saved: string | null | undefined): WhisperModel => whisperModelFor(saved) ?? whisperModelFor(DEFAULT_WHISPER_MODEL)!;

// What to do with a model's `.part` file of `size` bytes (none: null) before downloading it: it is
// whole (check it and install it), it can be taken up where it stopped (an HTTP Range request), or it
// must start over (it is longer than the model).
export function partAction(size: number | null, expected: number): "whole" | "resume" | "start" {
  if (size === null || size <= 0 || size > expected) return "start";
  return size === expected ? "whole" : "resume";
}

// ---- Language ----

// The languages whisper.cpp knows, by its codes.
const WHISPER_LANGUAGES = new Set(
  (
    "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te " +
    "fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps " +
    "tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue"
  ).split(" "),
);

// Codes a Job may carry (BCP 47) that whisper.cpp names otherwise.
const LANGUAGE_ALIASES: Record<string, string> = { jv: "jw", fil: "tl", iw: "he", in: "id", nb: "no", ji: "yi" };

// The language whisper.cpp is told for a Job's `language` ("id", "pt-BR"): its primary subtag as
// whisper.cpp names it, or "auto" to detect it ("auto", empty, or a language Whisper doesn't know).
export function whisperLanguage(language: string | null | undefined): string {
  const primary = (language ?? "").trim().toLowerCase().split(/[-_]/)[0];
  if (!primary || primary === "auto") return "auto";
  const code = LANGUAGE_ALIASES[primary] ?? primary;
  return WHISPER_LANGUAGES.has(code) ? code : "auto";
}

// ---- What Whisper hears, as Words ----

// A piece of whisper.cpp's result with `maxLen: 1` and `tokenTimestamps: true`: one token and its
// times in centiseconds (whisper.cpp's units) on the audio it was given.
export interface WhisperPiece {
  text: string;
  t0: number;
  t1: number;
}

// whisper.cpp's markers for what isn't speech ("[BLANK_AUDIO]", "[MUSIC]"), which faster-whisper
// doesn't give as words.
const MARKER = /^\[[A-Z_ ]+\]$/;

const round3 = (seconds: number) => Math.round(seconds * 1000) / 1000;

// The Words of whisper.cpp's token pieces, in seconds on the audio it heard. A token that starts with
// a space starts a Word; one without continues the Word before it ("mem" "buat" → "membuat",
// "main" "-main" → "main-main", "kok" "?" → "kok?"), as whisper.cpp's split_on_word and
// faster-whisper's word timestamps join them. A Word spans its first token's start to its last's end.
export function wordsOfPieces(pieces: WhisperPiece[]): Word[] {
  const words: Word[] = [];
  let current: Word | null = null;
  for (const piece of pieces) {
    const text = piece.text.trim();
    if (!text) continue;
    const start = piece.t0 / 100;
    const end = Math.max(piece.t1, piece.t0) / 100;
    if (current && !/^\s/.test(piece.text)) {
      current.text += text;
      current.end = Math.max(current.end, end);
      continue;
    }
    current = { text, start, end };
    words.push(current);
  }
  return words.filter((word) => !MARKER.test(word.text)).map((word) => ({ text: word.text, start: round3(word.start), end: round3(word.end) }));
}

// Words with Whisper's times on the joined speech mapped back onto the media (whisper_worker.restore):
// `speech` are the sample ranges of the chunk that were joined, `offset` the chunk's start in
// seconds. Both ends of a Word are placed in the speech range that holds its midpoint.
export function restore(words: Word[], speech: [number, number][], offset: number): Word[] {
  if (!speech.length) return [];
  const joinedStarts: number[] = [];
  let total = 0;
  for (const [begin, end] of speech) {
    joinedStarts.push(total / SAMPLE_RATE);
    total += end - begin;
  }
  const place = (seconds: number, i: number) => {
    const begin = speech[i][0] / SAMPLE_RATE;
    const end = speech[i][1] / SAMPLE_RATE;
    return round3(offset + Math.min(Math.max(begin + seconds - joinedStarts[i], begin), end));
  };
  return words.map((word) => {
    const middle = (word.start + word.end) / 2;
    let i = 0;
    while (i + 1 < joinedStarts.length && joinedStarts[i + 1] <= middle) i++;
    return { text: word.text, start: place(word.start, i), end: place(word.end, i) };
  });
}

// A new line after a Word that ends a sentence, or before one that follows a pause this long, or once
// a line has this many Words. (whisper.cpp splits its segments per token with `maxLen: 1`, so its own
// lines are lost; these stand in for faster-whisper's segments, which are shown, not timed by.)
const SENTENCE_END = /[.?!…。？！]["')\]]*$/;
export const LINE_PAUSE_SECS = 1.0;
export const MAX_LINE_WORDS = 30;

// The Transcript's lines (Segments) of its Words.
export function linesOf(words: Word[]): Segment[] {
  const lines: Segment[] = [];
  let line: Word[] = [];
  const close = () => {
    if (line.length) lines.push({ text: line.map((word) => word.text).join(" "), start: line[0].start, end: line[line.length - 1].end });
    line = [];
  };
  for (const word of words) {
    const previous = line[line.length - 1];
    if (previous && (word.start - previous.end >= LINE_PAUSE_SECS || line.length >= MAX_LINE_WORDS)) close();
    line.push(word);
    if (SENTENCE_END.test(word.text)) close();
  }
  close();
  return lines;
}

// A `source = whisper` Transcript of the Words heard in each chunk, in order (Pipeline._transcribe_locally).
export function transcriptOf(language: string, parts: Word[][]): Transcript {
  const words = parts.flat();
  return { language, source: "whisper", words, segments: linesOf(words) };
}

// ---- Speech and pauses (audio.py's SileroVad.speech, chunks and pause_near) ----

// A chunk is about this long; its cut is the middle of the pause nearest to it within the search
// (TranscriptionTuning.chunk_secs, cut_search_secs).
export const CHUNK_SECS = 300;
export const CUT_SEARCH_SECS = 30;
// A chunk ends in the middle of a pause at least this long.
export const MIN_PAUSE_SECS = 0.3;

// whisper.cpp's VAD options (whisper.rn's VadOptions). Silences of 2 s or more are cut out of what
// Whisper hears, 0.4 s kept either side (whisper_worker.py's VAD_* constants); a pause between chunks
// is any silence of MIN_PAUSE_SECS. No longest speech: the server's VAD has none.
export const VAD_SPEECH = { threshold: 0.5, minSpeechDurationMs: 250, minSilenceDurationMs: 2000, speechPadMs: 400, maxSpeechDurationS: 200_000 };
export const VAD_PAUSES = { threshold: 0.5, minSpeechDurationMs: 0, minSilenceDurationMs: MIN_PAUSE_SECS * 1000, speechPadMs: 0, maxSpeechDurationS: 200_000 };

// whisper.cpp's speech segments (centiseconds) as sample ranges within `length` samples, in order,
// those that touch merged.
export function speechRanges(segments: { t0: number; t1: number }[], length: number): [number, number][] {
  const ranges: [number, number][] = [];
  const sorted = [...segments].sort((a, b) => a.t0 - b.t0);
  for (const segment of sorted) {
    const begin = Math.max(0, Math.min(length, Math.round((segment.t0 / 100) * SAMPLE_RATE)));
    const end = Math.max(begin, Math.min(length, Math.round((segment.t1 / 100) * SAMPLE_RATE)));
    if (end <= begin) continue;
    const last = ranges[ranges.length - 1];
    if (last && begin <= last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([begin, end]);
  }
  return ranges;
}

// Whether a chunk starting at `start` seconds leaves more than one chunk's worth after it, so that a
// cut is looked for (audio.chunks).
export const needsCut = (start: number, duration: number) => duration - start > CHUNK_SECS + CUT_SEARCH_SECS;

// The window of audio a cut near `target` is looked for in, in seconds.
export const searchWindow = (target: number): [number, number] => [Math.max(target - CUT_SEARCH_SECS, 0), target + CUT_SEARCH_SECS];

// The middle of the pause nearest to `target` seconds, from the speech found in a window of `length`
// samples that starts at `offset` seconds; `target` itself when there's no pause (audio.pause_near).
export function pauseNear(speech: [number, number][], length: number, offset: number, target: number): number {
  const edges = [0, ...speech.flat(), length];
  let best: number | null = null;
  for (let i = 0; i + 1 < edges.length; i += 2) {
    const [begin, end] = [edges[i], edges[i + 1]];
    if (end - begin < MIN_PAUSE_SECS * SAMPLE_RATE) continue;
    const middle = offset + (begin + end) / 2 / SAMPLE_RATE;
    if (best === null || Math.abs(middle - target) < Math.abs(best - target)) best = middle;
  }
  return round3(best ?? target);
}

// ---- What the Job says ----

// While Whisper's model downloads (Pipeline._transcribe_locally's `downloading`).
export function downloadMessage(arrived: number, total: number | null): string {
  const soFar = total ? `${(arrived / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB` : `${(arrived / 1e6).toFixed(0)} MB`;
  return `Downloading the Whisper model, the first time only: ${soFar}.`;
}

export const downloadProgress = (arrived: number, total: number | null) => (total ? Math.round((1000 * arrived) / total) / 10 : 0);

export const DECODING_MESSAGE = "Reading the episode's sound for Whisper.";

// While it transcribes: why it is transcribed here, and what the phone needs meanwhile.
export function transcribingMessage(reason: string): string {
  return `Transcribing the whole episode on the phone (${reason}). It carries on with the screen off (see the notification); on a phone it can take longer than the episode itself.`;
}

// The Job's progress, in percent with one decimal, at `fraction` of the chunk from `start` to `end`
// seconds of an episode of `duration`.
export function chunkProgress(start: number, end: number, fraction: number, duration: number): number {
  if (duration <= 0) return 0;
  const at = start + Math.min(Math.max(fraction, 0), 1) * (end - start);
  return Math.round((1000 * at) / duration) / 10;
}

// ---- Media Words' files (media_words.py) ----

// The item's Words file in `language` with `model`, in its folder `<id>.words`.
export const mediaWordsName = (language: string, model: string) => `${language}-${model.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`;
export const mediaWordsFailureName = (language: string, model: string) => mediaWordsName(language, model).replace(/\.json$/, ".failed.json");
