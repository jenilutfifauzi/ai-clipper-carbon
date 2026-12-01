// A Render Plan drawn at another size (backend/app/scaled_plan.py, docs/adr/0021): every coordinate
// and size the plan holds in output pixels multiplied by one factor, the output's short side over the
// plan's. What is in other pixels (a Scene's crops, a Picture's crop and item size), times, Eases,
// scales, rotations and opacities stay. A plan at its own size is itself.

import type { Box } from "./canvas.ts";
import { SHORT_SIDE } from "./canvas.ts";
import type { HookEvent, PictureLayer, TextEvent } from "./plannerText.ts";
import { MAX_LAYER_PICTURE, pictureLayerWithLayout, pictureLayoutRaster } from "./plannerText.ts";
import type { OverlayEvent, Picture, RenderPlan, ScenePlan, SegmentPlan } from "./planner.ts";
import { turnedSize } from "./pictures.ts";
import { pyRound } from "./py.ts";
import { scaledEffects } from "./videoEffects.ts";

type Keys = Record<string, { at: number; value: number; ease: unknown }[]>;

export function scaledPlan(plan: RenderPlan, size: [number, number]): RenderPlan {
  if (size[0] === plan.width && size[1] === plan.height) return plan;
  const k = Math.min(...size) / Math.min(plan.width, plan.height);
  const watermark = plan.watermark;
  return {
    ...plan,
    width: size[0],
    height: size[1],
    scenes: plan.scenes.map((scene) => scaledScene(scene, k, size)),
    captions: plan.captions.map((event) => ({ ...event, area: scaledBox(event.area, k), size: event.size * k })),
    hook: plan.hook === null ? null : scaledHook(plan.hook, k),
    watermark: watermark === null ? null : { ...watermark, area: scaledBox(watermark.area, k), size: watermark.size * k },
    overlays: plan.overlays.map((event) => scaledOverlay(event, k)),
    behind: plan.behind.map((event) => scaledOverlay(event, k)),
    segments: plan.segments.map((segment) => scaledSegment(segment, k)),
    adjustment_layers: plan.adjustment_layers.map((event) => ({ ...event, video_effects: scaledEffects(event.video_effects, k) })),
    texts: plan.texts.map((event) => scaledLayer(event, k) as TextEvent),
    shapes: plan.shapes.map((event) => scaledLayer(event, k)) as RenderPlan["shapes"],
  };
}

// How many of a drawn plan's pixels one of the planner's output pixels is.
export function drawnScale(plan: RenderPlan): number {
  return Math.min(plan.width, plan.height) / SHORT_SIDE;
}

function scaledOverlay(event: OverlayEvent, k: number): OverlayEvent {
  const removal = event.background_removal;
  return {
    ...event,
    picture: scaledPicture(event.picture, k),
    video_effects: scaledEffects(event.video_effects, k),
    background_removal: removal === null || removal === undefined ? null : { ...removal, feather: pyRound(removal.feather * k, 3) },
  };
}

function scaledSegment(segment: SegmentPlan, k: number): SegmentPlan {
  const removal = segment.background_removal;
  return {
    ...segment,
    video_effects: scaledEffects(segment.video_effects, k),
    background_removal: removal === null || removal === undefined ? null : { ...removal, feather: pyRound(removal.feather * k, 3) },
  };
}

function scaledScene(scene: ScenePlan, k: number, size: [number, number]): ScenePlan {
  return {
    ...scene,
    panels: scene.panels.map((panel) => ({ ...panel, area: scaledArea(panel.area, k, size) })),
    picture: scene.picture === null || scene.picture === undefined ? null : scaledPicture(scene.picture, k),
    ignored: scaledKeys(scene.ignored as Keys, k) as ScenePlan["ignored"],
  };
}

function scaledHook(hook: HookEvent, k: number): HookEvent {
  const kicker = hook.kicker;
  return {
    ...hook,
    area: scaledBox(hook.area, k),
    size: hook.size * k,
    anchors: hook.anchors.map(([x, y]) => [x * k, y * k] as [number, number]),
    boxes: hook.boxes.map((each) => scaledBox(each, k)),
    kicker:
      kicker === null || kicker === undefined
        ? null
        : { ...kicker, size: kicker.size * k, box: scaledBox(kicker.box, k), anchor: [kicker.anchor[0] * k, kicker.anchor[1] * k] },
    quote: hook.quote === null || hook.quote === undefined ? null : scaledBox(hook.quote, k),
    panel: hook.panel === null || hook.panel === undefined ? null : scaledBox(hook.panel, k),
  };
}

function scaledLayer(event: PictureLayer, k: number): PictureLayer {
  const given = event.layout;
  const scale = pyRound(Math.min(given.scale * k, MAX_LAYER_PICTURE / Math.max(given.width, given.height)), 4);
  const layout = { ...given, scale } as typeof given;
  const [rasterWidth, rasterHeight] = pictureLayoutRaster(layout);
  const picture = { ...scaledPicture(event.picture, k), crop: { x: 0, y: 0, width: rasterWidth, height: rasterHeight }, item_size: [rasterWidth, rasterHeight] as [number, number] };
  let scaled = { ...pictureLayerWithLayout(event, layout), picture, area: scaledBox(event.area, k), bounds: scaledBox(event.bounds, k) } as PictureLayer;
  if ("anchors" in scaled) {
    const text = scaled as TextEvent;
    const box = text.box;
    scaled = {
      ...text,
      anchors: text.anchors.map(([x, y]) => [x * k, y * k] as [number, number]),
      box: box === null || box === undefined ? null : scaledBox(box, k),
    } as TextEvent;
  }
  return scaled;
}

function scaledPicture(picture: Picture, k: number): Picture {
  const width = even(picture.width * k);
  const height = even(picture.height * k);
  const x = pyRound(picture.centre[0] * k, 2);
  const y = pyRound(picture.centre[1] * k, 2);
  const [across, down] = turnedSize(width, height, picture.rotation);
  const { border, shadow, unscaled } = picture;
  return {
    ...picture,
    width,
    height,
    centre: [x, y],
    bounds: { x: pyRound(x - across / 2), y: pyRound(y - down / 2), width: pyRound(across), height: pyRound(down) },
    radius: picture.radius * k,
    border: border === null || border === undefined ? null : { ...border, width: Math.max(1, pyRound(border.width * k)) },
    shadow: shadow === null || shadow === undefined ? null : { ...shadow, blur: shadow.blur * k, x: shadow.x * k, y: shadow.y * k },
    motion: scaledKeys(picture.motion as Keys, k) as Picture["motion"],
    unscaled: unscaled === null || unscaled === undefined ? null : [unscaled[0] * k, unscaled[1] * k],
  };
}

function scaledKeys(keys: Keys, k: number): Keys {
  const scaled: Keys = {};
  for (const [prop, given] of Object.entries(keys ?? {})) {
    scaled[prop] = prop === "x" || prop === "y" ? given.map((key) => ({ at: key.at, value: key.value * k, ease: key.ease })) : given;
  }
  return scaled;
}

function scaledBox(box: Box, k: number): Box {
  return { x: pyRound(box.x * k), y: pyRound(box.y * k), width: pyRound(box.width * k), height: pyRound(box.height * k) };
}

function scaledArea(area: Box, k: number, size: [number, number]): Box {
  const width = Math.min(even(area.width * k), size[0]);
  const height = Math.min(even(area.height * k), size[1]);
  const x = Math.min(Math.max(even(area.x * k), 0), size[0] - width);
  const y = Math.min(Math.max(even(area.y * k), 0), size[1] - height);
  return { x, y, width, height };
}

function even(value: number): number {
  return Math.max(2, 2 * pyRound(value / 2));
}
