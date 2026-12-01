// Logos (backend/app/logos.py): images the owner uploads for Watermarks, kept in logos/ in the data
// directory with their index logos/logos.json. The server converts an upload with ffmpeg into an RGBA
// PNG no larger than 1080 on its longest side; the phone has no ffmpeg, so the image is kept as it was
// uploaded (PNG, JPEG or WebP, its own extension), its size read from its header.

import { dataDir, dataFile, ensureDir, newHexId, nowIso, readJson, removeFile, writeJson } from "../storage";
import { bytesReader, imageSize, stem, type ImageFormat } from "./mediaProbe";

export const LOGOS_DIR = "logos";
export const INDEX_FILE = "logos.json";
export const MAX_UPLOAD_BYTES = 5 * 2 ** 20;

export interface Logo {
  id: string;
  name: string;
  width: number;
  height: number;
  created: string;
}

export class BadLogo extends Error {}
export class LogoNotFound extends Error {}

const EXTENSIONS: Record<ImageFormat, string> = { png: ".png", jpeg: ".jpg", webp: ".webp" };
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };

const index = () => dataFile(LOGOS_DIR, INDEX_FILE);

export function all(): Logo[] {
  return readJson<Logo[]>(index()) ?? [];
}

export function find(logoId: string | null | undefined): Logo | null {
  return logoId == null ? null : (all().find((logo) => logo.id === logoId) ?? null);
}

export function get(logoId: string): Logo {
  const logo = find(logoId);
  if (!logo) throw new LogoNotFound(logoId);
  return logo;
}

// The Logo's image file and its type.
export function file(logoId: string): { uri: string; type: string } {
  const logo = get(logoId);
  for (const [extension, type] of Object.entries(TYPES)) {
    const kept = dataFile(LOGOS_DIR, `${logo.id}${extension}`);
    if (kept.exists) return { uri: kept.uri, type };
  }
  throw new LogoNotFound(logoId);
}

// Whether `bytes` start as a PNG, a JPEG or a WebP does.
function signed(bytes: Uint8Array): boolean {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => bytes[i] === byte);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const riff = String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF";
  return png || jpeg || (riff && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP");
}

// Keep the image `bytes`, uploaded as `filename`, as a Logo. BadLogo when it is too large or isn't a
// PNG, JPEG or WebP image whose size can be read.
export function add(bytes: Uint8Array, filename: string): Logo {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new BadLogo(`A logo can be ${MAX_UPLOAD_BYTES / 2 ** 20} MB at most`);
  if (!signed(bytes)) throw new BadLogo("Upload a PNG, JPEG or WebP image");
  const size = imageSize(bytesReader(bytes));
  if (!size || !size.width || !size.height) throw new BadLogo("That image couldn't be read: upload a PNG, JPEG or WebP image");
  const logoId = newHexId();
  ensureDir(dataDir(LOGOS_DIR));
  const kept = dataFile(LOGOS_DIR, `${logoId}${EXTENSIONS[size.format]}`);
  kept.create({ overwrite: true });
  kept.writeSync(bytes);
  const logo: Logo = { id: logoId, name: stem(filename).slice(0, 60) || "Logo", width: size.width, height: size.height, created: nowIso() };
  try {
    writeJson(index(), [...all(), logo]);
  } catch (error) {
    removeFile(kept);
    throw error;
  }
  return logo;
}

export function remove(logoId: string): void {
  const logos = all();
  const kept = logos.filter((logo) => logo.id !== logoId);
  if (kept.length === logos.length) throw new LogoNotFound(logoId);
  writeJson(index(), kept);
  for (const extension of Object.keys(TYPES)) removeFile(dataFile(LOGOS_DIR, `${logoId}${extension}`));
}
