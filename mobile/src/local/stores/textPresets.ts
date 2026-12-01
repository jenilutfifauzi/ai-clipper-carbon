// Text Presets (backend/app/text_presets.py): the built-in ones (written by the backend into
// assets/backend/text-presets.json, styles in full), then the owner's, kept in text-presets.json in the
// data directory with the id of the one used for new titles.

import BUILTIN from "../../../assets/backend/text-presets.json";
import { dataFile, newHexId, readJson, writeJson } from "../storage";
import type { TextStyleValue } from "./libraryValidation";

export const TEXT_PRESETS_FILE = "text-presets.json";
export const DEFAULT_TEXT_PRESET = "text";
export const MINE = "Mine";

export interface TextPreset {
  id: string;
  name: string;
  style: TextStyleValue | Record<string, unknown>;
  sample: string;
  category: string;
  order: number;
  builtin: boolean;
}

interface Saved {
  default: string;
  presets: TextPreset[];
}

export class TextPresetNotFound extends Error {}
export class BuiltinTextPreset extends Error {}

export const BUILTIN_TEXT_PRESETS = BUILTIN as unknown as TextPreset[];

const file = () => dataFile(TEXT_PRESETS_FILE);
const saved = (): Saved => ({ default: DEFAULT_TEXT_PRESET, presets: [], ...readJson<Partial<Saved>>(file()) });

export function all(): TextPreset[] {
  return [...BUILTIN_TEXT_PRESETS, ...saved().presets];
}

export function get(presetId: string): TextPreset {
  const preset = all().find((each) => each.id === presetId);
  if (!preset) throw new TextPresetNotFound(presetId);
  return preset;
}

// The Preset used for new titles: the one chosen, or built-in Text once it is deleted.
export function defaultPreset(): TextPreset {
  try {
    return get(saved().default);
  } catch {
    return get(DEFAULT_TEXT_PRESET);
  }
}

// The Preset as listed: whether it is the one used for new titles.
export const info = (preset: TextPreset, chosen: TextPreset) => ({ ...preset, default: preset.id === chosen.id });

function freshId(): string {
  const builtin = new Set(BUILTIN_TEXT_PRESETS.map((preset) => preset.id));
  for (;;) {
    const id = newHexId(8);
    if (!builtin.has(id)) return id;
  }
}

export function create(name: string, style: TextStyleValue): TextPreset {
  const state = saved();
  const preset: TextPreset = { id: freshId(), name, style, sample: name, category: MINE, order: 0, builtin: false };
  writeJson(file(), { ...state, presets: [...state.presets, preset] });
  return preset;
}

function index(state: Saved, presetId: string): number {
  if (BUILTIN_TEXT_PRESETS.some((preset) => preset.id === presetId)) throw new BuiltinTextPreset(presetId);
  const i = state.presets.findIndex((preset) => preset.id === presetId);
  if (i < 0) throw new TextPresetNotFound(presetId);
  return i;
}

export function change(presetId: string, name: string | null, style: TextStyleValue | null): TextPreset {
  const state = saved();
  const i = index(state, presetId);
  let preset = state.presets[i];
  if (name !== null) preset = { ...preset, name, sample: name };
  if (style !== null) preset = { ...preset, style };
  state.presets[i] = preset;
  writeJson(file(), state);
  return preset;
}

export function remove(presetId: string): void {
  const state = saved();
  const i = index(state, presetId);
  const chosen = state.default === presetId ? DEFAULT_TEXT_PRESET : state.default;
  writeJson(file(), { default: chosen, presets: [...state.presets.slice(0, i), ...state.presets.slice(i + 1)] });
}

export function useForNewTitles(presetId: string): TextPreset {
  const preset = get(presetId);
  writeJson(file(), { ...saved(), default: preset.id });
  return preset;
}
