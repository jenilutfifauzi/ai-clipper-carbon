// Templates (backend/app/templates.py's TemplateStore, and what api.py checks before saving one): the
// owner's, kept in templates.json in the data directory with the default's id. A Template is saved from
// what `capture` makes of a Candidate's draft, which the Jobs side gives (libraryUses.ts); what it
// names is checked against the libraries here: its media, Looks, Faces and Logo.

import { HttpError } from "../http";
import { dataFile, newHexId, nowIso, readJson, writeJson } from "../storage";
import * as fonts from "./fonts";
import { backgroundsOf, facesOf, gradesOf, itemsOf, looksOf, objectOf, type Captured } from "./libraryUses";
import * as logos from "./logos";
import * as looks from "./looks";
import * as media from "./media";

export const TEMPLATES_FILE = "templates.json";
// Each Template's poster: a PNG beside the store, named by the Template's id.
export const POSTERS_DIR = "template-posters";

export type Template = Record<string, unknown> & {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

interface Saved {
  templates: Template[];
  default: string | null;
}

export class TemplateNotFound extends Error {}

const file = () => dataFile(TEMPLATES_FILE);
const saved = (): Saved => ({ templates: [], default: null, ...readJson<Partial<Saved>>(file()) });

export function all(): Template[] {
  return saved().templates;
}

export function get(templateId: string): Template {
  const template = all().find((each) => each.id === templateId);
  if (!template) throw new TemplateNotFound(templateId);
  return template;
}

// The default Template's id, or null.
export function defaultId(): string | null {
  return saved().default;
}

function index(state: Saved, templateId: string): number {
  const i = state.templates.findIndex((template) => template.id === templateId);
  if (i < 0) throw new TemplateNotFound(templateId);
  return i;
}

export function useAsDefault(templateId: string | null): void {
  const state = saved();
  if (templateId !== null) index(state, templateId);
  writeJson(file(), { ...state, default: templateId });
}

// A Template's fields as `capture` gives them, without what the owner is told.
function contents(captured: Captured): Record<string, unknown> {
  const { notices: _, ...fields } = captured;
  return fields;
}

export function create(name: string, captured: Captured): Template {
  const now = nowIso();
  const state = saved();
  const template: Template = { id: newHexId(8), name, created_at: now, updated_at: now, ...contents(captured) };
  writeJson(file(), { ...state, templates: [...state.templates, template] });
  return template;
}

function change(templateId: string, changed: (template: Template) => Template): Template {
  const state = saved();
  const i = index(state, templateId);
  const template = { ...changed(state.templates[i]), updated_at: nowIso() };
  state.templates[i] = template;
  writeJson(file(), state);
  return template;
}

export function saveOver(templateId: string, name: string, captured: Captured): Template {
  return change(templateId, (template) => ({ ...template, name, ...contents(captured) }));
}

export function rename(templateId: string, name: string): Template {
  return change(templateId, (template) => ({ ...template, name }));
}

// Delete one of the Templates, which then is no longer the default.
export function remove(templateId: string): void {
  const state = saved();
  const i = index(state, templateId);
  writeJson(file(), {
    templates: [...state.templates.slice(0, i), ...state.templates.slice(i + 1)],
    default: state.default === templateId ? null : state.default,
  });
}

export const posterFile = (templateId: string) => dataFile(POSTERS_DIR, `${templateId}.png`);

// ---- What a Template names (Template.media_ids, grades, looks, faces) ----

type Json = Record<string, unknown>;

const layerItems = (template: Json, kind: string): Json[] =>
  itemsOf(objectOf(template.layers)?.[kind]).map((layer) => objectOf(layer.item) ?? {});

const partSegments = (template: Json): Json[] => [
  ...itemsOf(objectOf(template.intro)?.segments),
  ...itemsOf(objectOf(template.outro)?.segments),
];

export function mediaIds(template: Json): Set<string> {
  const ids = new Set<string>();
  for (const clip of layerItems(template, "music")) if (typeof clip.media === "string" && clip.media) ids.add(clip.media);
  for (const overlay of layerItems(template, "overlays")) if (typeof overlay.media === "string") ids.add(overlay.media);
  const segments = partSegments(template);
  for (const segment of segments) if (typeof segment.media === "string" && segment.media) ids.add(segment.media);
  for (const [, background] of backgroundsOf(template.framing, [], segments)) {
    if (typeof background.image === "string") ids.add(background.image);
  }
  return ids;
}

export function grades(template: Json): [string, Json][] {
  return [
    ["its grade", objectOf(template.grade) ?? {}],
    ["its Main Slot treatment", objectOf(objectOf(template.treatment)?.grade) ?? {}],
    ...gradesOf(null, partSegments(template), layerItems(template, "overlays"), layerItems(template, "adjustment_layers")),
  ];
}

export const templateLooks = (template: Json) => looksOf(grades(template));
export const templateFaces = (template: Json) => facesOf(template, layerItems(template, "text_layers"));

// What api.py's _saveable checks of a captured Template: 422 for a Watermark Logo that isn't one of
// the Logos, media that isn't in the Media Library or can't be used so, or a Look or a Face that isn't
// there.
export function checkSaveable(captured: Captured): void {
  const watermark = objectOf(objectOf(captured.style_overrides)?.watermark);
  const logo = watermark?.logo;
  if (typeof logo === "string" && logos.find(logo) === null) {
    throw new HttpError(422, `Invalid style overrides: watermark.logo: no Logo ${logo}`);
  }
  const segments = partSegments(captured);
  checkMedia(layerItems(captured, "music"), segments, layerItems(captured, "overlays"), backgroundsOf(captured.framing, [], segments));
  for (const [what, grade] of grades(captured)) {
    if (typeof grade.look !== "string") continue;
    try {
      looks.get(grade.look);
    } catch {
      throw new HttpError(422, `${what}: no Look ${grade.look}`);
    }
  }
  for (const [faceId, parts] of templateFaces(captured)) {
    if (fonts.find(faceId) === null) throw new HttpError(422, `${parts[0]}: no font ${faceId}`);
  }
}

const num = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);
// A number as Python's :g gives it.
const g = (value: number) => String(Number(value.toPrecision(6)));

// api.py's _check_media, for a Template's items.
function checkMedia(music: Json[], segments: Json[], overlays: Json[], backgrounds: [string, Json][]): void {
  for (const clip of music) {
    if (typeof clip.media !== "string") continue;
    const item = media.find(clip.media);
    if (item === null || !item.has_audio) {
      throw new HttpError(422, `Music Clip ${String(clip.id)}: no song or video with sound ${clip.media} in the Media Library`);
    }
    const speed = num(clip.speed, 1);
    if (item.duration !== null && num(clip.offset, 0) + num(clip.secs, 0) * speed > item.duration + 0.05) {
      const atSpeed = speed !== 1 ? ` at ${g(speed)}x` : "";
      const song = item.kind === "audio" ? "song" : "video";
      throw new HttpError(422, `Music Clip ${String(clip.id)} runs past the end of its ${song} (${g(item.duration)} s)${atSpeed}`);
    }
  }
  for (const segment of segments) {
    if (typeof segment.media !== "string") continue;
    const item = media.find(segment.media);
    if (item === null || item.kind !== "video") throw new HttpError(422, `Segment ${String(segment.id)}: no video ${segment.media} in the Media Library`);
    if (item.duration !== null && num(segment.end, 0) > item.duration + 0.05) {
      throw new HttpError(422, `Segment ${String(segment.id)} runs past the end of its video (${g(item.duration)} s)`);
    }
  }
  for (const overlay of overlays) {
    const item = typeof overlay.media === "string" ? media.find(overlay.media) : null;
    if (item === null || item.kind === "audio") {
      throw new HttpError(422, `Overlay ${String(overlay.id)}: no video or image ${String(overlay.media)} in the Media Library`);
    }
    const speed = num(overlay.speed, 1);
    if (item.duration !== null && num(overlay.offset, 0) + num(overlay.secs, 0) * speed > item.duration + 0.05) {
      const atSpeed = speed !== 1 ? ` at ${g(speed)}x` : "";
      throw new HttpError(422, `Overlay ${String(overlay.id)} runs past the end of its video (${g(item.duration)} s)${atSpeed}`);
    }
    const keys = objectOf(overlay.keys) ?? {};
    if ("volume" in keys && item.kind !== "video") {
      throw new HttpError(422, `Overlay ${String(overlay.id)} has no volume Keyframes: an image has no sound`);
    }
    if ((speed !== 1 || overlay.pitch || overlay.reverse) && item.kind !== "video") {
      throw new HttpError(422, `Overlay ${String(overlay.id)} is an image: it has no Speed, pitch or Reverse`);
    }
    if (itemsOf(overlay.audio_effects).length && item.kind !== "video") {
      throw new HttpError(422, `Overlay ${String(overlay.id)} is an image, which has no sound: it has no audio effects`);
    }
  }
  for (const [what, background] of backgrounds) {
    if (typeof background.image !== "string") continue;
    const item = media.find(background.image);
    if (item === null || item.kind !== "image") throw new HttpError(422, `${what}: no image ${background.image} in the Media Library`);
  }
}
