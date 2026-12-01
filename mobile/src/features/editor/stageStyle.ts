import type { FilterFunction, ViewStyle } from "react-native";

import type { Box, Panel, Picture } from "@/shared/api";

// React Native's style types are read-only; these are built up before they are handed over.
export type TransformItem = Exclude<ViewStyle["transform"], string | undefined>[number];
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export type Filters = FilterFunction[];
// An absolutely placed box over the whole of its parent.
export const FILL = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 } as const;

// The web's preview draws in CSS percentages of the stage and `--scale` (stage pixels per output
// pixel). A phone draws in dp: each output pixel times `scale`. These turn the plan's boxes into the
// absolute styles of a native stage `scale` dp per output pixel.

/** An output-pixel `box` as an absolute dp style. */
export const boxStyle = (box: Box, scale: number): ViewStyle => ({
  position: "absolute",
  left: box.x * scale,
  top: box.y * scale,
  width: box.width * scale,
  height: box.height * scale,
});

export interface PictureView {
  // The turned and flipped box the picture is drawn in.
  box: ViewStyle;
  // Its whole item inside the box, sized and moved so that only the crop shows (as picture.ts' `inner`).
  inner: ViewStyle;
  opacity: number;
  radius: number;
  border: { width: number; colour: string } | null;
  // Its drop shadow, in dp, as a filter on a layer that isn't turned (so it falls in screen space).
  shadow: ViewStyle["filter"];
}

const rgba = (colour: string, opacity: number) =>
  `rgba(${[1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)).join(", ")}, ${opacity})`;

/**
 * picture.ts' `pictureStyle` in dp: a box at the picture's centre as large as it is drawn, turned
 * clockwise and flipped (the flip first, as the renderer and the web's CSS order them); its media as
 * large as its whole item and moved so that its crop fills the box.
 */
export function pictureView(picture: Picture, scale: number): PictureView {
  const [x, y] = picture.centre;
  const width = picture.width * scale;
  const height = picture.height * scale;
  const { crop, item_size: [across, down] } = picture;
  const transform: TransformItem[] = [];
  if (picture.rotation % 360) transform.push({ rotate: `${picture.rotation}deg` });
  if (picture.flip_h) transform.push({ scaleX: -1 });
  if (picture.flip_v) transform.push({ scaleY: -1 });
  return {
    box: { position: "absolute", left: x * scale - width / 2, top: y * scale - height / 2, width, height, transform },
    inner: {
      position: "absolute",
      left: (-crop.x / crop.width) * width,
      top: (-crop.y / crop.height) * height,
      width: (across / crop.width) * width,
      height: (down / crop.height) * height,
    },
    opacity: picture.opacity,
    radius: picture.radius * scale,
    border: picture.border ? { width: picture.border.width * scale, colour: picture.border.colour } : null,
    shadow: picture.shadow
      ? [
          {
            dropShadow: {
              offsetX: picture.shadow.x * scale,
              offsetY: picture.shadow.y * scale,
              standardDeviation: picture.shadow.blur * scale,
              color: rgba(picture.shadow.colour, picture.shadow.opacity),
            },
          },
        ]
      : undefined,
  };
}

/**
 * A still panel (a Background's blurred cover) cropped from an item `item` pixels large, as picture.ts'
 * `panelStyle`: its area, and its item as large as the crop makes it, moved to the crop's first point.
 */
export function panelView(panel: Panel, [across, down]: [number, number], scale: number): { box: ViewStyle; inner: ViewStyle } {
  const box = boxStyle(panel.area, scale);
  const width = panel.area.width * scale;
  const height = panel.area.height * scale;
  const point = panel.path[0] ?? { x: 0, y: 0 };
  return {
    box: { ...box, overflow: "hidden" },
    inner: {
      position: "absolute",
      left: (-point.x / panel.crop_width) * width,
      top: (-point.y / panel.crop_height) * height,
      width: (across / panel.crop_width) * width,
      height: (down / panel.crop_height) * height,
    },
  };
}

/** A turned box (a picture's handle) about `centre`, `width` × `height` output pixels, in dp. */
export function turnedBox(centre: [number, number], width: number, height: number, rotation: number, scale: number): ViewStyle {
  const w = width * scale;
  const h = height * scale;
  return {
    position: "absolute",
    left: centre[0] * scale - w / 2,
    top: centre[1] * scale - h / 2,
    width: w,
    height: h,
    transform: rotation % 360 ? [{ rotate: `${rotation}deg` }] : undefined,
  };
}

/** A dot of `size` dp centred on an output-pixel point, turned with its picture. */
export function dotAt(point: { x: number; y: number }, width: number, height: number, rotation: number, scale: number): ViewStyle {
  return {
    position: "absolute",
    left: point.x * scale - width / 2,
    top: point.y * scale - height / 2,
    width,
    height,
    transform: rotation % 360 ? [{ rotate: `${rotation}deg` }] : undefined,
  };
}
