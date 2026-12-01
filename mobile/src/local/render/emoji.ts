// Emoji in Text Layers (backend/app/emoji.py, docs/adr/0010): which characters are emoji, how a line is
// cut into them, and the image each is drawn from. Strings are taken as Python takes them, a code
// point at a time (Array.from), never by UTF-16 units.
//
// The phone ships no emoji images (the backend's assets/emoji, downloaded by `make setup`): its image
// set is empty, as the backend's is without that folder, so a Text Layer leaves its emoji out
// (`imageOf` finds none). `setEmojiImages` would give it some.

// Part of a Text Layer picture's name, so that a new set makes new pictures.
export const IMAGE_SET = "noto-emoji-v2026-09-24-unicode18_0-512";

const EMOJI: [number, number][] = [
  [0x203c, 0x203c], [0x2049, 0x2049], [0x2139, 0x2139], [0x2194, 0x2199], [0x21a9, 0x21aa], [0x231a, 0x231b],
  [0x2328, 0x2328], [0x2388, 0x2388], [0x23cf, 0x23cf], [0x23e9, 0x23f3], [0x23f8, 0x23fa], [0x24c2, 0x24c2],
  [0x25aa, 0x25ab], [0x25b6, 0x25b6], [0x25c0, 0x25c0], [0x25fb, 0x25fe], [0x2600, 0x27bf], [0x2934, 0x2935],
  [0x2b00, 0x2bff], [0x3030, 0x3030], [0x303d, 0x303d], [0x3297, 0x3297], [0x3299, 0x3299], [0x1f000, 0x1faff],
  [0x1fc00, 0x1fffd], [0xfe00, 0xfe0f], [0x200d, 0x200d], [0x20e3, 0x20e3], [0xe0020, 0xe007f],
];
export const ZWJ = "\u200d";
export const KEYCAP = "\u20e3";
// The variation selectors, which choose how the character before them is drawn (text or emoji).
export const VARIATION_SELECTORS: ReadonlySet<string> = new Set(Array.from({ length: 16 }, (_, i) => String.fromCodePoint(0xfe00 + i)));
const VARIATIONS = new Set(["\ufe0e", "\ufe0f"]);
const KEYCAP_BASES = new Set("#*0123456789");

const code = (char: string): number => char.codePointAt(0)!;

// Whether `char` (one code point) is an emoji, or a character that joins or varies them.
export function isEmoji(char: string): boolean {
  const at = code(char);
  return EMOJI.some(([low, high]) => low <= at && at <= high);
}

export function regionalIndicator(char: string): boolean {
  const at = code(char);
  return 0x1f1e6 <= at && at <= 0x1f1ff;
}

// A character that belongs to the emoji before it: a variation selector, a skin tone, a tag or the keycap.
export function emojiModifier(char: string): boolean {
  const at = code(char);
  return VARIATIONS.has(char) || (0x1f3fb <= at && at <= 0x1f3ff) || (0xe0020 <= at && at <= 0xe007f) || char === KEYCAP;
}

// A character an emoji sequence starts with.
export function emojiBase(char: string): boolean {
  return isEmoji(char) && !emojiModifier(char) && char !== ZWJ && !VARIATION_SELECTORS.has(char);
}

// `text` cut into its emoji sequences, each kept whole, and its other characters one by one; each with
// whether it is an emoji (emoji.clusters).
export function clusters(text: string): [string, boolean][] {
  const chars = Array.from(text);
  const cut: [string, boolean][] = [];
  let i = 0;
  while (i < chars.length) {
    const end = sequenceEnd(chars, i);
    cut.push([chars.slice(i, end ?? i + 1).join(""), end !== null]);
    i = end ?? i + 1;
  }
  return cut;
}

// Where the emoji sequence at `start` of `chars` ends; null when no emoji starts there.
function sequenceEnd(chars: string[], start: number): number | null {
  const char = chars[start];
  let end = start + 1;
  if (regionalIndicator(char)) return end < chars.length && regionalIndicator(chars[end]) ? end + 1 : end;
  if (KEYCAP_BASES.has(char)) {
    for (const keycap of [[KEYCAP], ["\ufe0f", KEYCAP]]) {
      if (keycap.every((each, i) => chars[end + i] === each)) return end + keycap.length;
    }
    return null;
  }
  if (!isEmoji(char)) return null;
  while (emojiBase(char)) {
    while (end < chars.length && emojiModifier(chars[end])) end += 1;
    if (!(end + 1 < chars.length && chars[end] === ZWJ && emojiBase(chars[end + 1]))) break;
    end += 2;
  }
  return end;
}

let images: ReadonlySet<string> = new Set();

// The emoji images the phone has (none by default), by their names (emoji_u1f525.png).
export function setEmojiImages(names: Iterable<string>): void {
  images = new Set(names);
}

// The name of the image the emoji `sequence` is drawn from: its own, or else its first codepoint's;
// null when there is neither (always, without images).
export function imageOf(sequence: string): string | null {
  const codes = Array.from(sequence)
    .filter((char) => !VARIATIONS.has(char))
    .map((char) => code(char).toString(16).padStart(4, "0"));
  const names = [`emoji_u${codes.join("_")}.png`, codes.length ? `emoji_u${codes[0]}.png` : null];
  for (const name of names) if (name !== null && images.has(name)) return name;
  return null;
}
