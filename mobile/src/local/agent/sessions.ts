// The Agent Sessions open now (backend/app/agent/sessions.py): one per Candidate per tab, each running
// at most one Agent Turn at a time. A turn's events go to its Candidate's streams (`feed`), and its
// words into its Agent Thread when it ends. A turn runs the API tool loop (loop.ts) against its
// provider's API from the phone, its tool calls answered by the local backend (tools.ts). Its
// provider's key is the Agent's saved one (in the secure store, never in a file), else the phone's
// Settings'.

import * as SecureStore from "expo-secure-store";
import { File } from "expo-file-system";

import type { AgentEvent, Candidate } from "@/shared/api";

import SERVER from "../../../assets/backend/agent-server.json";
import { connect } from "../events";
import { dispatch, LocalFile } from "../http";
import { makeRetime } from "../render/retimed";
import { dataFile, readJson, removeFile, writeJson } from "../storage";
import { jobs } from "../stores/jobs";
import * as media from "../stores/media";
import { mediaCopies, sourceCopies } from "../stores/retimedCopies";
import { llmSettings } from "../stores/settings";
import * as textPresets from "../stores/textPresets";
import { anthropicAdapter, chatAdapter, geminiAdapter, type Adapter } from "./adapters";
import { NOTHING_ATTACHED, withContext, type ResolvedAttachments } from "./attachments";
import { topic, turnText, withEvent, type TranscriptTurn } from "./chat";
import { HISTORY_TURNS, runApiTurn, type ChatMessage, type Tool } from "./loop";
import { systemPrompt } from "./prompt";
import { credentialFor, type ApiProvider, type Credential, type SavedCredential } from "./providers";
import { ThreadStore, tokenHex, type Docs } from "./threads";
import { callTool, type Scope, type ToolHost } from "./tools";
import { readKey, type Read } from "./views";

const SERVER_TOOLS = SERVER.tools as Tool[];

// ---- The providers' keys (credentials.py): base URLs and models in agent/credentials.json, keys in the secure store ----

const CREDENTIALS = ["agent", "credentials.json"];
const keyName = (providerId: string) => `agent_key_${providerId}`;

type Kept = Record<string, { base_url?: string | null; model?: string | null }>;

const kept = (): Kept => readJson<Kept>(dataFile(...CREDENTIALS)) ?? {};

export async function savedCredential(providerId: string): Promise<SavedCredential> {
  return { ...kept()[providerId], api_key: (await SecureStore.getItemAsync(keyName(providerId))) || null };
}

// Merge the given fields into what is saved for the provider (a field given null forgets it).
export async function saveCredential(providerId: string, update: SavedCredential): Promise<void> {
  const entries = kept();
  const entry = { ...entries[providerId] };
  if ("base_url" in update) entry.base_url = update.base_url ?? null;
  if ("model" in update) entry.model = update.model ?? null;
  entries[providerId] = Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== null && value !== undefined));
  writeJson(dataFile(...CREDENTIALS), entries);
  if ("api_key" in update) {
    if (update.api_key) await SecureStore.setItemAsync(keyName(providerId), update.api_key);
    else await SecureStore.deleteItemAsync(keyName(providerId));
  }
}

export async function deleteCredential(providerId: string): Promise<void> {
  const entries = kept();
  if (providerId in entries) {
    delete entries[providerId];
    if (Object.keys(entries).length) writeJson(dataFile(...CREDENTIALS), entries);
    else removeFile(dataFile(...CREDENTIALS));
  }
  await SecureStore.deleteItemAsync(keyName(providerId));
}

export async function credential(providerId: string): Promise<Credential | null> {
  return credentialFor(await savedCredential(providerId), await llmSettings(), providerId);
}

// ---- A Job's Agent Threads, over its directory's files ----

function jobDocs(jobId: string): Docs {
  const file = (path: string) => jobs.file(jobId, ...path.split("/"));
  return {
    read: (path) => readJson(file(path)),
    write: (path, value) => writeJson(file(path), value),
    remove: (path) => void removeFile(file(path)),
  };
}

export const threadsOf = (jobId: string): ThreadStore => new ThreadStore(jobDocs(jobId));

// ---- What the tools reach on the phone ----

const sleep = (secs: number) => new Promise<void>((resolve) => setTimeout(resolve, secs * 1000));

// A Narration's events as its stream sends them (routes/narration.ts), until it ends.
async function* narrationEvents(id: string): AsyncGenerator<{ event: string; data: unknown }> {
  const queue: { event: string; data: unknown }[] = [];
  let wake: (() => void) | null = null;
  const stop = connect(`/narrations/${encodeURIComponent(id)}/events`, (event, data) => {
    let value = data;
    try {
      if (typeof data === "string") value = JSON.parse(data);
    } catch {
      // Text, as it is.
    }
    queue.push({ event, data: value });
    wake?.();
  }, null);
  if (stop === null) throw new Error("Narration isn't available on the phone yet");
  try {
    for (;;) {
      while (queue.length) {
        const next = queue.shift()!;
        yield next;
        if (["done", "failed", "cancelled"].includes(next.event)) return;
      }
      await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
    }
  } finally {
    stop();
  }
}

async function copied(jobId: string, reads: Read[]): Promise<Set<string>> {
  const made = new Set<string>();
  for (const read of reads) {
    try {
      const copies = read.media !== null ? mediaCopies(read.media) : sourceCopies(jobs.get(jobId));
      if ((await copies.find("full", makeRetime(read.source_start, read.source_end))) !== null) made.add(readKey(read));
    } catch {
      // An item gone, or without a size: no copy.
    }
  }
  return made;
}

// A file on the phone, by its path or file:// URI, added to the Media Library (add_asset kind "media").
async function addMedia(path: string): Promise<Record<string, unknown>> {
  const uri = path.startsWith("file://") ? path : `file://${path.startsWith("/") ? "" : "/"}${encodeURI(path)}`;
  const file = new File(uri);
  if (!file.exists) throw new Error(`No file ${path.replace(/^file:\/\//, "")}`);
  const name = decodeURIComponent(uri.split("/").pop() ?? "file");
  return (await media.add(uri, name)) as unknown as Record<string, unknown>;
}

function toolHost(jobId: string): ToolHost {
  return {
    async request(method, path, { json, params, headers }) {
      const query = params ? `?${new URLSearchParams(params)}` : "";
      const answer = await dispatch(method, `${path}${query}`, { body: json === undefined ? undefined : JSON.stringify(json), headers });
      const body = answer.body instanceof LocalFile ? undefined : answer.body;
      return { status: answer.status, body, text: body === undefined ? "" : JSON.stringify(body) };
    },
    newTitleStyle: () => textPresets.defaultPreset().style as unknown as Record<string, unknown>,
    copied: (reads) => copied(jobId, reads),
    addMedia,
    narration: narrationEvents,
    sleep,
    clock: () => Date.now() / 1000,
  };
}

// ---- The sessions ----

export class TurnRunning extends Error {}

// The API providers' adapters, by provider id.
const ADAPTERS: Record<string, Adapter> = {
  deepseek: chatAdapter,
  "openai-compatible": chatAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
};

interface Session {
  jobId: string;
  candidateId: string;
  tab: string;
  sessionId: string;
  provider: ApiProvider;
  model: string | null;
  credential: Credential | null;
  turn: string | null;
  running: Promise<void> | null;
  aborter: AbortController | null;
  // The Agent Thread its last turn was sent to.
  thread: string | null;
}

type Listener = (event: AgentEvent) => void;

class AgentSessions {
  private sessions = new Map<string, Session>();
  private watchers = new Map<string, Set<Listener>>();

  // Hear each event of `name`'s turns until the returned function is called.
  watch(name: string, listener: Listener): () => void {
    const set = this.watchers.get(name) ?? new Set();
    set.add(listener);
    this.watchers.set(name, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.watchers.delete(name);
    };
  }

  private publish(name: string, event: AgentEvent): void {
    for (const listener of [...(this.watchers.get(name) ?? [])]) {
      try {
        listener(event);
      } catch (error) {
        console.error("Agent stream", error);
      }
    }
  }

  // The turns running on the Candidate now, by tab.
  running(jobId: string, candidateId: string): Record<string, string> {
    const running: Record<string, string> = {};
    for (const session of this.sessions.values()) {
      if (session.jobId === jobId && session.candidateId === candidateId && session.running && session.turn) running[session.tab] = session.turn;
    }
    return running;
  }

  // Whether a turn runs in the Thread now, from any tab.
  threadBusy(jobId: string, candidateId: string, thread: string): boolean {
    return [...this.sessions.values()].some((session) => session.jobId === jobId && session.candidateId === candidateId && session.thread === thread && session.running);
  }

  // Start a turn of the tab's session in Agent Thread `thread`, and return its id. TurnRunning while
  // the session runs one.
  send(jobId: string, candidateId: string, tab: string, provider: ApiProvider, model: string | null, credential: Credential | null, prompt: string, thread: string, attached: ResolvedAttachments = NOTHING_ATTACHED): string {
    const key = `${jobId}/${candidateId}/${tab}`;
    let session = this.sessions.get(key);
    if (!session) {
      session = { jobId, candidateId, tab, sessionId: tokenHex(6), provider, model, credential, turn: null, running: null, aborter: null, thread: null };
      this.sessions.set(key, session);
    }
    if (session.running) throw new TurnRunning(`An Agent Turn is running in tab ${tab}`);
    Object.assign(session, { provider, model, credential, thread, turn: tokenHex(6), aborter: new AbortController() });
    const running = this.run(session, session.turn!, prompt, attached).finally(() => {
      if (session!.running === running) session!.running = null;
    });
    session.running = running;
    return session.turn!;
  }

  // Stop the tab's turn; false when none runs. It ends with `stop: "cancelled"`.
  async cancel(jobId: string, candidateId: string, tab: string): Promise<boolean> {
    const session = this.sessions.get(`${jobId}/${candidateId}/${tab}`);
    if (!session?.running) return false;
    session.aborter?.abort();
    await session.running;
    return true;
  }

  private async run(session: Session, turn: string, prompt: string, attached: ResolvedAttachments): Promise<void> {
    const name = topic(session.jobId, session.candidateId);
    const startedAt = new Date().toISOString();
    const model = session.model ?? session.credential?.model ?? session.provider.default_model;
    const signal = session.aborter!.signal;
    const thread = session.thread!;
    let parts: TranscriptTurn["parts"] = [];
    const revisions: number[] = [];
    let stop: TranscriptTurn["stop"] = "end_turn";
    const publish = (event: AgentEvent) => {
      parts = withEvent(parts, event);
      if (event.type === "tool_finished") {
        const call = event.call;
        const part = parts.find((each) => each.type === "tool" && each.call === call);
        event = { ...event, ui: part && part.type === "tool" ? (part.ui ?? null) : null };
      }
      this.publish(name, event);
    };
    publish({ type: "turn_started", turn, tab: session.tab, thread, provider: session.provider.id, model, prompt, attachments: attached.sent });
    try {
      const scope: Scope = { job_id: session.jobId, candidate_id: session.candidateId, session_id: session.sessionId, turn_id: turn };
      const host = toolHost(session.jobId);
      const input = {
        ...this.context(session, thread, withContext(attached.context, prompt)),
        turn,
        model,
        images: attached.images,
        tools: { list: () => SERVER_TOOLS, call: (tool: string, args: Record<string, unknown>) => callTool(host, scope, tool, args) },
      };
      if (session.credential === null) throw new Error(`${session.provider.label} has no key`);
      const step = ADAPTERS[session.provider.id]({
        label: session.provider.label,
        apiKey: session.credential.api_key,
        baseUrl: session.credential.base_url || session.provider.base_url,
        fetch: (url, init) => fetch(url, init),
        signal,
      });
      for await (let event of runApiTurn(input, step)) {
        if (signal.aborted) break;
        if (event.type === "turn_finished") {
          stop = event.stop;
          continue;
        }
        if (event.type === "tool_finished") {
          const revision = this.savedRevision(session, turn, revisions[revisions.length - 1] ?? null);
          if (revision !== null) revisions.push(revision);
          event = { ...event, revision };
        }
        publish(event);
      }
      if (signal.aborted) stop = "cancelled";
    } catch (error) {
      if (signal.aborted) stop = "cancelled";
      else {
        console.error(`Agent Turn ${turn} failed`, error);
        publish({ type: "error", turn, message: error instanceof Error ? error.message || error.name : String(error) });
        stop = "error";
      }
    }
    const [first, last] = revisions.length ? [revisions[0], revisions[revisions.length - 1]] : [null, null];
    const record: TranscriptTurn = {
      id: turn, provider: session.provider.id, model, prompt, attachments: attached.sent, context: attached.context, parts,
      first_revision: first, last_revision: last, stop, started_at: startedAt,
    };
    // Kept before it is announced, so that whoever hears it finished can Revert it at once.
    try {
      threadsOf(session.jobId).append(session.candidateId, thread, record);
    } catch (error) {
      console.error(`Agent Turn ${turn} wasn't kept`, error);
    }
    publish({ type: "turn_finished", turn, stop, first_revision: first, last_revision: last });
  }

  // The system prompt, and the Thread's earlier turns' words and context, without their images.
  private context(session: Session, thread: string, prompt: string): { system: string; history: ChatMessage[]; prompt: string } {
    const candidate = (jobs.loadCandidates(session.jobId) ?? []).find((each) => each.id === session.candidateId);
    if (!candidate) throw new Error(`Job ${session.jobId} has no Candidate ${session.candidateId}`);
    const turns = threadsOf(session.jobId).transcript(session.candidateId, thread);
    const history = turns.slice(-HISTORY_TURNS).flatMap((earlier): ChatMessage[] =>
      [
        { kind: "message" as const, role: "user" as const, text: withContext(earlier.context ?? "", earlier.prompt), images: [] },
        { kind: "message" as const, role: "assistant" as const, text: turnText(earlier), images: [] },
      ].filter((message) => message.text),
    );
    return { system: systemPrompt(SERVER.instructions, session.jobId, candidate as Candidate), history, prompt };
  }

  // The Revision the turn's last tool call saved: the newest of the Revision History, when it names
  // this turn and is newer than `last`.
  private savedRevision(session: Session, turn: string, last: number | null): number | null {
    const history = jobs.revisionHistory(session.jobId, session.candidateId);
    const newest = history[history.length - 1];
    if (!newest || newest.tab !== `agent:${turn}` || (last !== null && newest.revision <= last)) return null;
    return newest.revision;
  }
}

export const agentSessions = new AgentSessions();
