import { ScanSearch } from "lucide-react-native";
import { Pressable, Text, View } from "react-native";

import type { Layout, LayoutOverride, RenderPlan, SceneLayout } from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { offeredLayouts, portraitSource, shownLayout } from "@/shared/pages/job/editor/layouts";
import { sceneOverride, sourceTime } from "@/shared/pages/job/editor/ScenesTrack";
import { Segmented, T } from "@/ui/components";
import { RADIUS, useTokens, type Tokens, hitSlopFor } from "@/ui/theme";
import { withAlpha } from "./colour";
import type { Geometry } from "./Timeline";

export { firstSceneOf, sceneAt, sceneOverride, segmentOfScene, sourceTime } from "@/shared/pages/job/editor/ScenesTrack";

// Ported from frontend/src/pages/job/editor/ScenesTrack.tsx. Its pure exports are in
// shared/pages/job/editor/ScenesTrack.ts (re-exported here).

const LOOKS: Record<SceneLayout, (t: Tokens) => { fill: string; ring: string }> = {
  track: (t) => ({ fill: withAlpha(t.accent, 0.2), ring: withAlpha(t.accent, 0.6) }),
  split: (t) => ({ fill: t.waitingSurface, ring: withAlpha(t.waiting, 0.6) }),
  blur: (t) => ({ fill: t.surfaceRaised, ring: t.border }),
  passthrough: (t) => ({ fill: t.surfaceRaised, ring: t.border }),
  media: (t) => ({ fill: t.surfaceRaised, ring: t.border }),
  manual: (t) => ({ fill: t.fill, ring: withAlpha(t.text, 0.4) }),
};

const NAMES: Record<SceneLayout, string> = { track: "Track", split: "Split", blur: "Blur", passthrough: "As shot", media: "Video", manual: "Manual" };

/** The plan's Scenes on the timeline, coloured by Layout; a tap picks one to change its Layout. */
export function ScenesTrack({
  plan,
  geometry,
  analysed,
  overrides,
  selected,
  preparing,
  onSelect,
  onPrepare,
}: {
  plan: RenderPlan | null;
  geometry: Geometry;
  analysed: boolean;
  overrides: LayoutOverride[];
  selected: number | null;
  preparing: boolean;
  onSelect: (index: number) => void;
  onPrepare: () => void;
}) {
  const t = useTokens();
  if (!plan) return null;
  const { viewStart, pps, clipStart } = geometry;
  return (
    <>
      {plan.scenes.map((scene, i) => {
        const changed = sceneOverride(overrides, plan, i) !== null;
        const look = LOOKS[scene.layout](t);
        const picked = selected === i;
        return (
          <Pressable
            key={i}
            accessibilityRole="button"
            accessibilityState={{ selected: picked }}
            accessibilityLabel={`Scene ${i + 1}, ${NAMES[scene.layout]}${changed ? ", changed" : ""}`}
            onPress={() => onSelect(i)}
            style={{
              position: "absolute",
              top: 4,
              bottom: 4,
              left: (clipStart + scene.start - viewStart) * pps,
              width: Math.max(2, (scene.end - scene.start) * pps - 1),
              borderRadius: 6,
              overflow: "hidden",
              paddingHorizontal: 4,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              backgroundColor: look.fill,
              borderWidth: picked ? 2 : 1,
              borderColor: picked ? t.text : look.ring,
            }}
          >
            {changed ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.accent }} /> : null}
            <Text numberOfLines={1} style={{ fontSize: 12, color: t.text }}>
              {NAMES[scene.layout]}
            </Text>
          </Pressable>
        );
      })}
      {!analysed ? (
        <Pressable hitSlop={hitSlopFor(28)}
          accessibilityRole="button"
          onPress={onPrepare}
          disabled={preparing}
          style={({ pressed }) => ({
            position: "absolute",
            top: 4,
            height: 28,
            left: (geometry.scrolled ?? 0) + 4,
            zIndex: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            borderRadius: 6,
            paddingHorizontal: 8,
            backgroundColor: pressed ? t.fill : t.surfaceRaised,
            borderWidth: 1,
            borderColor: t.border,
            opacity: preparing ? 0.6 : 1,
          })}
        >
          <ScanSearch size={13} color={t.text} />
          <Text style={{ fontSize: 12, fontWeight: "500", color: t.text }}>{preparing ? "Finding scenes…" : "Find scenes and faces"}</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const CHOICES = [
  { value: "default", label: "Clip's" },
  { value: "auto", label: "Auto" },
  { value: "track", label: "Track" },
  { value: "split", label: "Split" },
  { value: "split3", label: "Split 3" },
  { value: "blur", label: "Blur" },
  { value: "manual", label: "Manual" },
] as const;

/**
 * The picked Scene's Layout: the clip's (no override), or its own. `onChange` gets the choice, for
 * the editor to make the Layout Overrides of (`sceneLayoutOverrides`, which Manual's Framing needs).
 */
export function SceneLayoutPicker({
  plan,
  index,
  clipLayout,
  overrides,
  onChange,
}: {
  plan: RenderPlan;
  index: number;
  clipLayout: Layout;
  overrides: LayoutOverride[];
  onChange: (layout: Layout | "default") => void;
}) {
  const t = useTokens();
  const scene = plan.scenes[index];
  if (!scene) return null;
  const middle = sourceTime(plan, index, (scene.start + scene.end) / 2);
  const box = { borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 12 };
  if (middle === null) {
    return (
      <View style={box}>
        <T size="sm" tone="muted">
          A video's Segment: how it fills the frame is set in the Advanced Edit.
        </T>
      </View>
    );
  }
  const current = sceneOverride(overrides, plan, index);
  const portrait = portraitSource(plan);
  return (
    <View style={[box, { gap: 6 }]}>
      <Segmented
        legend={`Scene ${index + 1} of ${plan.scenes.length}, ${formatPrecise(scene.start)}–${formatPrecise(scene.end)} into the clip`}
        options={offeredLayouts(CHOICES, portrait)}
        value={shownLayout(current?.layout ?? "default", portrait)}
        onChange={onChange}
      />
      <T size="sm" tone="muted">
        {current?.layout === "manual"
          ? "This scene is framed by hand: drag its picture on the preview to pan it, its corners to zoom."
          : current
            ? "This scene has its own layout."
            : portrait && clipLayout !== "manual"
              ? "A portrait episode is shown as it was shot. Choose Manual to frame this scene by hand."
              : `This scene follows the clip's layout (${clipLayout === "auto" ? "chosen by its faces" : clipLayout}).`}
      </T>
    </View>
  );
}
