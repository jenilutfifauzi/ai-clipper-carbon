// Ported from frontend/src/pages/job/advanced/AdjustmentLayers.tsx (keep in step with the web).
import { Copy, Palette, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import type { AdjustmentLayer } from "@/shared/api";
import { fadesHalved } from "@/shared/pages/job/advanced/actions";
import { halfFadeMax } from "@/shared/pages/job/advanced/edits";
import { Button, T } from "@/ui/components";
import { Hint, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { Group } from "@/features/editor/StyleFields";
import { TimingFields } from "./TimingFields";

/**
 * The picked Adjustment Layer (ADR 0013): its strength and fades (`onMix`, each a change of its field;
 * a fade at most half its length), its Color section (`color`: its own Grade, as an Overlay's), its
 * Effects section (`pictureEffects`: its Video Effects, after its Grade, ADR 0014), and its times, a trim keeping its fades within half of it.
 */
export function AdjustmentLayerFields({
  layer,
  duration,
  color,
  pictureEffects,
  onChange,
  onMix,
  onDuplicate,
  onDelete,
}: {
  layer: AdjustmentLayer;
  duration: number;
  color: ReactNode;
  // Its Video Effects section (VideoEffectsFields), after its Color section; none on a phone.
  pictureEffects?: ReactNode;
  // `group` names the field being changed, so that its changes are undone as one.
  onChange: (layer: AdjustmentLayer, group: string) => void;
  onMix: (change: { strength?: number; fade_in?: number; fade_out?: number }, group: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const t = useTokens();
  const half = halfFadeMax(layer.secs);
  const group = (field: string) => `adjust:${layer.id}:${field}`;
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
          <Palette size={17} color={t.muted} />
          <T weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
            Adjustment Layer
          </T>
        </View>
        <View style={{ flexDirection: "row", gap: 4 }}>
          <Button variant="ghost" size="icon" onPress={onDuplicate} accessibilityLabel="Duplicate Adjustment Layer" icon={Copy} />
          <Button variant="ghost" size="icon" onPress={onDelete} accessibilityLabel="Delete Adjustment Layer" icon={Trash2} />
        </View>
      </View>
      <Hint>Grades and adds effects to the video and the overlays under it; never the captions, text, shapes, hook or watermark.</Hint>
      <Group title="Mix">
        <Slider
          label="Strength"
          value={layer.strength}
          min={0}
          max={100}
          step={1}
          format={(v) => `${Math.round(v)}%`}
          onChange={(strength) => onMix({ strength }, group("strength"))}
        />
        <Slider
          label="Fade in"
          value={Math.min(layer.fade_in, half)}
          min={0}
          max={half}
          step={0.05}
          format={(v) => `${v.toFixed(2)} s`}
          onChange={(fade_in) => onMix({ fade_in }, group("fade_in"))}
        />
        <Slider
          label="Fade out"
          value={Math.min(layer.fade_out, half)}
          min={0}
          max={half}
          step={0.05}
          format={(v) => `${v.toFixed(2)} s`}
          onChange={(fade_out) => onMix({ fade_out }, group("fade_out"))}
        />
      </Group>
      {color}
      {pictureEffects}
      <TimingFields item={layer} duration={duration} labels={{ start: "Starts at", secs: "Lasts" }} onChange={(next, changed) => onChange(fadesHalved(next), changed)} />
    </View>
  );
}
