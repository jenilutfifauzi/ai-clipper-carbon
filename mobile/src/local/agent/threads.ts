// The chats of each Candidate, its Agent Threads (backend/app/agent/transcript_store.py): a Job's
// agent/<candidate>/index.json lists them, and agent/<candidate>/<thread>.json keeps each one's
// finished Agent Turns, written whole as each turn finishes. Pure over the Job's documents (`Docs`), so
// that node's tests run it; the phone's are the Job directory's files (sessions.ts).

import type { AgentThread } from "@/shared/api";

import type { TranscriptTurn } from "./chat.ts";

export const TRANSCRIPTS_DIR = "agent";
export const NEW_TITLE = "New chat";
// How much of its first prompt titles a Thread.
const TITLE_CHARS = 60;
// A Thread's id, as made here: also what keeps a request's id from naming a path elsewhere.
const THREAD_ID = /^[0-9a-f]{1,32}$/;

// A Job's JSON documents, by their path in its directory.
export interface Docs {
  read(path: string): unknown;
  write(path: string, value: unknown): void;
  remove(path: string): void;
}

export class NoThread extends Error {}

// secrets.token_hex(6).
export const tokenHex = (bytes = 6): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");

const title = (prompt: string): string => Array.from(prompt.split(/\s+/).filter(Boolean).join(" ")).slice(0, TITLE_CHARS).join("") || NEW_TITLE;

export class ThreadStore {
  private readonly docs: Docs;
  private readonly now: () => Date;

  constructor(docs: Docs, now: () => Date = () => new Date()) {
    this.docs = docs;
    this.now = now;
  }

  // The Candidate's Threads, the most recently used first; none before its first.
  list(candidateId: string): AgentThread[] {
    return [...this.index(candidateId)].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }

  // The Thread a request naming none goes to: the most recently used, made now when there is none.
  newest(candidateId: string): AgentThread {
    return this.list(candidateId)[0] ?? this.create(candidateId);
  }

  create(candidateId: string, named = NEW_TITLE): AgentThread {
    const at = this.now().toISOString();
    const thread = { id: tokenHex(6), title: named, created_at: at, updated_at: at };
    this.writeIndex(candidateId, [thread, ...this.index(candidateId)]);
    return thread;
  }

  // Throws NoThread for a Thread the Candidate hasn't got.
  rename(candidateId: string, threadId: string, named: string): AgentThread {
    const threads = this.index(candidateId);
    const renamed = { ...found(threads, threadId), title: named };
    this.writeIndex(candidateId, threads.map((each) => (each.id === threadId ? renamed : each)));
    return renamed;
  }

  // Forget the Thread and its turns. Throws NoThread for one the Candidate hasn't got.
  remove(candidateId: string, threadId: string): void {
    const threads = this.index(candidateId);
    found(threads, threadId);
    this.writeIndex(candidateId, threads.filter((each) => each.id !== threadId));
    this.docs.remove(this.turnsPath(candidateId, threadId));
  }

  // The Thread's finished turns, oldest first; none before its first.
  transcript(candidateId: string, threadId: string): TranscriptTurn[] {
    return (this.docs.read(this.turnsPath(candidateId, threadId)) as TranscriptTurn[] | undefined) ?? [];
  }

  // Keep the finished turn in its Thread, which becomes the newest; a Thread still titled "New chat"
  // takes its title from the turn's prompt. A Thread deleted meanwhile is listed again.
  append(candidateId: string, threadId: string, turn: TranscriptTurn): void {
    const threads = this.index(candidateId);
    this.docs.write(this.turnsPath(candidateId, threadId), [...this.transcript(candidateId, threadId), turn]);
    const at = this.now().toISOString();
    const thread = threads.find((each) => each.id === threadId) ?? { id: threadId, title: NEW_TITLE, created_at: at, updated_at: at };
    const updated = { ...thread, title: thread.title === NEW_TITLE ? title(turn.prompt) : thread.title, updated_at: at };
    this.writeIndex(candidateId, [updated, ...threads.filter((each) => each.id !== threadId)]);
  }

  // A finished turn of any of the Candidate's Threads.
  findTurn(candidateId: string, turnId: string): TranscriptTurn | null {
    for (const thread of this.list(candidateId)) {
      const kept = this.transcript(candidateId, thread.id).find((turn) => turn.id === turnId);
      if (kept) return kept;
    }
    return null;
  }

  private index(candidateId: string): AgentThread[] {
    return (this.docs.read(`${TRANSCRIPTS_DIR}/${candidateId}/index.json`) as AgentThread[] | undefined) ?? [];
  }

  private writeIndex(candidateId: string, threads: AgentThread[]): void {
    this.docs.write(`${TRANSCRIPTS_DIR}/${candidateId}/index.json`, threads);
  }

  private turnsPath(candidateId: string, threadId: string): string {
    if (!THREAD_ID.test(threadId)) throw new NoThread(`No Agent Thread '${threadId}'`);
    return `${TRANSCRIPTS_DIR}/${candidateId}/${threadId}.json`;
  }
}

function found(threads: AgentThread[], threadId: string): AgentThread {
  const thread = threads.find((each) => each.id === threadId);
  if (!thread) throw new NoThread(`No Agent Thread '${threadId}'`);
  return thread;
}
