// The Settings screen's AI and YouTube configuration (backend/app/settings_api.py, settings_store.py,
// config.py), kept on the phone. The API keys are kept by expo-secure-store (Android's Keystore), never
// in the data directory's JSON: settings.json holds only the provider, the models, the base URL and
// thinking. The YouTube cookies file is kept where the server keeps it (youtube/cookies.txt in the data
// directory), for the YouTube download to read. The settings answered never carry a key: only whether
// one is set. The phone also keeps which Whisper model transcribes (the server's WHISPER_MODEL, which
// its environment sets): `whisper_model` in settings.json, chosen among WHISPER_MODELS. And the speech
// services Narrations may be read by (config.py's TTS_BASE_URL, TTS_MODEL, TTS_API_KEY and
// ELEVENLABS_API_KEY, which the server's environment sets): their base URL and model in settings.json,
// their keys in the secure store; Gemini TTS reads with the Gemini key.

import * as SecureStore from "expo-secure-store";

import { HttpError } from "../http";
import { dataFile, readJson, removeFile, writeJson, ensureDir } from "../storage";
import { workerBusy } from "./libraryUses";
import { WHISPER_MODELS, whisperModel, type WhisperModel } from "./transcription";
import { DEFAULT_ELEVENLABS_MODEL, DEFAULT_TTS_GEMINI_MODEL, type TtsSettings } from "./voices";
import { transcriber } from "./whisper";

export const SETTINGS_FILE = "settings.json";
export const YOUTUBE_COOKIES = ["youtube", "cookies.txt"] as const;
export const MAX_COOKIE_BYTES = 2 * 1024 * 1024;

// config.py's defaults, which the environment would override on the server.
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_LLM_BASE_URL = "https://api.deepseek.com";
export const DEFAULT_LLM_MODEL = "deepseek-flash";

// The secure store's keys of the two secrets (letters, digits, ".", "-" and "_" only).
const GEMINI_KEY = "ai-clipper.gemini_api_key";
const LLM_KEY = "ai-clipper.llm_api_key";
const TTS_KEY = "ai-clipper.tts_api_key";
const ELEVENLABS_KEY = "ai-clipper.elevenlabs_api_key";

// What settings.json holds: SavedAppSettings without its keys.
interface Saved {
  llm_provider?: "gemini" | "openai";
  gemini_model?: string;
  llm_base_url?: string;
  llm_model?: string;
  llm_thinking?: boolean;
  whisper_model?: string;
  tts_base_url?: string | null;
  tts_model?: string | null;
}

// The settings in force: the saved ones over config.py's defaults, the keys included. Never answered.
export interface LlmSettings {
  llm_provider: "gemini" | "openai";
  gemini_model: string;
  gemini_api_key: string | null;
  llm_base_url: string;
  llm_model: string;
  llm_api_key: string | null;
  llm_thinking: boolean;
}

// settings_api.py's SettingsView.
export interface SettingsView {
  provider: "gemini" | "openai-compatible";
  model: string;
  base_url: string | null;
  thinking: boolean;
  api_key_configured: boolean;
  youtube_cookies_uploaded: boolean;
  // The phone's only: the Whisper model that transcribes, and those it can choose from.
  whisper_model: string;
  whisper_models: { id: string; label: string; size_bytes: number; downloaded: boolean }[];
  // The phone's only: the speech services Narrations may be read by (never their keys).
  voices: VoiceSettingsView;
}

export interface VoiceSettingsView {
  tts_base_url: string | null;
  tts_model: string | null;
  tts_api_key_configured: boolean;
  elevenlabs_api_key_configured: boolean;
}

const saved = (): Saved => readJson<Saved>(dataFile(SETTINGS_FILE)) ?? {};

// The LLM settings the Gemini calls are made with (selection, planner, agent): the key from the
// secure store.
export async function llmSettings(): Promise<LlmSettings> {
  const values = saved();
  return {
    llm_provider: values.llm_provider ?? "gemini",
    gemini_model: values.gemini_model ?? DEFAULT_GEMINI_MODEL,
    gemini_api_key: (await SecureStore.getItemAsync(GEMINI_KEY)) || null,
    llm_base_url: values.llm_base_url ?? DEFAULT_LLM_BASE_URL,
    llm_model: values.llm_model ?? DEFAULT_LLM_MODEL,
    llm_api_key: (await SecureStore.getItemAsync(LLM_KEY)) || null,
    llm_thinking: values.llm_thinking ?? false,
  };
}

// The settings the speech engines read (stores/voices.ts), the keys from the secure store. TTS_VOICES,
// TTS_STYLE, TTS_GEMINI_MODEL and ELEVENLABS_MODEL keep config.py's defaults on the phone.
export async function ttsSettings(): Promise<TtsSettings> {
  const values = saved();
  return {
    gemini_api_key: (await SecureStore.getItemAsync(GEMINI_KEY)) || null,
    tts_gemini_model: DEFAULT_TTS_GEMINI_MODEL,
    tts_base_url: values.tts_base_url || null,
    tts_api_key: (await SecureStore.getItemAsync(TTS_KEY)) || null,
    tts_model: values.tts_model || null,
    tts_voices: [],
    tts_style: null,
    elevenlabs_api_key: (await SecureStore.getItemAsync(ELEVENLABS_KEY)) || null,
    elevenlabs_model: DEFAULT_ELEVENLABS_MODEL,
  };
}

// The Whisper model the Jobs and Media Words are transcribed with.
export const savedWhisperModel = (): WhisperModel => whisperModel(saved().whisper_model);

// The YouTube cookies file the download reads (Netscape format), or null when none is uploaded.
export function youtubeCookiesFile(): string | null {
  const file = dataFile(...YOUTUBE_COOKIES);
  return file.exists ? file.uri : null;
}

export async function view(): Promise<SettingsView> {
  const settings = await llmSettings();
  const tts = await ttsSettings();
  const provider = settings.llm_provider === "gemini" ? "gemini" : "openai-compatible";
  return {
    provider,
    model: provider === "gemini" ? settings.gemini_model : settings.llm_model,
    base_url: provider === "gemini" ? null : settings.llm_base_url,
    thinking: settings.llm_thinking,
    api_key_configured: Boolean(provider === "gemini" ? settings.gemini_api_key : settings.llm_api_key),
    youtube_cookies_uploaded: youtubeCookiesFile() !== null,
    whisper_model: savedWhisperModel().id,
    whisper_models: WHISPER_MODELS.map((model) => ({ id: model.id, label: model.label, size_bytes: model.bytes, downloaded: transcriber.has(model) })),
    voices: {
      tts_base_url: tts.tts_base_url,
      tts_model: tts.tts_model,
      tts_api_key_configured: Boolean(tts.tts_api_key),
      elevenlabs_api_key_configured: Boolean(tts.elevenlabs_api_key),
    },
  };
}

function ensureIdle(): void {
  if (workerBusy()) throw new HttpError(409, "Tunggu sampai pekerjaan yang sedang berjalan selesai sebelum mengubah pengaturan.");
}

// A base URL as the server takes one: http(s), with a host, without a username or password.
export function validBaseUrl(url: string): boolean {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(url);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  if (scheme !== "http" && scheme !== "https") return false;
  if (authority.includes("@")) return false;
  const host = authority.replace(/:\d*$/, "").replace(/^\[|\]$/g, "");
  return host.length > 0;
}

export interface SettingsUpdate {
  provider: "gemini" | "openai-compatible";
  model: string;
  base_url: string | null;
  api_key: string | null;
  thinking: boolean;
}

// PUT /settings: settings_api.py's put_settings.
export async function save(update: SettingsUpdate): Promise<SettingsView> {
  ensureIdle();
  if (!update.model.trim()) throw new HttpError(422, "Enter a model name.");
  const key = update.api_key ? update.api_key.trim() : "";
  if (key.length > 4096) throw new HttpError(422, "API keys must be 4096 characters or fewer.");
  const values: Saved = saved();
  if (update.provider === "openai-compatible") {
    if (!update.base_url) throw new HttpError(422, "Enter the OpenAI-compatible API base URL.");
    if (!validBaseUrl(update.base_url.trim())) throw new HttpError(422, "Base URL must be an http(s) URL without a username or password.");
    // (selection_audio_signal, which needs Gemini, is off on the phone: it has no backend configuration.)
    Object.assign(values, {
      llm_provider: "openai",
      llm_model: update.model.trim(),
      llm_base_url: update.base_url.trim().replace(/\/+$/, ""),
      llm_thinking: update.thinking,
    });
    if (key) await SecureStore.setItemAsync(LLM_KEY, key);
  } else {
    Object.assign(values, { llm_provider: "gemini", gemini_model: update.model.trim() });
    if (key) await SecureStore.setItemAsync(GEMINI_KEY, key);
  }
  writeJson(dataFile(SETTINGS_FILE), values);
  return view();
}

// PUT /settings/whisper-model: the Whisper model the next transcriptions use, downloaded by the first.
// (A model downloaded before is kept, so that choosing it again needn't download it.)
export async function saveWhisperModel(id: string): Promise<SettingsView> {
  ensureIdle();
  if (!WHISPER_MODELS.some((model) => model.id === id)) throw new HttpError(422, `No Whisper model ${id}: choose one of ${WHISPER_MODELS.map((model) => model.id).join(", ")}.`);
  writeJson(dataFile(SETTINGS_FILE), { ...saved(), whisper_model: id });
  return view();
}

export interface VoiceSettingsUpdate {
  // An OpenAI-compatible /audio/speech service: its base URL and model (null or blank: none), and its
  // key (null or blank: the one kept stays).
  tts_base_url: string | null;
  tts_model: string | null;
  tts_api_key: string | null;
  // ElevenLabs' key (null or blank: the one kept stays).
  elevenlabs_api_key: string | null;
  // Forget a kept key.
  remove_tts_api_key: boolean;
  remove_elevenlabs_api_key: boolean;
}

// PUT /settings/voices: the phone's own, for what the server's environment sets.
export async function saveVoiceSettings(update: VoiceSettingsUpdate): Promise<SettingsView> {
  const baseUrl = update.tts_base_url?.trim() ?? "";
  if (baseUrl && !validBaseUrl(baseUrl)) throw new HttpError(422, "Base URL must be an http(s) URL without a username or password.");
  const keys = [update.tts_api_key?.trim() ?? "", update.elevenlabs_api_key?.trim() ?? ""];
  if (keys.some((key) => key.length > 4096)) throw new HttpError(422, "API keys must be 4096 characters or fewer.");
  writeJson(dataFile(SETTINGS_FILE), { ...saved(), tts_base_url: baseUrl.replace(/\/+$/, "") || null, tts_model: update.tts_model?.trim() || null });
  if (update.remove_tts_api_key) await SecureStore.deleteItemAsync(TTS_KEY);
  else if (keys[0]) await SecureStore.setItemAsync(TTS_KEY, keys[0]);
  if (update.remove_elevenlabs_api_key) await SecureStore.deleteItemAsync(ELEVENLABS_KEY);
  else if (keys[1]) await SecureStore.setItemAsync(ELEVENLABS_KEY, keys[1]);
  return view();
}

// settings_api.py's _valid_youtube_cookie_file: a Netscape cookies.txt with a YouTube cookie.
export function validYoutubeCookies(text: string): boolean {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const header = lines.find((line) => line.trim())?.trim().toLowerCase() ?? "";
  if (!header.includes("netscape http cookie file") && !header.includes("http cookie file")) return false;
  for (const line of lines) {
    if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
    const columns = line.split("\t");
    const domain = columns[0].replace(/^#HttpOnly_/, "").replace(/^\.+/, "").toLowerCase();
    if (columns.length >= 7 && domain.endsWith("youtube.com") && columns[6]) return true;
  }
  return false;
}

// POST /settings/youtube-cookies: the picked file's name and bytes.
export async function saveYoutubeCookies(filename: string, bytes: Uint8Array): Promise<SettingsView> {
  ensureIdle();
  if (!filename.toLowerCase().endsWith(".txt")) throw new HttpError(422, "Upload a YouTube cookies.txt file in Netscape format.");
  if (bytes.length > MAX_COOKIE_BYTES) throw new HttpError(413, "Cookie files must be 2 MB or smaller.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HttpError(422, "This file is not a Netscape cookies.txt with at least one YouTube cookie.");
  }
  if (!validYoutubeCookies(text)) throw new HttpError(422, "This file is not a Netscape cookies.txt with at least one YouTube cookie.");
  const file = dataFile(...YOUTUBE_COOKIES);
  ensureDir(file.parentDirectory);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(bytes);
  return view();
}

export function deleteYoutubeCookies(): void {
  ensureIdle();
  removeFile(dataFile(...YOUTUBE_COOKIES));
}
