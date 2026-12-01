// Ported from frontend/src/pages/job/advanced/AspectPicker.tsx (keep in step with the web).
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";

import type { Aspect, Candidate } from "@/shared/api";
import { raised, T } from "@/ui/components";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";

// The Canvas Aspects a Candidate can have (docs/adr/0022), in the picker's order, each with what its
// button tells a screen reader.
export const ASPECTS: readonly { value: Aspect; name: string }[] = [
  { value: "9:16", name: "Vertical 9:16 (Shorts, Reels, TikTok)" },
  { value: "4:5", name: "Portrait 4:5 (feed)" },
  { value: "1:1", name: "Square 1:1" },
  { value: "16:9", name: "Landscape 16:9 (YouTube, X)" },
];

/**
 * A change of the Candidate's aspect from `current` to `picked`, as the picker makes it: nothing when
 * it is the same; otherwise the edits waiting here are saved first (`flush`), so that none is lost or
 * rescaled half-way, then the aspect alone is sent (`send`), and the backend rescales the rest. Gives
 * the Revision the change made, or null when nothing was sent.
 */
export async function changeAspect(
  current: Aspect,
  picked: Aspect,
  steps: { flush: () => Promise<void>; send: (aspect: Aspect) => Promise<Candidate> },
): Promise<Candidate | null> {
  if (picked === current) return null;
  await steps.flush();
  return steps.send(picked);
}

/**
 * The aspect picker above the Advanced Edit's player: a button per aspect, its shape drawn as a small
 * box beside its label, the Candidate's own pressed (raised). `style` stands for the web's `className`.
 */
export function AspectPicker({ value, onPick, busy = false, style }: { value: Aspect; onPick: (aspect: Aspect) => void; busy?: boolean; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  return (
    <View
      accessibilityRole="toolbar"
      accessibilityLabel="Canvas aspect"
      accessibilityState={{ busy }}
      style={[{ flexDirection: "row", borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 4 }, style]}
    >
      {ASPECTS.map(({ value: aspect, name }) => {
        const on = aspect === value;
        const color = on ? t.text : t.muted;
        return (
          <Pressable hitSlop={hitSlopFor(36)}
            key={aspect}
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityState={{ selected: on, disabled: busy }}
            onPress={() => !busy && onPick(aspect)}
            style={({ pressed }) => [
              { minHeight: 36, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 10, paddingHorizontal: 10 },
              on && raised(t),
              !on && pressed && { backgroundColor: t.fill },
            ]}
          >
            <Shape aspect={aspect} color={color} />
            <T size="xs" weight="500" tabular numberOfLines={1} style={{ color }}>
              {aspect}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

// The aspect's shape, its longer side 14 px.
function Shape({ aspect, color }: { aspect: Aspect; color: string }) {
  const [across, down] = aspect.split(":").map(Number);
  const longer = Math.max(across, down);
  return <View style={{ width: (14 * across) / longer, height: (14 * down) / longer, borderRadius: 2, borderWidth: 1.5, borderColor: color }} />;
}
