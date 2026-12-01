// Writing ASS for libass (backend/app/ass.py): the colours, tags, drawings and text of the scripts the
// render burns into a Clip (captions, hook, Watermark) and that the layer pictures are drawn from, and
// the `ass` filter that draws a script.

import type { DropShadow } from "./styles.ts";
import { floorDiv, fmtG, pyMod, pyRound } from "./py.ts";

// libass's \blur N is a Gaussian blur whose sigma is N times this.
export const LIBASS_BLUR_SIGMA = 2 / Math.sqrt(Math.log(256));

// The filter that draws the ASS `script` over the frames, in the Faces in `fonts`.
export function assFilter(script: string, fonts: string): string {
  return `ass=filename=${filterValue(script)}:fontsdir=${filterValue(fonts)}`;
}

export function spacing(tracking: number): string {
  return tracking ? `\\fsp${fmtG(tracking)}` : "";
}

export function tracked(x: number, tracking: number): number {
  return x + tracking / 2;
}

export function shadowTags(shadow: DropShadow, stroke: number): string {
  const colour = tagColour(shadow.colour);
  const opacity = assAlpha(shadow.opacity);
  const blur = shadow.blur ? `\\blur${fmtG(shadow.blur / 2 / LIBASS_BLUR_SIGMA, 3)}` : "";
  if (stroke) return `\\1a&HFF&\\3c${colour}\\3a${opacity}\\bord${fmtG(stroke)}\\shad0${blur}`;
  return `\\1c${colour}\\1a${opacity}\\bord0\\shad0${blur}`;
}

export function roundedBox(width: number, height: number, radius: number): string {
  const w = width;
  const h = height;
  const r = radius;
  const c = pyRound(r * (1 - 0.5523), 2);
  const g = fmtG;
  return (
    `m ${g(r)} 0 l ${g(w - r)} 0 b ${g(w - c)} 0 ${g(w)} ${g(c)} ${g(w)} ${g(r)} l ${g(w)} ${g(h - r)} b ${g(w)} ${g(h - c)} ${g(w - c)} ${g(h)} ${g(w - r)} ${g(h)} ` +
    `l ${g(r)} ${g(h)} b ${g(c)} ${g(h)} 0 ${g(h - c)} 0 ${g(h - r)} l 0 ${g(r)} b 0 ${g(c)} ${g(c)} 0 ${g(r)} 0`
  );
}

// str.isalpha() of a drawing's word (its commands are letters).
const isAlpha = (word: string): boolean => /^\p{L}+$/u.test(word);
const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

export function movedDrawing(drawing: string, x: number, y: number): string {
  const moved: string[] = [];
  let axis = 0;
  for (const word of words(drawing)) {
    if (isAlpha(word)) {
      moved.push(word);
      continue;
    }
    moved.push(fmtG(Number(word) + (axis === 0 ? x : y)));
    axis = 1 - axis;
  }
  return moved.join(" ");
}

export function reversedDrawing(drawing: string): string {
  const all = words(drawing);
  if (all[0] !== "m" || all.slice(1).includes("m")) throw new Error("Only one figure, from one m, is turned round");
  const numbers = all.filter((word) => !isAlpha(word)).map(Number);
  const start: [number, number] = [numbers[0], numbers[1]];
  const ends: [number, number][] = [];
  const controls: number[][] = [];
  let i = 3;
  let command = "";
  while (i < all.length) {
    if (isAlpha(all[i])) {
      command = all[i];
      i += 1;
    }
    const count = command === "b" ? 6 : 2;
    const points = all.slice(i, i + count).map(Number);
    controls.push(points.slice(0, -2));
    ends.push([points[points.length - 2], points[points.length - 1]]);
    i += count;
  }
  const froms = [start, ...ends.slice(0, -1)];
  const last = ends[ends.length - 1];
  const moved = [`m ${fmtG(last[0])} ${fmtG(last[1])}`];
  const g = fmtG;
  for (let k = froms.length - 1; k >= 0; k--) {
    const [x, y] = froms[k];
    const inner = controls[k];
    moved.push(inner.length ? `b ${g(inner[2])} ${g(inner[3])} ${g(inner[0])} ${g(inner[1])} ${g(x)} ${g(y)}` : `l ${g(x)} ${g(y)}`);
  }
  return moved.join(" ");
}

// An #RRGGBB colour as an ASS style gives it, at `opacity`: &HAABBGGRR.
export function styleColour(hexColour: string, opacity = 1.0): string {
  return `${assAlpha(opacity).slice(0, -1)}${tagColour(hexColour).slice(2, -1)}`;
}

export function assAlpha(opacity: number): string {
  return `&H${pyRound(255 * (1 - opacity)).toString(16).toUpperCase().padStart(2, "0")}&`;
}

export function tagColour(hexColour: string): string {
  const red = hexColour.slice(1, 3);
  const green = hexColour.slice(3, 5);
  const blue = hexColour.slice(5, 7);
  return `&H${blue}${green}${red}&`.toUpperCase();
}

const two = (value: number) => String(value).padStart(2, "0");

export function assTime(seconds: number): string {
  const centis = pyRound(seconds * 100);
  return `${floorDiv(centis, 360000)}:${two(pyMod(floorDiv(centis, 6000), 60))}:${two(pyMod(floorDiv(centis, 100), 60))}.${two(pyMod(centis, 100))}`;
}

export function assText(text: string): string {
  return text.replaceAll("\\", "⧵").replaceAll("{", "(").replaceAll("}", ")");
}

// `value` escaped as a filter option inside a filtergraph: once for the option, once for the graph.
export function filterValue(value: string): string {
  for (const special of ["\\':", "\\'[],;"]) {
    for (const char of special) value = value.split(char).join(`\\${char}`);
  }
  return value;
}
