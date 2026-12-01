// The pure part of frontend/src/pages/job/advanced/ItemCanvas.tsx, for the modules that import it (keep in step).
import type { Span } from "./timelineView";

export interface CanvasArea {
  // Drawing in CSS pixels from the item's left edge, from the top of the canvas.
  ctx: CanvasRenderingContext2D;
  // The stretch of the item the canvas covers, and its part on screen (empty when it is off
  // screen), in those pixels; the item's width, and the canvas's height.
  span: Span;
  view: Span;
  width: number;
  height: number;
  // Device pixels to a CSS pixel, the Timeline's pixels a second, and the frame's time.
  dpr: number;
  pps: number;
  now: number;
  // What the cache is told about whether a chunk at `url` is still wanted when its turn comes: as
  // long as this canvas's last drawing asked for it.
  want: (url: string) => () => boolean;
}

/** A layer of an item's canvas, such as its Filmstrip; true while it still changes (a chunk fading in). */
export type Layer = (area: CanvasArea) => boolean;
