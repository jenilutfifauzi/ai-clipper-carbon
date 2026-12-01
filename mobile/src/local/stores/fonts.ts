// Faces (backend/app/fonts.py): the bundled ones, then those the owner imports. The bundled Faces' files
// ship in the app (assets/backend/fonts, copied with their descriptions and measures from the backend's
// assets/fonts by assets/backend/export_assets.py), read through expo-asset. The fallback Face for
// Chinese and Japanese (FALLBACK_FACE, 8 MB) isn't shipped: it is known, never listed, and its file is
// missing. Imported Faces are kept in fonts/ in the data directory: <id>.ttf or <id>.otf each, and their
// index fonts/fonts.json (each with its measures, which the server reads from its file with fontTools).

import { Asset } from "expo-asset";
import * as Crypto from "expo-crypto";

import FACES from "../../../assets/backend/fonts/faces.json";
import { dataDir, dataFile, ensureDir, readJson, removeFile, writeJson } from "../storage";
import { BUNDLED_FONT_FILES } from "./fontsBundled";
import { BadFont, MAX_UPLOAD_BYTES, describe, slug, statics, uniqueId } from "./fontsParse";
import { knowFonts } from "./libraryValidation";

export const IMPORTED_DIR = "fonts";
export const INDEX_FILE = "fonts.json";
export const FALLBACK_FACE = "noto-sans-sc-bold";

export interface Face {
  id: string;
  label: string;
  family: string;
  typographic_family: string;
  weight: number;
  italic: boolean;
  bundled: boolean;
  // Its file's name: in the app's assets for a bundled Face, in fonts/ for an imported one; null when
  // it isn't on the phone (the fallback Face).
  file: string | null;
  copyright: string;
  licence: string;
  licence_url: string;
  restricted: boolean;
  sha256: string;
  // Of the file an imported Face came from (a collection's, the whole file); null for a bundled one.
  source: string | null;
  units: number;
  em: number;
  ascent: number;
  cap_height: number;
  descent: number;
}

interface Bundled extends Omit<Face, "bundled" | "source" | "file"> {
  file: string;
  // Of its file as shipped: importing that file adds nothing.
  file_sha256: string;
}

export class FaceNotFound extends Error {}
export class BundledFace extends Error {}
export class MissingFace extends Error {}
export { BadFont };

const BUNDLED: Face[] = (FACES as Bundled[]).map(({ file_sha256: _, ...face }) => ({ ...face, bundled: true, source: null }));
const SHIPPED = new Map((FACES as Bundled[]).map((face) => [face.file_sha256, face.id]));
export const BUNDLED_IDS = BUNDLED.map((face) => face.id);

// The fallback Face as the server describes one whose file isn't there: named after its file.
const FALLBACK: Face = {
  id: FALLBACK_FACE, label: "NotoSansSC Bold", family: "NotoSansSC Bold", typographic_family: "NotoSansSC Bold", weight: 400,
  italic: false, bundled: true, file: null, copyright: "", licence: "", licence_url: "", restricted: false, sha256: "", source: null,
  units: 0, em: 0, ascent: 0, cap_height: 0, descent: 0,
};

const index = () => dataFile(IMPORTED_DIR, INDEX_FILE);

export function imported(): Face[] {
  return readJson<Face[]>(index()) ?? [];
}

export function all(): Face[] {
  return [...BUNDLED, ...imported()];
}

export function ids(): string[] {
  return all().map((face) => face.id);
}

knowFonts(ids);

// The Face `faceId`, the fallback Face's too, or null.
export function find(faceId: string): Face | null {
  if (faceId === FALLBACK_FACE) return FALLBACK;
  return all().find((face) => face.id === faceId) ?? null;
}

export function get(faceId: string): Face {
  const face = find(faceId);
  if (!face) throw new FaceNotFound(faceId);
  return face;
}

// Whether the Face's file is on the phone (a listed Face's always is, but an imported one removed by hand).
export function hasFile(face: Face): boolean {
  if (face.file === null) return false;
  return face.bundled ? face.file in BUNDLED_FONT_FILES : dataFile(IMPORTED_DIR, face.file).exists;
}

// The Face's file as a file:// URI; MissingFace when it is gone.
export async function fileUri(faceId: string): Promise<{ uri: string; type: string }> {
  const face = get(faceId);
  if (!hasFile(face) || face.file === null) {
    const again = face.bundled ? "it doesn't come with the phone's app" : "import it again";
    throw new MissingFace(`The font file of ${face.label} (${face.id}) is missing: ${again}`);
  }
  const type = face.file.endsWith(".otf") ? "font/otf" : "font/ttf";
  if (!face.bundled) return { uri: dataFile(IMPORTED_DIR, face.file).uri, type };
  const asset = await Asset.fromModule(BUNDLED_FONT_FILES[face.file]).downloadAsync();
  if (!asset.localUri) throw new MissingFace(`The font file of ${face.label} (${face.id}) couldn't be read`);
  return { uri: asset.localUri, type };
}

// The Face as listed (api.py's FontInfo).
export function info(face: Face) {
  return {
    id: face.id,
    label: face.label,
    family: face.family,
    typographic_family: face.typographic_family,
    weight: face.weight,
    italic: face.italic,
    bundled: face.bundled,
    copyright: face.copyright,
    licence: face.licence,
    licence_url: face.licence_url,
    restricted: face.restricted,
    url: `/api/fonts/${face.id}?v=${face.sha256.slice(0, 16)}`,
    units: face.units,
    em: face.em,
    ascent: face.ascent,
    cap_height: face.cap_height,
    descent: face.descent,
  };
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stemOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

export interface FontImport {
  faces: Face[];
  existing: Face[];
  warnings: string[];
}

// Import the font `bytes`, uploaded as `filename`: a TTF or OTF gives one Face, a collection one per
// member. A Face already here isn't added again. BadFont when it is too large or can't be read;
// VariableFont (fontsParse.ts) for a variable font.
export async function add(bytes: Uint8Array, filename: string): Promise<FontImport> {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new BadFont(`A font can be ${MAX_UPLOAD_BYTES / 2 ** 20} MB at most`);
  const source = await sha256(bytes);
  const faces = all();
  const known = new Map<string, Face>();
  for (const face of faces) {
    known.set(face.sha256, face);
    if (face.source) known.set(face.source, face);
  }
  for (const [digest, faceId] of SHIPPED) known.set(digest, faces.find((face) => face.id === faceId)!);
  if (known.has(source)) {
    const existing = faces.filter((face) => source === face.sha256 || source === face.source);
    return { faces: [], existing: existing.length ? existing : [known.get(source)!], warnings: [] };
  }
  const taken = new Set(faces.map((face) => face.id));
  const added: [Face, Uint8Array][] = [];
  const existing: Face[] = [];
  for (const font of statics(bytes)) {
    const digest = await sha256(font);
    const there = known.get(digest);
    if (there) {
      existing.push(there);
      continue;
    }
    const described = describe(font);
    const faceId = uniqueId(slug(described.postscript_name || described.full_name || stemOf(filename)), taken);
    taken.add(faceId);
    const face: Face = {
      id: faceId,
      label: described.label,
      family: described.family,
      typographic_family: described.typographic_family,
      weight: described.weight,
      italic: described.italic,
      bundled: false,
      file: `${faceId}${described.cff ? ".otf" : ".ttf"}`,
      copyright: described.copyright,
      licence: described.licence,
      licence_url: described.licence_url,
      restricted: described.restricted,
      sha256: digest,
      source,
      units: described.units,
      em: described.em,
      ascent: described.ascent,
      cap_height: described.cap_height,
      descent: described.descent,
    };
    added.push([face, font]);
    known.set(digest, face);
  }
  ensureDir(dataDir(IMPORTED_DIR));
  try {
    for (const [face, font] of added) {
      const file = dataFile(IMPORTED_DIR, face.file!);
      file.create({ overwrite: true });
      file.writeSync(font);
    }
    if (added.length) writeJson(index(), [...imported(), ...added.map(([face]) => face)]);
  } catch (error) {
    for (const [face] of added) removeFile(dataFile(IMPORTED_DIR, face.file!));
    throw error;
  }
  const warnings = added
    .filter(([face]) => face.restricted)
    .map(([face]) => `${face.label}: its licence says it may not be embedded (Restricted License). Check that you may use it in your videos.`);
  return { faces: added.map(([face]) => face), existing, warnings };
}

// Remove an imported Face and its file. BundledFace for a bundled one. (Whether anything still names it
// is for the caller to check.)
export function remove(faceId: string): void {
  if (BUNDLED_IDS.includes(faceId) || faceId === FALLBACK_FACE) throw new BundledFace(faceId);
  const face = get(faceId);
  const faces = imported();
  const kept = faces.filter((each) => each.id !== faceId);
  if (kept.length === faces.length) throw new FaceNotFound(faceId);
  writeJson(index(), kept);
  if (face.file) removeFile(dataFile(IMPORTED_DIR, face.file));
}
