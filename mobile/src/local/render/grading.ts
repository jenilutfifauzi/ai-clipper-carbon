// The fold of a Grade (backend/app/grading.py): its Adjust (and its Look's) turned into a table per
// channel, a colour matrix and the sharpen and vignette amounts, which the render draws with ffmpeg's
// `curves`, `colorchannelmixer`, `lut3d` (an Imported Look's table), `unsharp` and `vignette`.
//
// Looks are the app's (stores/looks.ts): the render's caller provides them before drawing
// (`provideLooks`), with the `.cube` file of each Imported Look at the intensity a plan draws it at
// written beforehand (`lookTables` lists them; `mixedCubeName`/`mixedCubeText` make them as
// looks.py's ImportedLooks.table does).

import type { Adjust, Grade } from "@/shared/api";

import { filterValue } from "./ass.ts";
import { fixed, fmtG, pyRound } from "./py.ts";

export const TABLE_SIZE = 256;
export const LUMA = [0.2126, 0.7152, 0.0722];
export const TEMPERATURE_GAIN = 0.25;
export const TEMPERATURE_SPAN_K = 4500;
export const TINT_GAIN = 0.2;
export const CONTRAST_STOPS = 1.5;
export const TONE_SHIFT = 0.15;
export const END_SHIFT = 0.25;
export const FADE_LIFT = 0.25;
export const FADE_DIM = 0.05;
export const SHARPEN_AMOUNT = 2.0;
export const VIGNETTE_ANGLE = Math.PI / 2;
export const NEUTRAL_TEMPERATURE_K = 6500;
export const TEMPERATURE_K: [number, number] = [2000, 11000];
export const EXPOSURE_EV: [number, number] = [-3, 3];

export const NEUTRAL_ADJUST: Adjust = {
  temperature: NEUTRAL_TEMPERATURE_K, tint: 0, saturation: 0, exposure: 0, brightness: 0, contrast: 0, highlights: 0,
  shadows: 0, whites: 0, blacks: 0, sharpen: 0, fade: 0, vignette: 0,
};

const DIAL_RANGES: Record<string, [number, number]> = {
  temperature: TEMPERATURE_K,
  exposure: EXPOSURE_EV,
  sharpen: [0, 100],
  fade: [0, 100],
  vignette: [0, 100],
};

type Row = [number, number, number];
export type Matrix = [Row, Row, Row];
type Tables = [number[], number[], number[]];

const IDENTITY_TABLE = Array.from({ length: TABLE_SIZE }, (_, i) => i / (TABLE_SIZE - 1));
const IDENTITY_MATRIX: Matrix = [
  [1.0, 0.0, 0.0],
  [0.0, 1.0, 0.0],
  [0.0, 0.0, 1.0],
];

// looks.py's Fit: what the preview draws for an Imported Look's table.
export interface Fit {
  tables: Tables;
  matrix: Matrix;
}

// What grading needs of a Look (looks.py's Look).
export interface LookInfo {
  id: string;
  adjust: Adjust;
  has_table: boolean;
  fit: Fit | null;
}

export class LookNotFound extends Error {}

export interface LookSource {
  // get_look: the Look, built in or imported, or null.
  find(lookId: string): LookInfo | null;
  // ImportedLooks.table: the path of the `.cube` file the render draws the Look with at `intensity`
  // (made beforehand, `lookTables`); LookNotFound when there is none.
  table(lookId: string, intensity: number): string;
}

let looks: LookSource = {
  find: () => null,
  table: (lookId) => {
    throw new LookNotFound(lookId);
  },
};

export function provideLooks(source: LookSource): void {
  looks = source;
}

export function getLook(lookId: string): LookInfo {
  const found = looks.find(lookId);
  if (!found) throw new LookNotFound(lookId);
  return found;
}

export interface LookTable {
  look: string;
  intensity: number;
  fit: Fit;
}

export interface Folded {
  tables: Tables | null;
  matrix: Matrix | null;
  sharpen: number;
  vignette: number;
  lut: LookTable | null;
}

export function fold(grade: Grade, look: Adjust | null = null, fit: Fit | null = null): Folded | null {
  const without = folded(grade.adjust);
  if (grade.look === null || grade.look === undefined) return without;
  if (look === null) {
    const found = looks.find(grade.look);
    if (!found) return without;
    look = found.adjust;
    fit = found.has_table ? found.fit : null;
  }
  if (grade.intensity <= 0) return without;
  const looked = folded(withLook(grade.adjust, look));
  const result = grade.intensity >= 100 ? looked : mixed(without, looked, grade.intensity / 100);
  if (fit === null) return result;
  return { ...(result ?? { tables: null, matrix: null, sharpen: 0, vignette: 0, lut: null }), lut: { look: grade.look, intensity: grade.intensity, fit } };
}

export function withLook(adjust: Adjust, look: Adjust): Adjust {
  const moved = {} as Record<string, number>;
  for (const name of Object.keys(NEUTRAL_ADJUST) as (keyof Adjust)[]) {
    const [low, high] = DIAL_RANGES[name] ?? [-100, 100];
    moved[name] = Math.min(high, Math.max(low, adjust[name] + (look[name] - NEUTRAL_ADJUST[name])));
  }
  return moved as unknown as Adjust;
}

function folded(adjust: Adjust): Folded | null {
  const t = tables(adjust);
  const m = matrix(adjust);
  if (t === null && m === null && !adjust.sharpen && !adjust.vignette) return null;
  return { tables: t, matrix: m, sharpen: adjust.sharpen, vignette: adjust.vignette, lut: null };
}

function mixed(a: Folded | null, b: Folded | null, t: number): Folded | null {
  if (a === null && b === null) return null;
  const mix = (x: number, y: number) => x + (y - x) * t;
  const aTables = a?.tables ?? null;
  const bTables = b?.tables ?? null;
  let outTables: Tables | null = null;
  if (aTables !== null || bTables !== null) {
    const p = aTables ?? [IDENTITY_TABLE, IDENTITY_TABLE, IDENTITY_TABLE];
    const q = bTables ?? [IDENTITY_TABLE, IDENTITY_TABLE, IDENTITY_TABLE];
    outTables = [0, 1, 2].map((c) => p[c].map((x, i) => mix(x, q[c][i]))) as Tables;
  }
  const aMatrix = a?.matrix ?? null;
  const bMatrix = b?.matrix ?? null;
  let outMatrix: Matrix | null = null;
  if (aMatrix !== null || bMatrix !== null) {
    const p = aMatrix ?? IDENTITY_MATRIX;
    const q = bMatrix ?? IDENTITY_MATRIX;
    outMatrix = [0, 1, 2].map((r) => p[r].map((x, i) => mix(x, q[r][i]))) as Matrix;
  }
  return {
    tables: outTables,
    matrix: outMatrix,
    sharpen: mix(a ? a.sharpen : 0, b ? b.sharpen : 0),
    vignette: mix(a ? a.vignette : 0, b ? b.vignette : 0),
    lut: null,
  };
}

// The ffmpeg filters that draw `grade`, joined by commas, or "" for a neutral one.
export function gradeFilters(grade: Grade, alpha: string | null = null, enable: string | null = null): string {
  const result = fold(grade);
  if (result === null) return "";
  if (alpha !== null && result.vignette) {
    const coloured = filters(result, "rgb24", enable);
    return `format=rgba,split[${alpha}c][${alpha}a];[${alpha}a]alphaextract[${alpha}m];[${alpha}c]${coloured}[${alpha}g];[${alpha}g][${alpha}m]alphamerge`;
  }
  return filters(result, alpha === null ? "rgb24" : "rgba", enable);
}

function filters(result: Folded, rgb: string, enable: string | null = null): string {
  let table: string | null = null;
  if (result.lut !== null) {
    try {
      table = looks.table(result.lut.look, result.lut.intensity);
    } catch (error) {
      if (!(error instanceof LookNotFound)) throw error;
      table = null;
    }
  }
  const coloured = result.tables !== null || result.matrix !== null || table !== null;
  let out: string[] = coloured ? [`format=${rgb}`] : [];
  if (result.tables !== null) {
    const points = result.tables.map((each) =>
      each.map((value, i) => `${fixed(Math.min(1.0, (i + 0.001) / (TABLE_SIZE - 1)), 6)}/${fixed(value, 6)}`).join(" "),
    );
    out.push("curves=" + ["r", "g", "b"].map((channel, i) => `${channel}='${points[i]}'`).join(":"));
  }
  if (result.matrix !== null) {
    const weights = ["r", "g", "b"].flatMap((o, r) => ["r", "g", "b"].map((given, c) => `${o}${given}=${fixed(result.matrix![r][c], 6)}`));
    out.push("colorchannelmixer=" + weights.join(":"));
  }
  if (table !== null) out.push(`lut3d=file=${filterValue(table)}:interp=tetrahedral`);
  if (result.sharpen) {
    out.push(`unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${fixed((SHARPEN_AMOUNT * result.sharpen) / 100, 6)}:chroma_amount=0`);
  }
  if (result.vignette) out.push("format=rgb24", `vignette=angle=${fixed((VIGNETTE_ANGLE * result.vignette) / 100, 6)}`);
  if (enable !== null) out = out.map((f) => (f.startsWith("format=") ? f : `${f}:enable='${enable}'`));
  return out.join(",");
}

function tables(adjust: Adjust): Tables | null {
  const toned = [adjust.exposure, adjust.brightness, adjust.contrast, adjust.highlights, adjust.shadows, adjust.whites, adjust.blacks, adjust.fade];
  if (!toned.some(Boolean)) return null;
  const table = Array.from({ length: TABLE_SIZE }, (_, i) => tone(i / (TABLE_SIZE - 1), adjust));
  return [table, table, table];
}

function tone(value: number, adjust: Adjust): number {
  let v = linearToSrgb(Math.min(1.0, srgbToLinear(value) * 2 ** adjust.exposure));
  v = within(v ** (2 ** (-adjust.brightness / 100)));
  const slope = 2 ** ((CONTRAST_STOPS * adjust.contrast) / 100);
  v = within(v ** slope / (v ** slope + (1 - v) ** slope));
  const shadows = 6.75 * v * (1 - v) ** 2;
  const highlights = 6.75 * v * v * (1 - v);
  v = within(v + TONE_SHIFT * ((adjust.shadows / 100) * shadows + (adjust.highlights / 100) * highlights));
  v = within(v + END_SHIFT * ((adjust.whites / 100) * v ** 4 + (adjust.blacks / 100) * (1 - v) ** 4));
  const fade = adjust.fade / 100;
  return within(FADE_LIFT * fade + v * (1 - (FADE_LIFT + FADE_DIM) * fade));
}

function matrix(adjust: Adjust): Matrix | null {
  if (adjust.temperature === NEUTRAL_TEMPERATURE_K && !adjust.tint && !adjust.saturation) return null;
  const warmth = (adjust.temperature - NEUTRAL_TEMPERATURE_K) / TEMPERATURE_SPAN_K;
  let gains = [1 + TEMPERATURE_GAIN * warmth, 1 - (TINT_GAIN * adjust.tint) / 100, 1 - TEMPERATURE_GAIN * warmth];
  let scale = 0;
  for (let i = 0; i < 3; i++) scale += LUMA[i] * gains[i];
  gains = gains.map((gain) => gain / scale);
  const vivid = 1 + adjust.saturation / 100;
  return [0, 1, 2].map((out) => [0, 1, 2].map((given) => ((1 - vivid) * LUMA[given] + (out === given ? vivid : 0.0)) * gains[given])) as Matrix;
}

const within = (value: number) => Math.min(1.0, Math.max(0.0, value));
const srgbToLinear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

// ---- Imported Looks' tables at an intensity (looks.py's ImportedLooks.table) ----

// The intensity a table is mixed at, as ImportedLooks.table rounds it.
export const tableIntensity = (intensity: number): number => Math.min(100.0, Math.max(0.0, pyRound(intensity, 2)));

// The name of the Look's table at `intensity`: its own file at 100, else <id>@<intensity:g>.cube.
export function mixedCubeName(lookId: string, intensity: number): string {
  const kept = tableIntensity(intensity);
  return kept >= 100 ? `${lookId}.cube` : `${lookId}@${fmtG(kept)}.cube`;
}

// The `.cube` text of a table (`size` a side, [b][g][r][channel] flattened) mixed over the identity at
// `intensity` (0..100), as looks.py writes it (cube_text, no title).
export function mixedCubeText(size: number, values: ArrayLike<number>, intensity: number): string {
  const kept = tableIntensity(intensity);
  const grid = Array.from({ length: size }, (_, i) => (i === size - 1 ? 1.0 : i * (1.0 / (size - 1))));
  const rows: string[] = [`LUT_3D_SIZE ${size}`];
  let at = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const identity = [grid[r], grid[g], grid[b]];
        const row = identity.map((base, c) => {
          const value = base + ((values[at + c] - base) * kept) / 100;
          return fixed(Math.min(1.0, Math.max(0.0, value)), 6);
        });
        rows.push(row.join(" "));
        at += 3;
      }
    }
  }
  return rows.join("\n") + "\n";
}

// The Imported Looks' tables drawing `grades` reads, at their intensities: what to make beforehand.
export function lookTables(grades: Grade[]): { look: string; intensity: number; name: string }[] {
  const found = new Map<string, { look: string; intensity: number; name: string }>();
  for (const grade of grades) {
    const result = fold(grade);
    if (!result?.lut) continue;
    const name = mixedCubeName(result.lut.look, result.lut.intensity);
    found.set(name, { look: result.lut.look, intensity: tableIntensity(result.lut.intensity), name });
  }
  return [...found.values()];
}
