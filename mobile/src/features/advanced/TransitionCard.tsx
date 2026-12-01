// Ported from frontend/src/pages/job/advanced/TransitionCard.tsx (keep in step with the web).
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Polygon, Rect, Stop } from "react-native-svg";

import type { TransitionKind } from "@/shared/api";
import { TRANSITIONS, type LayerLook } from "@/shared/pages/job/editor/transitions";
import { raised, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { layerStyle } from "@/features/editor/transitionStyle";

// The moment a card rests at, where mid-way reads badly: before a dip's or a crop's middle, which is
// all colour, and before a Spin's, where its one turn has both pictures upside down rather than turning.
const CARD_MOMENTS: Partial<Record<TransitionKind, number>> = { fadeblack: 0.3, fadewhite: 0.3, circlecrop: 0.3, rectcrop: 0.3, spin: 0.35 };
const restingAt = (kind: TransitionKind) => CARD_MOMENTS[kind] ?? 0.5;

// The kind's look `progress` of the way through, as the preview draws it: the only call to `look` here.
const cardLook = (kind: TransitionKind) => (progress: number) => TRANSITIONS[kind].look(progress);

// The sample pictures, drawn in SVG (the web's CSS gradients): a cool one with a round figure going
// out, a warm striped one coming in.
function Outgoing({ width, height }: { width: number; height: number }) {
  // `circle at 38% 46%`, 17% of the way to the farthest corner.
  const r = 0.17 * Math.hypot(0.62 * width, 0.54 * height);
  return (
    <Svg width={width} height={height}>
      <Defs>
        {/* 165deg: from just right of the top to just left of the bottom. */}
        <LinearGradient id="out" x1="0.37" y1="0" x2="0.63" y2="1">
          <Stop offset="0" stopColor="#4f8df5" />
          <Stop offset="1" stopColor="#1d3a8a" />
        </LinearGradient>
      </Defs>
      <Rect width={width} height={height} fill="url(#out)" />
      <Circle cx={0.38 * width} cy={0.46 * height} r={r} fill="#eef4ff" />
    </Svg>
  );
}

function Incoming({ width, height }: { width: number; height: number }) {
  // repeating-linear-gradient(135deg, #f7b538 0 10%, #e4572e 10% 20%): ten bands across x + y.
  const band = (width + height) / 10;
  return (
    <Svg width={width} height={height}>
      {Array.from({ length: 10 }, (_, k) => {
        const a = k * band;
        const b = a + band;
        return <Polygon key={k} points={`${a},0 ${b},0 ${b - height},${height} ${a - height},${height}`} fill={k % 2 ? "#e4572e" : "#f7b538"} />;
      })}
    </Svg>
  );
}

// One sample layer, as its look styles it.
function Layer({ look, size, children }: { look: LayerLook; size: { width: number; height: number }; children?: ReactNode }) {
  const { clip, inner } = layerStyle(look, size);
  return (
    <View pointerEvents="none" style={clip}>
      <View style={inner}>{children}</View>
    </View>
  );
}

/**
 * A Transition kind's card in the Transitions tab: the two sample pictures held part-way through the
 * kind by its look. Applied by a tap; disabled where the Clip has no cut. (The web's hover loop is a
 * mouse's and its drag onto a join a desktop's: neither is on the phone, as on the web's phone.)
 */
export function TransitionCard({ kind, current, disabled, onPick }: { kind: TransitionKind; current: boolean; disabled: boolean; onPick: () => void }) {
  const t = useTokens();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const resting = cardLook(kind)(restingAt(kind));
  const label = TRANSITIONS[kind].label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: current, disabled }}
      disabled={disabled}
      onPress={onPick}
      style={({ pressed }) => [
        raised(t),
        { gap: 6, borderRadius: 10, padding: 6, opacity: disabled ? 0.5 : 1 },
        pressed && { backgroundColor: t.fill },
        current && { borderWidth: 2, borderColor: t.accent, padding: 5 },
      ]}
    >
      {/* Through black where a kind goes through it (Iris, Box). */}
      <View
        onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
        style={{ aspectRatio: 16 / 9, width: "100%", overflow: "hidden", borderRadius: 6, backgroundColor: "#000" }}
      >
        {size ? (
          <>
            <Layer look={resting.incoming} size={size}>
              <Incoming {...size} />
            </Layer>
            <Layer look={resting.outgoing} size={size}>
              <Outgoing {...size} />
            </Layer>
            <Layer look={resting.veil} size={size} />
          </>
        ) : null}
      </View>
      <T size="xs" weight="500" numberOfLines={1} style={{ paddingHorizontal: 2 }}>
        {label}
      </T>
    </Pressable>
  );
}
