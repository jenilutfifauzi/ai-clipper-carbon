// Ported from frontend/src/pages/job/advanced/agent/ThinkingOrb.tsx (keep in step with the web).
import { useEffect, useState } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { ORB_SPEED, orbFrame } from "@/shared/pages/job/advanced/agent/orb";
import { useReducedMotion } from "@/ui/components";
import { useTokens } from "@/ui/theme";

// The frame shown, still, to an owner who asked for less motion.
const STILL_T = 0.6;
// The orb turns at about 30 frames a second: each frame is a render of its ~80 dots.
const FRAME_MS = 33;

/**
 * The thinking orb (orb.ts) drawn in SVG `size` px square, in the app's orange: each dot's opacity
 * follows its depth, the nearest strongest. It turns for as long as it is shown; with reduced motion
 * it is one still frame. Decoration: hidden from accessibility, the status or button it sits in says
 * what is going on. (`className` is `style` here.)
 */
export function ThinkingOrb({ size = 20, style }: { size?: number; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [time, setTime] = useState(STILL_T);

  useEffect(() => {
    if (reduced) {
      setTime(STILL_T);
      return;
    }
    let frame = 0;
    let last = 0;
    const loop = (now: number) => {
      if (now - last >= FRAME_MS) {
        last = now;
        setTime((performance.now() / 1000) * ORB_SPEED);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [reduced]);

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[{ width: size, height: size }, style]}>
      <Svg width={size} height={size}>
        {orbFrame(size, time).map((dot, index) => (
          <Circle key={index} cx={dot.x} cy={dot.y} r={dot.r} fill={t.accent} opacity={0.25 + 0.75 * (1 - dot.ink)} />
        ))}
      </Svg>
    </View>
  );
}
