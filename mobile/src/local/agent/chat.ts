// What an Agent Turn tells the editor as it runs (backend/app/agent/events.py), how the chat keeps it
// (transcript_store.py's parts: with_event, turn_text) and the Agent UI show_ui draws (ui_spec.py).
// Pure, so that node's tests run it.

import type { AgentEvent, AgentSentAttachment, AgentStop, AgentTurnPart, AgentUi } from "@/shared/api";

export type { AgentEvent, AgentStop, AgentTurnPart };

// How much of a tool call's input or output an event carries for the chat's tool card.
export const MAX_SHOWN = 4096;

export type ToolFinished = Extract<AgentEvent, { type: "tool_finished" }>;
export type TurnFinished = Extract<AgentEvent, { type: "turn_finished" }>;

// A turn's record in its Agent Thread (transcript_store.TranscriptTurn).
export interface TranscriptTurn {
  id: string;
  provider: string;
  model: string | null;
  prompt: string;
  attachments: AgentSentAttachment[];
  // The attachments' context blocks, as the Agent read them before the prompt.
  context: string;
  parts: AgentTurnPart[];
  first_revision: number | null;
  last_revision: number | null;
  stop: AgentStop;
  started_at: string;
}

// Whether `tool` is show_ui, which an ACP agent may name with its `mcp__…__` prefix.
export const isShowUi = (tool: string): boolean => tool === "show_ui" || tool.endsWith("__show_ui");

// `text` cut to MAX_SHOWN characters (code points, as Python counts them), with `…` when it was cut;
// a show_ui call's whole.
export function shown(text: string | null | undefined, tool = ""): string | null {
  if (text === null || text === undefined || text.length <= MAX_SHOWN || isShowUi(tool)) return text ?? null;
  const points = Array.from(text);
  return points.length <= MAX_SHOWN ? text : points.slice(0, MAX_SHOWN).join("") + "…";
}

export const topic = (jobId: string, candidateId: string): string => `agent:${jobId}:${candidateId}`;

// `parts` with `event` folded in: a delta extends the text or thought before it, a tool call adds a
// row that its finish fills in (a show_ui call's with its Agent UI).
export function withEvent(parts: AgentTurnPart[], event: AgentEvent): AgentTurnPart[] {
  const last = parts[parts.length - 1];
  if (event.type === "text" || event.type === "thought") {
    if (last && last.type === event.type) return [...parts.slice(0, -1), { type: event.type, text: last.text + event.delta }];
    return [...parts, { type: event.type, text: event.delta }];
  }
  if (event.type === "tool_started") {
    return [
      ...parts,
      { type: "tool", call: event.call, tool: event.tool, summary: event.summary, ok: null, error: null, revision: null, input: event.input ?? null, output: null, ui: null },
    ];
  }
  if (event.type === "tool_finished") {
    return parts.map((part) =>
      part.type === "tool" && part.call === event.call
        ? {
            ...part,
            ok: event.ok,
            error: event.error ?? null,
            revision: event.revision ?? null,
            output: event.output ?? null,
            input: part.input !== null && part.input !== undefined ? part.input : (event.input ?? null),
            ui: event.ok && isShowUi(part.tool) ? parsedUi(event.output ?? null) : null,
          }
        : part,
    );
  }
  return parts;
}

// What the Agent said in a turn, its thoughts and tool calls left out.
export const turnText = (turn: { parts: AgentTurnPart[] }): string =>
  turn.parts.map((part) => (part.type === "text" ? part.text : "")).join("");

// ---- Agent UI (ui_spec.py): a spec of one of five kinds, checked as its pydantic models check it ----

// The longest label of a choice.
export const LABEL_CHARS = 80;

class Invalid extends Error {}

type Fields = Record<string, unknown>;

const TONES = ["info", "success", "warning", "danger"];

function object(value: unknown, where: string): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Invalid(`${where}: Input should be a valid dictionary`);
  return value as Fields;
}

// The fields of `value`, refusing any not in `allowed` (extra="forbid") and requiring `required`.
function fields(value: unknown, where: string, allowed: string[], required: string[]): Fields {
  const given = object(value, where);
  for (const name of Object.keys(given)) if (!allowed.includes(name)) throw new Invalid(`${where}.${name}: Extra inputs are not permitted`);
  for (const name of required) if (!(name in given)) throw new Invalid(`${where}.${name}: Field required`);
  return given;
}

function text(value: unknown, where: string, max?: number): string {
  if (typeof value !== "string") throw new Invalid(`${where}: Input should be a valid string`);
  if (max !== undefined && Array.from(value).length > max) throw new Invalid(`${where}: String should have at most ${max} characters`);
  return value;
}

const optionalText = (value: unknown, where: string): string | undefined => (value === null || value === undefined ? undefined : text(value, where));

// str | int | float, as pydantic's smart union takes it: a bool is an int.
function cell(value: unknown, where: string): string | number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return value;
  throw new Invalid(`${where}: Input should be a valid string or number`);
}

function list(value: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value)) throw new Invalid(`${where}: Input should be a valid list`);
  if (value.length < min) throw new Invalid(`${where}: List should have at least ${min} items`);
  if (value.length > max) throw new Invalid(`${where}: List should have at most ${max} items`);
  return value;
}

// Without its unset fields, as model_dump(exclude_none=True) leaves them out.
const dropped = <T extends Fields>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, each]) => each !== undefined && each !== null)) as T;

// The spec as the chat draws it, or an Invalid error saying why it isn't one.
export function validatedUi(spec: unknown): AgentUi {
  const kind = object(spec, "spec").kind;
  if (kind === "choices") {
    const given = fields(spec, "spec.choices", ["kind", "title", "options"], ["kind", "options"]);
    const options = list(given.options, "spec.choices.options", 2, 6).map((option, i) => {
      const where = `spec.choices.options.${i}`;
      const choice = fields(option, where, ["label", "prompt", "detail"], ["label", "prompt"]);
      return dropped({ label: text(choice.label, `${where}.label`, LABEL_CHARS), prompt: text(choice.prompt, `${where}.prompt`), detail: optionalText(choice.detail, `${where}.detail`) });
    });
    return dropped({ kind, title: optionalText(given.title, "spec.choices.title"), options }) as AgentUi;
  }
  if (kind === "candidate") {
    const given = fields(spec, "spec.candidate", ["kind", "note", "frame"], ["kind"]);
    return dropped({ kind, note: optionalText(given.note, "spec.candidate.note"), frame: optionalText(given.frame, "spec.candidate.frame") }) as AgentUi;
  }
  if (kind === "table") {
    const given = fields(spec, "spec.table", ["kind", "title", "columns", "rows"], ["kind", "columns", "rows"]);
    const columns = list(given.columns, "spec.table.columns", 1, 8).map((column, i) => text(column, `spec.table.columns.${i}`));
    const rows = list(given.rows, "spec.table.rows", 0, 50).map((row, i) => list(row, `spec.table.rows.${i}`, 0, Infinity).map((each, j) => cell(each, `spec.table.rows.${i}.${j}`)));
    rows.forEach((row, i) => {
      if (row.length !== columns.length) throw new Invalid(`spec.table: Value error, rows[${i}] has ${row.length} cells, but there are ${columns.length} columns`);
    });
    return dropped({ kind, title: optionalText(given.title, "spec.table.title"), columns, rows }) as AgentUi;
  }
  if (kind === "key_values") {
    const given = fields(spec, "spec.key_values", ["kind", "title", "items"], ["kind", "items"]);
    const items = list(given.items, "spec.key_values.items", 1, 20).map((item, i) => {
      const where = `spec.key_values.items.${i}`;
      const pair = fields(item, where, ["label", "value"], ["label", "value"]);
      return { label: text(pair.label, `${where}.label`), value: cell(pair.value, `${where}.value`) };
    });
    return dropped({ kind, title: optionalText(given.title, "spec.key_values.title"), items }) as AgentUi;
  }
  if (kind === "callout") {
    const given = fields(spec, "spec.callout", ["kind", "tone", "title", "body", "checklist"], ["kind", "tone", "body"]);
    if (!TONES.includes(given.tone as string)) throw new Invalid(`spec.callout.tone: Input should be 'info', 'success', 'warning' or 'danger'`);
    const checklist =
      given.checklist === null || given.checklist === undefined
        ? undefined
        : list(given.checklist, "spec.callout.checklist", 0, Infinity).map((item, i) => {
            const where = `spec.callout.checklist.${i}`;
            const entry = fields(item, where, ["text", "done"], ["text", "done"]);
            if (typeof entry.done !== "boolean") throw new Invalid(`${where}.done: Input should be a valid boolean`);
            return { text: text(entry.text, `${where}.text`), done: entry.done };
          });
    return dropped({ kind, tone: given.tone, title: optionalText(given.title, "spec.callout.title"), body: text(given.body, "spec.callout.body"), checklist }) as AgentUi;
  }
  if (kind === undefined) throw new Invalid("spec: Unable to extract tag using discriminator 'kind'");
  throw new Invalid(`spec: Input tag '${String(kind)}' found using 'kind' does not match any of the expected tags: 'choices', 'candidate', 'table', 'key_values', 'callout'`);
}

export { Invalid as InvalidUi };

// A finished show_ui call's output as the spec the chat draws, or null when it isn't one.
export function parsedUi(output: string | null): AgentUi | null {
  if (output === null) return null;
  try {
    return validatedUi(JSON.parse(output));
  } catch {
    return null;
  }
}
