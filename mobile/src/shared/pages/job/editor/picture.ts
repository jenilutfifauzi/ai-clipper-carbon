// Ported from frontend/src/pages/job/editor/picture.ts (keep in step with the web).
import type { CSSProperties } from "react";
import { mediaItemUrl, type Background, type Box, type MediaItem, type Panel, type Picture, type PictureLayerEvent, type RenderPlan, type ScenePlan, type ShapeKind, type Transform } from "../../../api";
import { centreOf, PORTRAIT } from "./canvas";
import { keyRange, valueAt, type PictureKey } from "./keyframes";

// Blur's background, blurred with a sigma of 10 shrunk pixels at a quarter size, and darkened.
export const BLUR_SIGMA = 40;
export const BLUR_BRIGHTNESS = 0.9;

/**
 * Pictures as the preview draws them (ADR 0007): a Picture of the plan as CSS, and the fitted-size
 * rule of backend/app/pictures.py and the Transform's limits, which the inspector's Fit and Fill, a
 * new Overlay and the stage's gestures go by. The plan resolves every Picture (ADR 0001); this only
 * turns it into boxes.
 */

// The Transform's limits (backend/app/candidates.py).
export const SCALE_RANGE = [0.05, 8] as const;
export const STRETCH_RANGE = [0.1, 10] as const;
// A Shape Style's least and most width and height, in output pixels (SHAPE_SIZE in backend/app/candidates.py).
export const SHAPE_SIZE_RANGE = [2, 4096] as const;

/**
 * Whether a Shape of `kind` is all stroke (a line, an arrow): its width is its length, its stroke
 * width its thickness and its stroke colour its colour, and its height and fill aren't used. On the
 * stage, its Grips are its two ends.
 */
export const allStroke = (kind: ShapeKind): boolean => kind === "line" || kind === "arrow";

// A frame's size, in output pixels: the Canvas's (canvas.ts), or a box on it.
type Size = { width: number; height: number };

/** Every field at its identity on a Canvas `frame` large: fitted, centred, upright, unflipped and opaque. */
export const identity = (frame: Size): Transform => ({ ...centreOf(frame), scale: 1, stretch_x: 1, stretch_y: 1, rotation: 0, flip_h: false, flip_v: false, opacity: 1 });

// The identity on the 9:16 Canvas, as worked examples (tests) take it.
export const IDENTITY: Transform = identity(PORTRAIT);

export interface PictureStyle {
  left: string;
  top: string;
  width: string;
  height: string;
  transform: string;
  opacity: number;
  // The media inside the box: its whole item, sized and moved so that only the crop shows in it.
  inner: { left: string; top: string; width: string; height: string };
  // An Overlay's rounded corners (a border-radius in shares of the box), border, and drop shadow
  // (a filter for a box that isn't turned, so that it falls in screen space); undefined without.
  radius?: string;
  border?: string;
  shadow?: string;
}

const percent = (share: number) => `${share * 100}%`;

// Output pixels as stage pixels: `--scale` is the stage's pixels per output pixel (ClipPreview).
const pixels = (value: number) => `calc(${value}px * var(--scale))`;

const rgb = (colour: string, opacity: number) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)).join(" ")} / ${opacity})`;

/**
 * The CSS of a box drawing `picture` on a stage of the `frame`'s shape: placed at its centre and as
 * large as it is drawn (in shares of the frame, so it may go past its edges), then centred on that
 * point, turned clockwise and flipped. CSS applies a transform's functions right to left, so the
 * flip comes first and the turn after it, in the renderer's order. Inside it, its media is as large
 * as its whole item would be and moved so that its crop fills the box (as `PanelView` shows a
 * Source crop), cut off by the box. Its corners are rounded as many output pixels across as down,
 * and its border and shadow stay as many output pixels whatever its size, as the renderer draws them.
 */
export function pictureStyle(picture: Picture, frame: { width: number; height: number }): PictureStyle {
  const [x, y] = picture.centre;
  const { crop, item_size: [across, down] } = picture;
  const steps = ["translate(-50%, -50%)"];
  if (picture.rotation % 360) steps.push(`rotate(${picture.rotation}deg)`);
  if (picture.flip_h || picture.flip_v) steps.push(`scale(${picture.flip_h ? -1 : 1}, ${picture.flip_v ? -1 : 1})`);
  return {
    left: percent(x / frame.width),
    top: percent(y / frame.height),
    width: percent(picture.width / frame.width),
    height: percent(picture.height / frame.height),
    transform: steps.join(" "),
    opacity: picture.opacity,
    inner: {
      left: percent(-crop.x / crop.width),
      top: percent(-crop.y / crop.height),
      width: percent(across / crop.width),
      height: percent(down / crop.height),
    },
    radius: picture.radius ? `${percent(picture.radius / picture.width)} / ${percent(picture.radius / picture.height)}` : undefined,
    border: picture.border ? `${pixels(picture.border.width)} solid ${picture.border.colour}` : undefined,
    shadow: picture.shadow
      ? `drop-shadow(${[picture.shadow.x, picture.shadow.y, picture.shadow.blur].map(pixels).join(" ")} ${rgb(picture.shadow.colour, picture.shadow.opacity)})`
      : undefined,
  };
}

/** Whether `picture` moves: it has Keyframes. */
export const isKeyed = (picture: Picture) => !!picture.motion && Object.keys(picture.motion).length > 0;

/**
 * `picture` as drawn at `time` seconds into the Clip (backend/app/planner.py's picture_at, which
 * the renderer draws by): each keyed property sampled from its motion and held to its range on the
 * Canvas `frame` (but a rotation, which may turn any number of times), its size its drawn size at scale 1 times the
 * sampled scale (in fractions of a pixel), its corners' radius in step with its shorter side (its
 * border and shadow stay as they are), and its bounds turned about the sampled centre; a still Picture, without motion. An unkeyed picture is itself.
 */
export function pictureAt(picture: Picture, time: number, frame: Size): Picture {
  const motion = picture.motion;
  if (!motion || !isKeyed(picture)) return picture;
  const sampled = (prop: PictureKey, constant: number) => {
    const keys = motion[prop];
    if (!keys?.length) return constant;
    const value = valueAt(keys, time, constant);
    return prop === "rotation" ? value : clamp(value, keyRange(prop, frame));
  };
  let [width, height] = [picture.width, picture.height];
  if (motion.scale?.length && picture.unscaled) {
    const scale = sampled("scale", 1);
    [width, height] = [picture.unscaled[0] * scale, picture.unscaled[1] * scale];
  }
  const [x, y] = [sampled("x", picture.centre[0]), sampled("y", picture.centre[1])];
  const rotation = sampled("rotation", picture.rotation);
  const angle = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const [across, down] = [width * cos + height * sin, width * sin + height * cos];
  const radius = picture.radius ? (picture.radius * Math.min(width, height)) / Math.min(picture.width, picture.height) : 0;
  return {
    ...picture,
    width,
    height,
    radius,
    centre: [x, y],
    rotation,
    opacity: sampled("opacity", picture.opacity),
    bounds: boundsAbout([x, y], across, down),
    motion: {},
  };
}

/**
 * The bounds of a turned picture or Text Layer `across` × `down` about its middle `centre`, rounded
 * to the pixel as the backend rounds them (Python's round()), so that they are the backend's.
 */
export function boundsAbout([x, y]: readonly [number, number], across: number, down: number): Box {
  return { x: roundHalfEven(x - across / 2), y: roundHalfEven(y - down / 2), width: roundHalfEven(across), height: roundHalfEven(down) };
}

// Python's round(): a half goes to the even neighbour.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  if (value - floor !== 0.5) return Math.round(value);
  return floor % 2 === 0 ? floor : floor + 1;
}

/** The plan's Overlays (or `events`, its Behind ones) as drawn at `time`: each keyed one's picture sampled there (`pictureAt`). */
export function overlaysAt(plan: RenderPlan, time: number, events: RenderPlan["overlays"] = plan.overlays): RenderPlan["overlays"] {
  return events.map((event) => (isKeyed(event.picture) ? { ...event, picture: pictureAt(event.picture, time, plan) } : event));
}

/** The plan's Scenes as drawn at `time`: each keyed picture (a video Segment's or a Manual Scene's) sampled there (`pictureAt`). */
export function scenesAt(plan: RenderPlan, time: number): RenderPlan["scenes"] {
  return plan.scenes.map((scene) => (scene.picture && isKeyed(scene.picture) ? { ...scene, picture: pictureAt(scene.picture, time, plan) } : scene));
}

// A picture layer of the plan as the preview draws it (docs/adr/0010): its event, and its id on the
// stage and in the Pick (`shape:<its id>`, `text:<its id>`).
export interface ShownLayer {
  id: `shape:${string}` | `text:${string}`;
  event: PictureLayerEvent;
}

/** The plan's picture layers in drawing order, over the captions and under the hook: its Shapes, then its Text Layers. */
export const pictureLayers = (plan: RenderPlan): ShownLayer[] => [
  ...plan.shapes.map((event): ShownLayer => ({ id: `shape:${event.layer.id}`, event })),
  ...plan.texts.map((event): ShownLayer => ({ id: `text:${event.layer.id}`, event })),
];

/** Whether any picture of the plan moves: an Overlay's (a Behind one's too), a Scene's or a picture layer's. */
export const hasKeyedPictures = (plan: RenderPlan) =>
  [...plan.overlays, ...(plan.behind ?? [])].some((event) => isKeyed(event.picture)) ||
  plan.scenes.some((scene) => !!scene.picture && isKeyed(scene.picture)) ||
  pictureLayers(plan).some(({ event }) => isKeyed(event.picture));

export interface PanelStyle {
  box: { left: string; top: string; width: string; height: string };
  // Its item inside the box, sized and moved so that only the panel's crop shows in it.
  inner: { left: string; top: string; width: string; height: string };
}

/**
 * The CSS of a still panel of the plan (a Background's blurred cover) cropped from an item `item`
 * pixels large, on a stage of the `frame`'s shape: its area, and its item as large as the crop
 * makes it and moved to the crop's first point, as `PanelView` shows a Source crop.
 */
export function panelStyle(panel: Panel, [across, down]: [number, number], frame: { width: number; height: number }): PanelStyle {
  const { area, crop_width: width, crop_height: height } = panel;
  const point = panel.path[0] ?? { x: 0, y: 0 };
  return {
    box: {
      left: percent(area.x / frame.width),
      top: percent(area.y / frame.height),
      width: percent(area.width / frame.width),
      height: percent(area.height / frame.height),
    },
    inner: { left: percent(-point.x / width), top: percent(-point.y / height), width: percent(across / width), height: percent(down / height) },
  };
}

/**
 * The most panels a Scene of the Source shows (a Split's three; Blur's two, Track's one): a deck holds
 * a video for each, its master and its followers (docs/adr/0006).
 */
export const PANEL_SLOTS = 3;

export interface SlotView {
  panel: Panel | null;
  picture: Picture | null;
  colour: string | null;
  image?: string | null;
}

/**
 * What a deck's video `slot` shows in `scene` (docs/adr/0006): the Scene's panel for the slot; but in
 * a Manual Scene (ADR 0007) the first shows its Background (the blurred cover panel, its colour, or
 * its image) and the second its picture, so that the Source is drawn from the decks as every other Scene is.
 */
export function slotView(scene: ScenePlan | undefined, slot: number): SlotView {
  if (scene?.layout !== "manual") return { panel: scene?.panels[slot] ?? null, picture: null, colour: null };
  return slot === 0
    ? { panel: scene.panels[0] ?? null, picture: null, colour: scene.colour, ...(scene.image ? { image: scene.image } : {}) }
    : { panel: null, picture: scene.picture, colour: null };
}

/**
 * A box filled with a Background of a colour, or of a Media Library image (ADR 0015) covering it and
 * centred, as the render's `_plain` draws one over the frame.
 */
export function filledStyle(colour: string | null, image?: string | null): CSSProperties {
  return {
    backgroundColor: colour ?? undefined,
    ...(image ? { backgroundImage: `url("${mediaItemUrl(image)}")`, backgroundSize: "cover", backgroundPosition: "center" } : {}),
  };
}

// The Background of the picture itself, blurred (the colour is kept for when it is switched to one).
export const BLURRED: Background = { kind: "blur", colour: "#000000" };

/** The largest size `size` fits in `frame` (the Canvas) at, keeping its aspect: a picture's size at scale 1. */
export function fittedSize(size: Size, frame: Size): Size {
  const fit = Math.min(frame.width / size.width, frame.height / size.height);
  return { width: size.width * fit, height: size.height * fit };
}

/** The scale at which a `width` x `height` picture covers the Canvas `frame`. */
export function coverScale(width: number, height: number, frame: Size): number {
  return Math.max(frame.width / width, frame.height / height) / Math.min(frame.width / width, frame.height / height);
}

/**
 * The scale at which a `width` x `height` picture turned `rotation` degrees covers the Canvas `frame`: Fill.
 * Turned a quarter (or three), its fitted width stands up the frame and its height across it; at
 * any other angle it is the cover scale of the picture unturned.
 */
export function fillScale(width: number, height: number, rotation: number, frame: Size): number {
  if (Math.abs(rotation % 180) !== 90) return coverScale(width, height, frame);
  const fitted = fittedSize({ width, height }, frame);
  return Math.max(frame.width / fitted.height, frame.height / fitted.width);
}

/** The scale that draws a `width` x `height` picture `pixels` wide on the Canvas `frame`, within the Transform's range. */
export function scaleForWidth(width: number, height: number, pixels: number, frame: Size): number {
  return clamp(pixels / fittedSize({ width, height }, frame).width, SCALE_RANGE);
}

/** The size of a Media Library item's picture, in pixels; undefined while it isn't known (or it has none). */
export const mediaSize = (item: MediaItem | undefined) => (item?.width && item.height ? { width: item.width, height: item.height } : undefined);

// How far down the frame a new Overlay's centre is: 760 px on 9:16.
const OVERLAY_DOWN = 760 / 1920;

/**
 * Where a new Overlay of an item `size` pixels large is placed on the Canvas `frame`, and what its
 * Reset puts it back to: half the frame wide (540 px on 9:16, at the scale its size gives that) in
 * its upper middle; at half scale while its size isn't known.
 */
export function overlayPlacement(size: Size | undefined, frame: Size): Transform {
  const scale = size ? Number(scaleForWidth(size.width, size.height, frame.width / 2, frame).toFixed(4)) : 0.5;
  return { ...identity(frame), y: Math.round(frame.height * OVERLAY_DOWN), scale };
}

export const clamp = (value: number, [low, high]: readonly [number, number]) => Math.min(Math.max(value, low), high);
