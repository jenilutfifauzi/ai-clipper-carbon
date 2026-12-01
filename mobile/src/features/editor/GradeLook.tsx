import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import type { Adjust, Grade } from "@/shared/api";
import { useLooks } from "@/shared/looks";
import { type Filters } from "./stageStyle";
import { gradeOf, isNeutral, lookAdjust, NEUTRAL_ADJUST, vignetteBackground, withLook } from "@/shared/pages/job/editor/grading";

// A Grade (ADR 0013) as a phone can draw it: an approximation. The web folds a Grade into per-channel
// tables and a colour matrix and draws them as an SVG filter (GradeFilters.tsx); React Native has no
// such filter over a video. Here a Grade is:
// - exposure, brightness, contrast and saturation: the view's `filter` (brightness, contrast, saturate);
// - temperature and tint: a translucent warm/cool or magenta/green layer laid over by `overlay`;
// - fade: a grey layer lifting the blacks;
// - vignette: the web's own radial gradient, as a background image;
// - highlights, shadows, whites, blacks and sharpen: not drawn (they need per-pixel tables);
// - an Imported Look's 3D table: not drawn (its Adjust values are, through `withLook`).
// The render is what the Clip is; this only keeps the preview near it.

// The Adjust a Grade draws, its Look laid over it at its intensity, its dials scaled by `weight`
// (an Adjustment Layer's strength and fade) towards neutral.
export function drawnAdjust(grade: Partial<Grade> | null | undefined, weight = 1): Adjust | null {
  if (isNeutral(grade)) return null;
  const { adjust, look, intensity } = gradeOf(grade);
  const values = look == null ? null : lookAdjust(look);
  const looked = values ? withLook(adjust, values) : adjust;
  const share = values ? Math.min(1, Math.max(0, intensity / 100)) : 0;
  const mixed = {} as Adjust;
  for (const dial of Object.keys(NEUTRAL_ADJUST) as (keyof Adjust)[]) {
    const value = adjust[dial] + (looked[dial] - adjust[dial]) * share;
    mixed[dial] = NEUTRAL_ADJUST[dial] + (value - NEUTRAL_ADJUST[dial]) * weight;
  }
  return mixed;
}

// The `filter` functions that draw an Adjust's tones (exposure, brightness, contrast, saturation).
export function gradeFilter(adjust: Adjust | null): Filters {
  if (!adjust) return [];
  const filter: Filters = [];
  const light = 2 ** adjust.exposure * (1 + adjust.brightness / 250);
  if (Math.abs(light - 1) > 0.001) filter.push({ brightness: Math.max(0, light) });
  // The web's S-curve has a slope of 2^(1.5 · contrast / 100) at mid-grey; a linear contrast that
  // steep clips too soon, so about half of it (in stops).
  if (adjust.contrast) filter.push({ contrast: Math.sqrt(2 ** ((1.5 * adjust.contrast) / 100)) });
  if (adjust.saturation) filter.push({ saturate: Math.max(0, 1 + adjust.saturation / 100) });
  return filter;
}

// The layers over a graded picture: warmth, tint, fade, vignette.
function gradeLayers(adjust: Adjust | null): ViewStyle[] {
  if (!adjust) return [];
  const layers: ViewStyle[] = [];
  const warmth = (adjust.temperature - 6500) / 4500;
  if (Math.abs(warmth) > 0.01) {
    layers.push({ backgroundColor: warmth > 0 ? "#ff8a00" : "#0070ff", opacity: Math.min(0.35, Math.abs(warmth) * 0.3), mixBlendMode: "overlay" });
  }
  if (adjust.tint) {
    layers.push({ backgroundColor: adjust.tint > 0 ? "#ff00c8" : "#00c850", opacity: Math.min(0.3, (Math.abs(adjust.tint) / 100) * 0.25), mixBlendMode: "overlay" });
  }
  if (adjust.fade > 0) layers.push({ backgroundColor: "#404040", opacity: (adjust.fade / 100) * 0.25, mixBlendMode: "lighten" });
  const vignette = vignetteBackground(adjust.vignette);
  if (vignette) layers.push({ experimental_backgroundImage: vignette });
  return layers;
}

/**
 * `children` in `grade` (an approximation: see above), at `weight`; drawn again once the Looks are
 * known, for a Grade with a Look. Without a Grade, `children` in `style` alone.
 */
export function Graded({ grade, weight = 1, style, children }: { grade?: Partial<Grade> | null; weight?: number; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  useLooks();
  const adjust = drawnAdjust(grade, weight);
  const filter = gradeFilter(adjust);
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, style, filter.length ? { filter } : null]}>
      {children}
      <GradeLayers adjust={adjust} />
    </View>
  );
}

/** The layers a Grade lays over its picture (warmth, tint, fade, vignette): the web's GradeVignette and more. */
export function GradeLayers({ adjust }: { adjust: Adjust | null }) {
  return (
    <>
      {gradeLayers(adjust).map((layer, i) => (
        <View key={i} pointerEvents="none" style={[StyleSheet.absoluteFill, layer]} />
      ))}
    </>
  );
}

/** Only a Grade's layers over what is already drawn: for an Adjustment Layer, a whole-frame grade. */
export function GradeOver({ grade, weight = 1 }: { grade?: Partial<Grade> | null; weight?: number }) {
  useLooks();
  return <GradeLayers adjust={drawnAdjust(grade, weight)} />;
}
