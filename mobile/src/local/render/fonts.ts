// The Faces the render port plans and draws with (backend/app/fonts.py's registry, as planner.py's
// `font_metrics` and the renderer's `gather` read it): each Face's measures, its file and its hash,
// kept in a synchronous registry that the app fills before planning (from stores/fonts.ts, reading
// each file once with `metricsOf`). Pure, so node's tests run it.

// A Face's measures, in its units (planner.py's FontMetrics). libass sets a font so that its Windows
// ascent plus descent, `units`, is the font size.
export interface FontMetrics {
  // The advance width of each character (code point) the font has.
  advances: Map<number, number>;
  units: number;
  // Units per em: a browser sets a font so that this is its font size.
  em: number;
  // The Windows ascent, from the top of a line to its baseline.
  ascent: number;
  cap_height: number;
  descent: number;
}

export const DEFAULT_FONT = "montserrat-extrabold";
// The CJK Face a Text Layer falls back to. The phone doesn't ship its file (8 MB): without it, a
// character the layer's own Face hasn't got is left out (see plannerText.ts's runFace).
export const FALLBACK_FACE = "noto-sans-sc-bold";

export class FaceNotFound extends Error {}
export class MissingFace extends Error {}

// FontMetrics.width: how wide `text` is at font `size`, in pixels, with `tracking` pixels after every
// character but the last; a character the font hasn't got counts a size wide. By code points.
export function fontMetricsWidth(metrics: FontMetrics, text: string, size: number, tracking = 0.0): number {
  let sum = 0;
  let count = 0;
  for (const char of text) {
    sum += metrics.advances.get(char.codePointAt(0)!) ?? metrics.units;
    count += 1;
  }
  const width = (sum / metrics.units) * size;
  return tracking && text ? width + tracking * (count - 1) : width;
}

// FontMetrics.letters_height: from the top of its capitals to the bottom of its descenders.
export const fontMetricsLettersHeight = (metrics: FontMetrics, size: number): number => ((metrics.cap_height + metrics.descent) / metrics.units) * size;

// FontMetrics.centre_y: where libass centres a line (\an5) for its baseline to be at `baseline`.
export const fontMetricsCentreY = (metrics: FontMetrics, baseline: number, size: number): number =>
  baseline - (metrics.ascent / metrics.units) * size + size / 2;

// Whether the font has `char` (one code point): `char in metrics.advances`.
export const fontHas = (metrics: FontMetrics, char: string): boolean => metrics.advances.has(char.codePointAt(0)!);

// ---- Reading a font file's measures, as fontTools does (_font_metrics_for_file) ----

interface Table {
  offset: number;
  length: number;
}

function tables(data: DataView): Map<string, Table> {
  const count = data.getUint16(4);
  const found = new Map<string, Table>();
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(data.getUint8(record), data.getUint8(record + 1), data.getUint8(record + 2), data.getUint8(record + 3));
    found.set(tag, { offset: data.getUint32(record + 8), length: data.getUint32(record + 12) });
  }
  return found;
}

// fontTools' getBestCmap preferences: the first subtable of these (platform, encoding) pairs.
const CMAP_PREFERENCES: [number, number][] = [[3, 10], [0, 6], [0, 4], [3, 1], [0, 3], [0, 2], [0, 1], [0, 0]];

// The code points of the best Unicode cmap subtable and their glyph ids (none mapped to glyph 0).
function bestCmap(data: DataView, cmap: Table): Map<number, number> {
  const count = data.getUint16(cmap.offset + 2);
  const subtables: { platform: number; encoding: number; at: number }[] = [];
  for (let i = 0; i < count; i++) {
    const record = cmap.offset + 4 + i * 8;
    subtables.push({ platform: data.getUint16(record), encoding: data.getUint16(record + 2), at: cmap.offset + data.getUint32(record + 4) });
  }
  for (const [platform, encoding] of CMAP_PREFERENCES) {
    const found = subtables.find((each) => each.platform === platform && each.encoding === encoding);
    if (found) return subtableMap(data, found.at);
  }
  return new Map();
}

function subtableMap(data: DataView, at: number): Map<number, number> {
  const format = data.getUint16(at);
  const map = new Map<number, number>();
  const put = (code: number, gid: number) => {
    if (gid) map.set(code, gid);
    else map.delete(code);
  };
  if (format === 0) {
    for (let code = 0; code < 256; code++) put(code, data.getUint8(at + 6 + code));
  } else if (format === 4) {
    const segments = data.getUint16(at + 6) / 2;
    const ends = at + 14;
    const starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2;
    const offsets = deltas + segments * 2;
    const codeToGid = new Map<number, number>();
    // The last segment (0xFFFF) is left out, and a missing glyph doesn't erase an earlier mapping.
    for (let i = 0; i < segments - 1; i++) {
      const start = data.getUint16(starts + i * 2);
      const end = data.getUint16(ends + i * 2);
      const delta = data.getUint16(deltas + i * 2);
      const rangeOffset = data.getUint16(offsets + i * 2);
      for (let code = start; code <= end; code++) {
        let gid: number;
        if (rangeOffset === 0) gid = (code + delta) & 0xffff;
        else {
          const glyphAt = offsets + i * 2 + rangeOffset + (code - start) * 2;
          const glyph = data.getUint16(glyphAt);
          gid = glyph !== 0 ? (glyph + delta) & 0xffff : 0;
        }
        if (gid) codeToGid.set(code, gid);
      }
    }
    for (const [code, gid] of codeToGid) map.set(code, gid);
  } else if (format === 6) {
    const first = data.getUint16(at + 6);
    const entries = data.getUint16(at + 8);
    for (let i = 0; i < entries; i++) put(first + i, data.getUint16(at + 10 + i * 2));
  } else if (format === 12 || format === 13) {
    const groups = data.getUint32(at + 12);
    let lastEnd = 0;
    for (let i = 0; i < groups; i++) {
      const group = at + 16 + i * 12;
      let start = data.getUint32(group);
      let end = data.getUint32(group + 4);
      let gid = data.getUint32(group + 8);
      if (end > 0x10ffff) end = 0x10ffff;
      if (start > end || start < lastEnd) continue;
      lastEnd = end;
      if (gid === 0) {
        if (format === 13) continue;
        start += 1;
        gid += 1;
      }
      for (let code = start; code <= end; code++) {
        const glyph = format === 12 ? gid + (code - start) : gid;
        if (glyph) map.set(code, glyph);
      }
    }
  } else if (format === 10) {
    const first = data.getUint32(at + 12);
    const count = data.getUint32(at + 16);
    for (let i = 0; i < count; i++) put(first + i, data.getUint16(at + 20 + i * 2));
  }
  return map;
}

// A static font file's measures: its best cmap's characters' advances (hmtx), and its vertical
// measures (OS/2's Windows ascent and descent, capital height and typographic descender; head's em).
export function metricsOf(bytes: Uint8Array): FontMetrics {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = tables(data);
  const need = (tag: string) => {
    const table = found.get(tag);
    if (!table) throw new Error(`The font has no ${tag} table`);
    return table;
  };
  const os2 = need("OS/2").offset;
  const glyphs = data.getUint16(need("maxp").offset + 4);
  const metricsCount = data.getUint16(need("hhea").offset + 34);
  const hmtx = need("hmtx").offset;
  const advance = (gid: number) => data.getUint16(hmtx + Math.min(gid, metricsCount - 1) * 4);
  const advances = new Map<number, number>();
  for (const [code, gid] of bestCmap(data, need("cmap"))) {
    if (gid < glyphs) advances.set(code, advance(gid));
  }
  const winAscent = data.getUint16(os2 + 74);
  const winDescent = data.getUint16(os2 + 76);
  return {
    advances,
    units: winAscent + winDescent,
    em: data.getUint16(need("head").offset + 18),
    ascent: winAscent,
    cap_height: data.getUint16(os2) >= 2 ? data.getInt16(os2 + 88) : 0,
    descent: -data.getInt16(os2 + 70),
  };
}

// ---- The registry ----

export interface RenderFace {
  id: string;
  // Its file on the phone, as a filesystem path; null when it isn't there (the fallback Face).
  path: string | null;
  // Its measures, read from its file; null when it isn't there.
  metrics: FontMetrics | null;
  // Face.sha256 (a Text Layer's picture name hashes it); "" for a bundled Face without its file.
  sha256: string;
  // Face.family: the name libass's \\fn and a Style's font name pick it by.
  family: string;
  label?: string;
  bundled?: boolean;
}

let faces = new Map<string, RenderFace>();

// The Faces there are (bundled, imported and the fallback), as the app read them.
export function setFaces(given: RenderFace[]): void {
  faces = new Map(given.map((face) => [face.id, face]));
}

// The ids of the Faces, but the fallback (Faces.ids).
export function faceIds(): string[] {
  return [...faces.keys()].filter((id) => id !== FALLBACK_FACE);
}

// The Face `faceId` (Faces.find), or null.
export function findFace(faceId: string): RenderFace | null {
  return faces.get(faceId) ?? null;
}

function missing(face: RenderFace): MissingFace {
  const name = face.label ?? face.id;
  const again = face.bundled === false ? "import it again" : "it doesn't come with the phone's app";
  return new MissingFace(`The font file of ${name} (${face.id}) is missing: ${again}`);
}

// A Face's measures (planner.font_metrics): FaceNotFound for an unknown id, MissingFace when its
// file isn't on the phone.
export function fontMetrics(faceId: string = DEFAULT_FONT): FontMetrics {
  const face = faces.get(faceId);
  if (!face) throw new FaceNotFound(faceId);
  if (!face.metrics) throw missing(face);
  return face.metrics;
}

// Whether the Face's measures are at hand (its file is on the phone).
export function hasMetrics(faceId: string): boolean {
  return Boolean(faces.get(faceId)?.metrics);
}

// The Face's file (Faces.file), for libass's fontsdir and drawtext: MissingFace when it is gone.
export function facePath(faceId: string): string {
  const face = faces.get(faceId);
  if (!face) throw new FaceNotFound(faceId);
  if (!face.path) throw missing(face);
  return face.path;
}

// Face.family of the Face `faceId` (FaceNotFound for an unknown one).
export function faceFamily(faceId: string): string {
  const face = faces.get(faceId);
  if (!face) throw new FaceNotFound(faceId);
  return face.family;
}
