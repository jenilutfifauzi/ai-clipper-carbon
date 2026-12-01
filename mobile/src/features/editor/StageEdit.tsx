import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import Svg, { Line, Path } from "react-native-svg";

import type { Box, Crop, Picture, RenderPlan, Transform } from "@/shared/api";
import { cropDragged, keptPart, wholePicture, type CropEntry } from "@/shared/pages/job/editor/cropGestures";
import {
  cornersOf,
  endDragged,
  fingerDown,
  fingerMoved,
  fingersHeld,
  fingersOn,
  fingerUp,
  offsetOnPicture,
  resized,
  type Corner,
  type Edge,
  type Fingers,
  type Grip,
  type Placed,
  type Point,
  type Size,
  type Sized,
} from "@/shared/pages/job/editor/pictureGestures";
import { useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { fixedGuides, guideTargets, snapMoved, snapScaled, SNAP_CSS_PX, type GuideLines, type SmartGuides } from "@/shared/pages/job/editor/smartGuides";
import { croppedPicture, cropKept, fittedOf, gripsIn, gripsOnFrame, heldPicture, tidyTransform, wholeOnStage } from "@/shared/pages/job/editor/stagePicture";
import type { Drift, StageItem, StagePicture } from "@/shared/pages/job/editor/StageEdit";
import { boxStyle, dotAt, turnedBox } from "./stageStyle";
import { TextBoxGrips } from "./TextBoxGrips";
import { touchProps, unturned, type FingerAt } from "./touch";

export { NUDGE_PX, type Drift, type StageItem, type StagePicture } from "@/shared/pages/job/editor/StageEdit";

// Ported from frontend/src/pages/job/editor/StageEdit.tsx: the same gestures, by touch. What a phone
// leaves out: the keyboard (arrow nudges, Enter, Escape; a screen reader's activate edits instead),
// Shift/Cmd/Ctrl to add to the Pick (there is no toggle by touch), Alt to turn snapping off, and the
// Agent's flash outlines (advanced/agent is not ported yet).

// How far, in dp on screen, a finger goes before a press is a drag, not a tap.
const DRAG_CSS_PX = 6;
// Two taps on one item this close together edit it.
const DOUBLE_TAP_MS = 350;

// Held where a gesture put it: a text's area moved by (dx, dy) and scaled by `scale` about its
// middle, or a picture drawn by `transform`, cut by `crop` when Crop mode set one, at `fitted` when a
// Shape's Grip set one; until `plan` is no longer the plan, once the gesture is over.
type Held = {
  id: string;
  kind: "move" | "size";
  dx: number;
  dy: number;
  scale: number;
  transform: Transform | null;
  crop?: Crop;
  fitted?: Size;
  plan: RenderPlan | null;
};

// Crop mode on picture `id`: as it opened, and the Crop it is at now.
type Cropping = { id: string; entry: CropEntry; crop: Crop };
// A crop handle held: by which finger, from where, and the Crop then.
type CropGrab = { pointer: number; handle: Corner | Edge; from: Point; grabbed: Crop };

type Gesture = {
  id: string;
  // The finger it began with.
  pointer: number;
  kind: "move" | "size";
  // The area as drawn when it was grabbed (a picture's bounds), and where the finger was.
  from: Box;
  grab: Point;
  group: string;
  moved: boolean;
  together: boolean;
  picture?: { fingers: Fingers; now: Transform; resizing: boolean; box?: Size };
};

let gestures = 0;

const centreOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const noKeys = { shift: false, alt: false };

/**
 * The gestures that move, resize and edit `items`, and move and transform `pictures`, on a stage
 * drawn `scale` dp per output pixel: the web's useStageEdit (see it for the whole story). While one is
 * under way, and until a plan comes back after its last change, the item is drawn where it is being
 * put. A tap picks an item alone; moving one of several picked moves them all (but the picture
 * behind). Two fingers on a picture picked alone pinch it to scale and twist it to turn. A double-tap
 * edits what has `onEdit`, or opens Crop mode on a picture with a Crop; so does `crop.asked` going up.
 */
export function useStageEdit(
  plan: RenderPlan | null,
  scale: number,
  items: StageItem[],
  pictures: StagePicture[],
  picked: string[],
  onSelect: (id: string, toggle: boolean) => void,
  atPlayhead: () => { id: string; picture: Picture }[] = () => [],
  crop: { asked?: number; onOpen?: () => void } = {},
) {
  const [held, setHeld] = useState<Held | null>(null);
  const [cropping, setCropping] = useState<Cropping | null>(null);
  const cropGrab = useRef<CropGrab | null>(null);
  const [guides, setGuides] = useState<SmartGuides | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  const holding = held && (gesture.current?.id === held.id || held.plan === plan) ? held : null;
  const alone = new Set(pictures.filter((picture) => picture.behind).map((picture) => picture.id));
  const drift: Drift | null =
    holding?.kind === "move" && picked.length > 1 && picked.includes(holding.id) && !alone.has(holding.id)
      ? { lead: holding.id, dx: holding.dx, dy: holding.dy }
      : null;
  const follows = (id: string) => !!drift && drift.lead !== id && picked.includes(id) && !alone.has(id);
  // Output pixels per dp on screen.
  const unit = scale > 0 ? 1 / scale : 1;

  function shown(id: string, area: Box): Box {
    if (follows(id)) return { ...area, x: area.x + drift!.dx, y: area.y + drift!.dy };
    if (holding?.id !== id) return area;
    const { scale: grown, dx, dy } = holding;
    const width = area.width * grown;
    const height = area.height * grown;
    return { x: area.x + dx + (area.width - width) / 2, y: area.y + dy + (area.height - height) / 2, width, height };
  }

  function shownPicture(id: string, picture: Picture): Picture {
    if (follows(id)) {
      const { dx, dy } = drift!;
      const bounds = { ...picture.bounds, x: picture.bounds.x + dx, y: picture.bounds.y + dy };
      return { ...picture, centre: [picture.centre[0] + dx, picture.centre[1] + dy], bounds };
    }
    if (cropping?.id === id) return wholeOnStage(picture, cropping.entry);
    if (holding?.id !== id || !holding.transform || !plan) return picture;
    const fitted = holding.fitted ?? pictures.find((item) => item.id === id)?.fitted;
    return heldPicture(holding.crop ? croppedPicture(picture, holding.crop) : picture, holding.transform, plan, fitted);
  }

  const fittedFor = (item: StagePicture, picture: Picture, frame: Size) => item.fitted ?? fittedOf(picture, frame);

  // An SVG transform for what is drawn in `area` of item `id`, while it is held.
  function transform(id: string, area: Box): string | undefined {
    if (follows(id)) return `translate(${drift!.dx} ${drift!.dy})`;
    if (holding?.id !== id) return undefined;
    const { x, y } = centreOf(area);
    return `translate(${x + holding.dx} ${y + holding.dy}) scale(${holding.scale}) translate(${-x} ${-y})`;
  }

  function place(item: StageItem, planned: Box, area: Box, size: number | null, group: string) {
    const dx = area.x + area.width / 2 - (planned.x + planned.width / 2);
    const dy = area.y + area.height / 2 - (planned.y + planned.height / 2);
    const grown = area.width / planned.width;
    setHeld({ id: item.id, kind: size === null ? "move" : "size", dx, dy, scale: grown, transform: null, plan });
    item.onPlace({ x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) }, size, group);
  }

  function moved(from: Box, dx: number, dy: number, reach: number | null, centreY?: [number, number]) {
    if (!plan) return { area: from, snapped: { x: null, y: null } as { x: number | null; y: number | null } };
    const keepY = (y: number) => {
      const top = Math.min(Math.max(y, 0), plan.height - from.height);
      return centreY ? Math.min(Math.max(top, centreY[0] - from.height / 2), centreY[1] - from.height / 2) : top;
    };
    let x = Math.min(Math.max(from.x + dx, 0), plan.width - from.width);
    let y = keepY(from.y + dy);
    const snapped: { x: number | null; y: number | null } = { x: null, y: null };
    if (reach !== null) {
      const nearest = (start: number, length: number, lines: GuideLines) => {
        let best: { line: number; by: number } | null = null;
        const pairs: [number | undefined, number][] = [
          [lines.start, start],
          [lines.middle, start + length / 2],
          [lines.end, start + length],
        ];
        for (const [line, edge] of pairs) {
          if (line === undefined || Math.abs(line - edge) > reach) continue;
          if (!best || Math.abs(line - edge) < Math.abs(best.by)) best = { line, by: line - edge };
        }
        return best;
      };
      const lines = fixedGuides(plan);
      const sx = nearest(x, from.width, lines.x);
      const sy = nearest(y, from.height, lines.y);
      if (sx) [x, snapped.x] = [x + sx.by, sx.line];
      if (sy && keepY(y + sy.by) === y + sy.by) [y, snapped.y] = [y + sy.by, sy.line];
    }
    return { area: { ...from, x, y }, snapped };
  }

  // Two taps on `id` this close together: true (and forgotten), or this one remembered.
  function doubleTapped(id: string): boolean {
    const now = performance.now();
    if (lastTap.current?.id === id && now - lastTap.current.at < DOUBLE_TAP_MS) {
      lastTap.current = null;
      return true;
    }
    lastTap.current = { id, at: now };
    return false;
  }

  /** An item's touch handlers: on its body (`move`, drawn as `box`) and on a corner dot (`size`). */
  function handlers(item: StageItem, planned: Box) {
    const start = (finger: FingerAt, kind: Gesture["kind"]) => {
      if (!plan) return;
      const together = picked.length > 1 && picked.includes(item.id);
      if (!together) onSelect(item.id, false);
      gesture.current = {
        id: item.id,
        pointer: finger.id,
        kind,
        from: shown(item.id, planned),
        grab: finger.point,
        group: `drag:stage-${kind}:${++gestures}`,
        moved: false,
        together,
      };
    };
    const move = (fingers: FingerAt[]) => {
      const current = gesture.current;
      const finger = fingers.find((each) => each.id === current?.pointer);
      if (!current || current.id !== item.id || !finger) return;
      const point = finger.point;
      const { from, grab } = current;
      if (!current.moved && Math.hypot(point.x - grab.x, point.y - grab.y) < DRAG_CSS_PX * unit) return;
      current.moved = true;
      if (current.kind === "move") {
        const next = moved(from, point.x - grab.x, point.y - grab.y, SNAP_CSS_PX * unit, item.centreY);
        const { x, y } = next.snapped;
        setGuides({ x: x === null ? [] : [x], y: y === null ? [] : [y] });
        place(item, planned, next.area, null, current.group);
        return;
      }
      if (!item.size) return;
      const middle = centreOf(from);
      const reach = Math.max(Math.hypot(grab.x - middle.x, grab.y - middle.y), 1);
      const ratio = Math.hypot(point.x - middle.x, point.y - middle.y) / reach;
      const { now, min, max } = item.size;
      const shownScale = from.width / planned.width;
      const size = Math.round(Math.min(Math.max(now * shownScale * ratio, min), max));
      const grown = size / (now * shownScale);
      const width = from.width * grown;
      const height = from.height * grown;
      place(item, planned, { x: middle.x - width / 2, y: middle.y - height / 2, width, height }, size, current.group);
    };
    const up = (finger: FingerAt) => {
      const current = gesture.current;
      if (current?.pointer !== finger.id) return;
      gesture.current = null;
      setGuides(null);
      setHeld((old) => (old ? { ...old } : old));
      if (!current.moved && current.together) onSelect(item.id, false);
      if (current.moved || current.kind !== "move" || !item.onEdit) return;
      if (doubleTapped(item.id)) {
        const off = holding?.id === item.id ? holding : { dx: 0, dy: 0 };
        item.onEdit({ x: finger.point.x - off.dx, y: finger.point.y - off.dy });
      }
    };
    const cancel = () => {
      gesture.current = null;
      setGuides(null);
      setHeld(null);
    };
    return {
      move: (box: Placed) => touchProps(`item:${item.id}`, box, scale, { down: (finger) => start(finger, "move"), move, up, cancel }),
      size: (corner: string, box: Placed) => touchProps(`item:${item.id}:${corner}`, box, scale, { down: (finger) => start(finger, "size"), move, up, cancel }),
    };
  }

  function hold(item: StagePicture, next: Transform, kind: Held["kind"], cut?: Crop, fitted?: Size) {
    const [x, y] = item.picture?.centre ?? [next.x, next.y];
    setHeld({ id: item.id, kind, dx: next.x - x, dy: next.y - y, scale: 1, transform: next, crop: cut, fitted, plan });
  }

  function commit(item: StagePicture, next: Transform, kind: Held["kind"], group: string) {
    const tidy = tidyTransform(next);
    if (item.transform && JSON.stringify(tidy) === JSON.stringify(item.transform)) {
      setHeld(null);
      return;
    }
    hold(item, tidy, kind);
    item.onTransform(tidy, group);
  }

  function commitResize(item: StagePicture, next: Transform, box: Size, group: string) {
    const tidy = tidyTransform(next);
    const was = item.fitted;
    if (!item.resize || (JSON.stringify(tidy) === JSON.stringify(item.transform) && was?.width === box.width && was?.height === box.height)) {
      setHeld(null);
      return;
    }
    hold(item, tidy, "size", undefined, box);
    item.resize.onResize(box, tidy, group);
  }

  function resizedBy(item: StagePicture, fingers: Fingers, from: Point, to: Point): Sized {
    const grip = fingers.grip as Edge;
    if (item.grips === "ends") return endDragged(fingers.grab, grip === "left" ? "left" : "right", from, to, noKeys);
    return resized(fingers.grab, grip, from, to, item.resize?.aboutCentre);
  }

  /** A picture's touch handlers: on its body (drawn as `box`) and on each of its Grips. */
  function pictureHandlers(item: StagePicture) {
    const onPicture = (point: Point) => {
      if (!item.picture) return false;
      const drawn = shownPicture(item.id, item.picture);
      const [x, y] = drawn.centre;
      const { along, down } = offsetOnPicture({ x, y, rotation: drawn.rotation }, point);
      return Math.abs(along) <= drawn.width / 2 && Math.abs(down) <= drawn.height / 2;
    };
    const start = (finger: FingerAt, grip: Grip | "body") => {
      if (!plan) return;
      const together = !item.behind && picked.length > 1 && picked.includes(item.id);
      if (!together) onSelect(item.id, false);
      if (!item.transform || !item.picture || (grip === "body" && !onPicture(finger.point))) {
        // Only picked: an automatic Scene's picture, or the frame around the picture behind. A tap
        // there still counts towards a double-tap.
        gesture.current = { id: item.id, pointer: finger.id, kind: "move", from: { x: 0, y: 0, width: 0, height: 0 }, grab: finger.point, group: "", moved: false, together };
        return;
      }
      const grabbed = { transform: item.transform, fitted: fittedFor(item, item.picture, plan), frame: plan };
      const resizing = !!item.resize && (grip === "top" || grip === "right" || grip === "bottom" || grip === "left");
      gesture.current = {
        id: item.id,
        pointer: finger.id,
        kind: grip === "body" ? "move" : "size",
        from: item.picture.bounds,
        grab: finger.point,
        group: `drag:stage-picture:${++gestures}`,
        moved: false,
        together,
        picture: { fingers: fingersOn(grabbed, grip, finger.id, finger.point), now: item.transform, resizing },
      };
    };
    const more = (finger: FingerAt) => {
      const current = gesture.current;
      const picture = current?.picture;
      // A Shape's edge or end is dragged by one finger alone; several picked aren't pinched.
      if (!current || !picture || picture.resizing || current.together) return;
      const fingers = fingerDown(picture.fingers, finger.id, finger.point, picture.now);
      if (fingers === picture.fingers) return;
      picture.fingers = fingers;
      current.moved = true;
      setGuides(null);
    };
    const move = (touches: FingerAt[]) => {
      const current = gesture.current;
      if (!current?.picture || current.id !== item.id) return;
      let fingers = current.picture.fingers;
      for (const touch of touches) fingers = fingerMoved(fingers, touch.id, touch.point);
      if (fingers === current.picture.fingers) return;
      current.picture.fingers = fingers;
      const point = touches.find((touch) => touch.id === current.pointer)?.point ?? touches[0].point;
      const { grab } = current;
      if (!current.moved && Math.hypot(point.x - grab.x, point.y - grab.y) < DRAG_CSS_PX * unit) return;
      current.moved = true;
      if (current.picture.resizing) {
        const [finger] = fingers.down;
        const sized = resizedBy(item, fingers, finger.from, finger.at);
        current.picture.now = sized.transform;
        current.picture.box = sized.fitted;
        hold(item, sized.transform, "size", undefined, sized.fitted);
        return;
      }
      const heldAt = fingersHeld(fingers, noKeys);
      const next = item.grips === "corners" ? { ...heldAt, rotation: fingers.grab.transform.rotation } : heldAt;
      const { grip } = fingers;
      const snap = fingers.down.length > 1 ? null : grip === "body" ? snapMoved : grip.includes("-") ? snapScaled : null;
      if (snap && plan) {
        const moving = new Set(current.together ? picked.filter((id) => !alone.has(id)) : []);
        const others = atPlayhead()
          .filter(({ id }) => !moving.has(id))
          .map(({ id, picture }) => ({ id, bounds: shownPicture(id, picture).bounds }));
        const snapped = snap(next, fingers.grab.fitted, guideTargets(plan, others, item.id), { unit, alt: false });
        current.picture.now = snapped.transform;
        setGuides(snapped.guides);
      } else {
        current.picture.now = next;
        setGuides(null);
      }
      hold(item, current.picture.now, current.kind);
    };
    const up = (finger: FingerAt, last: boolean) => {
      const current = gesture.current;
      if (!current) return;
      if (current.picture) {
        const fingers = fingerUp(current.picture.fingers, finger.id, current.picture.now);
        if (fingers && !last) {
          current.picture.fingers = fingers;
          return;
        }
      } else if (current.pointer !== finger.id) return;
      gesture.current = null;
      setGuides(null);
      if (current.id !== item.id) setHeld(null);
      else if (current.moved && current.picture?.box) commitResize(item, current.picture.now, current.picture.box, current.group);
      else if (current.moved && current.picture) commit(item, current.picture.now, current.kind, current.group);
      else if (current.together) onSelect(item.id, false);
      else if ((current.picture?.fingers.grip ?? "body") === "body" && item.coveredBy?.(finger.point)) onSelect(item.coveredBy(finger.point)!, false);
      else if ((current.picture?.fingers.grip ?? "body") === "body" && current.picture && doubleTapped(item.id)) {
        if (item.onEdit) item.onEdit(finger.point);
        else openCrop(item);
      }
    };
    const cancel = () => {
      gesture.current = null;
      setGuides(null);
      setHeld(null);
    };
    const handlersOf = (grip: Grip | "body") => ({ down: (finger: FingerAt) => start(finger, grip), more, move, up, cancel });
    return {
      body: (box: Placed, key = `picture:${item.id}`) => touchProps(key, box, scale, handlersOf("body")),
      grip: (grip: Grip, box: Placed) => touchProps(`picture:${item.id}:${grip}`, box, scale, handlersOf(grip)),
      // The handlers themselves, for a handle that passes a touch on to another picture (`through`).
      raw: handlersOf("body"),
    };
  }

  function openCrop(item: StagePicture) {
    if (!plan || !item.transform || !item.picture || !item.crop || !item.onCrop || item.grips === "corners") return;
    const [width, height] = item.picture.item_size;
    gesture.current = null;
    setHeld(null);
    setCropping({ id: item.id, entry: { transform: item.transform, crop: item.crop, item: { width, height }, frame: { width: plan.width, height: plan.height } }, crop: item.crop });
    crop.onOpen?.();
  }

  const latest = useRef({ cropping, pictures, picked });
  latest.current = { cropping, pictures, picked };

  function closeCrop(keep: boolean) {
    const open = latest.current.cropping;
    if (!open) return;
    setCropping(null);
    cropGrab.current = null;
    const item = latest.current.pictures.find((picture) => picture.id === open.id);
    const kept = keep && item?.onCrop ? cropKept(open.entry, open.crop) : null;
    if (!item?.onCrop || !kept) return;
    hold(item, kept.transform, "size", kept.crop);
    item.onCrop(kept.crop, kept.transform, `stage-crop:${++gestures}`);
  }

  const asked = useRef(crop.asked);
  useEffect(() => {
    if (crop.asked === asked.current) return;
    asked.current = crop.asked;
    const { pictures: all, picked: chosen } = latest.current;
    const item = chosen.length === 1 ? all.find((picture) => picture.id === chosen[0]) : undefined;
    if (item) openCrop(item);
  });

  const croppedItem = cropping && pictures.find((picture) => picture.id === cropping.id);
  const stale =
    !!cropping &&
    (!croppedItem || JSON.stringify(croppedItem.transform) !== JSON.stringify(cropping.entry.transform) || JSON.stringify(croppedItem.crop) !== JSON.stringify(cropping.entry.crop));
  useEffect(() => {
    if (stale) setCropping(null);
  }, [stale]);

  function cropHandlers(handle: Corner | Edge, box: Placed) {
    return touchProps(`crop:${handle}`, box, scale, {
      down: (finger) => {
        if (!cropping) return;
        cropGrab.current = { pointer: finger.id, handle, from: finger.point, grabbed: cropping.crop };
      },
      move: (fingers) => {
        const grab = cropGrab.current;
        const finger = fingers.find((each) => each.id === grab?.pointer);
        if (!grab || !finger) return;
        setCropping((old) => old && { ...old, crop: cropDragged(old.entry, grab.grabbed, grab.handle, grab.from, finger.point) });
      },
      up: (finger) => {
        if (cropGrab.current?.pointer === finger.id) cropGrab.current = null;
      },
      cancel: () => {
        const grab = cropGrab.current;
        cropGrab.current = null;
        if (grab) setCropping((old) => old && { ...old, crop: grab.grabbed });
      },
    });
  }

  const cropMode = cropping && !stale ? { id: cropping.id, whole: wholePicture(cropping.entry), kept: keptPart(cropping.entry, cropping.crop) } : null;

  return {
    items,
    pictures,
    picked,
    drift,
    guides,
    scale,
    moving: !!holding || !!drift || !!cropping,
    shown,
    shownPicture,
    transform,
    handlers,
    pictureHandlers,
    cropMode,
    cropHandlers,
    closeCrop,
  };
}

export type StageEdit = ReturnType<typeof useStageEdit>;

const DASH: ViewStyle = { borderWidth: 2, borderColor: "#ffffff", borderStyle: "dashed", borderRadius: 4 };
// The corner dots of an item and a picture's Grips: their look (dp), and the larger area a finger takes.
const DOT = 14;
const HIT = 36;

/**
 * A handle over each item on screen now (and over each picked one, faded, when it has one place and
 * isn't on screen), to pick, move and edit it; the picked ones outlined, and one picked alone with a
 * corner dot to resize it by when it has a size. Under them, the pictures' handles, and over
 * everything the Grips of one picked alone (and a Text Layer's box Grips); the guides it snaps to.
 */
export function StageHandles({ plan, playback, edit }: { plan: RenderPlan; playback: Playback; edit: StageEdit }) {
  const scale = edit.scale;
  const on = useShown(playback, (time) =>
    [
      ...edit.pictures.map((picture) => (picture.behind || (picture.start <= time && time < picture.end) ? 0 : -1)),
      ...edit.items.map((item) => item.shows.findIndex((show) => show.start <= time && time < show.end)),
    ].join(","),
  );
  const shownAt = on.split(",").map(Number);
  const picturesOn = shownAt.splice(0, edit.pictures.length);
  const gripped = edit.picked.length === 1 ? edit.pictures.find((picture) => picture.id === edit.picked[0] && picture.transform && picture.picture) : undefined;
  const lifted = (picture: StagePicture) => !picture.under || edit.picked.includes(picture.id);
  const handle = (picture: StagePicture, i: number) => (
    <PictureHandle key={picture.behind ? "behind" : picture.id} plan={plan} edit={edit} item={picture} on={picturesOn[i] === 0} />
  );
  return (
    <>
      {edit.pictures.map((picture, i) => (lifted(picture) ? null : handle(picture, i)))}
      {edit.pictures.map((picture, i) => (lifted(picture) ? handle(picture, i) : null))}
      {edit.items.map((item, i) => {
        const selected = edit.picked.includes(item.id);
        const index = shownAt[i] ?? -1;
        const show = index >= 0 ? item.shows[index] : selected && item.shows.length === 1 ? item.shows[0] : null;
        if (!show) return null;
        const area = edit.shown(item.id, show.area);
        const { move, size } = edit.handlers(item, show.area);
        const corners = selected && edit.picked.length === 1 && item.size;
        const box = boxStyle(area, scale);
        return (
          <View key={item.id} pointerEvents="box-none" style={[StyleSheet.absoluteFill, index < 0 && { opacity: 0.4 }]}>
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={`${item.label}: drag to move it${item.onEdit ? "; double-tap to edit its words" : ""}`}
              accessibilityState={{ selected }}
              accessibilityActions={item.onEdit ? [{ name: "activate", label: "Edit its words" }] : undefined}
              onAccessibilityAction={() => item.onEdit?.()}
              {...move(unturned(area))}
              style={[box, selected && DASH]}
            />
            {corners
              ? (["top-left", "top-right", "bottom-left", "bottom-right"] as const).map((corner) => {
                  const point = { x: corner.endsWith("left") ? area.x : area.x + area.width, y: corner.startsWith("top") ? area.y : area.y + area.height };
                  return (
                    <View key={corner} {...size(corner, { ...point, width: HIT / scale, height: HIT / scale, rotation: 0 })} style={[dotAt(point, HIT, HIT, 0, scale), styles.centred]}>
                      <View pointerEvents="none" style={styles.dot} />
                    </View>
                  );
                })
              : null}
          </View>
        );
      })}
      {edit.cropMode ? <CropHandles plan={plan} edit={edit} /> : gripped ? <Grips plan={plan} edit={edit} item={gripped} /> : null}
      {!edit.cropMode && !edit.moving && gripped?.onBox ? <BoxGrips plan={plan} edit={edit} item={gripped} /> : null}
      {edit.guides?.x.map((x) => (
        <View key={`x${x}`} pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, width: 1, left: x * scale, backgroundColor: "#ff9f0a" }} />
      ))}
      {edit.guides?.y.map((y) => (
        <View key={`y${y}`} pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, height: 1, top: y * scale, backgroundColor: "#ff9f0a" }} />
      ))}
    </>
  );
}

/**
 * A picture's handle: its box as turned, to pick and move it; for the picture behind, the whole
 * frame, which picks it (and moves it where the picture is), outlined while picked; a touch on it
 * where a Behind Overlay shows through (`through`) picks and moves that one.
 */
function PictureHandle({ plan, edit, item, on }: { plan: RenderPlan; edit: StageEdit; item: StagePicture; on: boolean }) {
  const scale = edit.scale;
  const selected = edit.picked.includes(item.id);
  if (!on && !selected) return null;
  const own = edit.pictureHandlers(item);
  const picture = item.picture && edit.cropMode?.id !== item.id && edit.shownPicture(item.id, item.picture);
  const hints = ["drag to move it", selected && "its corners scale it", item.onEdit && "double-tap to edit its words"].filter(Boolean).join("; ");
  const placed: Placed | null = picture ? { x: picture.centre[0], y: picture.centre[1], width: picture.width, height: picture.height, rotation: picture.rotation } : null;
  const box =
    picture && placed && item.transform && (!item.behind || selected) ? (
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${item.label}: ${hints}`}
        accessibilityState={{ selected }}
        accessibilityActions={item.onEdit ? [{ name: "activate", label: "Edit its words" }] : undefined}
        onAccessibilityAction={() => item.onEdit?.()}
        {...own.body(placed)}
        style={[turnedBox(picture.centre, picture.width, picture.height, picture.rotation, scale), selected && { borderWidth: 2, borderColor: "#ffffff", borderStyle: "dashed" }, !on && { opacity: 0.4 }]}
      />
    ) : null;
  if (!item.behind) return box;
  // The frame: a touch where a Behind Overlay shows through is passed on to that one's handlers.
  const frame = unturned({ x: 0, y: 0, width: plan.width, height: plan.height });
  const through = item.through;
  const passed = through
    ? (() => {
        let reached: ReturnType<StageEdit["pictureHandlers"]>["raw"] | null = null;
        const target = () => reached ?? own.raw;
        return touchProps(`behind-frame`, frame, scale, {
          down: (finger) => {
            const id = through(finger.point);
            const other = id ? edit.pictures.find((picture) => picture.id === id) : undefined;
            reached = other ? edit.pictureHandlers(other).raw : null;
            target().down(finger);
          },
          more: (finger) => target().more?.(finger),
          move: (fingers) => target().move(fingers),
          up: (finger, last) => target().up(finger, last),
          cancel: () => target().cancel(),
        });
      })()
    : own.body(frame, "behind-frame");
  return (
    <>
      <View {...passed} style={StyleSheet.absoluteFill} />
      {box ?? (selected ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderWidth: 2, borderColor: "#ffffff", borderStyle: "dashed", borderRadius: 14 }]} /> : null)}
    </>
  );
}

// How far above the picture the rotate handle is, and how far inside the stage a Grip is kept, in dp.
const ROTATE_REACH_DP = 40;
const GRIP_INSET_DP = 10;

/**
 * The Grips of the picture picked alone, over everything else on the stage, on the picture as turned
 * (pulled in from off the stage: `gripsOnFrame`): its corners scale it about its centre, its edges
 * stretch it (a Shape's set its width and height), and the handle above it turns it.
 */
function Grips({ plan, edit, item }: { plan: RenderPlan; edit: StageEdit; item: StagePicture }) {
  const scale = edit.scale;
  const picture = edit.shownPicture(item.id, item.picture!);
  const { grip } = edit.pictureHandlers(item);
  const has = new Set(gripsIn(item.grips ?? "all"));
  const [x, y] = picture.centre;
  const unit = 1 / scale;
  const at = gripsOnFrame({ x, y, width: picture.width, height: picture.height, rotation: picture.rotation }, plan, ROTATE_REACH_DP * unit, GRIP_INSET_DP * unit);
  const dot = (which: Grip, look: ViewStyle) => (
    <View key={which} {...grip(which, { x: at[which].x, y: at[which].y, width: HIT * unit, height: HIT * unit, rotation: picture.rotation })} style={[dotAt(at[which], HIT, HIT, picture.rotation, scale), styles.centred]}>
      <View pointerEvents="none" style={look} />
    </View>
  );
  const across = { width: 18, height: 8, borderRadius: 4 };
  const down = { width: 8, height: 18, borderRadius: 4 };
  const looks: Record<Exclude<Grip, "rotate">, ViewStyle> = {
    "top-left": styles.dot,
    top: [styles.dot, across] as unknown as ViewStyle,
    "top-right": styles.dot,
    right: [styles.dot, down] as unknown as ViewStyle,
    "bottom-right": styles.dot,
    bottom: [styles.dot, across] as unknown as ViewStyle,
    "bottom-left": styles.dot,
    left: [styles.dot, down] as unknown as ViewStyle,
  };
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {has.has("rotate") ? (
        <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox={`0 0 ${plan.width} ${plan.height}`}>
          <Line x1={at.top.x} y1={at.top.y} x2={at.rotate.x} y2={at.rotate.y} stroke="#ffffff" strokeOpacity={0.8} strokeWidth={1.5 * unit} />
        </Svg>
      ) : null}
      {(Object.keys(looks) as Exclude<Grip, "rotate">[]).filter((which) => has.has(which)).map((which) => dot(which, item.grips === "ends" ? styles.dot : looks[which]))}
      {has.has("rotate") ? dot("rotate", [styles.dot, { width: 18, height: 18, borderRadius: 9, backgroundColor: "#ffffff" }] as unknown as ViewStyle) : null}
    </View>
  );
}

/** The box Grips of a Text Layer picked alone (TextBoxGrips), on its area as drawn. */
function BoxGrips({ plan, edit, item }: { plan: RenderPlan; edit: StageEdit; item: StagePicture }) {
  const picture = edit.shownPicture(item.id, item.picture!);
  const [x, y] = picture.centre;
  return (
    <TextBoxGrips
      key={item.id}
      plan={plan}
      box={{ x, y, width: picture.width, height: picture.height, rotation: picture.rotation }}
      scale={item.transform!.scale}
      inset={GRIP_INSET_DP / edit.scale}
      stageScale={edit.scale}
      onBox={item.onBox!}
    />
  );
}

const outlineOf = (picture: Placed) => `M${cornersOf(picture).map(({ x, y }) => `${x} ${y}`).join("L")}Z`;
const CROP_GRIPS: (Corner | Edge)[] = ["top-left", "top", "top-right", "right", "bottom-right", "bottom", "bottom-left", "left"];

/**
 * Crop mode's handles, over everything else on the stage: the whole picture dimmed but for the part
 * its Crop keeps, a handle on each edge and corner of that part, and a bar that keeps or drops it.
 * (The web keeps the Crop on a press anywhere else; on a phone, the bar's Done and Cancel do.)
 */
function CropHandles({ plan, edit }: { plan: RenderPlan; edit: StageEdit }) {
  const scale = edit.scale;
  const { whole, kept } = edit.cropMode!;
  const unit = 1 / scale;
  const at = gripsOnFrame(kept, plan, 0, GRIP_INSET_DP * unit);
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox={`0 0 ${plan.width} ${plan.height}`}>
        <Path d={outlineOf(whole) + outlineOf(kept)} fillRule="evenodd" fill="black" fillOpacity={0.6} />
        <Path d={outlineOf(kept)} fill="none" stroke="white" strokeWidth={1.5 * unit} />
      </Svg>
      {CROP_GRIPS.map((handle) => (
        <View
          key={handle}
          {...edit.cropHandlers(handle, { x: at[handle].x, y: at[handle].y, width: HIT * unit, height: HIT * unit, rotation: kept.rotation })}
          style={[dotAt(at[handle], HIT, HIT, kept.rotation, scale), styles.centred]}
        >
          <View pointerEvents="none" style={[styles.dot, { backgroundColor: "#ffffff" }]} />
        </View>
      ))}
      <View accessibilityRole="toolbar" accessibilityLabel="Crop" style={styles.cropBar}>
        <Text numberOfLines={1} style={{ color: "#fff", fontSize: 12, flexShrink: 1 }}>
          Crop: drag the handles
        </Text>
        <Pressable accessibilityRole="button" onPress={() => edit.closeCrop(false)} style={styles.cropButton}>
          <Text style={{ color: "#fff", fontSize: 12, fontWeight: "500" }}>Cancel</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => edit.closeCrop(true)} style={[styles.cropButton, { backgroundColor: "#ff9f0a" }]}>
          <Text style={{ color: "#000", fontSize: 12, fontWeight: "500" }}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    borderWidth: 2,
    borderColor: "#ffffff",
    backgroundColor: "#ff9f0a",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 2,
    elevation: 2,
  },
  centred: { alignItems: "center", justifyContent: "center" },
  cropBar: {
    position: "absolute",
    top: 8,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.7)",
    paddingVertical: 4,
    paddingRight: 4,
    paddingLeft: 12,
    maxWidth: "94%",
  },
  cropButton: { minHeight: 36, justifyContent: "center", borderRadius: 999, paddingHorizontal: 12 },
});
