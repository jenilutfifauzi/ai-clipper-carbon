// Ported from frontend/src/pages/job/editor/HookShapePicker.tsx (keep in step with the web).
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Svg, { G, Rect } from "react-native-svg";

import type { HookAlign, HookShape, HookStyle } from "@/shared/api";
import { T } from "@/ui/components";
import { cardLook, FieldLabel } from "@/ui/fields";
import { useTokens } from "@/ui/theme";

const SHAPES: { value: HookShape; label: string }[] = [
  { value: "block", label: "Block" },
  { value: "strips", label: "Strips" },
  { value: "none", label: "No box" },
];

// A thumbnail's lines, as shares of its text's width: a hook of two lines, the second shorter.
const LINES = [1, 0.68];

/**
 * The hook's Shape, as radio cards each showing a small hook drawn in the style's colours and
 * alignment over a stand-in for the video.
 */
export function HookShapePicker({
  style,
  onChange,
  marker,
}: {
  style: HookStyle;
  onChange: (shape: HookShape) => void;
  marker?: ReactNode;
}) {
  const t = useTokens();
  return (
    <View style={{ minWidth: 0, gap: 6 }}>
      <View style={{ marginBottom: 6 }}>
        <FieldLabel marker={marker}>Shape</FieldLabel>
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel="Shape" style={{ flexDirection: "row", gap: 8 }}>
        {SHAPES.map((shape) => {
          const picked = style.shape === shape.value;
          return (
            <Pressable
              key={shape.value}
              accessibilityRole="radio"
              accessibilityLabel={shape.label}
              accessibilityState={{ checked: picked }}
              onPress={() => onChange(shape.value)}
              style={({ pressed }) => [{ flex: 1, minWidth: 0, gap: 6 }, cardLook(t, picked, pressed)]}
            >
              <Thumbnail shape={shape.value} style={style} />
              <T size="sm" weight="500" style={{ textAlign: "center" }}>
                {shape.label}
              </T>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Thumbnail({ shape, style }: { shape: HookShape; style: HookStyle }) {
  const width = 96;
  const height = 56;
  const text = 56;
  const bar = 5;
  const pitch = shape === "strips" ? 13 : 10;
  const left = (width - text) / 2;
  const x = (share: number, align: HookAlign) => (align === "left" ? left : (width - text * share) / 2);
  const top = (height - pitch * (LINES.length - 1) - bar) / 2;
  const box = style.box_opacity > 0;
  return (
    <View style={{ width: "100%", aspectRatio: width / height, borderRadius: 7, overflow: "hidden" }}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`}>
        <Rect width={width} height={height} fill="#3a3a3c" />
        <Rect y={height * 0.62} width={width} height={height * 0.38} fill="#4a4a4e" />
        {box && shape === "block" ? (
          <Rect
            x={left - 7}
            y={top - 7}
            width={text + 14}
            height={pitch + bar + 14}
            rx={Math.min(style.radius / 8, 8)}
            fill={style.box_colour}
            fillOpacity={style.box_opacity}
          />
        ) : null}
        {LINES.map((share, i) => (
          <G key={i}>
            {box && shape === "strips" ? (
              <Rect
                x={x(share, style.align) - 4}
                y={top + i * pitch - 3.5}
                width={text * share + 8}
                height={bar + 7}
                rx={Math.min(style.radius / 8, 3)}
                fill={style.box_colour}
                fillOpacity={style.box_opacity}
              />
            ) : null}
            <Rect x={x(share, style.align)} y={top + i * pitch} width={text * share} height={bar} rx={bar / 2} fill={style.colour} />
          </G>
        ))}
      </Svg>
    </View>
  );
}
