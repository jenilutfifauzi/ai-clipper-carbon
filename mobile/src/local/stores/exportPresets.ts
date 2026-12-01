// Export Presets (backend/app/export_presets.py): the built-in ones (written by the backend into
// assets/backend/export-presets.json), then the owner's, kept in export-presets.json in the data
// directory with the id of the default: built-in "Shorts / TikTok / Reels" at first, and again when the
// one chosen is deleted.

import BUILTIN from "../../../assets/backend/export-presets.json";
import { dataFile, newHexId, readJson, writeJson } from "../storage";
import type { ExportSettingsValue } from "./libraryValidation";

export const EXPORT_PRESETS_FILE = "export-presets.json";
export const DEFAULT_EXPORT_PRESET = "shorts";

export interface ExportPreset {
  id: string;
  name: string;
  settings: ExportSettingsValue;
  order: number;
  builtin: boolean;
}

interface Saved {
  default: string;
  presets: ExportPreset[];
}

export class ExportPresetNotFound extends Error {}
export class BuiltinExportPreset extends Error {}

export const BUILTIN_EXPORT_PRESETS = BUILTIN as unknown as ExportPreset[];

const file = () => dataFile(EXPORT_PRESETS_FILE);
const saved = (): Saved => ({ default: DEFAULT_EXPORT_PRESET, presets: [], ...readJson<Partial<Saved>>(file()) });

export function all(): ExportPreset[] {
  return [...BUILTIN_EXPORT_PRESETS, ...saved().presets];
}

export function get(presetId: string): ExportPreset {
  const preset = all().find((each) => each.id === presetId);
  if (!preset) throw new ExportPresetNotFound(presetId);
  return preset;
}

// The Preset a render uses when none is asked for.
export function defaultPreset(): ExportPreset {
  try {
    return get(saved().default);
  } catch {
    return get(DEFAULT_EXPORT_PRESET);
  }
}

// The Preset `presetId`, or the default when it is null or deleted: what a Clip asked for is rendered with.
export function getOrDefault(presetId: string | null): ExportPreset {
  try {
    return presetId === null ? defaultPreset() : get(presetId);
  } catch {
    return defaultPreset();
  }
}

export function create(name: string, settings: ExportSettingsValue): ExportPreset {
  const builtin = new Set(BUILTIN_EXPORT_PRESETS.map((preset) => preset.id));
  let id = newHexId(8);
  while (builtin.has(id)) id = newHexId(8);
  const state = saved();
  const preset: ExportPreset = { id, name, settings, order: 0, builtin: false };
  writeJson(file(), { ...state, presets: [...state.presets, preset] });
  return preset;
}

function index(state: Saved, presetId: string): number {
  if (BUILTIN_EXPORT_PRESETS.some((preset) => preset.id === presetId)) throw new BuiltinExportPreset(presetId);
  const i = state.presets.findIndex((preset) => preset.id === presetId);
  if (i < 0) throw new ExportPresetNotFound(presetId);
  return i;
}

export function change(presetId: string, name: string, settings: ExportSettingsValue): ExportPreset {
  const state = saved();
  const i = index(state, presetId);
  const preset = { ...state.presets[i], name, settings };
  state.presets[i] = preset;
  writeJson(file(), state);
  return preset;
}

export function remove(presetId: string): void {
  const state = saved();
  const i = index(state, presetId);
  const chosen = state.default === presetId ? DEFAULT_EXPORT_PRESET : state.default;
  writeJson(file(), { default: chosen, presets: [...state.presets.slice(0, i), ...state.presets.slice(i + 1)] });
}

export function useAsDefault(presetId: string): ExportPreset {
  const preset = get(presetId);
  writeJson(file(), { ...saved(), default: preset.id });
  return preset;
}
