// The Canvas (backend/app/canvas.py, docs/adr/0022): a Candidate's frame in output pixels, set by its
// Canvas Aspect, its short side always 1080, with its Safe Area and the places captions are put in it.
// Canvas's properties and methods are functions here: `canvas.caption_x` is `canvasCaptionX(canvas)`,
// `canvas.split_panels(n)` is `canvasSplitPanels(canvas, n)`.

import { pyRound } from "./py.ts";

export type Aspect = "9:16" | "4:5" | "1:1" | "16:9";
export const ASPECTS: Aspect[] = ["9:16", "4:5", "1:1", "16:9"];

// A rectangle in pixels, from its top-left corner.
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });

export const SHORT_SIDE = 1080;
export const REFERENCE: [number, number] = [1080, 1920];
export const PORTRAIT_SAFE_AREA: Box = box(0, 232, 950, 1304);
export const SAFE_MARGIN = 0.05;
export const HOOK_INTO_MARGIN = 0.4;
export const CAPTION_WIDEST = 2 * (PORTRAIT_SAFE_AREA.x + PORTRAIT_SAFE_AREA.width) - REFERENCE[0];
export const CAPTION_HEIGHT = 200;
export const LOWER_CAPTIONS_ABOVE = 240;
export const TOP_CAPTIONS_BELOW = 198;
export const SPLIT_MOST = 3;
export const CAPTIONS_BELOW_BAND = 32;

export interface Canvas {
  aspect: Aspect;
  width: number;
  height: number;
  safe_area: Box;
}

export const canvasSize = (canvas: Canvas): [number, number] => [canvas.width, canvas.height];
export const canvasCentre = (canvas: Canvas): [number, number] => [Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)];
export const canvasStacked = (canvas: Canvas): boolean => canvas.height > canvas.width;

export function canvasSplitPanels(canvas: Canvas, count: number): Box[] {
  if (canvasStacked(canvas)) {
    const share = Math.floor(canvas.height / count);
    return Array.from({ length: count }, (_, i) => box(0, i * share, canvas.width, share));
  }
  const share = Math.floor(canvas.width / count);
  return Array.from({ length: count }, (_, i) => box(i * share, 0, share, canvas.height));
}

export const canvasCaptionWidth = (canvas: Canvas): number =>
  Math.min(2 * (canvas.safe_area.x + canvas.safe_area.width) - canvas.width, CAPTION_WIDEST);
export const canvasCaptionX = (canvas: Canvas): number => Math.floor((canvas.width - canvasCaptionWidth(canvas)) / 2);

export function canvasSplitCaptions(canvas: Canvas, count: number): Box {
  const panels = canvasSplitPanels(canvas, count);
  const seam = panels[panels.length - 1].y;
  return box(canvasCaptionX(canvas), seam - Math.floor(CAPTION_HEIGHT / 2), canvasCaptionWidth(canvas), CAPTION_HEIGHT);
}
export const canvasSeamCaptions = (canvas: Canvas): Box => canvasSplitCaptions(canvas, 2);

export function canvasLowerCaptions(canvas: Canvas): Box {
  const bottom = canvas.safe_area.y + canvas.safe_area.height;
  return box(canvasCaptionX(canvas), bottom - LOWER_CAPTIONS_ABOVE, canvasCaptionWidth(canvas), CAPTION_HEIGHT);
}

export function canvasHookBottom(canvas: Canvas): number {
  const bottom = canvas.safe_area.y + canvas.safe_area.height;
  return bottom + pyRound(HOOK_INTO_MARGIN * (canvas.height - bottom));
}

export function canvasCaptionsBelow(canvas: Canvas, band: Box): Box | null {
  const lower = canvasLowerCaptions(canvas);
  const y = Math.max(band.y + band.height + CAPTIONS_BELOW_BAND, lower.y);
  if (y + CAPTION_HEIGHT > canvas.safe_area.y + canvas.safe_area.height) return null;
  return box(lower.x, y, lower.width, CAPTION_HEIGHT);
}

export const canvasTopCaptions = (canvas: Canvas): Box =>
  box(canvasCaptionX(canvas), canvas.safe_area.y + TOP_CAPTIONS_BELOW, canvasCaptionWidth(canvas), CAPTION_HEIGHT);

export const canvasXFromReference = (canvas: Canvas, x: number): number => pyRound((x * canvas.width) / REFERENCE[0]);
export const canvasYFromReference = (canvas: Canvas, y: number): number => pyRound((y * canvas.height) / REFERENCE[1]);
export const canvasFromReference = (canvas: Canvas, x: number, y: number): [number, number] => [
  canvasXFromReference(canvas, x),
  canvasYFromReference(canvas, y),
];

function makeCanvas(aspect: Aspect): Canvas {
  const [across, down] = aspect.split(":").map(Number);
  const short = Math.min(across, down);
  const [width, height] = [across, down].map((side) => pyRound((SHORT_SIDE * side) / short / 2) * 2);
  if (aspect === "9:16") return { aspect, width, height, safe_area: PORTRAIT_SAFE_AREA };
  const x = pyRound(width * SAFE_MARGIN);
  const y = pyRound(height * SAFE_MARGIN);
  return { aspect, width, height, safe_area: box(x, y, width - 2 * x, height - 2 * y) };
}

export const CANVASES: Record<Aspect, Canvas> = Object.fromEntries(ASPECTS.map((aspect) => [aspect, makeCanvas(aspect)])) as Record<Aspect, Canvas>;
export const PORTRAIT: Canvas = CANVASES["9:16"];
export const LONGEST = Math.max(...ASPECTS.map((aspect) => Math.max(CANVASES[aspect].width, CANVASES[aspect].height)));

// The Canvas of a frame `size` (a plan drawn at an export's size), at its own size.
export function unscaled(size: [number, number]): [number, number] {
  const [width, height] = size;
  const short = Math.min(width, height);
  return [pyRound((width * SHORT_SIDE) / short), pyRound((height * SHORT_SIDE) / short)];
}

export function canvasFor(aspect: string): Canvas {
  const found = CANVASES[aspect as Aspect];
  if (!found) throw new Error(`'${aspect}' is not a valid Aspect`);
  return found;
}
