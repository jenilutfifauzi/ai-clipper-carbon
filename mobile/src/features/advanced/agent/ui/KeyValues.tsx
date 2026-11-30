// Ported from frontend/src/pages/job/advanced/agent/ui/KeyValues.tsx (keep in step with the web).
import { useCallback, useState } from "react";
import { View } from "react-native";

import type { AgentUi } from "@/shared/api";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

/**
 * The Agent's labelled values, a label and its value to a line. The labels' column is as wide as the
 * widest label (the web's `grid-cols-[auto_1fr]`), measured as they lay out.
 */
export function KeyValues({ ui }: { ui: Extract<AgentUi, { kind: "key_values" }> }) {
  const t = useTokens();
  const [labelWidth, setLabelWidth] = useState(0);
  const measure = useCallback((width: number) => setLabelWidth((widest) => Math.max(widest, Math.ceil(width))), []);
  return (
    <View style={{ gap: 4, borderRadius: 8, borderWidth: 1, borderColor: t.border, paddingHorizontal: 12, paddingVertical: 8 }}>
      {ui.title ? (
        <T size="sm" weight="500">
          {ui.title}
        </T>
      ) : null}
      <View style={{ gap: 4 }}>
        {ui.items.map((item, index) => (
          <View key={index} style={{ flexDirection: "row", gap: 12 }}>
            <View onLayout={(event) => measure(event.nativeEvent.layout.width)} style={{ minWidth: labelWidth, maxWidth: "50%" }}>
              <T size="xs" tone="muted">
                {item.label}
              </T>
            </View>
            <T size="xs" tabular selectable style={{ flex: 1, minWidth: 0 }}>
              {String(item.value)}
            </T>
          </View>
        ))}
      </View>
    </View>
  );
}
