// Reading an imported font as backend/app/fonts.py reads it with fontTools: its static fonts (a TTF or
// OTF itself, each member of a TTC written out as a font of its own), and of each what a Face says of it
// (names, weight, slant, licence, embedding) and the measures the preview sets text by (planner.py's
// font_metrics). The phone has no fontTools, so a variable font, which the server splits into its named
// instances, isn't taken. Pure, so node's tests run it.

export class BadFont extends Error {}

// A variable font: the server splits it with fontTools' instancer, which the phone hasn't got.
export class VariableFont extends Error {}

export const MAX_UPLOAD_BYTES = 64 * 2 ** 20;
export const UNREADABLE = "That file isn't a font that can be read: import a TTF, OTF or TTC file";
// OS/2 fsType: Restricted License embedding when only bit 1 of the low four is set.
const EMBEDDING_BITS = 0x000f;
const RESTRICTED = 0x0002;

interface TableEntry {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

export interface FontDescription {
  label: string;
  family: string;
  typographic_family: string;
  weight: number;
  italic: boolean;
  copyright: string;
  licence: string;
  licence_url: string;
  restricted: boolean;
  // Its outlines are CFF: kept as .otf.
  cff: boolean;
  // Name IDs 6 and 4, which its id is made from.
  postscript_name: string;
  full_name: string;
  units: number;
  em: number;
  ascent: number;
  cap_height: number;
  descent: number;
}

const tagAt = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function directory(bytes: Uint8Array, at: number): Map<string, TableEntry> {
  const data = view(bytes);
  if (at + 12 > bytes.length) throw new BadFont(UNREADABLE);
  const version = data.getUint32(at);
  if (version !== 0x00010000 && version !== 0x4f54544f && version !== 0x74727565) throw new BadFont(UNREADABLE);
  const count = data.getUint16(at + 4);
  const tables = new Map<string, TableEntry>();
  for (let i = 0; i < count; i++) {
    const record = at + 12 + i * 16;
    if (record + 16 > bytes.length) throw new BadFont(UNREADABLE);
    const entry = { tag: tagAt(bytes, record), checksum: data.getUint32(record + 4), offset: data.getUint32(record + 8), length: data.getUint32(record + 12) };
    if (entry.offset + entry.length > bytes.length) throw new BadFont(UNREADABLE);
    tables.set(entry.tag, entry);
  }
  return tables;
}

// The static fonts `bytes` holds, as files: a collection's members, or itself. BadFont when it isn't a
// font; VariableFont for a variable one.
export function statics(bytes: Uint8Array): Uint8Array[] {
  if (bytes.length < 12) throw new BadFont(UNREADABLE);
  const members: Uint8Array[] = [];
  if (tagAt(bytes, 0) === "ttcf") {
    const data = view(bytes);
    const count = data.getUint32(8);
    if (!count || 12 + count * 4 > bytes.length) throw new BadFont(UNREADABLE);
    for (let i = 0; i < count; i++) members.push(member(bytes, data.getUint32(12 + i * 4)));
  } else {
    directory(bytes, 0);
    members.push(bytes);
  }
  for (const font of members) {
    if (directory(font, 0).has("fvar")) throw new VariableFont("Importing a variable font isn't available on the phone yet: import a static TTF or OTF of each style");
  }
  return members;
}

// A collection's member at `at`, written out as a font of its own: its tables, 4-byte aligned.
function member(bytes: Uint8Array, at: number): Uint8Array {
  const tables = [...directory(bytes, at).values()];
  const version = view(bytes).getUint32(at);
  const head = 12 + tables.length * 16;
  let size = head;
  for (const table of tables) size += Math.ceil(table.length / 4) * 4;
  const out = new Uint8Array(size);
  const data = view(out);
  const power = 2 ** Math.floor(Math.log2(tables.length || 1));
  data.setUint32(0, version);
  data.setUint16(4, tables.length);
  data.setUint16(6, power * 16);
  data.setUint16(8, Math.log2(power));
  data.setUint16(10, tables.length * 16 - power * 16);
  let offset = head;
  tables
    .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
    .forEach((table, i) => {
      const record = 12 + i * 16;
      for (let k = 0; k < 4; k++) out[record + k] = table.tag.charCodeAt(k);
      data.setUint32(record + 4, table.checksum);
      data.setUint32(record + 8, offset);
      data.setUint32(record + 12, table.length);
      out.set(bytes.subarray(table.offset, table.offset + table.length), offset);
      offset += Math.ceil(table.length / 4) * 4;
    });
  return out;
}

function utf16(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  return text;
}

// The names of the `name` table by ID, the one fontTools' getDebugName would give for each: Windows
// English first, then Mac English, then any.
function names(bytes: Uint8Array, table: TableEntry): Map<number, string> {
  const data = view(bytes);
  const base = table.offset;
  const count = data.getUint16(base + 2);
  const storage = base + data.getUint16(base + 4);
  const found = new Map<number, { rank: number; text: string }>();
  for (let i = 0; i < count; i++) {
    const record = base + 6 + i * 12;
    if (record + 12 > base + table.length) break;
    const platform = data.getUint16(record);
    const encoding = data.getUint16(record + 2);
    const language = data.getUint16(record + 4);
    const id = data.getUint16(record + 6);
    const length = data.getUint16(record + 8);
    const offset = data.getUint16(record + 10);
    const raw = bytes.subarray(storage + offset, storage + offset + length);
    let rank: number;
    let text: string;
    if (platform === 3 && (encoding === 1 || encoding === 10 || encoding === 0)) {
      rank = language === 0x409 ? 0 : 2;
      text = utf16(raw);
    } else if (platform === 0) {
      rank = 3;
      text = utf16(raw);
    } else if (platform === 1 && encoding === 0) {
      rank = language === 0 ? 1 : 4;
      text = String.fromCharCode(...raw);
    } else {
      continue;
    }
    const known = found.get(id);
    if (!known || rank < known.rank) found.set(id, { rank, text });
  }
  return new Map([...found].map(([id, { text }]) => [id, text]));
}

// Whether the font's best Unicode cmap maps any character.
function mapsCharacters(bytes: Uint8Array, table: TableEntry): boolean {
  const data = view(bytes);
  const base = table.offset;
  const count = data.getUint16(base + 2);
  for (let i = 0; i < count; i++) {
    const record = base + 4 + i * 8;
    const platform = data.getUint16(record);
    const encoding = data.getUint16(record + 2);
    if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) continue;
    const at = base + data.getUint32(record + 4);
    if (at + 4 > bytes.length) continue;
    const format = data.getUint16(at);
    if (format === 4) {
      const segments = data.getUint16(at + 6) / 2;
      for (let s = 0; s < segments; s++) {
        const end = data.getUint16(at + 14 + s * 2);
        const start = data.getUint16(at + 16 + segments * 2 + s * 2);
        if (start <= end && start !== 0xffff) return true;
      }
    } else if (format === 12 || format === 13) {
      if (data.getUint32(at + 12) > 0) return true;
    } else {
      return true;
    }
  }
  return false;
}

// What a static font says of itself, and its measures. BadFont when a table a Face needs is missing.
export function describe(font: Uint8Array): FontDescription {
  const tables = directory(font, 0);
  for (const tag of ["name", "OS/2", "head", "hmtx", "post", "cmap"]) {
    if (!tables.has(tag)) throw new BadFont(UNREADABLE);
  }
  if (!mapsCharacters(font, tables.get("cmap")!)) throw new BadFont("That font maps no characters to its glyphs");
  const data = view(font);
  const os2 = tables.get("OS/2")!.offset;
  const os2Version = data.getUint16(os2);
  const named = names(font, tables.get("name")!);
  const name = (...ids: number[]) => {
    for (const id of ids) {
      const value = (named.get(id) ?? "").trim();
      if (value) return value;
    }
    return "";
  };
  const cff = tables.has("CFF ") || tables.has("CFF2");
  const fullName = name(4) || `${name(1)} ${name(2)}`.trim();
  const winAscent = data.getUint16(os2 + 74);
  const winDescent = data.getUint16(os2 + 76);
  return {
    label: fullName,
    family: cff ? name(6) : fullName,
    typographic_family: name(16, 1),
    weight: data.getUint16(os2 + 4),
    italic: Boolean(data.getUint16(os2 + 62) & 0x01) || data.getInt32(tables.get("post")!.offset + 4) !== 0,
    copyright: name(0),
    licence: name(13),
    licence_url: name(14),
    restricted: (data.getUint16(os2 + 8) & EMBEDDING_BITS) === RESTRICTED,
    cff,
    postscript_name: name(6),
    full_name: name(4),
    units: winAscent + winDescent,
    em: data.getUint16(tables.get("head")!.offset + 18),
    ascent: winAscent,
    cap_height: os2Version >= 2 ? data.getInt16(os2 + 88) : 0,
    descent: -data.getInt16(os2 + 70),
  };
}

export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "font"
  );
}

export function uniqueId(id: string, taken: Set<string>): string {
  if (!taken.has(id)) return id;
  let number = 2;
  while (taken.has(`${id}-${number}`)) number++;
  return `${id}-${number}`;
}
