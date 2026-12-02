// Ported from frontend/src/pages/job/advanced/agent/AgentCursor.tsx (keep in step with the web).
import { useContext, useEffect, useRef, useState } from "react";
import { Animated, Easing, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { PresenceContext, usePresence, type PresenceState } from "@/shared/pages/job/advanced/agent/presence";
import type { PresenceTarget } from "@/shared/pages/job/advanced/agent/touched";
import { useReducedMotion } from "@/ui/components";
import { useTokens } from "@/ui/theme";

// What the cursor reads of the presence store, each on its own so that a flash doesn't draw it again.
const statusOf = (state: PresenceState) => state.status;
const labelOf = (state: PresenceState) => state.label;
const targetOf = (state: PresenceState) => state.target;

// Below the ruler, where the cursor waits before the Agent has touched anything.
const FIRST_ROW_PX = 32;

/**
 * The Agent's cursor on the Timeline (ADR 0029): an arrow and a pill naming the Agent Provider
 * ("thinking…" between tool calls), gliding to the item the Agent last changed. Laid over the tracks
 * (inside their scrolled content, so it scrolls with them), at its target's time `pps` points a
 * second from the labels' column, and at the top of the item's row as drawn. Nothing while idle.
 *
 * The web finds the row in the DOM (`[data-agent-id]`, else the Video Track); a phone has none, so
 * the Timeline says where: `rowTop` gives the top of the row drawing `target` (its id, or the Video
 * Track's for a Segment or Transition), in points from the top of the content, null when it isn't
 * drawn; `left` is the labels' column's width (the web's --track-label), 0 by default.
 */
export function AgentCursor({ pps, left = 0, rowTop }: { pps: number; left?: number; rowTop?: (target: PresenceTarget) => number | null }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const store = useContext(PresenceContext);
  const status = usePresence(statusOf, "idle");
  const label = usePresence(labelOf, "");
  const target = usePresence(targetOf, null);
  const x = (target?.time ?? 0) * pps;
  const top = useRef(FIRST_ROW_PX);
  if (target) top.current = rowTop?.(target) ?? top.current;

  // It glides to its place (180 ms ease-out), or jumps with reduced motion.
  const position = useState(() => new Animated.ValueXY({ x, y: top.current }))[0];
  useEffect(() => {
    const to = { x, y: top.current };
    if (reduced) position.setValue(to);
    else Animated.timing(position, { toValue: to, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [x, target, status, reduced, position]);

  // agent-float (2.4 s, 1 px across and 3 px up and back) and agent-tap (1.2 s, a tilt of 8°).
  const float = useState(() => new Animated.Value(0))[0];
  const tap = useState(() => new Animated.Value(0))[0];
  const idle = !store || status === "idle";
  useEffect(() => {
    if (idle || reduced) return;
    const wave = (value: Animated.Value, ms: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(value, { toValue: 1, duration: ms / 2, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(value, { toValue: 0, duration: ms / 2, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ]),
      );
    const floating = wave(float, 2400);
    const tapping = wave(tap, 1200);
    floating.start();
    tapping.start();
    return () => {
      floating.stop();
      tapping.stop();
    };
  }, [idle, reduced, float, tap]);

  if (idle) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", top: 0, left, zIndex: 20, transform: position.getTranslateTransform() }}
    >
      <Animated.View
        style={{
          transform: [{ translateX: float.interpolate({ inputRange: [0, 1], outputRange: [0, 1] }) }, { translateY: float.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) }],
        }}
      >
        <Animated.View
          style={{
            width: 12,
            height: 14,
            transformOrigin: "1px 1px",
            transform: [{ translateX: -1 }, { translateY: -4 }, { rotate: tap.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "-8deg"] }) }],
          }}
        >
          <Svg width={12} height={14} viewBox="0 0 12 14">
            <Path d="M1 1 L11 7 L6 8 L4 13 Z" fill={t.accent} stroke={t.bg} strokeWidth={1} strokeLinejoin="round" />
          </Svg>
        </Animated.View>
        <View
          style={{
            marginLeft: 10,
            marginTop: -4,
            alignSelf: "flex-start",
            borderRadius: 999,
            backgroundColor: t.accent,
            paddingHorizontal: 6,
            paddingVertical: 2,
            shadowColor: t.accentEnd,
            shadowOpacity: 0.45,
            shadowRadius: 9,
            shadowOffset: { width: 0, height: 3 },
            elevation: 3,
          }}
        >
          <Animated.Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 13, fontWeight: "500", color: t.onAccent }}>
            {status === "thinking" ? `${label} · thinking…` : label}
          </Animated.Text>
        </View>
      </Animated.View>
    </Animated.View>
  );
}
