// Ported from frontend/src/pages/job/editor/StageEdit.tsx (keep in step with the web): its types and
// numbers, here so that the copied modules' `./StageEdit` imports hold. The gestures and handles are
// features/editor/StageEdit.tsx, which re-exports these.
import type { Box, Crop, Picture, Transform } from "../../../api";
import type { Point, Size } from "./pictureGestures";
import type { GripSet } from "./stagePicture";
import type { BoxEdge } from "./textBox";

// How far an arrow key nudges, in output pixels (with Shift, five times as far).
export const NUDGE_PX = 8;

/**
 * Something drawn on the stage that can be selected, moved and nudged, resized from a corner when it
 * has a `size`, and edited (a double-tap) when it has `onEdit`.
 */
export interface StageItem {
  id: string;
  // What it is called to a screen reader: "Hook", "Captions", "Text: …".
  label: string;
  // Where it is drawn and when, as planned, in output pixels and seconds into the Clip (one per
  // caption line for the captions).
  shows: { start: number; end: number; area: Box }[];
  // Its size now and the sizes it can be set to.
  size?: { now: number; min: number; max: number };
  // The highest and lowest its middle can be moved to (the planner keeps it there), if not the frame's.
  centreY?: [number, number];
  // Moved to `area` (as drawn), and resized to `size` (null: the size kept). Each gesture is one `group`.
  onPlace: (area: Box, size: number | null, group: string) => void;
  // Edited where it was double-tapped (output pixels), or from a screen reader's action (no point).
  onEdit?: (point?: { x: number; y: number }) => void;
}

/**
 * A picture drawn on the stage (ADR 0007): an Overlay ("overlay:<id>"), a Text Layer ("text:<id>"),
 * a Shape ("shape:<id>"), or the picture behind every Overlay ("picture:<n>": the Segment under the
 * playhead, at the plan's Scene n). See the web's StageEdit.tsx for each field.
 */
export interface StagePicture {
  id: string;
  label: string;
  start: number;
  end: number;
  picture: Picture | null;
  fitted?: Size;
  transform: Transform | null;
  behind?: boolean;
  through?: (point: Point) => string | null;
  under?: boolean;
  coveredBy?: (point: Point) => string | null;
  grips?: GripSet;
  onEdit?: (point?: { x: number; y: number }) => void;
  onTransform: (transform: Transform, group: string) => void;
  onBox?: (edge: BoxEdge, length: number, group: string) => void;
  resize?: { aboutCentre: boolean; onResize: (box: Size, transform: Transform, group: string) => void };
  crop?: Crop | null;
  onCrop?: (crop: Crop, transform: Transform, group: string) => void;
}

/**
 * How far the picked items that follow a moved one are drawn from where the plan has them, in output
 * pixels, and the one they follow.
 */
export type Drift = { lead: string; dx: number; dy: number };
