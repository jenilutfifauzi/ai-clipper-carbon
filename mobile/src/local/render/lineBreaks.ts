// Breaking a Text Layer's words into lines no wider than its wrap width (backend/app/line_breaks.py,
// docs/adr/0010): at each newline, and greedily between words at the break opportunities of UAX #14
// that the bundled scripts meet. Strings are taken a code point at a time, as Python takes them.

import { clusters, emojiModifier, isEmoji, regionalIndicator, VARIATION_SELECTORS, ZWJ } from "./emoji.ts";

// A line no wider than the width by this many pixels still fits it.
export const FIT_SLACK = 1e-6;

const SPACE = new Set(" \t\u3000");
const ZERO_WIDTH_SPACE = "\u200b";
const HYPHENS = new Set("-\u00ad\u058a\u2010\u2012\u2013\u2014\u2027\u2e17");
const NO_BREAK_BEFORE = new Set(
  ")]}!?,.:;\u00bb\u2019\u201d\u203a\u2030\u2031\u2032\u2033" +
    "\u3001\u3002\u3005\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u3019\u301b\u301e\u301f\u303b\u303c" +
    "\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u3095\u3096\u309b\u309c\u309d\u309e\u30a0" +
    "\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6\u30fb\u30fc\u30fd\u30fe" +
    "\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff5d\uff60\uff61\uff63\uff64\uff65\uff9e\uff9f",
);
const NO_BREAK_AFTER = new Set("([{\u00ab\u2018\u201c\u2039\u3008\u300a\u300c\u300e\u3010\u3014\u3016\u3018\u301a\u301d\uff08\uff3b\uff5b\uff5f\uff62");
const IDEOGRAPHIC: [number, number][] = [
  [0x2e80, 0x2fff], [0x3040, 0x30ff], [0x3100, 0x31ff], [0x3200, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xf900, 0xfaff], [0xff00, 0xffef], [0x20000, 0x3fffd],
];
const JOINED = new Set(["\u200c", ZWJ, ...VARIATION_SELECTORS]);
const MARK = /^\p{M}$/u;
// str.isdigit(): decimal digits and the other digits (superscripts, subscripts, circled ones).
const DIGIT =
  /^[\p{Nd}\u00b2\u00b3\u00b9\u1369-\u1371\u19da\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247c\u2488-\u2490\u24ea\u24f5-\u24fd\u24ff\u2776-\u277e\u2780-\u2788\u278a-\u2792\u{1f100}-\u{1f10a}]$/u;

// str.rstrip(chars) of a code point array's text.
function rstripSpace(text: string): string {
  const chars = Array.from(text);
  while (chars.length && SPACE.has(chars[chars.length - 1])) chars.pop();
  return chars.join("");
}

// `text` as lines no wider than `width` (as `measure` measures a line): broken at its newlines, then
// greedily at its break opportunities, the spaces a line breaks at left out (line_breaks.broken_lines).
export function brokenLines(text: string, width: number, measure: (line: string) => number): string[] {
  return text.split("\n").flatMap((paragraph) => wrapped(paragraph, width, measure));
}

function wrapped(paragraph: string, width: number, measure: (line: string) => number): string[] {
  const fits = (line: string) => measure(rstripSpace(line)) <= width + FIT_SLACK;
  const lines: string[] = [];
  let line = "";
  for (const word of words(paragraph)) {
    if (fits(line + word)) {
      line += word;
      continue;
    }
    if (line) {
      lines.push(rstripSpace(line));
      line = "";
    }
    if (fits(word)) {
      line = word;
      continue;
    }
    for (const character of characterClusters(word)) {
      if (line && !fits(line + character)) {
        lines.push(rstripSpace(line));
        line = "";
      }
      line += character;
    }
  }
  lines.push(rstripSpace(line));
  return lines;
}

// `paragraph` cut at its break opportunities: each piece with the spaces after it.
function words(paragraph: string): string[] {
  const chars = Array.from(paragraph);
  const pieces: string[] = [];
  let start = 0;
  for (let at = 1; at < chars.length; at++) {
    if (breaksBefore(chars, at)) {
      pieces.push(chars.slice(start, at).join(""));
      start = at;
    }
  }
  pieces.push(chars.slice(start).join(""));
  return pieces.filter((piece) => piece);
}

function breaksBefore(text: string[], at: number): boolean {
  const before = text[at - 1];
  const after = text[at];
  if (SPACE.has(after) || NO_BREAK_BEFORE.has(after) || joined(after) || before === ZWJ) return false;
  if (emojiModifier(after)) return false;
  if (regionalIndicator(before) && regionalIndicator(after)) {
    let run = at;
    while (run > 0 && regionalIndicator(text[run - 1])) run -= 1;
    return (at - run) % 2 === 0;
  }
  if (SPACE.has(before)) {
    let end = at;
    while (end > 0 && SPACE.has(text[end - 1])) end -= 1;
    return end === 0 || !NO_BREAK_AFTER.has(text[end - 1]);
  }
  if (NO_BREAK_AFTER.has(before)) return false;
  if (before === ZERO_WIDTH_SPACE) return true;
  if (HYPHENS.has(before)) return !(before === "-" && DIGIT.test(after));
  return ideographic(before) || ideographic(after) || pictographic(before) || pictographic(after);
}

// `word`'s characters, each with the marks, joiners and variation selectors after it, and its emoji
// sequences whole.
function characterClusters(word: string): string[] {
  const characters: string[] = [];
  for (const [character] of clusters(word)) {
    if (characters.length && (joined(Array.from(character)[0]) || characters[characters.length - 1].endsWith(ZWJ))) {
      characters[characters.length - 1] += character;
    } else {
      characters.push(character);
    }
  }
  return characters;
}

function joined(character: string): boolean {
  return JOINED.has(character) || MARK.test(character);
}

function ideographic(character: string): boolean {
  const at = character.codePointAt(0)!;
  return IDEOGRAPHIC.some(([low, high]) => low <= at && at <= high);
}

function pictographic(character: string): boolean {
  return isEmoji(character) && character !== ZWJ;
}
