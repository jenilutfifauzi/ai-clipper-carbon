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
