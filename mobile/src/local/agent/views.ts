// What the Agent's tools give back, and the pieces of a Candidate they change: the module-level
// helpers of backend/app/mcp_server.py (_plan_view, _template_items, _merge, _message …), ported as
// they are so that a tool's result is the server's. Pure, so that node's tests run it
// (test/local-agent.test.mjs, against test/fixtures/agent.json).

import { pictureAt, keyTimes, type Picture } from "../render/planner.ts";
import { boundsAt, type PictureLayer } from "../render/plannerText.ts";
import { pyJsonDumps, pyRound, pyStr } from "../render/py.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Dict = Record<string, Json>;

// A tool's result as the MCP server sends it: its JSON, indented by 2 (pydantic_core.to_json). A float
// that is a whole number is written as an int (2, not 2.0): JSON keeps no difference between them.
export const resultText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

// ---- mcp_server's small helpers ----

export function times(item: Dict, ...keys: string[]): Dict {
  return Object.fromEntries(keys.map((key) => [key, typeof item[key] === "number" ? pyRound(item[key], 2) : item[key]]));
}

export function compact(view: Dict): Dict {
  return Object.fromEntries(Object.entries(view).filter(([, value]) => value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0)));
}

const pick = (item: Dict, keys: readonly string[]): Dict => Object.fromEntries(keys.map((key) => [key, item[key]]));
const without = (item: Dict, key: string): Dict => Object.fromEntries(Object.entries(item).filter(([name]) => name !== key));

const FACE_KEYS = ["id", "label", "typographic_family", "weight", "italic", "bundled", "restricted", "copyright", "licence", "licence_url"];

// A Face as the tools list it: without its measures and URL, and without licence fields its font leaves empty.
export const faceView = (face: Dict): Dict => Object.fromEntries(FACE_KEYS.filter((key) => face[key] !== "").map((key) => [key, face[key]]));
// A ready speech engine as list_assets lists it: what /api/voices says but `ready`.
export const engineView = (engine: Dict): Dict => without(engine, "ready");
// An Imported Look as the tools list it: without the tables fitted for the preview.
export const lookView = (look: Dict): Dict => without(look, "fit");

// A Template as the tools list it (_template_view).
export function templateView(template: Dict): Dict {
  const layers = Object.entries(template.layers as Record<string, Dict[]>).flatMap(([kind, listed]) =>
    listed.map((layer) => ({
      kind,
      id: layer.item.id,
      ...("text" in layer.item ? { text: layer.item.text } : {}),
      start: layer.item.start,
      secs: layer.item.secs,
      anchor: layer.anchor.kind,
      edges: [layer.anchor.start, layer.anchor.end],
    })),
  );
  let view: Dict = pick(template, ["id", "name", "created_at", "updated_at"]);
  view = { ...view, intro_secs: template.intro.secs, outro_secs: template.outro.secs, layers };
  view = { ...view, ...pick(template, ["preset_id", "layout", "kicker"]) };
  if ("default" in template) view.default = template.default;
  return template.notices?.length ? { ...view, notices: template.notices } : view;
}

const TEMPLATE_LISTS = ["text_layers", "shapes", "music", "overlays", "adjustment_layers", "segments", "transitions", "word_edits", "cue_edits"];

// A Candidate's Template items, with the Template that put each there, by its id and name, or "deleted".
export function templateItems(candidate: Dict, names: Record<string, string>): Dict[] {
  return TEMPLATE_LISTS.flatMap((kind) =>
    ((candidate[kind] as Dict[] | undefined) ?? [])
      .filter((item) => item.template)
      .map((item) => ({ kind, ...itemKey(item), template_id: item.template, template: names[item.template] ?? "deleted" })),
  );
}

function itemKey(item: Dict): Dict {
  if ("id" in item) return { id: item.id };
  if ("after" in item) return { after: item.after };
  return { at: item.at, media: item.media };
}

// ---- Errors: an API route's answer as the tool's error (mcp_server._message) ----

export class ToolError extends Error {}

// An edit made from a Revision the Candidate has moved past; `candidate` is it as it is now.
export class StaleCandidate extends ToolError {
  readonly candidate: Dict;

  constructor(message: string, candidate: Dict) {
    super(message);
    this.candidate = candidate;
  }
}

// httpx's reason phrases for the statuses the routes answer with.
const REASONS: Record<number, string> = {
  400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 413: "Content Too Large",
  422: "Unprocessable Content", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable",
};

// The Candidate as it is now, when an edit was refused for being made from an older Revision.
export function staleCandidate(status: number, detail: Json): Dict | null {
  return status === 409 && detail !== null && typeof detail === "object" && !Array.isArray(detail) ? (detail.candidate ?? null) : null;
}

// An API error's `detail` as one line; `detail` undefined when the body had none (then its text).
export function apiMessage(status: number, detail: Json, text: string): string {
  if (detail === undefined || detail === null) return `${status} ${REASONS[status] ?? ""}: ${text}`;
  if (Array.isArray(detail)) return detail.map((error: Dict) => `${(error.loc as Json[]).slice(1).map(String).join(".")}: ${error.msg}`).join("; ");
  const current = staleCandidate(status, detail);
  if (current !== null) return `${detail.message}. The Candidate now: ${pyJsonDumps(current)}`;
  if (typeof detail === "object") {
    const uses = (detail.uses ?? []) as Dict[];
    if (uses.some((use) => "where" in use)) return String(detail.message);
    const listed = uses.map((use) => `${use.title} (Job ${use.job_id}, Candidate ${use.candidate_id})`).join(", ");
    return listed ? `${detail.message}: ${listed}` : String(detail.message ?? "None");
  }
  return String(detail);
}

// ---- Items: merging patches into a Candidate's lists, and removing items by key ----

// The field (or fields) that identify an item of each list within its Candidate.
export const ITEM_KEYS: Record<string, string | string[]> = {
  text_layers: "id", shapes: "id", music: "id", overlays: "id", segments: "id", transitions: "after",
  word_edits: ["at", "media"], layout_overrides: "at", cue_edits: ["at", "media"], adjustment_layers: "id",
};
// Two times closer than this are the same `at`.
const SAME_SECS = 0.01;
// The stroke a figure without one gets when it becomes a line or an arrow (candidates.SWITCHED_THICKNESS).
export const SWITCHED_THICKNESS = 12;
const ALL_STROKE = new Set(["line", "arrow"]);

export function same(a: Json, b: Json): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < SAME_SECS;
  return pyStrOf(a) === pyStrOf(b);
}

// str() of a JSON value, as `_same` compares a key given as a number with one saved as text.
function pyStrOf(value: Json): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : pyStr(value);
  return typeof value === "string" ? value : JSON.stringify(value);
}

const keyNames = (key: string | string[]): string[] => (typeof key === "string" ? [key] : key);

export const sameKey = (item: Dict, other: Dict, key: string | string[]): boolean => keyNames(key).every((name) => same(item[name], other[name]));

// A key remove_candidate_items is given ({at, media} for a Word Edit's or Cue Edit's), as the fields of the item it names.
export function keyItem(key: string | string[], wanted: Json): Dict {
  if (isCueKey(wanted)) return { at: wanted.at, media: wanted.media ?? null };
  return { [keyNames(key)[0]]: wanted };
}

export const isCueKey = (value: Json): value is { at: number; media?: string | null } => value !== null && typeof value === "object" && !Array.isArray(value);

// A key as a refusal names it.
export function keyShown(wanted: Json): string {
  if (!isCueKey(wanted)) return typeof wanted === "number" ? pyNumber(wanted) : String(wanted);
  const shown = Object.entries({ at: wanted.at, media: wanted.media ?? null }).filter(([, value]) => value !== null);
  return `{${shown.map(([name, value]) => `'${name}': ${typeof value === "number" ? pyNumber(value) : `'${value}'`}`).join(", ")}}`;
}

// A float key as Python prints it (CueKey's `at` and a `str | float` key are floats once validated).
const pyNumber = pyStr;

export const keyName = (key: string | string[]): string => (typeof key === "string" ? key : key.join("/"));

// `item` with the fields of `patch`, a field that is an object (a Transform) merged field by field.
export function mergedFields(item: Dict, patch: Dict): Dict {
  const merged: Dict = { ...item };
  for (const [name, value] of Object.entries(patch)) {
    merged[name] = isObject(value) && isObject(item[name]) ? mergedFields(item[name], value) : value;
  }
  return merged;
}

const isObject = (value: Json): value is Dict => value !== null && typeof value === "object" && !Array.isArray(value);

// `items` with each patch merged into the item with its key, or added after them.
export function mergeItems(items: Dict[], patches: Dict[], key: string | string[]): Dict[] {
  const merged = [...items];
  for (const patch of patches) {
    const at = merged.findIndex((item) => sameKey(item, patch, key));
    if (at === -1) merged.push(patch);
    else merged[at] = mergedFields(merged[at], patch);
  }
  if (keyNames(key).includes("at")) {
    // In the order the backend saves them (review.py's _timeline_key); a stable sort, as Python's.
    merged.sort((a, b) => {
      const [ma, mb] = [a.media || "", b.media || ""];
      return ma < mb ? -1 : ma > mb ? 1 : a.at - b.at;
    });
  }
  return merged;
}

// A Shape's patch that switches one with no stroke to a line or an arrow, with the stroke it then needs.
export function switchedStroke(shapes: Dict[], patch: Dict): Dict {
  const style = (patch.style ?? {}) as Dict;
  const shape = shapes.find((each) => same(each.id, patch.id));
  if (!shape || style.kind === undefined || style.kind === null || !ALL_STROKE.has(style.kind) || shape.style.stroke_width) return patch;
  const stroke = { stroke_width: SWITCHED_THICKNESS, stroke_colour: shape.style.fill || shape.style.stroke_colour };
  return { ...patch, style: { ...stroke, ...style } };
}

// ---- The dry run: a Preview Plan as an agent reads it (_plan_view) ----

const EASES: Record<string, number[]> = {
  linear: [0.0, 0.0, 1.0, 1.0],
  ease_in: [0.42, 0.0, 1.0, 1.0],
  ease_out: [0.0, 0.0, 0.58, 1.0],
  ease_in_out: [0.42, 0.0, 0.58, 1.0],
};
const PRESET_REACH = 0.005;

const easeName = (ease: number[]): string | null =>
  Object.entries(EASES).find(([, preset]) => preset.every((value, i) => Math.abs(ease[i] - value) <= PRESET_REACH))?.[0] ?? null;

const NEUTRAL: Record<string, number> = {
  temperature: 6500, tint: 0, saturation: 0, exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  sharpen: 0, fade: 0, vignette: 0,
};

// What of a reversed item's video is read, for whether its full-size copy is made.
export interface Read {
  media: string | null;
  source_start: number;
  source_end: number;
}

export const readKey = (read: Read): string => `${read.media ?? ""}|${read.source_start}|${read.source_end}`;

// Every reversed read of a plan: the Segments in Reverse, and the Music Clips and Overlays (_retimed).
export function reversedReads(plan: Dict): Read[] {
  const reads: Read[] = (plan.segments as Dict[]).filter((segment) => segment.reverse).map((segment) => pick(segment, ["media", "source_start", "source_end"]) as Read);
  for (const event of [...(plan.audio as Dict[]), ...(plan.overlays as Dict[]), ...((plan.behind as Dict[] | undefined) ?? [])]) {
    if (event.reverse && "offset" in event) reads.push(videoReadOf(event));
  }
  return reads;
}

const videoReadOf = (event: Dict): Read => ({
  media: event.media,
  source_start: event.offset,
  source_end: event.offset + (event.end - event.start) * event.speed,
});

const box = (bounds: Dict): Dict => ({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });

function keysView(keys: Dict, start = 0.0): Dict {
  return Object.fromEntries(
    Object.entries(keys).map(([prop, given]) => [
      prop,
      (given as Dict[]).map((key) => ({ at: pyRound(start + key.at, 3), value: pyRound(key.value, 4), ease: easeName(key.ease) ?? key.ease })),
    ]),
  );
}

const pictureView = (picture: Dict): Dict => pick(picture, ["bounds", "rotation", "crop", "opacity"]);

function motionView(picture: Dict, frame: [number, number]): Dict {
  if (!Object.keys(picture.motion).length) return {};
  const drawn = picture as unknown as Picture;
  const bounds = keyTimes(drawn).map((at) => ({ at: pyRound(at, 3), bounds: box(pictureAt(drawn, at, frame).bounds as unknown as Dict) }));
  return { keys: keysView(picture.motion), bounds_at_keys: bounds };
}

function layerView(event: Dict, frame: [number, number], pictureUrl: (name: string) => string, ...shown: string[]): Dict {
  const view: Dict = { id: event.layer.id, ...times(event, "start", "end", ...shown), bounds: event.bounds, picture: pictureUrl(event.image) };
  if (!Object.keys(event.picture.motion).length) return view;
  const bounds = keyTimes(event.picture as Picture).map((at) => ({
    at: pyRound(at, 3),
    bounds: box(boundsAt(event as unknown as PictureLayer, at, frame) as unknown as Dict),
  }));
  return { ...view, keys: keysView(event.picture.motion), bounds_at_keys: bounds };
}

function effectsView(stack: Dict[]): Dict[] | null {
  return stack.length ? stack.map((applied) => ({ id: applied.id, params: applied.params })) : null;
}

function backgroundView(background: Dict | null | undefined): Dict | null {
  if (background === null || background === undefined) return null;
  return { kind: background.kind, ...(background.kind === "colour" ? { colour: background.colour } : {}), ...compact({ image: background.image }) };
}

function gradeView(grade: Dict): Dict | null {
  const adjust = Object.fromEntries(Object.entries(grade.adjust as Dict).filter(([dial, value]) => value !== NEUTRAL[dial]));
  const looked = grade.look !== null ? { look: grade.look, intensity: grade.intensity } : {};
  const view = compact({ adjust: Object.keys(adjust).length ? adjust : null, ...looked });
  return Object.keys(view).length ? view : null;
}

function cueView(cue: Dict): Dict {
  const area = cue.area;
  return {
    ...times(cue, "start", "end"),
    lines: (cue.lines as Dict[][]).map((line) => line.map((word) => word.text).join(" ")),
    plain: cue.plain,
    centre: [pyRound(area.x + area.width / 2), pyRound(area.y + area.height / 2)],
    size: cue.size,
    key: compact({ at: pyRound(cue.key.at, 3), media: cue.key.media }),
    ...(cue.edited ? { edited: true } : {}),
    joinable: cue.joinable,
    ...(cue.needs_join ? { needs_join: true } : {}),
  };
}

// A Cue Edit with only the fields it sets (None, 0 and False are Python's unset values alike).
const cueEditView = (edit: Dict): Dict =>
  Object.fromEntries(Object.entries(edit).filter(([name, value]) => name === "at" || (value !== null && value !== 0 && value !== false)));

function ended(segments: Dict[], transition: Dict): Dict {
  const found = segments.find((segment) => segment.start < transition.start && Math.abs(segment.end - transition.end) < SAME_SECS);
  if (!found) throw new Error("StopIteration");
  return found;
}

function animationView(event: Dict): Dict {
  const animated = compact(Object.fromEntries(["animation_in", "animation_out"].map((key) => [key, event[key] !== "none" ? event[key] : null])));
  return Object.keys(animated).length ? { ...animated, animation_ms: event.animation_ms } : {};
}

const retimed = (event: Dict): boolean => "offset" in event && (event.speed !== 1 || Boolean(event.reverse));

function videoRead(event: Dict, copied: (read: Read) => boolean): Dict {
  const read = videoReadOf(event);
  return compact({
    source_start: pyRound(read.source_start, 2),
    source_end: pyRound(read.source_end, 2),
    speed: event.speed !== 1 ? event.speed : null,
    pitch: event.pitch || null,
    reverse: event.reverse || null,
    copy: event.reverse ? (copied(read) ? "ready" : "made by the render") : null,
  });
}

function overlayView(event: Dict, frame: [number, number], copied: (read: Read) => boolean): Dict {
  return {
    id: event.id,
    media: event.media,
    ...times(event, "start", "end"),
    ...pictureView(event.picture),
    ...compact(Object.fromEntries(["radius", "border", "shadow"].map((key) => [key, event.picture[key] || null]))),
    ...compact({
      grade: gradeView(event.grade),
      video_effects: effectsView(event.video_effects ?? []),
      blend: (event.blend ?? "normal") === "normal" ? null : event.blend,
      background_removal: event.background_removal,
    }),
    ...(event.image ? {} : videoRead(event, copied)),
    ...motionView(event.picture, frame),
    ...animationView(event),
  };
}

export function planView(preview: Dict, copied: (read: Read) => boolean = () => false, pictureUrl: (name: string) => string = (name) => name): Dict {
  const plan = preview.plan;
  const hook = plan.hook;
  const frame: [number, number] = [plan.width, plan.height];
  const segments = plan.segments as Dict[];
  return {
    canvas: { width: plan.width, height: plan.height, safe_area: plan.safe_area },
    duration: pyRound(segments.length ? segments[segments.length - 1].end : pyRound(plan.end - plan.start, 6), 2),
    words_source: preview.words_source,
    ...compact({ grade: gradeView(plan.grade) }),
    scenes: (plan.scenes as Dict[]).map((scene) => ({
      ...times(scene, "start", "end", "layout", "framing"),
      ...(scene.picture ? { ...pictureView(scene.picture), ...motionView(scene.picture, frame) } : {}),
      ...(scene.ignored && Object.keys(scene.ignored).length ? { ignored: keysView(scene.ignored) } : {}),
    })),
    segments: segments.map((segment) =>
      compact({
        ...times(segment, "id", "start", "end", "source_start", "source_end"),
        media: segment.media,
        hold: segment.hold,
        speed: segment.speed !== 1 ? segment.speed : null,
        pitch: segment.pitch || null,
        reverse: segment.reverse || null,
        muted: segment.muted || null,
        fade_in: segment.fade_in || null,
        fade_out: segment.fade_out || null,
        audio_effects: effectsView(segment.audio_effects ?? []),
        copy: segment.reverse ? (copied(pick(segment, ["media", "source_start", "source_end"]) as Read) ? "ready" : "made by the render") : null,
        grade: gradeView(segment.grade),
        video_effects: effectsView(segment.video_effects ?? []),
        background_removal: segment.background_removal,
        background: backgroundView(segment.background),
        words_status: preview.words_status[segment.id],
        words_error: preview.words_errors[segment.id],
      }),
    ),
    transitions: (plan.transitions as Dict[]).map((event) => ({
      after: ended(segments, event).id,
      ...times(event, "kind", "start", "end", "sound", "strength", "colour"),
    })),
    captions: (plan.captions as Dict[]).map(cueView),
    ...compact({ unused_cue_edits: (plan.unused_cue_edits as Dict[]).map(cueEditView) }),
    hook: hook ? { ...times(hook, "start", "end", "lines"), kicker: hook.kicker ? hook.kicker.text : null } : hook,
    shapes: (plan.shapes as Dict[]).map((shape) => layerView(shape, frame, pictureUrl)),
    text_layers: (plan.texts as Dict[]).map((text) => layerView(text, frame, pictureUrl, "lines")),
    overlays: (plan.overlays as Dict[]).map((event) => overlayView(event, frame, copied)),
    ...compact({ behind: ((plan.behind as Dict[] | undefined) ?? []).map((event) => overlayView(event, frame, copied)) }),
    adjustment_layers: (plan.adjustment_layers as Dict[]).map((event) => ({
      ...times(event, "id", "start", "end"),
      ...compact({
        strength: event.strength !== 100 ? event.strength : null,
        fade_in: event.fade_in || null,
        fade_out: event.fade_out || null,
        grade: gradeView(event.grade),
        video_effects: effectsView(event.video_effects ?? []),
      }),
    })),
    ...compact({
      sounds: [...segments, ...(plan.audio as Dict[])]
        .filter((event) => !event.silent && (event.hold === undefined || event.hold === null))
        .map((event) => ({
          id: event.id,
          media: event.media,
          ...(event.source ? { source: true } : {}),
          ...times(event, "start", "end"),
          ...(event.gain && event.gain.length ? { keys: keysView({ volume: event.gain }, event.start) } : {}),
          ...compact({ fade_in: event.fade_in || null, fade_out: event.fade_out || null, muted: event.muted || null }),
          ...(event.speech ? { speech: true } : {}),
          ...(event.duck !== undefined && event.duck !== null
            ? {
                duck: event.duck,
                speech_spans: (event.speech_spans as number[][]).map((span) => span.map((time) => pyRound(time, 2))),
                ducked: (event.ducked as number[][]).map((stretch) => stretch.map((time) => pyRound(time, 2))),
              }
            : {}),
          ...(event.detached_from ? { detached_from: event.detached_from } : {}),
          ...compact({ audio_effects: effectsView(event.audio_effects ?? []) }),
          ...(retimed(event) ? videoRead(event, copied) : {}),
        })),
    }),
    words: (preview.words as Dict[]).map((word) => compact({ ...times(word, "text", "start", "end", "at"), media: word.media, edit: word.edit })),
  };
}
