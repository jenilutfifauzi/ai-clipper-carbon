import type { ViewStyle } from "react-native";

import type { LayerLook } from "@/shared/pages/job/editor/transitions";
import type { Mutable, TransformItem } from "./stageStyle";

// A Transition's look on one layer (transitions.ts' LayerLook, CSS on the web) as a phone draws it:
// opacity, the transform's translate (in % of the layer), scale and rotate; an inset() clip-path as a
// clipping box; a filter as React Native's own filter string (but an SVG filter's url(), which it
// can't draw: Pixelize, RGB split and Whip pan's smear); the veil's colour or gradient; screen
// blending. A mask-image (the Wipes' soft edges, Clock, Noise) and the other clip-paths (circle,
// shapes) aren't drawn: those Transitions show as a cut part way through, or as a plain crossfade.

export interface LayerStyle {
  // The clipping box (inset() clip-paths), and the layer inside it, moved back to where it was.
  clip: ViewStyle;
  inner: ViewStyle;
}

const NONE: LayerStyle = {
  clip: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, overflow: "hidden" },
  inner: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
};

/** `look` on a layer `size` dp large. */
export function layerStyle(look: LayerLook, size: { width: number; height: number }): LayerStyle {
  if (!Object.keys(look).length) return NONE;
  const inner: Mutable<ViewStyle> = { position: "absolute", left: 0, top: 0, width: size.width, height: size.height };
  const clip: Mutable<ViewStyle> = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, overflow: "hidden" };
  if (look.opacity !== undefined) clip.opacity = look.opacity;
  if (look.transform) inner.transform = transformOf(look.transform, size);
  const inset = look.clipPath?.match(/^inset\(([-\d.]+)%\s+([-\d.]+)%\s+([-\d.]+)%\s+([-\d.]+)%\)$/);
  if (inset) {
    const [top, right, bottom, left] = inset.slice(1).map(Number);
    Object.assign(clip, { left: (left / 100) * size.width, top: (top / 100) * size.height, right: (right / 100) * size.width, bottom: (bottom / 100) * size.height });
    inner.left = -(left / 100) * size.width;
    inner.top = -(top / 100) * size.height;
  }
  if (look.filter && !look.filter.includes("url(")) inner.filter = look.filter;
  if (look.background) {
    if (/gradient\(/.test(look.background)) inner.experimental_backgroundImage = look.background;
    else inner.backgroundColor = look.background;
  }
  if (look.mixBlendMode) clip.mixBlendMode = look.mixBlendMode;
  return { clip, inner };
}

// A CSS transform list as React Native's, a translate's % taken of the layer's size.
function transformOf(css: string, size: { width: number; height: number }): TransformItem[] {
  const out: TransformItem[] = [];
  const length = (value: string, across: number) => (value.endsWith("%") ? (parseFloat(value) / 100) * across : parseFloat(value));
  for (const [, name, args] of css.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const parts = args.split(/[\s,]+/).filter(Boolean);
    switch (name) {
      case "translateX":
        out.push({ translateX: length(parts[0], size.width) });
        break;
      case "translateY":
        out.push({ translateY: length(parts[0], size.height) });
        break;
      case "translate":
        out.push({ translateX: length(parts[0], size.width) }, { translateY: length(parts[1] ?? "0", size.height) });
        break;
      case "scale":
        out.push({ scaleX: parseFloat(parts[0]) }, { scaleY: parseFloat(parts[1] ?? parts[0]) });
        break;
      case "scaleX":
        out.push({ scaleX: parseFloat(parts[0]) });
        break;
      case "scaleY":
        out.push({ scaleY: parseFloat(parts[0]) });
        break;
      case "rotate":
        out.push({ rotate: parts[0].endsWith("deg") ? parts[0] : `${parseFloat(parts[0])}deg` });
        break;
    }
  }
  return out;
}

/** A layer's look as a store the layer alone reads (so a Transition's tick draws only it again). */
export class LookStore {
  look: LayerLook = {};
  private listeners = new Set<() => void>();
  set(look: LayerLook) {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    this.look = look;
    for (const listener of this.listeners) listener();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
}
