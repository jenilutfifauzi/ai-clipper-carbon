import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { RenderPlan } from "@/shared/api";
import { adjustmentFilters, type AdjustmentFilter } from "@/shared/pages/job/editor/adjustments";
import { useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { drawnAdjust, gradeFilter, GradeLayers } from "./GradeLook";

// Ported from frontend/src/pages/job/editor/PreviewAdjustments.tsx. The web stacks one SVG filter per
// Adjustment Layer on one wrapper; a phone approximates each layer's Grade (GradeLook.tsx) at its
// weight, the dials of all the layers showing laid together on the wrapper's filter, their warmth,
// tint, fade and vignette layers over it. Their Video Effects aren't drawn, nor is Show original.

/**
 * The Main Track and the Overlays (`children`) under the plan's Adjustment Layers showing at the time
 * shown (ADR 0013): one wrapper, always there, so that its videos never remount.
 */
export function PreviewAdjusted({ plan, playback, children }: { plan: RenderPlan | null; playback: Playback; children: ReactNode }) {
  useShown(playback, (time) => adjustmentFilters(plan, time).map(({ id, weight }) => `${id}:${weight}`).join("|"));
  return <AdjustedStack filters={adjustmentFilters(plan, playback.shownTime)}>{children}</AdjustedStack>;
}

/** `children` under the Adjustment Layers `filters` (adjustmentFilters'), as PreviewAdjusted draws them. */
export function AdjustedStack({ filters: layers, children }: { filters: AdjustmentFilter[]; children: ReactNode }) {
  const adjusts = layers.map((layer) => drawnAdjust(layer.grade, layer.weight));
  const filter = adjusts.flatMap((adjust) => gradeFilter(adjust));
  return (
    <>
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, filter.length ? { filter } : null]}>
        {children}
      </View>
      {layers.map((layer, i) => (
        <View key={layer.id} pointerEvents="none" style={StyleSheet.absoluteFill}>
          <GradeLayers adjust={adjusts[i]} />
        </View>
      ))}
    </>
  );
}
