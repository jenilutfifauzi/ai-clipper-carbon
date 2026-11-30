// Ported from frontend/src/pages/job/advanced/agent/ToolGroup.tsx (keep in step with the web).
import { ChevronDown, ListChecks } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { toolTitle } from "@/shared/pages/job/advanced/agent/status";
import { T } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { ToolRow, type ToolPart } from "./ToolRow";

// Runs up to this long stay as cards; longer ones fold all but the latest call into "N steps".
const INLINE_CALLS = 3;

/**
 * A run of consecutive tool calls in a turn. A short run is its rows; a longer one is a quiet row
 * ("N steps", what they did, how many failed) that opens to the earlier cards, above the latest card.
 */
export function ToolGroup({ parts }: { parts: ToolPart[] }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  if (parts.length <= INLINE_CALLS) {
    return (
      <View style={{ gap: 2 }}>
        {parts.map((part) => (
          <ToolRow key={part.call} part={part} />
        ))}
      </View>
    );
  }
  const earlier = parts.slice(0, -1);
  const latest = parts[parts.length - 1];
  const failed = earlier.filter((part) => part.ok === false).length;
  const steps = `${earlier.length} steps`;
  return (
    <View style={{ gap: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failed ? `${steps}, ${failed} failed` : steps}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
          borderRadius: 6,
          paddingHorizontal: 6,
          paddingVertical: 4,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        <ListChecks size={14} color={t.muted} />
        <T size="xs" tone="muted" weight="500" style={{ flexShrink: 0 }}>
          {steps}
        </T>
        <T size="xs" tone="muted" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
          {[...new Set(earlier.map(toolTitle))].join(" · ")}
        </T>
        {failed > 0 ? (
          <View style={{ flexShrink: 0, borderRadius: 999, backgroundColor: withAlpha(t.danger, 0.15), paddingHorizontal: 6 }}>
            <T size="xs" tone="danger">
              {failed} failed
            </T>
          </View>
        ) : null}
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <ChevronDown size={12} color={t.muted} />
        </View>
      </Pressable>
      {open ? (
        <View style={{ marginLeft: 14, gap: 2, borderLeftWidth: 1, borderLeftColor: t.border, paddingLeft: 6 }}>
          {earlier.map((part) => (
            <ToolRow key={part.call} part={part} />
          ))}
        </View>
      ) : null}
      <ToolRow key={latest.call} part={latest} />
    </View>
  );
}
