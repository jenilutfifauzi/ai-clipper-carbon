// Looks (backend/app/looks.py): the built-in ones (written by the backend into assets/backend/
// looks.json), then the Imported Looks, the owner's `.cube` files, kept in looks/ in the data directory:
// <id>.cube each (its table on 0..1, as the server keeps it) and their index, looks/looks.json.

import BUILTIN from "../../../assets/backend/looks.json";
import { dataDir, dataFile, ensureDir, newHexId, nowIso, readJson, removeFile, writeJson } from "../storage";
import { BadCube, cubeText, cubeTextOf, fitTable, parseCube, uniqueName, type Fit } from "./looksCube";

export const IMPORTED_DIR = "looks";
export const INDEX_FILE = "looks.json";
export const IMPORTED = "Imported";
export const IMPORTED_ORDER = 10_000;

// A Grade's neutral Adjust (app/candidates.py's Adjust()).
export const NEUTRAL_ADJUST = {
  temperature: 6500,
  tint: 0.0,
  saturation: 0.0,
  exposure: 0.0,
  brightness: 0.0,
  contrast: 0.0,
  highlights: 0.0,
  shadows: 0.0,
  whites: 0.0,
  blacks: 0.0,
  sharpen: 0.0,
  fade: 0.0,
  vignette: 0.0,
};

export interface Look {
  id: string;
  name: string;
  category: string;
  order: number;
  adjust: Record<string, number>;
  has_table: boolean;
  fit: Fit | null;
}

// An Imported Look as its index keeps it.
interface Imported {
  id: string;
  name: string;
  size: number;
  created: string;
  fit: Fit;
}

export class LookNotFound extends Error {}
export { BadCube };

export const BUILTIN_LOOKS = BUILTIN as unknown as Look[];

const index = () => dataFile(IMPORTED_DIR, INDEX_FILE);
const indexed = (): Imported[] => readJson<Imported[]>(index()) ?? [];

export function imported(): Look[] {
  return indexed().map((item, number) => ({
    id: item.id,
    name: item.name,
    category: IMPORTED,
    order: IMPORTED_ORDER + number,
    adjust: { ...NEUTRAL_ADJUST },
    has_table: true,
    fit: item.fit,
  }));
}

export function all(): Look[] {
  return [...BUILTIN_LOOKS, ...imported()];
}

export function getImported(lookId: string): Look {
  const look = imported().find((each) => each.id === lookId);
  if (!look) throw new LookNotFound(lookId);
  return look;
}

// The Look, built in or imported; LookNotFound for none.
export function get(lookId: string): Look {
  const look = BUILTIN_LOOKS.find((each) => each.id === lookId);
  return look ?? getImported(lookId);
}

// Import the `.cube` file `bytes`, uploaded as `filename`, as a new Look. BadCube when it is too large
// or isn't a 3D table that can be imported (the message names its line).
export function add(bytes: Uint8Array, filename: string): Look {
  const { title, table } = parseCube(cubeTextOf(bytes));
  const fit = fitTable(table);
  const taken = new Set(all().map((look) => look.name));
  const base = filename.split(/[\\/]/).pop() ?? "";
  const stem = base.lastIndexOf(".") > 0 ? base.slice(0, base.lastIndexOf(".")) : base;
  const name = uniqueName((title ?? stem).trim() || "Look", taken);
  const lookId = newHexId();
  ensureDir(dataDir(IMPORTED_DIR));
  const cube = dataFile(IMPORTED_DIR, `${lookId}.cube`);
  cube.create({ overwrite: true });
  cube.writeSync(cubeText(table, name));
  try {
    writeJson(index(), [...indexed(), { id: lookId, name, size: table.size, created: nowIso(), fit }]);
  } catch (error) {
    removeFile(cube);
    throw error;
  }
  return getImported(lookId);
}

// Remove an Imported Look and its tables. LookNotFound for none.
export function remove(lookId: string): void {
  const items = indexed();
  const kept = items.filter((item) => item.id !== lookId);
  if (kept.length === items.length) throw new LookNotFound(lookId);
  writeJson(index(), kept);
  const folder = dataDir(IMPORTED_DIR);
  for (const entry of folder.exists ? folder.list() : []) {
    if (entry.name === `${lookId}.cube` || entry.name.startsWith(`${lookId}@`)) entry.delete();
  }
}

// An Imported Look's `.cube` file (its table at full intensity), for the render.
export function tableFile(lookId: string): string {
  getImported(lookId);
  const cube = dataFile(IMPORTED_DIR, `${lookId}.cube`);
  if (!cube.exists) throw new LookNotFound(lookId);
  return cube.uri;
}
