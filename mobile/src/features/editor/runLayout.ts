// Where the parts of a line that have a colour of their own lie along it, for ClipPreview's Runs. The
// line is drawn whole, as one text, so that the phone's own text engine spaces its words (words set
// one by one from widths worked out here came out on top of each other, or apart); a part's colour is
// the same line drawn again in that colour and cut to the part's span. A span reaches to the middle
// of the space on each side, so that a width a little off moves only where the colour ends, inside a
// space, where it isn't seen. Written with no runtime imports, so that the unit tests run it.

export interface Part {
  text: string;
  fill?: string;
}

export interface Span {
  index: number;
  // From where to where along the line the part's colour shows.
  x0: number;
  x1: number;
}

// How far past the line's ends a span at an end reaches: past any outline or shadow.
const EDGE = 10000;

/** The line the parts make, as it is drawn: without the spaces at its ends. */
export const lineOf = (parts: Part[]): string => parts.map((part) => part.text).join("").trim();

/**
 * The spans of the parts of `parts` that have a `fill`, in a line centred on `centreX`.
 * `width(text)`: how wide `text` is set, trailing spaces counted; `tracking` is added after each letter.
 */
export function colourSpans(parts: Part[], centreX: number, width: (text: string) => number, tracking: number): Span[] {
  const joined = parts.map((part) => part.text).join("");
  const lead = joined.length - joined.trimStart().length;
  const line = joined.trim();
  const letters = [...line].length;
  if (!letters) return [];
  const total = width(line) + tracking * (letters - 1);
  const left = centreX - total / 2;
  // Where the character at `at` of the line starts.
  const x = (at: number) => {
    const before = line.slice(0, at);
    return left + (before ? width(before) + tracking * [...before].length : 0);
  };
  const spans: Span[] = [];
  let at = -lead;
  parts.forEach((part, index) => {
    const from = at + (part.text.length - part.text.trimStart().length);
    const to = from + part.text.trim().length;
    at += part.text.length;
    if (!part.fill || to <= from) return;
    let before = from;
    while (before > 0 && line[before - 1] === " ") before -= 1;
    let after = to;
    while (after < line.length && line[after] === " ") after += 1;
    spans.push({
      index,
      x0: before === 0 ? left - EDGE : (x(before) + x(from)) / 2,
      x1: after === line.length ? left + total + EDGE : (x(to) + x(after)) / 2,
    });
  });
  return spans;
}

/**
 * Where each character of `text` starts when its first starts at `left`: one x per UTF-16 unit, as an
 * SVG text's `x` list counts them (both halves of a pair at the pair's). `width(text)`: how wide `text`
 * is set, spaces counted; `tracking` is added after each character.
 */
export function letterXs(text: string, left: number, width: (text: string) => number, tracking: number): number[] {
  const xs: number[] = [];
  let x = left;
  for (const char of text) {
    for (let unit = 0; unit < char.length; unit++) xs.push(Math.round(x * 100) / 100);
    x += width(char) + tracking;
  }
  return xs;
}

/** A Face's advance widths (render/fonts.ts' FontMetrics): what cssWidth reads. */
export interface Advances {
  advances: Map<number, number>;
  units: number;
  em: number;
}

/**
 * How wide `text` is set in a Face of `metrics` at CSS font size `size` (a browser's and react-native-svg's,
 * whose em is the size), trailing spaces counted, as the export's planner measures it (FontMetrics.width
 * at libass's size, whose `units` are the size): a character the Face hasn't got counts libass's size.
 */
export function cssWidth(metrics: Advances, text: string, size: number): number {
  let sum = 0;
  for (const char of text) sum += metrics.advances.get(char.codePointAt(0)!) ?? metrics.units;
  return (sum / metrics.em) * size;
}
