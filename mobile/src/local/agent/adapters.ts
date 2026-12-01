// The API tool loop's adapters (backend/app/agent/api_gemini.py, api_anthropic.py, api_chat.py): each
// streams one model step over its API with `fetch`, as the backend's SDKs send it (the same request
// bodies and headers, checked against the backend's own by test/local-agent.test.mjs), yielding the
// text and thoughts as they arrive. Expo's fetch streams a response's body (its `body.getReader()`), so
// the deltas reach the chat as the model writes them. Pure, with the fetch handed in.

import { pyJsonDumps } from "../render/py.ts";
import type { AgentEvent } from "./chat.ts";
import { ProviderFailed, type Exchange, type Reply, type Step, type Tool, type ToolCall, type ToolResult } from "./loop.ts";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// What a step is called with: the provider's label, its key, base URL and the fetch to call it with.
export interface AdapterContext {
  label: string;
  apiKey: string;
  baseUrl: string;
  fetch: Fetch;
  signal?: AbortSignal;
}

export type Adapter = (context: AdapterContext) => Step;

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// The response's body, line by line, as it streams in (or whole, where a fetch can't stream).
export async function* lines(response: Response): AsyncGenerator<string> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    for (const line of (await response.text()).split("\n")) yield line.replace(/\r$/, "");
    return;
  }
  // Split on the newline byte and decode whole lines: a character is never cut across two chunks.
  const decoder = new TextDecoder();
  let buffered = new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (value?.length) {
      const joined = new Uint8Array(buffered.length + value.length);
      joined.set(buffered);
      joined.set(value, buffered.length);
      buffered = joined;
    }
    let start = 0;
    let end: number;
    while ((end = buffered.indexOf(0x0a, start)) !== -1) {
      yield decoder.decode(buffered.subarray(start, end)).replace(/\r$/, "");
      start = end + 1;
    }
    buffered = buffered.slice(start);
    if (done) break;
  }
  if (buffered.length) yield decoder.decode(buffered).replace(/\r$/, "");
}

// The JSON of each `data:` line of a server-sent stream.
async function* dataOf(response: Response): AsyncGenerator<Json> {
  for await (const line of lines(response)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    yield JSON.parse(data);
  }
}

async function post(context: AdapterContext, url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  return context.fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: context.signal });
}

// ---- Gemini (google-genai's generate_content_stream) ----

// What Gemini's function declarations refuse in a JSON schema: references are inlined instead.
const REFUSED_KEYWORDS = new Set(["additionalProperties", "$defs", "definitions", "$schema", "$id", "$comment"]);

// `schema` without the keywords Gemini refuses, each `$ref` replaced by its definition; a definition
// that refers to itself is left an open object the second time.
export function geminiSchema(schema: Json): Json {
  const definitions = { ...(schema.definitions ?? {}), ...(schema.$defs ?? {}) };
  const clean = (node: Json, inlined: Set<string>): Json => {
    if (Array.isArray(node)) return node.map((item) => clean(item, inlined));
    if (node === null || typeof node !== "object") return node;
    if (typeof node.$ref === "string") {
      const name = node.$ref.split("/").pop();
      if (inlined.has(name) || !(name in definitions)) return { type: "object" };
      const beside = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "$ref"));
      return clean({ ...definitions[name], ...beside }, new Set([...inlined, name]));
    }
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => !REFUSED_KEYWORDS.has(key))
        .map(([key, value]) => [
          key,
          key === "properties" ? Object.fromEntries(Object.entries(value as Json).map(([name, each]) => [name, clean(each, inlined)])) : clean(value, inlined),
        ]),
    );
  };
  return clean(schema, new Set());
}

export function geminiTools(tools: Tool[]): Json[] {
  const declarations = tools.map((tool) => ({ description: tool.description || "", name: tool.name, parameters_json_schema: geminiSchema(tool.inputSchema) }));
  return declarations.length ? [{ functionDeclarations: declarations }] : [];
}

// google-genai sends a Blob's bytes in URL-safe base64.
const urlSafe = (data: string): string => data.replace(/\+/g, "-").replace(/\//g, "_");

function geminiContents(exchange: Exchange): Json[] {
  const contents: Json[] = [];
  // The ids Gemini gave the last reply's calls: a result answers with its call's id only then.
  let named = new Set<string>();
  for (const entry of exchange.entries) {
    if (Array.isArray(entry)) {
      contents.push({ parts: entry.map((result) => geminiResponse(result, named)), role: "user" });
    } else if (entry.kind === "message") {
      const images = entry.images.map((image) => ({ inlineData: { data: urlSafe(image.data), mime_type: image.media_type } }));
      contents.push({ parts: [...images, { text: entry.text }], role: entry.role === "user" ? "user" : "model" });
    } else {
      contents.push(entry.native);
      named = new Set(((entry.native as Json).parts as Json[]).map((part) => part.functionCall?.id).filter(Boolean));
    }
  }
  return contents;
}

function geminiResponse(result: ToolResult, named: Set<string>): Json {
  const said = result.ok ? { output: result.text } : { error: result.text };
  return { functionResponse: { ...(named.has(result.call.id) ? { id: result.call.id } : {}), name: result.call.name, response: said } };
}

// google-genai's APIError: the code and message of the error the API answered with.
async function geminiFailure(label: string, response: Response): Promise<ProviderFailed> {
  const text = await response.text();
  let message = text;
  try {
    const error = JSON.parse(text).error ?? JSON.parse(text)[0]?.error;
    if (error?.message !== undefined) message = error.message;
  } catch {
    // Not JSON: its text.
  }
  return new ProviderFailed(`${label} answered ${response.status}: ${message}`);
}

export const geminiAdapter: Adapter = (context) =>
  async function* step(exchange: Exchange, reply: Reply): AsyncGenerator<AgentEvent> {
    const tools = geminiTools(exchange.tools);
    const body = {
      contents: geminiContents(exchange),
      systemInstruction: { parts: [{ text: exchange.system }], role: "user" },
      ...(tools.length ? { tools } : {}),
      generationConfig: { thinkingConfig: { include_thoughts: true } },
    };
    const url = `${context.baseUrl.replace(/\/+$/, "")}/v1beta/models/${exchange.model}:streamGenerateContent?alt=sse`;
    const response = await post(context, url, { "Content-Type": "application/json", "x-goog-api-key": context.apiKey }, body);
    if (!response.ok) throw await geminiFailure(context.label, response);
    // Every part streamed, its thought signatures with it, goes back as the model's turn.
    const parts: Json[] = [];
    for await (const chunk of dataOf(response)) {
      if (chunk.error) throw new ProviderFailed(`${context.label} answered ${chunk.error.code}: ${chunk.error.message}`);
      const content = chunk.candidates?.[0]?.content;
      for (const part of (content?.parts as Json[] | undefined) ?? []) {
        parts.push(part);
        if (part.text && part.thought) {
          reply.thoughts += part.text;
          yield { type: "thought", turn: exchange.turn, delta: part.text };
        } else if (part.text) {
          reply.text += part.text;
          yield { type: "text", turn: exchange.turn, delta: part.text };
        }
        const call = part.functionCall;
        if (call !== undefined && call !== null) {
          // Gemini names a call only sometimes; the turn's events need a name for each.
          reply.calls.push({ id: call.id || `call-${reply.calls.length}`, name: call.name || "", arguments: pyJsonDumps(call.args || {}) });
        }
      }
    }
    reply.native = { parts, role: "model" };
  };

// ---- Anthropic Messages (the `anthropic` SDK's messages.stream) ----

// Streamed, so a long reply doesn't meet a request timeout.
export const MAX_TOKENS = 64_000;
// Its thinking is shown as the turn's thoughts: summarized, since the default leaves it empty.
const THINKING = { type: "adaptive", display: "summarized" };
const CACHED = { type: "ephemeral" };
// Replies whose tool calls may be cut short: none of them is run.
const UNFINISHED = ["max_tokens", "refusal"];
// The API version the backend's SDK sends.
export const ANTHROPIC_VERSION = "2026-10-21";

// The tools as Messages `tools`, a cache breakpoint on the last: they come first in the prompt.
export function anthropicTools(tools: Tool[]): Json[] {
  const declared: Json[] = tools.map((tool) => ({ name: tool.name, description: tool.description || "", input_schema: tool.inputSchema }));
  if (declared.length) declared[declared.length - 1].cache_control = CACHED;
  return declared;
}

function anthropicMessages(exchange: Exchange): Json[] {
  return exchange.entries.map((entry) => {
    if (Array.isArray(entry)) {
      return { role: "user", content: entry.map((result) => ({ type: "tool_result", tool_use_id: result.call.id, content: result.text, is_error: !result.ok })) };
    }
    if (entry.kind === "message") {
      if (!entry.images.length) return { role: entry.role, content: entry.text };
      const images = entry.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } }));
      return { role: entry.role, content: [...images, { type: "text", text: entry.text }] };
    }
    // Its thinking blocks go back as they came, signatures and all.
    return { role: "assistant", content: entry.native };
  });
}

// A content block as the SDK's final message holds it, and as it is sent back.
function finishedBlock(block: Json, json: string): Json {
  switch (block.type) {
    case "thinking":
      return { signature: block.signature ?? "", thinking: block.thinking ?? "", type: "thinking" };
    case "redacted_thinking":
      return { data: block.data, type: "redacted_thinking" };
    case "text":
      return { text: block.text ?? "", type: "text" };
    case "tool_use":
      return { id: block.id, input: json ? JSON.parse(json) : (block.input ?? {}), name: block.name, type: "tool_use" };
    default:
      return block;
  }
}

async function anthropicFailure(label: string, response: Response): Promise<ProviderFailed> {
  const text = await response.text();
  let message = text;
  try {
    message = JSON.parse(text).error?.message ?? text;
  } catch {
    // Not JSON: its text.
  }
  return new ProviderFailed(`${label} answered ${response.status}: ${message}`);
}

export const anthropicAdapter: Adapter = (context) =>
  async function* step(exchange: Exchange, reply: Reply): AsyncGenerator<AgentEvent> {
    const body = {
      max_tokens: MAX_TOKENS,
      messages: anthropicMessages(exchange),
      model: exchange.model,
      system: [{ type: "text", text: exchange.system, cache_control: CACHED }],
      tools: anthropicTools(exchange.tools),
      thinking: THINKING,
      stream: true,
    };
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${context.apiKey}`,
      "anthropic-version": ANTHROPIC_VERSION,
    };
    const response = await post(context, `${context.baseUrl.replace(/\/+$/, "")}/v1/messages`, headers, body);
    if (!response.ok) throw await anthropicFailure(context.label, response);
    const blocks: Json[] = [];
    const inputs: string[] = [];
    let stop: string | null = null;
    for await (const event of dataOf(response)) {
      if (event.type === "error") throw new ProviderFailed(`${context.label} answered: ${event.error?.message ?? JSON.stringify(event.error)}`);
      if (event.type === "content_block_start") {
        blocks[event.index] = { ...event.content_block };
        inputs[event.index] = "";
      } else if (event.type === "message_delta") {
        stop = event.delta?.stop_reason ?? stop;
      } else if (event.type === "content_block_delta") {
        const block = blocks[event.index];
        const delta = event.delta;
        if (delta.type === "thinking_delta") {
          block.thinking = (block.thinking ?? "") + delta.thinking;
          if (delta.thinking) {
            reply.thoughts += delta.thinking;
            yield { type: "thought", turn: exchange.turn, delta: delta.thinking };
          }
        } else if (delta.type === "text_delta") {
          block.text = (block.text ?? "") + delta.text;
          if (delta.text) {
            reply.text += delta.text;
            yield { type: "text", turn: exchange.turn, delta: delta.text };
          }
        } else if (delta.type === "signature_delta") {
          block.signature = delta.signature;
        } else if (delta.type === "input_json_delta") {
          inputs[event.index] += delta.partial_json;
        }
      }
    }
    const content = blocks.map((block, index) => finishedBlock(block, inputs[index]));
    reply.native = content;
    if (stop !== null && UNFINISHED.includes(stop)) return;
    reply.calls = content.filter((block) => block.type === "tool_use").map((block): ToolCall => ({ id: block.id, name: block.name, arguments: pyJsonDumps(block.input) }));
  };

// ---- OpenAI Chat Completions (DeepSeek, OpenAI-compatible) ----

export const chatTool = (tool: Tool): Json => ({ type: "function", function: { name: tool.name, description: tool.description || "", parameters: tool.inputSchema } });

function chatMessages(exchange: Exchange): Json[] {
  const messages: Json[] = [{ role: "system", content: exchange.system }];
  for (const entry of exchange.entries) {
    if (Array.isArray(entry)) {
      messages.push(...entry.map((result) => ({ role: "tool", tool_call_id: result.call.id, content: result.text })));
    } else if (entry.kind === "message") {
      const images = entry.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.media_type};base64,${image.data}` } }));
      messages.push({ role: entry.role, content: entry.images.length ? [{ type: "text", text: entry.text }, ...images] : entry.text });
    } else {
      const message: Json = { role: "assistant", content: entry.text || null };
      // DeepSeek's thinking mode wants a turn's reasoning back while its tool calls run.
      if (entry.thoughts) message.reasoning_content = entry.thoughts;
      if (entry.calls.length) {
        message.tool_calls = entry.calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments || "{}" } }));
      }
      messages.push(message);
    }
  }
  return messages;
}

export const chatAdapter: Adapter = (context) =>
  async function* step(exchange: Exchange, reply: Reply): AsyncGenerator<AgentEvent> {
    const body = { model: exchange.model, messages: chatMessages(exchange), tools: exchange.tools.map(chatTool), stream: true };
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${context.apiKey}` };
    const response = await post(context, `${context.baseUrl.replace(/\/+$/, "")}/chat/completions`, headers, body);
    if (!response.ok) {
      const said = Array.from(await response.text()).slice(0, 500).join("");
      throw new ProviderFailed(`${context.label} answered ${response.status}: ${said}`);
    }
    const calls = new Map<number, ToolCall>();
    for await (const chunk of dataOf(response)) {
      for (const choice of (chunk.choices as Json[] | undefined) ?? []) {
        const delta = choice.delta ?? {};
        if (delta.reasoning_content) {
          reply.thoughts += delta.reasoning_content;
          yield { type: "thought", turn: exchange.turn, delta: delta.reasoning_content };
        }
        if (delta.content) {
          reply.text += delta.content;
          yield { type: "text", turn: exchange.turn, delta: delta.content };
        }
        for (const piece of (delta.tool_calls as Json[] | undefined) ?? []) {
          const index = piece.index ?? 0;
          const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
          calls.set(index, call);
          const fn = piece.function ?? {};
          call.id = piece.id || call.id;
          call.name = fn.name || call.name;
          call.arguments += fn.arguments || "";
        }
      }
    }
    reply.calls = [...calls.values()];
  };
