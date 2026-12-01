// Ported from frontend/src/pages/job/advanced/Stars.tsx (keep in step with the web).
import { Star } from "lucide-react-native";
import { Pressable, type StyleProp, type ViewStyle } from "react-native";

import { toggleStar } from "@/shared/starredEffects";
import { T } from "@/ui/components";
import { TAP, useTokens, hitSlopFor } from "@/ui/theme";

/**
 * An effect's star in a library (ADR 0014): filled when starred; a tap stars or unstars it on the
 * server. `onPicture`: drawn over a card's picture, light on a dark disc. On the phone (the web's
 * `in-data-sheet:`) it is a 44 px target. `style` stands in for the web's `className`.
 */
export function StarButton({
  id,
  name,
  starred,
  onPicture = false,
  style,
}: {
  id: string;
  name: string;
  starred: boolean;
  onPicture?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  return (
    <Pressable hitSlop={hitSlopFor(32)}
      accessibilityRole="button"
      accessibilityLabel={`Star ${name}`}
      accessibilityState={{ selected: starred }}
      accessibilityHint={starred ? "Unstar" : "Star"}
      onPress={() => void toggleStar(id)}
      style={({ pressed }) => [
        { minWidth: TAP, minHeight: TAP, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 6 },
        onPicture && { minWidth: 32, minHeight: 32, width: 32, height: 32, backgroundColor: pressed ? "rgba(0,0,0,0.7)" : "rgba(0,0,0,0.55)" },
        style,
      ]}
    >
      {({ pressed }) => {
        const color = onPicture ? "#ffffff" : starred ? t.accentText : pressed ? t.text : t.muted;
        return <Star size={15} color={color} fill={starred ? color : "transparent"} />;
      }}
    </Pressable>
  );
}

/** A library's Starred chip: on, the library shows only its starred effects. */
export function StarredChip({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={() => onChange(!on)}
      style={({ pressed }) => ({
        minHeight: TAP,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        alignSelf: "flex-start",
        borderRadius: 999,
        borderWidth: 1,
        borderColor: on ? "transparent" : t.border,
        backgroundColor: on ? t.fill : pressed ? t.fill : "transparent",
        paddingHorizontal: 12,
      })}
    >
      <Star size={13} color={on ? t.accentText : t.muted} fill={on ? t.accentText : "transparent"} />
      <T size="xs" weight="500" tone={on ? "accent" : "muted"}>
        Starred
      </T>
    </Pressable>
  );
}

/** What a library says when its Starred chip is on and it has none to show. */
export const NO_STARRED = "No starred effects yet: star one to find it here.";
