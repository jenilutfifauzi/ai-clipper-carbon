// The speech engines a Narration is read by (backend/app/voices.py; GLOSSARY.md, Narration and Voice),
// behind one small interface, and the cloud engines the phone offers: Gemini TTS whenever the Gemini
// key is set in Pengaturan, an OpenAI-compatible /audio/speech service when its base URL, key and model
// are, ElevenLabs when its key is. Kokoro, on the phone, is stores/kokoro.ts. Pure (the network and the
// WAV writer are handed in), so node's tests run it.
//
// An engine names itself, says whether it is ready, lists its Voices, says whether it takes a Style and
// a Speed, and reads one sentence into a mono 16-bit WAV (narration.py's `_write_wav`), answering its
// length in seconds. The server's engines answer the samples and the runner writes them; here the
// engine writes them, so that Kokoro's samples needn't cross from its native module. Where the server's
// messages say to fix a key in .env and restart, these say Pengaturan, where the phone keeps it.

import { pyRepr } from "./libraryValidation.ts";

export const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
export const ELEVENLABS_API = "https://api.elevenlabs.io/v1";
// A sentence is short; Gemini can still take a while to start speaking under load.
const TIMEOUT_SECS = 60;
// The longest Retry-After waited before a sentence's retry.
export const MAX_RETRY_AFTER_SECS = 30.0;
const GEMINI_RATE = 24_000;
const RATE = /rate=(\d+)/;
const OPENAI_PCM_RATE = 24_000;
const ELEVENLABS_RATE = 24_000;
// How long the account's ElevenLabs Voices are kept, and a failure to list them remembered.
const ELEVENLABS_VOICES_SECS = 600.0;
const ELEVENLABS_RETRY_SECS = 30.0;
const VOICES_TIMEOUT_SECS = 10;
// OpenAI's speech models that take `instructions` (a Style): gpt-4o-mini-tts and its kind, not tts-1.
const INSTRUCTED_MODEL = /^gpt-.*tts/i;

// config.py's defaults.
export const DEFAULT_TTS_GEMINI_MODEL = "gemini-3.8-flash-lite-tts";
export const DEFAULT_ELEVENLABS_MODEL = "eleven_multilingual_v2";

export interface Voice {
  id: string;
  // What the Voice list shows: its name, and a detail line such as "Firm · female".
  name: string;
  detail: string;
  // The language it speaks, as a Job's language is written; null for one that reads any.
  language: string | null;
}

// One read sentence: mono 16-bit samples at `rate` Hz.
export interface Pcm {
  samples: Int16Array;
  rate: number;
}

export const pcmSecs = (pcm: Pcm): number => pcm.samples.length / pcm.rate;

// An engine couldn't read a sentence; its message names the engine and what to fix.
export class SpeechError extends Error {}

// A cancel heard mid-way: what was being done stops there.
export class Cancelled extends Error {
  constructor() {
    super("Cancelled");
  }
}

// A failure a retry may get past (a rate limit, a server error, the network): after `retryAfter`
// seconds when the service said so.
export class TransientSpeechError extends SpeechError {
  readonly retryAfter: number | null;

  constructor(message: string, retryAfter: number | null = null) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

export interface VoiceEngine {
  // Its id in requests ("gemini"), its label in the engine picker ("Gemini"), the service the words are
  // sent to ("Gemini", null for one on the phone), and whether it runs on the phone.
  readonly id: string;
  readonly label: string;
  readonly service: string | null;
  readonly local: boolean;
  // Whether it takes a Style line, and a Speed of its own (else the runner retimes what it reads at 1×).
  readonly takesStyle: boolean;
  readonly takesSpeed: boolean;
  // The Speeds it reads natively, when it takesSpeed.
  readonly speedRange: [number, number];
  ready(): Promise<boolean>;
  // Make it ready to read at once (Kokoro loads its model; a cloud engine does nothing). SpeechError
  // when it can't.
  load(): Promise<void>;
  voices(): Promise<Voice[]>;
  // `text`, one sentence, read by Voice `voice` (at `speed`, asked only of an engine that takesSpeed)
  // into a mono 16-bit WAV at `wav` (a path): its length in seconds. SpeechError (or
  // TransientSpeechError) when it fails.
  read(text: string, voice: string, style: string | null, speed: number, wav: string): Promise<number>;
}

// The settings the cloud engines read (config.py's Settings: GEMINI_API_KEY, TTS_*, ELEVENLABS_*),
// from Pengaturan on the phone.
export interface TtsSettings {
  gemini_api_key: string | null;
  tts_gemini_model: string;
  tts_base_url: string | null;
  tts_api_key: string | null;
  tts_model: string | null;
  tts_voices: string[];
  tts_style: boolean | null;
  elevenlabs_api_key: string | null;
  elevenlabs_model: string;
}

// What the cloud engines run on: `fetch`, the clock (seconds, for ElevenLabs' cached Voices) and the
// WAV writer.
export interface SpeechDeps {
  fetch: typeof fetch;
  now: () => number;
  writeWav: (path: string, pcm: Pcm) => void;
}

// ---- Python's text rules ----

// str.isspace's characters (Python's `\s` and strip()): JavaScript's `\s` differs at \x1c-\x1f, \x85
// and ﻿.
export const PY_SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");

// str.strip() with no argument.
export const pyStrip = (text: string): string => text.replace(STRIP, "");

// str.strip(chars).
export function stripChars(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text[start])) start++;
  while (end > start && chars.includes(text[end - 1])) end--;
  return text.slice(start, end);
}

// str.capitalize(): its first character upper-cased, the rest lower-cased.
const capitalize = (text: string): string => {
  const [first = "", ...rest] = [...text];
  return first.toUpperCase() + rest.join("").toLowerCase();
};

// `text[:n]`, by characters (code points), as Python slices.
const firstChars = (text: string, n: number): string => [...text].slice(0, n).join("");

// float(text), or null where Python's float() raises: a number, "inf", "nan" or with underscores
// between digits, padded with whitespace.
export function pyFloatOf(text: string): number | null {
  const trimmed = pyStrip(text);
  if (/^[+-]?(inf|infinity)$/i.test(trimmed)) return trimmed.startsWith("-") ? -Infinity : Infinity;
  if (/^[+-]?nan$/i.test(trimmed)) return NaN;
  const digits = "\\d(?:_?\\d)*";
  const pattern = new RegExp(`^[+-]?(?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:[eE][+-]?${digits})?$`);
  return pattern.test(trimmed) ? Number(trimmed.replace(/_/g, "")) : null;
}

// A language's first part, lower-cased: "pt-BR" is "pt", "EN" is "en", none is "".
export const primaryLanguage = (language: string | null | undefined): string => (language ?? "").split("-")[0].toLowerCase();

// ---- Answers ----

// What an HTTP answer has of what the errors read: its status, reason, headers and text.
interface Answer {
  status: number;
  reason: string;
  retryAfter: string | null;
  text: string;
}

// httpx's reason phrases, for an answer whose own is empty (as React Native's often is).
const REASONS: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found",
  405: "Method Not Allowed", 408: "Request Timeout", 409: "Conflict", 413: "Request Entity Too Large",
  415: "Unsupported Media Type", 422: "Unprocessable Entity", 429: "Too Many Requests",
  500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

async function answerOf(response: Response): Promise<Answer> {
  return {
    status: response.status,
    reason: response.statusText || REASONS[response.status] || "",
    retryAfter: response.headers.get("retry-after"),
    text: await response.text(),
  };
}

// A JSON answer's value at `path`, or undefined where Python's `response.json()[…][…]` raises
// (ValueError, KeyError, TypeError).
function jsonAt(text: string, ...path: string[]): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  for (const key of path) {
    if (value === null || typeof value !== "object" || Array.isArray(value) || !(key in value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

// str() of a JSON value, as Python prints it: None, True, a string as it is.
function pyText(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return typeof value === "string" ? value : JSON.stringify(value);
}

// `response.json()["error"]["message"]`, else `response.text[:200] or response.reason_phrase`.
function errorMessage(answer: Answer): string {
  const message = jsonAt(answer.text, "error", "message");
  return message === undefined ? firstChars(answer.text, 200) || answer.reason : pyText(message);
}

// The answer's Retry-After in seconds, at most MAX_RETRY_AFTER_SECS; null without one, or with one that
// isn't a wait (a date, negative, infinite or not a number).
export function retryAfter(header: string | null): number | null {
  if (header === null) return null;
  const secs = pyFloatOf(header);
  if (secs === null) return null;
  return Number.isFinite(secs) && secs >= 0 ? Math.min(secs, MAX_RETRY_AFTER_SECS) : null;
}

// Little-endian 16-bit samples of `bytes`, an odd last byte (a cut answer) dropped.
export function int16le(bytes: Uint8Array): Int16Array {
  const count = Math.floor(bytes.length / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true);
  return samples;
}

function base64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// round() of a float: ties to even.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

// The mono PCM in a 16-bit WAV file, its channels averaged. A streamed file's sizes may be unknown
// (0xFFFFFFFF), so the data chunk is read to the end of what was sent, whatever its size says.
export function wavPcm(data: Uint8Array, name: string): Pcm {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let rate: number | null = null;
  let channels: number | null = null;
  let bits: number | null = null;
  let at = 12;
  while (at + 8 <= data.length) {
    const chunk = String.fromCharCode(...data.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (chunk === "fmt ") {
      if (body + 16 > data.length) throw new Error("unpack_from requires a buffer of at least 16 bytes");
      channels = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (chunk === "data") {
      if (rate === null || channels === null) break;
      if (bits !== 16) throw new SpeechError(`${name} gave ${bits}-bit WAV audio; only 16-bit is read`);
      let frames = data.subarray(body, body + Math.min(size, data.length - body));
      frames = frames.subarray(0, Math.floor(frames.length / (2 * channels)) * (2 * channels));
      const samples = int16le(frames);
      if (channels <= 1) return { samples, rate };
      const mono = new Int16Array(samples.length / channels);
      for (let i = 0; i < mono.length; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += samples[i * channels + c];
        mono[i] = roundHalfEven(sum / channels);
      }
      return { samples: mono, rate };
    }
    at = body + size + (size & 1);
  }
  throw new SpeechError(`${name} gave a WAV file without audio`);
}

// `pcm` as a mono 16-bit PCM WAV file, as Python's wave module writes one.
export function wavBytes(pcm: Pcm): Uint8Array {
  const dataBytes = pcm.samples.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => [...text].forEach((char, i) => (bytes[at + i] = char.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, pcm.rate, true);
  view.setUint32(28, pcm.rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.samples.length; i++) view.setInt16(44 + i * 2, pcm.samples[i], true);
  return bytes;
}

// A request with a timeout: the answer, or TransientSpeechError("Couldn't reach {name}: …") when it
// can't be sent or answered in time (httpx's TransportError).
async function send(deps: SpeechDeps, name: string, url: string, init: RequestInit, timeoutSecs: number): Promise<Response> {
  const aborter = new AbortController();
  const timer = setTimeout(() => aborter.abort(), timeoutSecs * 1000);
  try {
    return await deps.fetch(url, { ...init, signal: aborter.signal });
  } catch (error) {
    const reason = aborter.signal.aborted ? "timed out" : error instanceof Error ? error.message : String(error);
    throw new TransientSpeechError(`Couldn't reach ${name}: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
}

// The whole body of an answer, its waiting cut off as the request's is.
async function bodyBytes(response: Response, name: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new TransientSpeechError(`Couldn't reach ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- Gemini ----

// Gemini TTS's prebuilt Voices, each named for its character in Google's list. They are multilingual
// and read the script's language.
const GEMINI_VOICE_LIST: [string, string, string][] = [
  ["Zephyr", "Bright", "female"],
  ["Puck", "Upbeat", "male"],
  ["Charon", "Informative", "male"],
  ["Kore", "Firm", "female"],
  ["Fenrir", "Excitable", "male"],
  ["Leda", "Youthful", "female"],
  ["Orus", "Firm", "male"],
  ["Aoede", "Breezy", "female"],
  ["Callirrhoe", "Easy-going", "female"],
  ["Autonoe", "Bright", "female"],
  ["Enceladus", "Breathy", "male"],
  ["Iapetus", "Clear", "male"],
  ["Umbriel", "Easy-going", "male"],
  ["Algieba", "Smooth", "male"],
  ["Despina", "Smooth", "female"],
  ["Erinome", "Clear", "female"],
  ["Algenib", "Gravelly", "male"],
  ["Rasalgethi", "Informative", "male"],
  ["Laomedeia", "Upbeat", "female"],
  ["Achernar", "Soft", "female"],
  ["Alnilam", "Firm", "male"],
  ["Schedar", "Even", "male"],
  ["Gacrux", "Mature", "female"],
  ["Pulcherrima", "Forward", "female"],
  ["Achird", "Friendly", "male"],
  ["Zubenelgenubi", "Casual", "male"],
  ["Vindemiatrix", "Gentle", "female"],
  ["Sadachbia", "Lively", "male"],
  ["Sadaltager", "Knowledgeable", "male"],
  ["Sulafat", "Warm", "female"],
];
export const GEMINI_VOICES: Voice[] = GEMINI_VOICE_LIST.map(([name, character, gender]) => ({ id: name, name, detail: `${character} · ${gender}`, language: null }));

// The generateContent body Gemini TTS is sent for a sentence: a Style goes before it as the read's
// instruction ("warm, unhurried: …").
export function geminiBody(text: string, voice: string, style: string | null): unknown {
  const prompt = style && pyStrip(style) ? `${pyStrip(style)}: ${text}` : text;
  return {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  };
}

// Gemini's failure: a key that isn't valid is a 400 (INVALID_ARGUMENT), one without access a 401 or 403.
export function geminiError(answer: Answer): SpeechError {
  const message = errorMessage(answer);
  const code = answer.status;
  if (code === 401 || code === 403 || (code === 400 && message.includes("API key"))) {
    return new SpeechError(`Gemini TTS refused GEMINI_API_KEY: check the key in Pengaturan (${message})`);
  }
  if (code === 429 || code >= 500) return new TransientSpeechError(`Gemini TTS is busy (${code}): ${message}`, retryAfter(answer.retryAfter));
  return new SpeechError(`Gemini TTS failed (${code}): ${message}`);
}

type Json = Record<string, unknown>;
const objectOf = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
// `value or []` for a list.
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

// The PCM in a generateContent answer: every inline audio part, one after another.
export function geminiAudio(answer: unknown): Pcm {
  const candidates = listOf(objectOf(answer).candidates);
  const parts = candidates.flatMap((candidate) =>
    listOf(objectOf(objectOf(candidate).content).parts)
      .map(objectOf)
      .filter((part) => "inlineData" in part)
      .map((part) => objectOf(part.inlineData)),
  );
  if (!parts.length) {
    const finish = candidates.length ? objectOf(candidates[0]).finishReason : undefined;
    throw new SpeechError(`Gemini TTS gave no audio for a sentence (${finish ? pyText(finish) : "no answer"})`);
  }
  const rate = RATE.exec(typeof parts[0].mimeType === "string" ? parts[0].mimeType : "");
  const chunks = parts.map((part) => base64Bytes(String(part.data)));
  const data = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return { samples: int16le(data), rate: rate ? Number(rate[1]) : GEMINI_RATE };
}

// Gemini TTS through generateContent's REST API, with AUDIO as the response modality and a prebuilt
// Voice. Speed isn't native to it: it reads at 1×, and the runner retimes it.
export class GeminiSpeech implements VoiceEngine {
  readonly id = "gemini";
  readonly label = "Gemini";
  readonly service = "Gemini";
  readonly local = false;
  readonly takesStyle = true;
  readonly takesSpeed = false;
  readonly speedRange: [number, number] = [1.0, 1.0];

  private settings: TtsSettings;
  private deps: SpeechDeps;

  constructor(settings: TtsSettings, deps: SpeechDeps) {
    this.settings = settings;
    this.deps = deps;
  }

  async ready(): Promise<boolean> {
    return Boolean(this.settings.gemini_api_key);
  }

  async load(): Promise<void> {}

  async voices(): Promise<Voice[]> {
    return GEMINI_VOICES;
  }

  async read(text: string, voice: string, style: string | null, _speed: number, wav: string): Promise<number> {
    const url = `${GEMINI_API}/models/${this.settings.tts_gemini_model}:generateContent`;
    const response = await send(this.deps, "Gemini TTS", url, {
      method: "POST",
      headers: { "x-goog-api-key": this.settings.gemini_api_key ?? "", "Content-Type": "application/json" },
      body: JSON.stringify(geminiBody(text, voice, style)),
    }, TIMEOUT_SECS);
    if (response.status !== 200) throw geminiError(await answerOf(response));
    const pcm = geminiAudio(JSON.parse(new TextDecoder().decode(await bodyBytes(response, "Gemini TTS"))));
    this.deps.writeWav(wav, pcm);
    return pcmSecs(pcm);
  }
}

// ---- OpenAI-compatible ----

// OpenAI's standard Voices, with the character OpenAI's voice gallery gives each. TTS_VOICES replaces
// the list.
const OPENAI_VOICE_LIST: [string, string][] = [
  ["alloy", "Neutral, balanced"],
  ["ash", "Warm, clear"],
  ["ballad", "Soft, melodic"],
  ["coral", "Bright, friendly"],
  ["echo", "Calm, even"],
  ["fable", "Expressive, storytelling"],
  ["nova", "Bright, youthful"],
  ["onyx", "Deep, steady"],
  ["sage", "Calm, thoughtful"],
  ["shimmer", "Clear, light"],
  ["verse", "Versatile, lively"],
  ["marin", "Natural, smooth"],
  ["cedar", "Natural, grounded"],
];
export const OPENAI_VOICES: Voice[] = OPENAI_VOICE_LIST.map(([id, detail]) => ({ id, name: capitalize(id), detail, language: null }));
export const OPENAI_HOST = "api.openai.com";

// urlsplit(url).hostname: the host, lower-cased, without user, port or IPv6 brackets; null without one.
export function hostname(url: string): string | null {
  const match = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\/([^/?#]*)/.exec(url);
  if (!match) return null;
  const authority = match[1].slice(match[1].lastIndexOf("@") + 1);
  const host = authority.startsWith("[") ? authority.slice(1, authority.includes("]") ? authority.indexOf("]") : undefined) : authority.split(":")[0];
  return host ? host.toLowerCase() : null;
}

// An OpenAI-compatible speech service: POST {TTS_BASE_URL}/audio/speech with the model, the Voice and
// the sentence, answered as WAV, decoded by its header; a raw "pcm" answer is read as OpenAI's, 24 kHz.
// Its service is OpenAI, or the base URL's host. Speed goes in its `speed` field (left out at 1×); a
// Style in `instructions`, when it takes one: TTS_STYLE, else whether the model takes instructions.
export class OpenAiSpeech implements VoiceEngine {
  readonly id = "openai";
  readonly local = false;
  readonly takesSpeed = true;
  readonly speedRange: [number, number] = [0.25, 4.0];
  readonly service: string;
  readonly label: string;
  readonly takesStyle: boolean;
  private name: string;

  private settings: TtsSettings;
  private deps: SpeechDeps;

  constructor(settings: TtsSettings, deps: SpeechDeps) {
    this.settings = settings;
    this.deps = deps;
    const host = hostname(settings.tts_base_url ?? "") || settings.tts_base_url || "OpenAI-compatible";
    this.service = host === OPENAI_HOST ? "OpenAI" : host;
    this.label = this.service;
    this.name = `${this.service} TTS`;
    const instructed = INSTRUCTED_MODEL.test(settings.tts_model ?? "");
    this.takesStyle = settings.tts_style === null ? instructed : settings.tts_style;
  }

  async ready(): Promise<boolean> {
    return this.readyNow();
  }

  readyNow(): boolean {
    return Boolean(this.settings.tts_base_url && this.settings.tts_api_key && this.settings.tts_model);
  }

  async load(): Promise<void> {}

  async voices(): Promise<Voice[]> {
    if (this.settings.tts_voices.length) return this.settings.tts_voices.map((voice) => ({ id: voice, name: voice, detail: "", language: null }));
    return OPENAI_VOICES;
  }

  body(text: string, voice: string, style: string | null, speed: number): Record<string, unknown> {
    const body: Record<string, unknown> = { model: this.settings.tts_model, input: text, voice, response_format: "wav" };
    if (this.takesStyle && style && pyStrip(style)) body.instructions = pyStrip(style);
    if (speed !== 1) body.speed = speed;
    return body;
  }

  async read(text: string, voice: string, style: string | null, speed: number, wav: string): Promise<number> {
    const response = await send(this.deps, this.name, `${this.settings.tts_base_url}/audio/speech`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.settings.tts_api_key ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify(this.body(text, voice, style, speed)),
    }, TIMEOUT_SECS);
    if (response.status !== 200) throw this.error(await answerOf(response));
    const kind = response.headers.get("content-type") ?? "";
    const pcm = this.decode(await bodyBytes(response, this.name), kind);
    this.deps.writeWav(wav, pcm);
    return pcmSecs(pcm);
  }

  decode(data: Uint8Array, kind: string): Pcm {
    if (String.fromCharCode(...data.subarray(0, 4)) === "RIFF") return wavPcm(data, this.name);
    if (kind.includes("pcm") || kind.includes("L16")) {
      const rate = RATE.exec(kind);
      return { samples: int16le(data), rate: rate ? Number(rate[1]) : OPENAI_PCM_RATE };
    }
    throw new SpeechError(`${this.name} gave audio that isn't WAV (${kind || "no content type"})`);
  }

  error(answer: Answer): SpeechError {
    const message = errorMessage(answer);
    const code = answer.status;
    if (code === 401 || code === 403) return new SpeechError(`${this.name} refused TTS_API_KEY: check the key in Pengaturan (${message})`);
    if (code === 429 || code >= 500) return new TransientSpeechError(`${this.name} is busy (${code}): ${message}`, retryAfter(answer.retryAfter));
    return new SpeechError(`${this.name} failed (${code}): ${message}`);
  }
}

// ---- ElevenLabs ----

// An account's Voice, its detail its gender, accent and kind ("Female · American · premade"). They are
// multilingual: each reads any language.
export function elevenlabsVoice(voice: Json): Voice {
  const labels = objectOf(voice.labels);
  const detail = [
    ...["gender", "accent"].filter((key) => labels[key]).map((key) => capitalize(pyStrip(pyText(labels[key])))),
    typeof voice.category === "string" ? voice.category : voice.category ? pyText(voice.category) : "",
  ].join(" · ");
  const id = String(voice.voice_id);
  const [first = "", ...rest] = [...detail];
  return { id, name: voice.name ? String(voice.name) : id, detail: stripChars(first.toUpperCase() + rest.join(""), " ·"), language: null };
}

// ElevenLabs' failure: its detail is {"status", "message"}, or a list of what a request lacked (422).
export function elevenlabsError(answer: Answer): SpeechError {
  const detail = jsonAt(answer.text, "detail");
  const isDict = detail !== null && typeof detail === "object" && !Array.isArray(detail);
  const status = isDict ? (detail as Json).status : undefined;
  let message: string;
  if (isDict) {
    const said = (detail as Json).message;
    message = said ? pyText(said) : status ? pyText(status) : answer.reason;
  } else if (Array.isArray(detail)) {
    message = detail.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? pyText("msg" in item ? (item as Json).msg : item) : pyText(item))).join("; ");
  } else {
    message = detail ? pyText(detail) : firstChars(answer.text, 200) || answer.reason;
  }
  const code = answer.status;
  if (status === "quota_exceeded") return new SpeechError(`ElevenLabs is out of credits: ${message}`);
  if (code === 401 || code === 403) return new SpeechError(`ElevenLabs refused ELEVENLABS_API_KEY: check the key in Pengaturan (${message})`);
  if (code === 429 || code >= 500) return new TransientSpeechError(`ElevenLabs is busy (${code}): ${message}`, retryAfter(answer.retryAfter));
  return new SpeechError(`ElevenLabs failed (${code}): ${message}`);
}

// The account's Voices as last listed, by key: kept across requests, as the server's one engine keeps
// them across its life.
const elevenlabsListings = new Map<string, { voices: Voice[]; listedAt: number; failedAt: number; listing: Promise<Voice[]> | null }>();

// ElevenLabs: POST {ELEVENLABS_API}/text-to-speech/{voice} with the sentence and the model, answered as
// raw 24 kHz PCM. Its Voices are the account's, asked of GET /voices and kept a while; it isn't ready
// while they can't be listed. Speed goes in voice_settings (left out at 1×), 0.7–1.2 being all
// ElevenLabs takes; it takes no Style.
export class ElevenLabsSpeech implements VoiceEngine {
  readonly id = "elevenlabs";
  readonly label = "ElevenLabs";
  readonly service = "ElevenLabs";
  readonly local = false;
  readonly takesStyle = false;
  readonly takesSpeed = true;
  readonly speedRange: [number, number] = [0.7, 1.2];

  private settings: TtsSettings;
  private deps: SpeechDeps;

  constructor(settings: TtsSettings, deps: SpeechDeps) {
    this.settings = settings;
    this.deps = deps;
  }

  async ready(): Promise<boolean> {
    return (await this.voices()).length > 0;
  }

  async load(): Promise<void> {}

  async voices(): Promise<Voice[]> {
    const key = this.settings.elevenlabs_api_key;
    if (!key) return [];
    let kept = elevenlabsListings.get(key);
    if (!kept) {
      kept = { voices: [], listedAt: -Infinity, failedAt: -Infinity, listing: null };
      elevenlabsListings.set(key, kept);
    }
    if (kept.listing) return kept.listing;
    const now = this.deps.now();
    if (now - kept.listedAt < ELEVENLABS_VOICES_SECS || now - kept.failedAt < ELEVENLABS_RETRY_SECS) return kept.voices;
    const listing = this.listVoices().then(
      (voices) => {
        kept.voices = voices;
        kept.listedAt = now;
        return voices;
      },
      (error: unknown) => {
        if (!(error instanceof SpeechError)) throw error;
        console.warn(`ElevenLabs isn't offered: ${error.message}`);
        kept.voices = [];
        kept.failedAt = now;
        return [];
      },
    );
    kept.listing = listing;
    try {
      return await listing;
    } finally {
      kept.listing = null;
    }
  }

  private async listVoices(): Promise<Voice[]> {
    const response = await send(this.deps, "ElevenLabs", `${ELEVENLABS_API}/voices`, { headers: this.headers() }, VOICES_TIMEOUT_SECS);
    if (response.status !== 200) throw elevenlabsError(await answerOf(response));
    let answer: unknown;
    try {
      answer = JSON.parse(await response.text());
    } catch (error) {
      throw new SpeechError(`ElevenLabs' Voices couldn't be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    return listOf(objectOf(answer).voices).map((voice) => elevenlabsVoice(objectOf(voice)));
  }

  body(text: string, speed: number): Record<string, unknown> {
    const body: Record<string, unknown> = { text, model_id: this.settings.elevenlabs_model };
    if (speed !== 1) body.voice_settings = { speed };
    return body;
  }

  async read(text: string, voice: string, _style: string | null, speed: number, wav: string): Promise<number> {
    const url = `${ELEVENLABS_API}/text-to-speech/${voice}?output_format=pcm_${ELEVENLABS_RATE}`;
    const response = await send(this.deps, "ElevenLabs", url, {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify(this.body(text, speed)),
    }, TIMEOUT_SECS);
    if (response.status !== 200) throw elevenlabsError(await answerOf(response));
    const pcm = { samples: int16le(await bodyBytes(response, "ElevenLabs")), rate: ELEVENLABS_RATE };
    this.deps.writeWav(wav, pcm);
    return pcmSecs(pcm);
  }

  private headers(): Record<string, string> {
    return { "xi-api-key": this.settings.elevenlabs_api_key ?? "" };
  }
}

// ---- The engines ----

// The cloud engines set up in Pengaturan, in the engine picker's order (voice_engines): Kokoro, on the
// phone, is added after them.
export function cloudEngines(settings: TtsSettings, deps: SpeechDeps): VoiceEngine[] {
  const engines: VoiceEngine[] = [];
  if (settings.gemini_api_key) engines.push(new GeminiSpeech(settings, deps));
  const openai = new OpenAiSpeech(settings, deps);
  if (openai.readyNow()) engines.push(openai);
  if (settings.elevenlabs_api_key) engines.push(new ElevenLabsSpeech(settings, deps));
  return engines;
}

// The engine a Job in `language` starts with: Indonesian (and any other language) the first ready
// cloud engine; English (by its first part) a ready local one, else the first ready cloud one. Null
// when none is ready. `ready` is each engine's readiness, in order.
export function defaultEngine(engines: VoiceEngine[], ready: boolean[], language: string | null): string | null {
  const readyOnes = engines.filter((_, i) => ready[i]);
  const cloud = readyOnes.filter((engine) => !engine.local);
  const local = readyOnes.filter((engine) => engine.local);
  const first = primaryLanguage(language) === "en" ? [...local, ...cloud] : [...cloud, ...local];
  return first.length ? first[0].id : null;
}

// ---- Kokoro's Voices (backend/app/kokoro.py) ----

// Kokoro v1.0's English speakers by their id in the model (its voices.bin), as sherpa-onnx numbers them:
// the name's prefix is the accent (a American, b British) and the gender (f, m).
const KOKORO_NAMES = [
  "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore",
  "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
  "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
  "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
  "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
];
export const KOKORO_VOICES: Map<string, number> = new Map(KOKORO_NAMES.map((name, sid) => [name, sid]));
const ACCENTS: Record<string, string> = { a: "American", b: "British" };
const GENDERS: Record<string, string> = { f: "female", m: "male" };

// "af_heart" as the Voice list shows it: "Heart", "American · female".
function kokoroVoice(name: string): Voice {
  const cut = name.indexOf("_");
  const prefix = name.slice(0, cut);
  const rest = name.slice(cut + 1);
  return { id: name, name: capitalize(rest), detail: `${ACCENTS[prefix[0]]} · ${GENDERS[prefix[1]]}`, language: "en" };
}

export const KOKORO_VOICE_LIST: Voice[] = KOKORO_NAMES.map(kokoroVoice);

// Kokoro has no Voice of that name.
export const noKokoroVoice = (voice: string) => new SpeechError(`Kokoro has no Voice ${pyRepr(voice)}`);
