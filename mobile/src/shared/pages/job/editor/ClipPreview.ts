// Ported from frontend/src/pages/job/editor/ClipPreview.tsx (keep in step with the web): the types an
// editor holds the stage by, here so that the copied modules' `./ClipPreview` imports hold. The
// preview is drawn by features/editor/ClipPreview.tsx, which re-exports these.
import type { CueKey, Crop, Transform } from "../../../api";
import type { Place } from "./placing";
import type { Size } from "./pictureGestures";
import type { Retype } from "./InlineText";
import type { GripSet } from "./stagePicture";
import type { BoxEdge } from "./textBox";

/**
 * The hold of an editor on what can be moved on the preview: the hook ("hook"), the captions
 * ("captions"), with `texts` each Text Layer ("text:<id>"), with `shapes` each Shape ("shape:<id>"),
 * with `overlays` each Overlay ("overlay:<id>"), and with `pictureAt` the picture behind them all
 * ("picture:<n>": the Segment under the playhead, at the plan's Scene n). Which are picked, what a
 * tap picks (`toggle`: added to the Pick or taken out), where a move or resize puts one, and what
 * retyping one saves.
 */
export type StageId = "hook" | "captions" | `cue:${string}` | `text:${string}` | `shape:${string}` | `overlay:${string}` | `picture:${number}`;

// What is picked on the stage by its id: all but the picture behind, which says itself (PictureTarget).
export type PickedOnStage = Exclude<StageId, `picture:${number}`>;

/**
 * The picture under the playhead as an editor holds it: whether its Segment is picked, what picks it
 * (with `toggle`, added to the Pick or taken out), its Transform as saved (null: none to set on the
 * stage, an automatic Scene's, only outlined), its Grips (all, or only its corners), and where a
 * gesture puts it, once, as one `group`. With `crop` and `onCrop`, it has Crop mode: its Crop as
 * saved, and where Crop mode leaves it with the Transform that keeps the kept part in place,
 * together as one `group`.
 */
export interface PictureTarget {
  picked: boolean;
  onPick: (toggle: boolean) => void;
  transform: Transform | null;
  grips?: GripSet;
  onTransform: (transform: Transform, group: string) => void;
  crop?: Crop | null;
  onCrop?: (crop: Crop, transform: Transform, group: string) => void;
}

export interface StageControls {
  selected: PickedOnStage[];
  onSelect: (id: PickedOnStage, toggle: boolean) => void;
  // Moved to (x, y) in output pixels: the middle of a caption line, the middle and the top of the
  // hook; and resized to `size` (null: kept). Each gesture is one `group` of changes.
  onPlace: (id: "hook" | "captions", place: Place, group: string) => void;
  // With it, each Cue is picked, moved and resized on its own ("cue:<media>@<at>": cueStageId),
  // unless the captions are picked: where a move or resize (from its size as shown) puts it.
  cues?: { onPlace: (key: CueKey, place: Place, group: string) => void };
  // With it, a double-tap retypes the hook, its Kicker, a caption line or a Text Layer.
  retype?: Retype;
  // The Text Layers (their Track unlocked), pictures with corners and a rotate handle: each one's
  // Transform as shown at `time` (a keyed one's at the playhead, as an Overlay's), and where a
  // gesture made from it there puts it, once, as one `group`.
  texts?: {
    transformOf: (id: string, time: number) => Transform | undefined;
    onTransform: (id: string, transform: Transform, group: string, time: number) => void;
    // Its box's wrap width or fixed height set by the box Grip on `edge` (`length`, its own pixels).
    onBox?: (id: string, edge: BoxEdge, length: number, group: string) => void;
  };
  // The Shapes (their Track unlocked), as a Text Layer's; with `onResize`, its edges (a line's or an
  // arrow's ends) set its box with the Transform that keeps its other edge or end in place.
  shapes?: {
    transformOf: (id: string, time: number) => Transform | undefined;
    onTransform: (id: string, transform: Transform, group: string, time: number) => void;
    onResize?: (id: string, box: Size, transform: Transform, group: string, time: number) => void;
  };
  // The hook or the captions held where they are: not moved, resized or retyped (their Track locked).
  fixed?: ("hook" | "captions")[];
  // The Overlays (their Track unlocked): each one's Transform as shown at `time`, and where a gesture
  // made from it there puts it; with `cropOf` and `onCrop`, its Crop and where Crop mode leaves it.
  overlays?: {
    transformOf: (id: string, time: number) => Transform | undefined;
    onTransform: (id: string, transform: Transform, group: string, time: number) => void;
    cropOf?: (id: string) => Crop | undefined;
    onCrop?: (id: string, crop: Crop, transform: Transform, group: string) => void;
  };
  // The picture of the plan's Segment `segment`, Scene `scene` (those under the playhead): null when
  // it can't be picked on the stage (its Track locked, or the plan not yet of the edits).
  pictureAt?: (segment: number, scene: number) => PictureTarget | null;
  // Counted up to open Crop mode on the picture picked alone (the inspector's Crop).
  cropAsked?: number;
  // The web's drop of a Stickers tile on the stage. A phone has no drag and drop between panels:
  // kept for the type's parity, and not read by the native stage.
  drop?: { types: string[]; onDrop: (data: DataTransfer, at: { x: number; y: number }) => void };
}

/** Loop on or off, and what turns it over. */
export interface LoopControl {
  on: boolean;
  onToggle: () => void;
}
