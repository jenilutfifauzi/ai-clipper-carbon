// Agent Attachments (backend/app/agent/attachments.py): what goes with one owner's message besides its
// words. A turn request names them; `resolve` turns them into the context the Agent reads before the
// prompt, the images the model sees, and what the chat keeps of them. An image is kept with the Job
// (jobs/<job>/agent/attachments/<id>.<extension>), for its chip in the chat.

import { Buffer } from "buffer";
import { File } from "expo-file-system";

import type { AgentSentAttachment, Candidate } from "@/shared/api";

import { canvasFor } from "../render/canvas";
import { ensureDir } from "../storage";
import { jobs } from "../stores/jobs";
import type { ChannelProfile } from "../stores/prompts";
import type { ImageInput } from "./loop";
import { tokenHex } from "./threads";

// How many go with one message.
export const MAX_ATTACHMENTS = 6;
// A text file's text, in UTF-8 bytes.
const MAX_TEXT_BYTES = 50 * 1024;
// An image's base64, as Anthropic limits it.
const MAX_IMAGE_BASE64 = 5 * 1024 * 1024;
// The pictures a model is sent, and the extension each is kept under.
export const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const IMAGES_DIR = ["agent", "attachments"];
const IMAGE_ID = /^[0-9a-f]{16}$/;
// A referenced Candidate's name: its hook, cut to this many characters.
const MAX_HOOK_NAME = 48;
// What a Candidate's summary leaves out: edits tied to its own range's Words and Cues.
const RANGE_BOUND = ["word_edits", "cue_edits"];

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// A field error as FastAPI answers a request body pydantic refuses (422).
export interface FieldError {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
}

export class InvalidAttachments extends Error {
  readonly errors: FieldError[];
  constructor(errors: FieldError[]) {
    super(errors.map((error) => error.msg).join("; "));
    this.errors = errors;
  }
}

// A referenced Candidate the Job doesn't have (404).
export class UnknownCandidate extends Error {}
// Attachments that can't go together, or with a message to this Candidate (400).
export class BadAttachments extends Error {}

export interface ResolvedAttachments {
  context: string;
  sent: AgentSentAttachment[];
  images: ImageInput[];
}

export const NOTHING_ATTACHED: ResolvedAttachments = { context: "", sent: [], images: [] };

// The owner's message as the Agent reads it: its context blocks, then their words.
export const withContext = (context: string, prompt: string): string => (context ? `${context}\n\n${prompt}` : prompt);

type Attachment =
  | { kind: "image"; name: string; media_type: string; data: string }
  | { kind: "text"; name: string; text: string }
  | { kind: "candidate"; candidate_id: string }
  | { kind: "channel_profile" };

// The attachments of a turn request, checked as its pydantic models check them (loc under "attachments").
export function checkedAttachments(given: unknown): Attachment[] {
  if (given === undefined) return [];
  const errors: FieldError[] = [];
  const at = (...loc: (string | number)[]) => ["body", "attachments", ...loc];
  if (!Array.isArray(given)) throw new InvalidAttachments([{ type: "list_type", loc: at(), msg: "Input should be a valid list", input: given }]);
  if (given.length > MAX_ATTACHMENTS) {
    throw new InvalidAttachments([{ type: "too_long", loc: at(), msg: `List should have at most ${MAX_ATTACHMENTS} items after validation, not ${given.length}`, input: given }]);
  }
  const checked = given.map((each, i): Attachment | null => {
    if (each === null || typeof each !== "object" || Array.isArray(each)) {
      errors.push({ type: "model_attributes_type", loc: at(i), msg: "Input should be a valid dictionary or object to extract fields from", input: each });
      return null;
    }
    const kind = (each as Json).kind;
    const field = (name: string, check: (value: Json) => string | null) => {
      const value = (each as Json)[name];
      if (value === undefined) errors.push({ type: "missing", loc: at(i, kind, name), msg: "Field required", input: each });
      else if (typeof value !== "string") errors.push({ type: "string_type", loc: at(i, kind, name), msg: "Input should be a valid string", input: value });
      else {
        const problem = check(value);
        if (problem) errors.push({ type: "value_error", loc: at(i, kind, name), msg: problem, input: value });
      }
      return typeof value === "string" ? value : "";
    };
    const named = () => {
      const name = field("name", (value) => (!value.trim() ? "String should have at least 1 character" : value.trim().length > 200 ? "String should have at most 200 characters" : null));
      return name.trim();
    };
    if (kind === "image") {
      const name = named();
      const mediaType = field("media_type", (value) => (value in IMAGE_TYPES ? null : "Input should be 'image/png', 'image/jpeg', 'image/webp' or 'image/gif'"));
      const data = field("data", (value) => {
        if (value.length > MAX_IMAGE_BASE64) return `Value error, is over ${MAX_IMAGE_BASE64 / 1024 / 1024} MB of base64`;
        return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value) ? null : "Value error, isn't base64";
      });
      return { kind, name, media_type: mediaType, data };
    }
    if (kind === "text") {
      const name = named();
      const text = field("text", (value) => (Buffer.byteLength(value, "utf8") > MAX_TEXT_BYTES ? `Value error, is over ${MAX_TEXT_BYTES / 1024} KB` : null));
      return { kind, name, text };
    }
    if (kind === "candidate") {
      const id = field("candidate_id", (value) => (value ? null : "String should have at least 1 character"));
      return { kind, candidate_id: id };
    }
    if (kind === "channel_profile") return { kind };
    errors.push({
      type: "union_tag_invalid",
      loc: at(i),
      msg: `Input tag '${String(kind)}' found using 'kind' does not match any of the expected tags: 'image', 'text', 'candidate', 'channel_profile'`,
      input: each,
    });
    return null;
  });
  if (errors.length) throw new InvalidAttachments(errors);
  return checked as Attachment[];
}

// The context, the images and the chat's record of what goes with a message to the Agent on
// `candidateId`; each image kept with the Job.
export function resolve(jobId: string, candidateId: string, attachments: Attachment[], profile: () => ChannelProfile): ResolvedAttachments {
  const blocks: string[] = [];
  const sent: AgentSentAttachment[] = [];
  const images: ImageInput[] = [];
  let candidates: Map<string, Candidate> | null = null;
  const referenced = new Set<string>();
  if (attachments.filter((each) => each.kind === "channel_profile").length > 1) throw new BadAttachments("The Channel Profile goes with a message at most once");
  for (const attachment of attachments) {
    if (attachment.kind === "image") {
      const imageId = keepImage(jobId, attachment.media_type, attachment.data);
      images.push({ media_type: attachment.media_type, data: attachment.data });
      sent.push({ kind: attachment.kind, name: attachment.name, id: imageId });
      continue;
    }
    let name: string;
    let body: string;
    if (attachment.kind === "text") [name, body] = [attachment.name, attachment.text];
    else if (attachment.kind === "channel_profile") [name, body] = ["Channel Profile", JSON.stringify(profile())];
    else {
      candidates ??= new Map((jobs.loadCandidates(jobId) ?? []).map((each) => [each.id, each]));
      [name, body] = referencedCandidate(candidates, candidateId, referenced, attachment.candidate_id);
    }
    blocks.push(block(attachment.kind, name, body));
    sent.push({ kind: attachment.kind, name, id: null });
  }
  return { context: blocks.join("\n\n"), sent, images };
}

// Where an image sent to the Job's Agent is kept and its media type; null for an id that isn't one.
export function imageFile(jobId: string, imageId: string): { file: File; type: string } | null {
  if (!IMAGE_ID.test(imageId)) return null;
  for (const [type, extension] of Object.entries(IMAGE_TYPES)) {
    const file = jobs.file(jobId, ...IMAGES_DIR, `${imageId}.${extension}`);
    if (file.exists) return { file, type };
  }
  return null;
}

// Delete the images `resolve` kept for a message that didn't go out.
export function forgetImages(jobId: string, sent: AgentSentAttachment[]): void {
  for (const attachment of sent) {
    const found = attachment.id ? imageFile(jobId, attachment.id) : null;
    if (found) found.file.delete();
  }
}

function keepImage(jobId: string, mediaType: string, data: string): string {
  const imageId = tokenHex(8);
  const file = jobs.file(jobId, ...IMAGES_DIR, `${imageId}.${IMAGE_TYPES[mediaType]}`);
  ensureDir(file.parentDirectory);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(new Uint8Array(Buffer.from(data, "base64")));
  return imageId;
}

// A referenced Candidate's name and summary: its edit as get_candidate gives it, without what only its
// own range's Words and Cues make sense of.
function referencedCandidate(candidates: Map<string, Candidate>, openId: string, referenced: Set<string>, wanted: string): [string, string] {
  if (wanted === openId) throw new BadAttachments("A message can't reference the Candidate it edits");
  if (referenced.has(wanted)) throw new BadAttachments(`Candidate ${wanted} is referenced twice`);
  const found = candidates.get(wanted);
  if (!found) throw new UnknownCandidate(`This Job has no Candidate ${wanted}`);
  referenced.add(wanted);
  const { width, height } = canvasFor(found.aspect);
  const summary = Object.fromEntries(Object.entries(found).filter(([key]) => !RANGE_BOUND.includes(key)));
  return [hookName(found.hook_text) || found.id, pyDumps({ ...summary, canvas: { width, height } })];
}

// json.dumps(value, ensure_ascii=False): Python's separators, its text as it is.
function pyDumps(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(pyDumps).join(", ")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, each]) => each !== undefined)
      .map(([key, each]) => `${JSON.stringify(key)}: ${pyDumps(each)}`)
      .join(", ")}}`;
  }
  return JSON.stringify(value);
}

// A hook on one line without its Emphasis marks, cut to MAX_HOOK_NAME characters.
function hookName(hook: string): string {
  const line = hook.replace(/\*/g, "").split(/\s+/).filter(Boolean).join(" ");
  const points = Array.from(line);
  return points.length <= MAX_HOOK_NAME ? line : `${points.slice(0, MAX_HOOK_NAME - 1).join("").trimEnd()}…`;
}

// html.escape(text), quotes too.
const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

// A context block, its body's own closing tags neutralised so that it can't end the block early.
function block(kind: string, name: string, body: string): string {
  return `<context kind="${kind}" name="${escape(name)}">\n${body.replace(/<\/(?=context)/gi, "<\\/")}\n</context>`;
}
