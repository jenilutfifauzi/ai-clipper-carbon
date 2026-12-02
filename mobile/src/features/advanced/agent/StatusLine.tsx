// Ported from frontend/src/pages/job/advanced/agent/StatusLine.tsx (keep in step with the web).
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Text, View } from "react-native";

import { TYPE, T, useReducedMotion } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { ThinkingOrb } from "./ThinkingOrb";

// The lighter band's width, as a share of the label (the web's gradient runs 35%–65%).
const BAND = 0.3;
const SWEEP_MS = 2000;

/**
 * What the Agent is doing while its turn runs, Claude Code style: the thinking orb turning, the
 * label (agentStatus) with a lighter band sweeping it, and how long the turn has run, from its second
 * second. The label is announced as it changes; the time is not. With reduced motion the orb stands
 * still and the label is plain.
 */
export function StatusLine({ label }: { label: string }) {
  const started = useRef<number | null>(null);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    started.current ??= performance.now();
    const tick = setInterval(() => setSeconds(Math.floor((performance.now() - started.current!) / 1000)), 1000);
    return () => clearInterval(tick);
  }, []);

  return (
    <View accessibilityRole="text" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
      <ThinkingOrb size={18} style={{ flexShrink: 0 }} />
      <Shimmer label={label} />
      {seconds >= 1 ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <T size="xs" tone="muted" tabular>
            ({elapsed(seconds)})
          </T>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The label in the muted colour, a band of the text colour sweeping across it (the web's shimmer).
 * Drawn as the label again, in the text colour, seen through a window that moves over it.
 */
function Shimmer({ label }: { label: string }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const sweep = useState(() => new Animated.Value(0))[0];

  useEffect(() => {
    if (reduced || width === 0) return;
    sweep.setValue(0);
    const loop = Animated.loop(Animated.timing(sweep, { toValue: 1, duration: SWEEP_MS, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [reduced, width, sweep]);

  const band = width * BAND;
  const x = sweep.interpolate({ inputRange: [0, 1], outputRange: [-band, width] });
  const back = sweep.interpolate({ inputRange: [0, 1], outputRange: [band, -width] });
  return (
    <View style={{ flexShrink: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Text numberOfLines={1} style={[TYPE.sm, { color: t.muted }]}>
        {label}
      </Text>
      {!reduced && width > 0 ? (
        <Animated.View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: band, overflow: "hidden", transform: [{ translateX: x }] }}>
          <Animated.Text numberOfLines={1} style={[TYPE.sm, { color: t.text, width, opacity: 0.85, transform: [{ translateX: back }] }]}>
            {label}
          </Animated.Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

// "12s", or from a minute on "1m 05s".
function elapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}
