// Where each part of a line set in several colours starts, for ClipPreview's Runs: from the measured
// width of what comes before it, as the web's canvas measures (trackedWidth, wordSpan), so that the
// parts follow one another with exactly one space between words whatever react-native-svg would do.
// A part's leading and trailing spaces only move the next one (SVG collapses them when drawn).
// Written with no runtime imports, so that the unit tests run it.

export interface Part {
  text: string;
  fill?: string;
}

export interface Placed {
  index: number;
  // What is drawn: the part's text without its edge spaces.
  text: string;
  // Where its first letter starts.
  x: number;
}

/** `width(text)`: how wide `text` is set, trailing spaces counted; `tracking` is added after each letter. */
export function placeParts(parts: Part[], centreX: number, width: (text: string) => number, tracking: number): Placed[] {
  const whole = parts.map((part) => part.text).join("");
  const letters = [...whole].length;
  const total = letters ? width(whole) + tracking * (letters - 1) : 0;
  const left = centreX - total / 2;
  const advance = (text: string) => (text ? width(text) + tracking * [...text].length : 0);
  const placed: Placed[] = [];
  let before = "";
  parts.forEach((part, index) => {
    const lead = /^\s*/.exec(part.text)![0];
    const x = left + advance(before + lead);
    before += part.text;
    const text = part.text.trim();
    if (text) placed.push({ index, text, x });
  });
  return placed;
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
