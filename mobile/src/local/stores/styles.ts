// Style Presets (backend/app/styles.py's PresetStore): the built-in ones (written by the backend into
// assets/backend/style-presets.json), then the owner's, kept in presets.json in the data directory.

import BUILTIN from "../../../assets/backend/style-presets.json";
import { dataFile, newHexId, readJson, writeJson } from "../storage";

export const PRESETS_FILE = "presets.json";
export const DEFAULT_PRESET = "default";

export interface StylePreset {
  id: string;
  name: string;
  caption: Record<string, unknown>;
  hook: Record<string, unknown>;
  builtin: boolean;
  watermark: Record<string, unknown>;
  join_transition: Record<string, unknown> | null;
}

export class PresetNotFound extends Error {}
export class BuiltinPreset extends Error {}

export const BUILTIN_PRESETS = BUILTIN as unknown as StylePreset[];

const file = () => dataFile(PRESETS_FILE);
const saved = (): StylePreset[] => readJson<StylePreset[]>(file()) ?? [];

export function all(): StylePreset[] {
  return [...BUILTIN_PRESETS, ...saved()];
}

export function get(presetId: string): StylePreset {
  const preset = all().find((each) => each.id === presetId);
  if (!preset) throw new PresetNotFound(presetId);
  return preset;
}

type Styles = Pick<StylePreset, "caption" | "hook" | "watermark" | "join_transition">;

export function create(name: string, styles: Styles): StylePreset {
  const preset: StylePreset = { id: newHexId(8), name, caption: styles.caption, hook: styles.hook, builtin: false, watermark: styles.watermark, join_transition: styles.join_transition };
  writeJson(file(), [...saved(), preset]);
  return preset;
}

function index(presets: StylePreset[], presetId: string): number {
  if (BUILTIN_PRESETS.some((preset) => preset.id === presetId)) throw new BuiltinPreset(presetId);
  const i = presets.findIndex((preset) => preset.id === presetId);
  if (i < 0) throw new PresetNotFound(presetId);
  return i;
}

export function update(presetId: string, name: string, styles: Styles): StylePreset {
  const presets = saved();
  const i = index(presets, presetId);
  const preset = { ...presets[i], name, ...styles };
  presets[i] = preset;
  writeJson(file(), presets);
  return preset;
}

export function remove(presetId: string): void {
  const presets = saved();
  const i = index(presets, presetId);
  writeJson(file(), [...presets.slice(0, i), ...presets.slice(i + 1)]);
}
