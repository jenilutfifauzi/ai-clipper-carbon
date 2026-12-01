// The LLM port (backend/app/llm.py): the Score and Detail calls, their response schemas and how an
// answer is checked against them, and the two providers, called from the phone with `fetch`: Gemini's
// generateContent (the request google-genai makes, with the key in the x-goog-api-key header) and an
// OpenAI-compatible Chat Completions API in JSON mode. Errors are sorted as the backend sorts them, so
// that Selection retries what may succeed and the Job waits out a used-up quota. Pure, with no
// runtime imports, so that the unit tests run it under node with a fetch of their own.
//
// Left out: audio-signal mode's recordings (SELECTION_AUDIO_SIGNAL is off on the phone, which has no
// such setting), so a request is only its prompt.

import type { LlmSettings } from "./settings";

// Detail requests carry a whole episode's Transcript and can think for minutes.
export const TIMEOUT_SECS = 10 * 60;
// Room for the answer (llm._MAX_TOKENS): thinking counts against the limit too.
const MAX_TOKENS = 16_384;
const THINKING_MAX_TOKENS = 65_536;
const JSON_INSTRUCTION = "Answer with one JSON object, and nothing else, that fits this JSON schema:\n";
const BLOCKED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);
export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const DEEPSEEK_HOST = "api.deepseek.com";
// QuotaTuning.request_interval_secs by provider (config.REQUEST_INTERVAL_SECS): under 5 requests a
// minute for Gemini's free tier; DeepSeek limits only concurrent requests.
const REQUEST_INTERVAL_SECS = { gemini: 13, openai: 1 } as const;

// The response schemas as pydantic writes them (ScoreResponse.model_json_schema(), and
// DetailResponse's with every field required), in json.dumps's spelling: Gemini gets them as its
// responseJsonSchema, an OpenAI-compatible API in its system message.
export const SCORE_SCHEMA =
  '{"$defs": {"WindowScore": {"properties": {"id": {"title": "Id", "type": "string"}, "reason": {"title": "Reason", "type": "string"}, "score": {"maximum": 100, "minimum": 0, "title": "Score", "type": "integer"}}, "required": ["id", "reason", "score"], "title": "WindowScore", "type": "object"}}, "properties": {"windows": {"items": {"$ref": "#/$defs/WindowScore"}, "title": "Windows", "type": "array"}}, "required": ["windows"], "title": "ScoreResponse", "type": "object"}';
export const DETAIL_SCHEMA =
  '{"$defs": {"ClipProposal": {"properties": {"window_id": {"title": "Window Id", "type": "string"}, "topic": {"default": "", "title": "Topic", "type": "string"}, "start": {"title": "Start", "type": "string"}, "opening_words": {"default": "", "title": "Opening Words", "type": "string"}, "end": {"title": "End", "type": "string"}, "closing_words": {"default": "", "title": "Closing Words", "type": "string"}, "reason": {"title": "Reason", "type": "string"}, "emotion": {"title": "Emotion", "type": "string"}, "hook_strength": {"maximum": 100, "minimum": 0, "title": "Hook Strength", "type": "integer"}, "retention_notes": {"title": "Retention Notes", "type": "string"}, "predicted_score": {"maximum": 100, "minimum": 0, "title": "Predicted Score", "type": "integer"}, "viral_hook_text": {"title": "Viral Hook Text", "type": "string"}, "hook_kicker": {"default": "", "title": "Hook Kicker", "type": "string"}, "title": {"title": "Title", "type": "string"}, "tiktok_description": {"title": "Tiktok Description", "type": "string"}, "instagram_description": {"title": "Instagram Description", "type": "string"}, "shorts_description": {"title": "Shorts Description", "type": "string"}, "hashtags": {"items": {"type": "string"}, "title": "Hashtags", "type": "array"}}, "required": ["window_id", "topic", "start", "opening_words", "end", "closing_words", "reason", "emotion", "hook_strength", "retention_notes", "predicted_score", "viral_hook_text", "hook_kicker", "title", "tiktok_description", "instagram_description", "shorts_description", "hashtags"], "title": "ClipProposal", "type": "object"}}, "properties": {"clips": {"items": {"$ref": "#/$defs/ClipProposal"}, "title": "Clips", "type": "array"}}, "required": ["clips"], "title": "DetailResponse", "type": "object"}';

export interface WindowScore {
  id: string;
  reason: string;
  score: number;
}

export interface ScoreResponse {
  windows: WindowScore[];
}

// A clip as the Detail pass proposes it, before Selection snaps and checks it.
export interface ClipProposal {
  window_id: string;
  topic: string;
  start: string;
  opening_words: string;
  end: string;
  closing_words: string;
  reason: string;
  emotion: string;
  hook_strength: number;
  retention_notes: string;
  predicted_score: number;
  // May mark its key words *like this*.
  viral_hook_text: string;
  hook_kicker: string;
  title: string;
  tiktok_description: string;
  instagram_description: string;
  shorts_description: string;
  hashtags: string[];
}

export interface DetailResponse {
  clips: ClipProposal[];
}

export interface LlmRequest {
  prompt: string;
  temperature: number;
}

// Both calls throw TransientLlmError when a retry may succeed (Overloaded when the model is too busy
// to answer), QuotaExceeded when the quota is used up, and LlmError otherwise.
export interface Llm {
  score(request: LlmRequest): Promise<ScoreResponse>;
  detail(request: LlmRequest): Promise<DetailResponse>;
}

// The LLM gave no usable answer; the message says why.
export class LlmError extends Error {}

// A network failure, a timeout, a 5xx, or an answer that didn't fit the schema: worth retrying.
export class TransientLlmError extends LlmError {}

// The model is too busy to answer (503, 504). When it stays so past Selection's retries, the Job
// waits as for the quota.
export class Overloaded extends TransientLlmError {}

// The API's rate limit or quota is used up (429, RESOURCE_EXHAUSTED).
export class QuotaExceeded extends LlmError {
  // The wait in seconds that the API suggests, when it suggests one.
  readonly retryAfter: number | null;
  constructor(message: string, retryAfter: number | null = null) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

// The Job was asked to stop while a request or a wait was under way.
export class Stopped extends Error {}

// ---- The LLM in force (config.Settings.llm, llm_name) ----

export interface LlmChoice {
  provider: string;
  model: string;
  // Whether DeepSeek thinks before answering; null when the request doesn't say (Gemini, other hosts).
  thinking: boolean | null;
}

function host(url: string): string {
  const match = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url);
  const authority = match ? match[1].replace(/^.*@/, "") : "";
  const name = authority
    .replace(/:\d*$/, "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return name || url;
}

// The LLM's service as messages name it: Gemini, DeepSeek, or the host of the base URL.
export function llmName(settings: LlmSettings): string {
  if (settings.llm_provider === "gemini") return "Gemini";
  const name = host(settings.llm_base_url);
  return name === DEEPSEEK_HOST ? "DeepSeek" : name;
}

export function llmChoice(settings: LlmSettings): LlmChoice {
  if (settings.llm_provider === "gemini") return { provider: "gemini", model: settings.gemini_model, thinking: null };
  return {
    provider: "openai",
    model: settings.llm_model,
    thinking: llmName(settings) === "DeepSeek" ? settings.llm_thinking : null,
  };
}

export const requestInterval = (settings: LlmSettings): number => REQUEST_INTERVAL_SECS[settings.llm_provider];

// ---- Times and answers ----

const CLOCK = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/;
const SECONDS = /^\d+(?:\.\d+)?$/;
const DELAY = /^(\d+(?:\.\d+)?)s$/;

// Seconds from a time written like a Transcript label (m:ss or h:mm:ss, decimals allowed), or plain seconds.
export function parseTime(text: string): number {
  const trimmed = text.trim();
  const clock = CLOCK.exec(trimmed);
  if (clock) return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  if (SECONDS.test(trimmed)) return Number(trimmed);
  throw new Error(`not a time: ${pyRepr(text)}`);
}

const pyRepr = (text: string) => (text.includes("'") && !text.includes('"') ? `"${text}"` : `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`);

// What pydantic says of the first field that doesn't fit, and where it is.
class Misfit extends Error {
  readonly where: (string | number)[];
  constructor(where: (string | number)[], message: string) {
    super(message);
    this.where = where;
  }
}

type Json = unknown;

function object(value: Json, where: (string | number)[], name: string): Record<string, Json> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Misfit(where, `Input should be a valid dictionary or instance of ${name}`);
  }
  return value as Record<string, Json>;
}

function field(fields: Record<string, Json>, name: string, where: (string | number)[], fallback?: Json): Json {
  if (name in fields) return fields[name];
  if (fallback !== undefined) return fallback;
  throw new Misfit([...where, name], "Field required");
}

function string(value: Json, where: (string | number)[]): string {
  if (typeof value !== "string") throw new Misfit(where, "Input should be a valid string");
  return value;
}

// An int of 0 to 100 (llm.Score). JSON's 7.0 is 7, as pydantic takes it.
function score(value: Json, where: (string | number)[]): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Misfit(where, "Input should be a valid integer");
  if (!Number.isInteger(value)) throw new Misfit(where, "Input should be a valid integer, got a number with a fractional part");
  if (value < 0) throw new Misfit(where, "Input should be greater than or equal to 0");
  if (value > 100) throw new Misfit(where, "Input should be less than or equal to 100");
  return value;
}

function list<T>(value: Json, where: (string | number)[], item: (value: Json, where: (string | number)[]) => T): T[] {
  if (!Array.isArray(value)) throw new Misfit(where, "Input should be a valid list");
  return value.map((each, i) => item(each, [...where, i]));
}

function time(value: Json, where: (string | number)[]): string {
  const text = string(value, where);
  try {
    parseTime(text);
  } catch (error) {
    throw new Misfit(where, `Value error, ${(error as Error).message}`);
  }
  return text;
}

function windowScore(value: Json, where: (string | number)[]): WindowScore {
  const fields = object(value, where, "WindowScore");
  return {
    id: string(field(fields, "id", where), [...where, "id"]),
    reason: string(field(fields, "reason", where), [...where, "reason"]),
    score: score(field(fields, "score", where), [...where, "score"]),
  };
}

// ClipProposal as pydantic reads one: topic, the quotes and the Kicker default to "" (the schema sent
// to the model requires them all), the times must be times.
function clipProposal(value: Json, where: (string | number)[]): ClipProposal {
  const fields = object(value, where, "ClipProposal");
  const text = (name: string, fallback?: string) => string(field(fields, name, where, fallback), [...where, name]);
  return {
    window_id: text("window_id"),
    topic: text("topic", ""),
    start: time(field(fields, "start", where), [...where, "start"]),
    opening_words: text("opening_words", ""),
    end: time(field(fields, "end", where), [...where, "end"]),
    closing_words: text("closing_words", ""),
    reason: text("reason"),
    emotion: text("emotion"),
    hook_strength: score(field(fields, "hook_strength", where), [...where, "hook_strength"]),
    retention_notes: text("retention_notes"),
    predicted_score: score(field(fields, "predicted_score", where), [...where, "predicted_score"]),
    viral_hook_text: text("viral_hook_text"),
    hook_kicker: text("hook_kicker", ""),
    title: text("title"),
    tiktok_description: text("tiktok_description"),
    instagram_description: text("instagram_description"),
    shorts_description: text("shorts_description"),
    hashtags: list(field(fields, "hashtags", where), [...where, "hashtags"], string),
  };
}

function parsed<R>(text: string, schemaName: string, name: string, read: (value: Json) => R): R {
  try {
    let value: Json;
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new Misfit([], `Invalid JSON: ${(error as Error).message}`);
    }
    return read(value);
  } catch (error) {
    if (!(error instanceof Misfit)) throw error;
    throw new TransientLlmError(`${name}'s answer didn't fit the ${schemaName} schema (${error.where.join(".")}: ${error.message})`);
  }
}

// An answer to a Score prompt, or TransientLlmError when it doesn't fit ScoreResponse.
export const parseScore = (text: string, name: string): ScoreResponse =>
  parsed(text, "ScoreResponse", name, (value) => {
    const fields = object(value, [], "ScoreResponse");
    return {
      windows: list(field(fields, "windows", []), ["windows"], windowScore),
    };
  });

// An answer to a Detail prompt, or TransientLlmError when it doesn't fit DetailResponse.
export const parseDetail = (text: string, name: string): DetailResponse =>
  parsed(text, "DetailResponse", name, (value) => {
    const fields = object(value, [], "DetailResponse");
    return { clips: list(field(fields, "clips", []), ["clips"], clipProposal) };
  });

// ---- Requests ----

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// A wait of `secs` that ends early, throwing Stopped, once `signal` aborts.
export function sleep(secs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Stopped());
    const done = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, secs * 1000));
    const stop = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

// A POST of `body` as JSON, cut short after TIMEOUT_SECS (TransientLlmError), or when `signal`
// aborts (Stopped). A request that never reaches the server is TransientLlmError.
async function post(fetcher: Fetch, url: string, headers: Record<string, string>, body: unknown, name: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Stopped();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_SECS * 1000);
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { response, text: await response.text() };
  } catch (error) {
    if (signal?.aborted) throw new Stopped();
    if (timedOut) throw new TransientLlmError(`Couldn't reach ${name}: no answer in ${TIMEOUT_SECS} s`);
    throw new TransientLlmError(`Couldn't reach ${name}: ${(error as Error).message || String(error)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

function json(text: string): Json {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Gemini via generateContent, with the response schema as its JSON schema and the temperature asked
// for; no thinking setting (the backend sends none to Gemini). The SDK's own retries are off on the
// server, as here: transient errors are retried by Selection.
export function geminiLlm(settings: LlmSettings, fetcher: Fetch, signal?: AbortSignal): Llm {
  async function generate<R>(request: LlmRequest, schema: string, read: (text: string, name: string) => R): Promise<R> {
    const key = settings.gemini_api_key;
    if (!key) {
      throw new LlmError("GEMINI_API_KEY is not set: add your Gemini API key (https://aistudio.google.com/apikey) in Pengaturan, then Retry");
    }
    const model = settings.gemini_model.replace(/^models\//, "");
    const body = {
      contents: [{ parts: [{ text: request.prompt }], role: "user" }],
      generationConfig: {
        temperature: request.temperature,
        responseMimeType: "application/json",
        responseJsonSchema: JSON.parse(schema),
      },
    };
    const headers = {
      "x-goog-api-key": key,
      "x-server-timeout": String(TIMEOUT_SECS),
    };
    const { response, text } = await post(fetcher, `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`, headers, body, "Gemini", signal);
    const answer = json(text) as GeminiAnswer | undefined;
    if (!response.ok) throw geminiError(response.status, answer, text);
    const blocked = answer?.promptFeedback?.blockReason;
    const finish = answer?.candidates?.[0]?.finishReason;
    const refusal = blocked || (finish && BLOCKED.has(finish) ? finish : null);
    if (refusal) throw new LlmError(`Gemini refused to answer (${refusal}): its usage policies reject this content`);
    return read(geminiText(answer), "Gemini");
  }
  return {
    score: (request) => generate(request, SCORE_SCHEMA, parseScore),
    detail: (request) => generate(request, DETAIL_SCHEMA, parseDetail),
  };
}

interface GeminiAnswer {
  promptFeedback?: { blockReason?: string };
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: { "@type"?: string; retryDelay?: string }[];
  };
}

// The answer's text, as google-genai's `response.text`: its first candidate's text parts, thoughts left out.
function geminiText(answer: GeminiAnswer | undefined): string {
  const parts = answer?.candidates?.[0]?.content?.parts ?? [];
  return parts.flatMap((part) => (typeof part.text === "string" && !part.thought ? [part.text] : [])).join("");
}

// An error answer sorted as llm._classify sorts google-genai's APIError.
export function geminiError(code: number, answer: GeminiAnswer | undefined, text: string): LlmError {
  const error = answer?.error;
  const detail = `${code} ${error?.status ?? ""}: ${error?.message ?? text.trim()}`;
  if (code === 429 || error?.status === "RESOURCE_EXHAUSTED") {
    return new QuotaExceeded(`Gemini's quota is used up; try again later. ${detail}`, retryDelay(error?.details));
  }
  if (code === 503 || code === 504) return new Overloaded(`Gemini is busy. ${detail}`);
  if (code === 408 || code >= 500) return new TransientLlmError(`Gemini is unavailable. ${detail}`);
  return new LlmError(`Gemini rejected the request. ${detail}`);
}

// The wait suggested by the error's RetryInfo detail, if it has a usable one.
function retryDelay(details: { "@type"?: string; retryDelay?: string }[] | undefined): number | null {
  const info = (Array.isArray(details) ? details : []).find((detail) => (detail?.["@type"] ?? "").endsWith("google.rpc.RetryInfo"));
  const match = typeof info?.retryDelay === "string" ? DELAY.exec(info.retryDelay) : null;
  return match ? Number(match[1]) : null;
}

// An OpenAI-compatible Chat Completions API at the base URL, in JSON mode: a system message asks for
// JSON that fits the response schema and holds it, and the prompt is the user message, unchanged.
// DeepSeek's `thinking` parameter goes to DeepSeek only.
export function openAiLlm(settings: LlmSettings, fetcher: Fetch, signal?: AbortSignal): Llm {
  const name = llmName(settings);
  async function generate<R>(request: LlmRequest, schema: string, read: (text: string, name: string) => R): Promise<R> {
    const key = settings.llm_api_key;
    if (!key) throw new LlmError(`LLM_API_KEY is not set: add your API key for ${settings.llm_base_url} in Pengaturan, then Retry`);
    const thinking = llmChoice(settings).thinking;
    const body: Record<string, unknown> = {
      model: settings.llm_model,
      messages: [
        { role: "system", content: JSON_INSTRUCTION + schema },
        { role: "user", content: request.prompt },
      ],
      temperature: request.temperature,
      max_tokens: thinking ? THINKING_MAX_TOKENS : MAX_TOKENS,
      response_format: { type: "json_object" },
    };
    if (thinking !== null) body.thinking = { type: thinking ? "enabled" : "disabled" };
    const url = `${settings.llm_base_url.replace(/\/+$/, "")}/chat/completions`;
    const { response, text } = await post(fetcher, url, { Authorization: `Bearer ${key}` }, body, name, signal);
    if (!response.ok) throw httpError(response, text, name);
    const answer = json(text) as
      | {
          choices?: {
            message?: { content?: string | null };
            finish_reason?: string | null;
          }[];
        }
      | undefined;
    const choice = answer?.choices?.[0];
    if (!choice || typeof choice !== "object" || !choice.message || !("finish_reason" in choice)) {
      throw new TransientLlmError(`${name}'s answer is not a chat completion: ${text.slice(0, 200)}`);
    }
    const content = choice.message.content || "";
    if (!content.trim()) throw new TransientLlmError(`${name}'s answer was empty (finish reason ${choice.finish_reason ?? "None"})`);
    return read(content, name);
  }
  return {
    score: (request) => generate(request, SCORE_SCHEMA, parseScore),
    detail: (request) => generate(request, DETAIL_SCHEMA, parseDetail),
  };
}

// httpx's reason phrases for the codes an API answers with (fetch's statusText is often empty).
const REASONS: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  413: "Payload Too Large",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

// An error answer sorted as llm._http_error sorts one.
function httpError(response: Response, text: string, name: string): LlmError {
  const code = response.status;
  const phrase = REASONS[code] ?? response.statusText;
  if (code === 401) return new LlmError(`${name} rejected the API key (${code} ${phrase}): check the API key in Pengaturan`);
  const answer = json(text) as { error?: { message?: unknown } } | undefined;
  const message = answer?.error?.message !== undefined ? String(answer.error.message) : text.trim();
  const detail = `${code} ${phrase}: ${message}`;
  if (code === 402) return new LlmError(`${name}'s balance is used up: top up the ${name} balance, then retry. ${detail}`);
  if (code === 429) return new QuotaExceeded(`${name}'s rate limit is reached; try again later. ${detail}`, retryAfter(response));
  if (code === 503 || code === 504) return new Overloaded(`${name} is busy. ${detail}`);
  if (code === 408 || code >= 500) return new TransientLlmError(`${name} is unavailable. ${detail}`);
  return new LlmError(`${name} rejected the request. ${detail}`);
}

// The wait in seconds of a Retry-After header, if it has one (an HTTP date isn't read).
function retryAfter(response: Response): number | null {
  const value = response.headers.get("retry-after");
  const secs = value === null || !value.trim() ? NaN : Number(value);
  return Number.isFinite(secs) ? Math.max(0, secs) : null;
}

// The provider the settings choose.
export const llmFor = (settings: LlmSettings, fetcher: Fetch, signal?: AbortSignal): Llm =>
  settings.llm_provider === "gemini" ? geminiLlm(settings, fetcher, signal) : openAiLlm(settings, fetcher, signal);

// Any Llm, with its requests started at least `interval` seconds apart (llm.PacedLlm); the wait ends
// early when `signal` aborts. One is kept for the app's run, so that Jobs run one after another keep
// the pace.
export class PacedLlm {
  private last = -Infinity;
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now() / 1000) {
    this.now = now;
  }

  wrap(llm: Llm, interval: number, signal?: AbortSignal): Llm {
    const wait = async () => {
      await sleep(Math.max(0, this.last + interval - this.now()), signal);
      this.last = this.now();
    };
    return {
      score: async (request) => {
        await wait();
        return llm.score(request);
      },
      detail: async (request) => {
        await wait();
        return llm.detail(request);
      },
    };
  }
}
