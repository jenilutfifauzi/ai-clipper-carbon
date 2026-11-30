import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import type { Playback } from "@/shared/pages/job/editor/playback";
import { FLOOR_DB, heldPeak, type Meter, type MeterSide } from "@/shared/pages/job/advanced/ballistics";
import { MeterFeed } from "@/shared/pages/job/advanced/meterFeed";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

// Ported from frontend/src/pages/job/advanced/Meters.tsx. The bars follow the same MeterFeed and
// ballistics, but what they read is the preview's master bus, which a phone hasn't (expo-video plays
// each panel's sound itself; no Web Audio): busPeaks reads silence there, so the bars stay down while
// it plays, and the sheet says so rather than showing made-up levels.

// The ruler's numbers, in dB: every 6 to −24, every 12 below, where the odd dB matters less.
const RULER = [0, -6, -12, -18, -24, -36, -48, -60];
// Marks dropped from a short ruler, where they would crowd the top.
const MINOR = new Set([-6, -18]);
// The bars' height in a phone's sheet, where nothing else gives them one.
const BARS_HEIGHT = 192;

// How far up its bar `db` is, from 0 at FLOOR_DB to 1 at 0 dBFS.
const height = (db: number) => (db - FLOOR_DB) / -FLOOR_DB;

// A level as the ruler and the held peak show it, with a true minus sign.
const decibelText = (db: number) => (db < 0 ? `−${-db}` : `${db}`);

/**
 * The Meters (GLOSSARY.md): the preview's peak level, left and right, from −60 to 0 dB, while it
 * plays, with each side's held peak as a line, the louder held peak in whole dB under the bars, and a
 * clip light that stays red once a sample reached 0 dBFS, until it is tapped. The bars move natively
 * (Animated values set on each frame by MeterFeed); only the number and the light re-render.
 * `barsHeight` (a phone's addition) is how tall the bars are.
 */
export function Meters({ playback, barsHeight = BARS_HEIGHT, style }: { playback: Playback; barsHeight?: number; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const feed = useRef<MeterFeed | null>(null);
  const [clipped, setClipped] = useState(false);
  const [peak, setPeak] = useState<number | null>(null);
  // Each side's level and held peak, 0 to 1 up its bar, and whether its held line shows.
  const [sides] = useState(() =>
    [0, 1].map(() => ({ level: new Animated.Value(0), held: new Animated.Value(0), shown: new Animated.Value(0) })),
  );

  useEffect(() => {
    const paint = (side: MeterSide, i: number) => {
      sides[i].level.setValue(height(side.level) * barsHeight);
      // Kept inside the bar at the top.
      sides[i].held.setValue(height(side.held) * barsHeight - height(side.held) * 2);
      sides[i].shown.setValue(side.held > FLOOR_DB ? 1 : 0);
    };
    const draw = (meter: Meter) => {
      [meter.left, meter.right].forEach(paint);
      setClipped(meter.clipped);
      setPeak(heldPeak(meter));
    };
    const made = new MeterFeed(playback, draw);
    feed.current = made;
    draw(made.meter);
    return made.start();
  }, [playback, sides, barsHeight]);

  const light = clipped ? "Clipped: a sample reached 0 dBFS. Tap to clear" : "Clip light: turns red when a sample reaches 0 dBFS";
  const short = barsHeight < 256;
  const small = { fontSize: 10, lineHeight: 10, color: t.muted, fontVariant: ["tabular-nums" as const] };

  return (
    <View style={[{ gap: 12 }, style]}>
      <View
        accessibilityLabel="Meters: the preview's peak level, left and right"
        style={{ alignSelf: "center", flexDirection: "row", gap: 4, paddingHorizontal: 10, paddingVertical: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, backgroundColor: t.surface }}
      >
        {/* The ruler's column. */}
        <View style={{ width: 24, gap: 6 }}>
          <View style={{ height: 20 }} />
          <View style={{ height: barsHeight, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }}>
            {RULER.filter((db) => !(short && MINOR.has(db))).map((db) => (
              <View
                key={db}
                style={{
                  position: "absolute",
                  right: 0,
                  // Held inside the ruler at both ends: 0 hangs from the top and −60 sits on the foot.
                  top: (1 - height(db)) * barsHeight - (1 - height(db)) * 10,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 2,
                }}
              >
                <Text style={small}>{decibelText(db)}</Text>
                <View style={{ height: StyleSheet.hairlineWidth * 2, width: 4, backgroundColor: t.border }} />
              </View>
            ))}
          </View>
          <Text style={[small, { textAlign: "right" }]}>dB</Text>
        </View>
        {/* The bars' column, the clip light over them and the held peak under them. */}
        <View style={{ width: 24, gap: 6 }}>
          <Pressable
            onPress={() => feed.current?.clearClip()}
            accessibilityRole="button"
            accessibilityLabel={light}
            hitSlop={12}
            style={{ height: 20, justifyContent: "center" }}
          >
            <View style={{ height: 6, borderRadius: 3, backgroundColor: clipped ? t.danger : t.fill }} />
          </Pressable>
          <View style={{ height: barsHeight, flexDirection: "row", gap: 4 }}>
            {sides.map((side, i) => (
              <View key={i} style={{ flex: 1, overflow: "hidden", borderRadius: 2, backgroundColor: t.fill }}>
                <Animated.View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: side.level, overflow: "hidden" }}>
                  {/* Green to −12 dB, orange to −3 dB, red above: the bar shows as much of it as its level. */}
                  <LinearGradient
                    colors={[t.success, t.success, t.accent, t.accent, t.danger, t.danger]}
                    locations={[0, 0.8, 0.8, 0.95, 0.95, 1]}
                    start={{ x: 0, y: 1 }}
                    end={{ x: 0, y: 0 }}
                    style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: barsHeight }}
                  />
                </Animated.View>
                <Animated.View style={{ position: "absolute", left: 0, right: 0, height: 2, bottom: side.held, opacity: side.shown, backgroundColor: t.text }} />
              </View>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 4 }}>
            <Text style={[small, { flex: 1, textAlign: "center", fontWeight: "600" }]}>L</Text>
            <Text style={[small, { flex: 1, textAlign: "center", fontWeight: "600" }]}>R</Text>
          </View>
          <View accessibilityLabel="The held peak, in dB" style={{ borderRadius: 6, backgroundColor: t.fill, paddingVertical: 2 }}>
            <Text style={{ fontSize: 10, lineHeight: 16, textAlign: "center", fontVariant: ["tabular-nums"], color: clipped ? t.danger : t.text }}>
              {peak === null ? "–" : decibelText(peak)}
            </Text>
          </View>
        </View>
      </View>
      <T size="sm" tone="muted">
        The preview's peak level, left and right. The render is normalized to −14 LUFS afterwards, so its level will differ. The phone's preview isn't measured yet, so the bars stay down.
      </T>
    </View>
  );
}
