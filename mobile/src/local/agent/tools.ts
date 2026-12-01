// The Agent's tools (backend/app/mcp_server.py's scoped server, /mcp/agent): the sixteen of ALLOWED_TOOLS,
// each bound to its Agent Session's Job and Candidate. A tool calls the local backend's route as the
// server's calls its API in process (`api`), so the routes' rules and messages are the tools': the
// same requests, the same results (checked against the backend's tools by test/local-agent.test.mjs).
// Their names, descriptions and schemas are the backend's own (assets/backend/agent-server.json).
// Pure, with what reaches the phone's stores handed in (`ToolHost`).

import { canvasFor } from "../render/canvas.ts";
import { validatedUi, InvalidUi } from "./chat.ts";
import {
  apiMessage,
  compact,
  engineView,
  faceView,
  isCueKey,
  ITEM_KEYS,
  keyItem,
  keyName,
  keyShown,
  lookView,
  mergedFields,
  mergeItems,
  planView,
  readKey,
  resultText,
  reversedReads,
  same,
  sameKey,
  StaleCandidate,
  switchedStroke,
  templateItems,
  templateView,
  times,
  ToolError,
  type Read,
} from "./views.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Dict = Record<string, Json>;
type Args = Record<string, Json>;

// The most of the Transcript one call returns: lines within this many seconds, and this many lines.
export const TRANSCRIPT_PAGE_SECS = 600;
export const TRANSCRIPT_PAGE_LINES = 400;
// How long get_media_words waits by default for a video's Media Words, at most, and how often it looks.
export const MEDIA_WORDS_WAIT_SECS = 120;
export const WAIT_MAX_SECS = 600;
export const MEDIA_WORDS_POLL_SECS = 0.25;
// How often merge_candidate_items and remove_candidate_items make their change again when another edit saves first.
export const STALE_RETRIES = 5;
// generate_speech's defaults (narration.py).
const DEFAULT_SPEED = 1.0;
const DEFAULT_PAUSE_SECS = 0.3;
// The kinds add_asset may add here: the Media Library's.
const ADDABLE_KINDS = ["media"];
const LISTS = ["text_layers", "shapes", "music", "overlays", "segments", "transitions", "word_edits", "layout_overrides", "cue_edits", "adjustment_layers"];

// The Candidate an Agent Session works on, and its Agent Turn running now.
export interface Scope {
  job_id: string;
  candidate_id: string;
  session_id: string;
  turn_id: string | null;
}

// The tab its saves name (X-Edit-Tab): its turn's, else its session's.
export const editTab = (scope: Scope): string => `agent:${scope.turn_id ?? scope.session_id}`;

// An answer of the local backend: its status and JSON body (undefined for 204), or its text.
export interface Answer {
  status: number;
  body: Json;
  text: string;
}

export interface ToolHost {
  // A route of the local backend, with the scope's edit headers.
  request(method: string, path: string, options: { json?: Json; params?: Record<string, string>; headers: Record<string, string> }): Promise<Answer>;
  // The style of the Text Preset used for new titles (a whole Text Style).
  newTitleStyle(): Dict;
  // The keys (views.readKey) of the reads whose full-size reversed copy is made.
  copied(reads: Read[]): Promise<Set<string>>;
  // A file on the phone added to the Media Library: the item, or an Error saying why not.
  addMedia(path: string): Promise<Dict>;
  // A Narration's events until it ends: `done` with its Media Library item, `failed` or `cancelled`.
  narration(id: string): AsyncIterable<{ event: string; data: Json }>;
  sleep(secs: number): Promise<void>;
  // Monotonic seconds.
  clock(): number;
}

// Why a call reaches past its scope (a Job or Candidate not its own, or an asset but the Media
// Library's), or null (mcp_server._out_of_scope).
export function outOfScope(scope: Scope, name: string, args: Args): string | null {
  if (name === "add_asset" && !ADDABLE_KINDS.includes(args.kind)) return "Refused: this Agent adds only media (a video, a song or an image) to the Media Library";
  const jobId = args.job_id;
  if (jobId !== undefined && jobId !== null && jobId !== scope.job_id) return `Refused: this Agent works on Job ${scope.job_id} only`;
  const named = args.candidate_ids;
  const candidateIds = [args.candidate_id, ...(Array.isArray(named) ? named : [named])];
  if (candidateIds.some((id) => id !== undefined && id !== null && id !== scope.candidate_id)) return `Refused: this Agent works on Candidate ${scope.candidate_id} only`;
  return null;
}

class BadArguments extends Error {}

// The tools, by name, each with its required arguments.
const REQUIRED: Record<string, string[]> = {
  get_transcript: ["job_id"],
  get_candidate: ["job_id", "candidate_id"],
  edit_candidate: ["job_id", "candidate_id", "changes"],
  merge_candidate_items: ["job_id", "candidate_id"],
  remove_candidate_items: ["job_id", "candidate_id", "kind", "keys"],
  list_candidate_revisions: ["job_id", "candidate_id"],
  restore_candidate_revision: ["job_id", "candidate_id", "restore"],
  save_frame: ["job_id", "candidate_id", "at"],
  get_media_words: ["media_id", "job_id"],
  list_presets: [],
  apply_template: ["job_id", "candidate_ids", "template_id"],
  list_assets: [],
  add_asset: ["kind", "path"],
  generate_speech: ["text", "engine", "voice"],
  get_channel_profile: [],
  show_ui: ["spec"],
};

export const TOOL_NAMES = Object.keys(REQUIRED);

// Call tool `name` for `scope`: whether it succeeded and its result's text, as the scoped server
// answers a call (a refusal as is, a failure as "Error executing tool <name>: …").
export async function callTool(host: ToolHost, scope: Scope, name: string, args: Args): Promise<{ ok: boolean; text: string }> {
  if (!(name in REQUIRED)) return { ok: false, text: `Unknown tool: ${name}` };
  const refusal = outOfScope(scope, name, args);
  if (refusal !== null) return { ok: false, text: refusal };
  try {
    const missing = REQUIRED[name].filter((field) => !(field in args));
    if (missing.length) {
      const errors = missing.map((field) => `${field}\n  Field required [type=missing]`).join("\n");
      throw new BadArguments(`${missing.length} validation error${missing.length === 1 ? "" : "s"} for ${name}Arguments\n${errors}`);
    }
    const result = await TOOLS[name](new Calls(host, scope), args);
    return { ok: true, text: resultText(result) };
  } catch (error) {
    if (error instanceof ToolError || error instanceof BadArguments) return { ok: false, text: `Error executing tool ${name}: ${error.message}` };
    if (error instanceof InvalidUi) {
      const [where, ...said] = error.message.split(": ");
      return { ok: false, text: `Error executing tool ${name}: 1 validation error for ${name}Arguments\n${where}\n  ${said.join(": ")}` };
    }
    // A crash: as the server, its own text stays out of the model's sight.
    console.error(`Agent tool ${name}`, error);
    return { ok: false, text: `Error executing tool ${name}` };
  }
}

// What a tool calls: the local backend's routes, as the scope's saves.
class Calls {
  readonly host: ToolHost;
  readonly scope: Scope;

  constructor(host: ToolHost, scope: Scope) {
    this.host = host;
    this.scope = scope;
  }

  // The route's answer (null for 204; with `text`, its body as text), or a ToolError with its message.
  async api(method: string, path: string, options: { json?: Json; params?: Record<string, string>; text?: boolean } = {}): Promise<Json> {
    const headers = { "X-Edit-Source": "agent", "X-Edit-Tab": editTab(this.scope) };
    const answer = await this.host.request(method, path, { json: options.json, params: options.params, headers });
    if (answer.status < 400) return answer.status === 204 ? null : options.text ? answer.text : answer.body;
    const detail = answer.body && typeof answer.body === "object" && "detail" in answer.body ? answer.body.detail : undefined;
    const message = apiMessage(answer.status, detail, answer.text);
    if (answer.status === 409 && detail && typeof detail === "object" && !Array.isArray(detail) && detail.candidate) throw new StaleCandidate(message, detail.candidate);
    throw new ToolError(message);
  }

  async candidate(jobId: string, candidateId: string): Promise<Dict> {
    const job = await this.api("GET", `/jobs/${jobId}`);
    const found = ((job.candidates as Dict[] | null) ?? []).find((each) => each.id === candidateId);
    if (!found) throw new ToolError(`Job ${jobId} has no Candidate ${candidateId}`);
    return found;
  }

  async templateNames(): Promise<Record<string, string>> {
    return Object.fromEntries(((await this.api("GET", "/templates")) as Dict[]).map((template) => [template.id, template.name]));
  }

  // Save the body `change` makes of the Candidate as it is, from its Revision; made again of the
  // Candidate as another edit left it, when that saves first.
  async saveFromCurrent(jobId: string, candidateId: string, change: (current: Dict) => Dict): Promise<Dict> {
    let current = await this.candidate(jobId, candidateId);
    for (let i = 0; i < STALE_RETRIES; i++) {
      const body = change(current);
      if (!Object.keys(body).length) return current;
      try {
        return await this.api("PATCH", `/jobs/${jobId}/candidates/${candidateId}`, { json: { ...body, revision: current.revision } });
      } catch (error) {
        if (!(error instanceof StaleCandidate)) throw error;
        current = error.candidate;
      }
    }
    throw new ToolError(`Candidate ${candidateId} kept changing while this edit was saved: try again`);
  }

  // A new Text Layer, its style the fields it gives over the Text Preset used for new titles'.
  newTitle(layer: Json): Json {
    if (layer === null || typeof layer !== "object" || Array.isArray(layer)) return layer;
    const style = this.host.newTitleStyle();
    const given = layer.style;
    return { ...layer, style: given !== null && typeof given === "object" && !Array.isArray(given) ? mergedFields(style, given) : style };
  }
}

type Tool = (calls: Calls, args: Args) => Promise<Json>;

const TOOLS: Record<string, Tool> = {
  async get_transcript(calls, { job_id: jobId, start = 0, end = null, words = false }) {
    const job = await calls.api("GET", `/jobs/${jobId}`);
    const transcript = job.transcript;
    if (transcript === null || transcript === undefined) throw new ToolError(`Job ${jobId} has no Transcript yet: it is ${job.status}`);
    const until = end === null ? start + TRANSCRIPT_PAGE_SECS : Math.min(end, start + TRANSCRIPT_PAGE_SECS);
    const segments = transcript.segments as Dict[];
    let lines = segments.filter((line) => line.end > start && line.start < until);
    const full = lines.length > TRANSCRIPT_PAGE_LINES;
    lines = lines.slice(0, TRANSCRIPT_PAGE_LINES);
    const resume = full ? lines[lines.length - 1].end : Math.max(until, ...lines.slice(-1).map((line) => line.end));
    const page: Dict = {
      language: transcript.language,
      lines: lines.map((line) => times(line, "start", "end", "text")),
      next_start: segments.some((line) => line.end > resume) ? resume : null,
    };
    if (words) page.words = (transcript.words as Dict[]).filter((word) => start <= word.start && word.start < resume).map((word) => times(word, "text", "start", "end"));
    return page;
  },

  async get_candidate(calls, { job_id: jobId, candidate_id: candidateId }) {
    const found = await calls.candidate(jobId, candidateId);
    const { width, height } = canvasFor(found.aspect);
    const marks = templateItems(found, await calls.templateNames());
    return { ...found, canvas: { width, height }, ...(marks.length ? { template_items: marks } : {}) };
  },

  async edit_candidate(calls, { job_id: jobId, candidate_id: candidateId, changes, dry_run: dryRun = false }) {
    // The Text Layers given each over the style for new titles (the server's BeforeValidator).
    const body =
      changes && typeof changes === "object" && Array.isArray(changes.text_layers)
        ? { ...changes, text_layers: changes.text_layers.map((layer: Json) => calls.newTitle(layer)) }
        : changes;
    if (dryRun) {
      const preview = await calls.api("POST", `/jobs/${jobId}/candidates/${candidateId}/preview-plan`, { json: body });
      const copied = await calls.host.copied(reversedReads(preview.plan));
      return planView(preview, (read) => copied.has(readKey(read)), (name) => `/api/jobs/${jobId}/texts/${name}`);
    }
    return calls.api("PATCH", `/jobs/${jobId}/candidates/${candidateId}`, { json: body });
  },

  async merge_candidate_items(calls, args) {
    const { job_id: jobId, candidate_id: candidateId, style_overrides: styleOverrides = null, framing = null, grade = null } = args;
    const merged = (current: Dict): Dict => {
      const body: Dict = {};
      for (const kind of LISTS) {
        const patches = args[kind] as Dict[] | null | undefined;
        if (patches === null || patches === undefined) continue;
        let dumped = patches;
        if (kind === "text_layers") {
          dumped = dumped.map((patch) => ((current[kind] as Dict[]).some((item) => same(item.id, patch.id)) ? patch : calls.newTitle(patch)));
        }
        if (kind === "shapes") dumped = dumped.map((patch) => switchedStroke(current[kind], patch));
        body[kind] = mergeItems(current[kind], dumped, ITEM_KEYS[kind]);
      }
      if (styleOverrides !== null) {
        const sections = ["caption", "hook", "watermark"];
        const given = Object.fromEntries(sections.map((section) => [section, styleOverrides[section] ?? {}]));
        body.style_overrides = Object.fromEntries(Object.entries(current.style_overrides as Dict).map(([section, fields]) => [section, mergedFields(fields, given[section] ?? {})]));
      }
      if (framing !== null) body.framing = current.framing ? mergedFields(current.framing, framing) : framing;
      if (grade !== null) body.grade = mergedFields(current.grade, grade);
      return body;
    };
    return calls.saveFromCurrent(jobId, candidateId, merged);
  },

  async remove_candidate_items(calls, { job_id: jobId, candidate_id: candidateId, kind, keys }) {
    if (!(kind in ITEM_KEYS) && kind !== "style_overrides") throw new BadArguments(`1 validation error for remove_candidate_itemsArguments\nkind\n  Input should be ${[...Object.keys(ITEM_KEYS), "style_overrides"].map((each) => `'${each}'`).join(", ")}`);
    const wanted = (keys as Json[]).map((key) => (typeof key === "number" || isCueKey(key) ? key : String(key)));
    const removed = (current: Dict): Dict => {
      if (kind === "style_overrides") {
        const overrides: Dict = Object.fromEntries(Object.entries(current.style_overrides as Dict).map(([section, fields]) => [section, { ...fields }]));
        for (const key of wanted) {
          const text = typeof key === "number" ? keyShown(key) : String(key);
          const dot = text.indexOf(".");
          const [section, name] = dot === -1 ? [text, ""] : [text.slice(0, dot), text.slice(dot + 1)];
          const fields = overrides[section] ?? {};
          const had = fields[name];
          delete fields[name];
          if (had === undefined || had === null) throw new ToolError(`Candidate ${candidateId} has no style override ${text}`);
        }
        return { style_overrides: overrides };
      }
      const key = ITEM_KEYS[kind];
      const items = current[kind] as Dict[];
      const wantedItems = wanted.map((each) => keyItem(key, each));
      wantedItems.forEach((item, i) => {
        if (!items.some((each) => sameKey(each, item, key))) throw new ToolError(`Candidate ${candidateId} has no ${kind} item with ${keyName(key)} ${keyShown(wanted[i])}`);
      });
      return { [kind]: items.filter((item) => !wantedItems.some((each) => sameKey(item, each, key))) };
    };
    return calls.saveFromCurrent(jobId, candidateId, removed);
  },

  async list_candidate_revisions(calls, { job_id: jobId, candidate_id: candidateId }) {
    return calls.api("GET", `/jobs/${jobId}/candidates/${candidateId}/revisions`);
  },

  async restore_candidate_revision(calls, { job_id: jobId, candidate_id: candidateId, restore, revision = null }) {
    const body = revision === null ? {} : { revision };
    return calls.api("POST", `/jobs/${jobId}/candidates/${candidateId}/revisions/${restore}/restore`, { json: body });
  },

  async save_frame(calls, { job_id: jobId, candidate_id: candidateId, at, export_preset_id: presetId = null }) {
    const saved = await calls.api("POST", `/jobs/${jobId}/candidates/${candidateId}/frame`, { json: { at, export_preset_id: presetId } });
    return { path: saved.path };
  },

  async get_media_words(calls, { media_id: mediaId, job_id: jobId, again = false, timeout_secs: timeout = MEDIA_WORDS_WAIT_SECS }) {
    if (typeof timeout !== "number" || timeout < 5 || timeout > WAIT_MAX_SECS) {
      throw new BadArguments(`1 validation error for get_media_wordsArguments\ntimeout_secs\n  Input should be between 5 and ${WAIT_MAX_SECS}`);
    }
    const path = `/jobs/${jobId}/media/${mediaId}/words`;
    let words = await calls.api("GET", path);
    if (again || words.status === "none" || words.status === "failed") words = await calls.api("POST", path, { json: { again } });
    const deadline = calls.host.clock() + timeout;
    while (words.status === "pending" && calls.host.clock() < deadline) {
      await calls.host.sleep(MEDIA_WORDS_POLL_SECS);
      words = await calls.api("GET", path);
    }
    if (words.words !== null && words.words !== undefined) words = { ...words, words: (words.words as Dict[]).map((word) => times(word, "text", "start", "end")) };
    return compact(words);
  },

  async list_presets(calls, { kind = "style", include_styles: includeStyles = false }) {
    if (kind === "export") return calls.api("GET", "/export-presets");
    if (kind === "template") return { presets: ((await calls.api("GET", "/templates")) as Dict[]).map(templateView) };
    if (kind === "text") {
      const presets = (await calls.api("GET", "/text-presets")) as Dict[];
      const keys = ["id", "name", "category", "builtin", "default", ...(includeStyles ? ["sample", "style"] : [])];
      return { presets: presets.map((preset) => Object.fromEntries(keys.map((key) => [key, preset[key]]))) };
    }
    let presets = (await calls.api("GET", "/presets")) as Dict[];
    if (!includeStyles) presets = presets.map((preset) => ({ id: preset.id, name: preset.name, builtin: preset.builtin }));
    return { presets };
  },

  async apply_template(calls, { job_id: jobId, candidate_ids: candidateIds, template_id: templateId, dry_run: dryRun = false }) {
    const result = await calls.api("POST", `/jobs/${jobId}/templates/apply`, { json: { template_id: templateId, candidate_ids: candidateIds, dry_run: dryRun } });
    const names = await calls.templateNames();
    return { candidates: (result.candidates as Dict[]).map((entry) => ({ ...entry, template_items: templateItems(entry.edits, names) })) };
  },

  async list_assets(calls, { kind = null, language = null }) {
    const listed: Dict = {};
    if (kind === null || kind === "fonts") listed.fonts = ((await calls.api("GET", "/fonts")) as Dict[]).map(faceView);
    if (kind === null || kind === "logos") listed.logos = await calls.api("GET", "/logos");
    if (kind === null || kind === "media") listed.media = await calls.api("GET", "/media");
    if (kind === null || kind === "looks") listed.looks = ((await calls.api("GET", "/looks")) as Dict[]).map(lookView);
    if (kind === null || kind === "audio_effects") listed.audio_effects = await calls.api("GET", "/audio-effects");
    if (kind === null || kind === "video_effects") listed.video_effects = await calls.api("GET", "/video-effects");
    if (kind === null || kind === "voices") {
      const voices = await calls.api("GET", "/voices", { params: language ? { language } : undefined });
      listed.voices = { engines: (voices.engines as Dict[]).filter((engine) => engine.ready).map(engineView), default: voices.default };
    }
    return listed;
  },

  async add_asset(calls, { path }) {
    try {
      return await calls.host.addMedia(String(path));
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
  },

  async generate_speech(calls, { text, engine, voice, speed = DEFAULT_SPEED, pauses = DEFAULT_PAUSE_SECS, style = null }) {
    const started = await calls.api("POST", "/narrations", { json: { text, engine, voice, speed, pauses, style } });
    for await (const event of calls.host.narration(started.id)) {
      if (event.event === "done") return { id: event.data.id, name: event.data.name, duration: event.data.duration };
      if (event.event === "failed") throw new ToolError(event.data.message);
      if (event.event === "cancelled") throw new ToolError("The Narration was cancelled");
    }
    throw new ToolError("The Narration ended without an item");
  },

  async get_channel_profile(calls) {
    return calls.api("GET", "/profile");
  },

  async show_ui(_calls, { spec }) {
    return JSON.stringify(validatedUi(spec));
  },
};
