// Ported from frontend/src/pages/job/advanced/agent/ReasoningBlock.tsx (keep in step with the web).
import { Brain, ChevronDown, LoaderCircle } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { thoughtLabel } from "@/shared/pages/job/advanced/agent/status";
import { Spin, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

/**
 * The Agent's thoughts, folded: "Thinking…" with a spinner while they stream (the last part of a
 * running turn), then how long that took, "Thought for 4s", timed here; "Thought" for one seen only
 * finished, from the history. Open while streaming and closed once done; the owner can open or close
 * it either way.
 */
export function ReasoningBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const t = useTokens();
  const started = useRef<number | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  // As the web's <details open={streaming}>: it follows `streaming`, and a tap toggles it meanwhile.
  const [open, setOpen] = useState(streaming);
  useEffect(() => {
    setOpen(streaming);
    if (streaming) started.current ??= performance.now();
    else if (started.current !== null) setSeconds((performance.now() - started.current) / 1000);
  }, [streaming]);
  return (
    <View style={{ borderRadius: 8, borderWidth: 1, borderColor: t.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          borderRadius: 8,
          paddingHorizontal: 8,
          paddingVertical: 6,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        <Brain size={14} color={t.muted} />
        <T size="xs" tone="muted" style={{ flex: 1 }}>
          {streaming ? "Thinking…" : thoughtLabel(seconds)}
        </T>
        {streaming ? (
          <Spin icon={LoaderCircle} size={12} color={t.muted} />
        ) : (
          <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
            <ChevronDown size={12} color={t.muted} />
          </View>
        )}
      </Pressable>
      {open ? (
        <T size="xs" tone="muted" selectable style={{ borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: 8, paddingVertical: 6 }}>
          {text}
        </T>
      ) : null}
    </View>
  );
}
