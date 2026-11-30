// Ported from frontend/src/pages/job/editor/WatermarkPanel.tsx (keep in step with the web).
import { useState } from "react";
import { TextInput, View } from "react-native";

import type { Aspect, FontInfo, StyleValue, WatermarkKind, WatermarkPosition } from "@/shared/api";
import { aspectParts } from "@/shared/pages/job/editor/canvas";
import type { StyleControls } from "@/shared/pages/job/editor/useStyleDraft";
import { Button, T, TYPE } from "@/ui/components";
import { AnchorGrid, ColorField, FieldGrid, FieldLabel, Full, SegmentedField, Slider, SwitchField } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { FacePicker } from "./FacePicker";
import { LogoPicker } from "./LogoPicker";
import { StyleMarker } from "./StyleFields";

const KINDS: readonly { value: WatermarkKind; label: string }[] = [
  { value: "none", label: "Off" },
  { value: "text", label: "Text" },
  { value: "logo", label: "Logo" },
];

// In rows, from the top-left corner, as AnchorGrid lays them out.
const ANCHORS: readonly { value: Exclude<WatermarkPosition, "custom">; label: string }[] = [
  { value: "top_left", label: "Top left" },
  { value: "top", label: "Top" },
  { value: "top_right", label: "Top right" },
  { value: "left", label: "Left" },
  { value: "middle", label: "Middle" },
  { value: "right", label: "Right" },
  { value: "bottom_left", label: "Bottom left" },
  { value: "bottom", label: "Bottom" },
  { value: "bottom_right", label: "Bottom right" },
];

/**
 * The Watermark: off, a line of text or one of the Logos, then where it sits (one of nine places,
 * or anywhere it is dragged on the preview), how large and how opaque it is.
 */
export function WatermarkPanel({ style, fonts, aspect = "9:16" }: { style: StyleControls; fonts: FontInfo[] | null; aspect?: Aspect }) {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  const watermark = style.watermark;
  const set = (field: string, value: StyleValue) => style.set("watermark", field, value);
  const marker = (field: string, label: string) => <StyleMarker style={style} part="watermark" field={field} label={label} />;
  const custom = watermark.position === "custom";

  return (
    <View style={{ gap: 24 }}>
      <SegmentedField legend="Watermark" options={KINDS} value={watermark.kind} onChange={(v) => set("kind", v)} marker={marker("kind", "watermark")} maxWidth={320} />

      {watermark.kind === "none" ? (
        <T size="sm" tone="muted">
          Mark every clip with your name or logo: pick Text or Logo, then save it into a preset.
        </T>
      ) : null}

      {watermark.kind === "text" ? (
        <View style={{ gap: 12 }}>
          <T weight="600" role="header">
            Text
          </T>
          <View style={{ minWidth: 0, gap: 4 }}>
            <FieldLabel marker={marker("text", "watermark text")}>Words</FieldLabel>
            <TextInput
              accessibilityLabel="Words"
              value={watermark.text}
              maxLength={60}
              placeholder="@yourchannel"
              placeholderTextColor={t.muted}
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              spellCheck={false}
              selectionColor={t.accent}
              cursorColor={t.accent}
              onChangeText={(text) => set("text", text)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              style={[
                TYPE.base,
                {
                  minHeight: 40,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: focused ? t.focus : t.border,
                  backgroundColor: t.fill,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  color: t.text,
                },
              ]}
            />
          </View>
          <FieldGrid>
            <Full>
              <FacePicker value={watermark.font} fonts={fonts} onChange={(v) => set("font", v)} marker={marker("font", "watermark font")} />
            </Full>
            <ColorField label="Colour" value={watermark.colour} onChange={(v) => set("colour", v)} marker={marker("colour", "watermark colour")} />
          </FieldGrid>
          <SwitchField
            checked={watermark.outline}
            onChange={(v) => set("outline", v)}
            label="Thin outline, to read on any shot"
            marker={marker("outline", "watermark outline")}
          />
        </View>
      ) : null}

      {watermark.kind === "logo" ? <LogoPicker value={watermark.logo} onChange={(v) => set("logo", v)} marker={marker("logo", "logo")} /> : null}

      {watermark.kind !== "none" ? (
        <View style={{ gap: 12 }}>
          <T weight="600" role="header">
            Where and how large
          </T>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", columnGap: 24, rowGap: 12 }}>
            <AnchorGrid
              frame={aspectParts(aspect)}
              legend="Place"
              options={ANCHORS}
              value={custom ? null : (watermark.position as Exclude<WatermarkPosition, "custom">)}
              onChange={(v) => set("position", v)}
              marker={marker("position", "watermark place")}
            />
            <View style={{ minWidth: 192, flex: 1, gap: 12 }}>
              <T size="sm" tone="muted">
                {custom ? "Placed where you dragged it on the preview." : "Or drag it on the preview to place it anywhere."}
              </T>
              {custom ? (
                <Button size="xs" variant="ghost" style={{ alignSelf: "flex-start" }} onPress={() => set("position", "top_right")}>
                  Snap back to a corner
                </Button>
              ) : null}
              <Slider
                label="Size"
                value={watermark.size}
                min={24}
                max={480}
                format={(v) => `${v} px`}
                onChange={(v) => set("size", v)}
                marker={marker("size", "watermark size")}
              />
              <Slider
                label="Opacity"
                value={watermark.opacity}
                min={0.05}
                max={1}
                step={0.05}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) => set("opacity", v)}
                marker={marker("opacity", "watermark opacity")}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
