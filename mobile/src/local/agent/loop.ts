// The API tool loop (backend/app/agent/api_loop.py): an Agent Turn run against a model's HTTP API, the
// tool calls it asks for run by the phone's scoped tools (tools.ts). The loop is the same for every
// API; an adapter (adapters.ts) speaks one of them: it streams one model step from the turn's exchange
// so far. Pure, so that node's tests run it.

import { pyJsonDumps } from "../render/py.ts";
import { shown, type AgentEvent } from "./chat.ts";

// Model replies a turn may make before it is stopped: each but the last runs tool calls.
export const MAX_STEPS = 30;
// A tool result longer than this (in bytes) is cut, with a note, before the model reads it.
export const MAX_RESULT_BYTES = 12_000;
// How many earlier turns' words the model is sent.
export const HISTORY_TURNS = 10;

export class ProviderFailed extends Error {}

// A tool as the MCP server lists it.
export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  // As JSON text, as the model wrote it.
  arguments: string;
}

export interface ToolResult {
  call: ToolCall;
  ok: boolean;
  // Trimmed to MAX_RESULT_BYTES; why it failed when it did.
  text: string;
}

// One model step: its words, its thinking, its tool calls, and the reply as its API gave it (`native`),
// which the adapter sends back as is (thinking signatures).
export interface Reply {
  kind: "reply";
  text: string;
  thoughts: string;
  calls: ToolCall[];
  native: unknown;
}

export const newReply = (): Reply => ({ kind: "reply", text: "", thoughts: "", calls: [], native: null });

export interface ImageInput {
  media_type: string;
  // Base64.
  data: string;
}

// A turn's words: the owner's prompt, or what the Agent answered.
export interface ChatMessage {
  kind: "message";
  role: "user" | "assistant";
  text: string;
  // The images sent with the current turn's prompt; an earlier turn's words go without theirs.
  images: ImageInput[];
}

export type Entry = ChatMessage | Reply | ToolResult[];

export interface Exchange {
  turn: string;
  model: string | null;
  system: string;
  tools: Tool[];
  entries: Entry[];
}

// Stream the model's next reply to the exchange into `reply`, yielding its text and thoughts as they come.
export type Step = (exchange: Exchange, reply: Reply) => AsyncIterable<AgentEvent>;

// The scoped tools as the loop reaches them.
export interface Tools {
  list(): Tool[];
  // Whether the call succeeded, and its result's text (or why it failed), as the MCP server answers.
  call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }>;
}

export interface TurnInput {
  turn: string;
  model: string | null;
  system: string;
  history: ChatMessage[];
  prompt: string;
  images: ImageInput[];
  tools: Tools;
}

// Ask, run the tool calls asked for, feed their results back, until a reply calls none or MAX_STEPS
// replies have been made.
export async function* runApiTurn(input: TurnInput, step: Step): AsyncGenerator<AgentEvent> {
  const exchange: Exchange = {
    turn: input.turn,
    model: input.model,
    system: input.system,
    tools: input.tools.list(),
    entries: [...input.history, { kind: "message", role: "user", text: input.prompt, images: input.images }],
  };
  for (let i = 0; i < MAX_STEPS; i++) {
    const reply = newReply();
    yield* step(exchange, reply);
    exchange.entries.push(reply);
    if (!reply.calls.length) {
      yield { type: "turn_finished", turn: input.turn, stop: "end_turn", first_revision: null, last_revision: null };
      return;
    }
    const results: ToolResult[] = [];
    for (const call of reply.calls) {
      yield { type: "tool_started", turn: input.turn, call: call.id, tool: call.name, summary: toolSummary(call.name, argumentsOf(call)), input: shown(call.arguments, call.name) };
      const { ok, text } = await runTool(input.tools, call);
      results.push({ call, ok, text: trimmed(text) });
      yield { type: "tool_finished", turn: input.turn, call: call.id, ok, error: ok ? null : text, revision: null, output: ok ? shown(text, call.name) : null, input: null, ui: null };
    }
    exchange.entries.push(results);
  }
  yield { type: "turn_finished", turn: input.turn, stop: "step_limit", first_revision: null, last_revision: null };
}

// One line on what a call does, from its arguments.
export function toolSummary(name: string, args: Record<string, unknown> | null): string {
  if (args === null) return "arguments that aren't JSON";
  if (name === "edit_candidate") {
    const changes = args.changes;
    const keys = changes && typeof changes === "object" ? Object.keys(changes) : typeof changes === "string" ? Array.from(changes) : [];
    return "sets " + (keys.join(", ") || "nothing");
  }
  if (name === "merge_candidate_items") {
    const counts = Object.entries(args).filter(([, items]) => Array.isArray(items)).map(([kind, items]) => `${kind} ×${(items as unknown[]).length}`);
    return "merges " + (counts.join(", ") || "nothing");
  }
  const parts = Object.entries(args)
    .filter(([key]) => key !== "job_id" && key !== "candidate_id")
    .map(([key, value]) => `${key}=${short(value)}`);
  return Array.from(parts.join(", ")).slice(0, 120).join("");
}

function short(value: unknown): string {
  const text = typeof value === "string" ? value : pyJsonDumps(value);
  const points = Array.from(text);
  return points.length <= 40 ? text : points.slice(0, 39).join("") + "…";
}

// `text`, cut to MAX_RESULT_BYTES with a note when it is longer.
export function trimmed(text: string): string {
  const data = new TextEncoder().encode(text);
  if (data.length <= MAX_RESULT_BYTES) return text;
  // decode(errors="ignore"): a character cut in two is dropped.
  let end = MAX_RESULT_BYTES;
  while (end > 0 && (data[end] & 0xc0) === 0x80) end--;
  const kept = new TextDecoder().decode(data.slice(0, end));
  return `${kept}\n[trimmed: the result was ${data.length} bytes, of which the first ${MAX_RESULT_BYTES} are shown; ask for less]`;
}

// The call's arguments, or null when they aren't a JSON object.
export function argumentsOf(call: ToolCall): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments || "{}");
  } catch {
    return null;
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

async function runTool(tools: Tools, call: ToolCall): Promise<{ ok: boolean; text: string }> {
  const parsed = argumentsOf(call);
  if (parsed === null) return { ok: false, text: `The arguments of ${call.name} weren't a JSON object: ${Array.from(call.arguments).slice(0, 200).join("")}` };
  try {
    return await tools.call(call.name, parsed);
  } catch (error) {
    return { ok: false, text: `${call.name} failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
