import * as Clipboard from "expo-clipboard";
import { Check, Copy, Loader2, X, type LucideIcon } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";

import { Button, glass, Sheet, Spin, T, useReducedMotion } from "./components";
import { RADIUS, TAP, useTokens } from "./theme";

// Copies `text` to the clipboard, and says so for a moment (CopyButton.tsx). `look` "icon" is a
// round icon button for dense lists (`label` is then its accessible name).
export function CopyButton({ text, label, look = "label" }: { text: string; label: string; look?: "label" | "icon" }) {
  const t = useTokens();
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      setCopied(await Clipboard.setStringAsync(text));
    } catch {
      setCopied(false);
    }
  }
  const icon = copied ? <Check size={16} color={t.success} /> : <Copy size={16} color={look === "icon" ? t.muted : t.text} />;
  const said = copied === null ? label : copied ? "Copied" : "Copy failed";
  if (look === "icon") {
    return (
      <Button variant="ghost" size="icon" onPress={() => void copy()} disabled={!text} accessibilityLabel={copied === null ? label : said} style={{ marginVertical: -12, marginRight: -12 }}>
        {icon}
      </Button>
    );
  }
  return (
    <Button size="sm" onPress={() => void copy()} disabled={!text} accessibilityLabel={said}>
      {icon}
      <T size="sm" weight="500">
        {said}
      </T>
    </Button>
  );
}

// A predicted score out of 100 as a ring filled that far, with the number inside (ScoreRing.tsx).
export function ScoreRing({ score, size = 40, track, color, textColor, fontSize = 13 }: { score: number; size?: number; track?: string; color?: string; textColor?: string; fontSize?: number }) {
  const t = useTokens();
  const stroke = 3;
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const filled = (Math.min(100, Math.max(0, score)) / 100) * length;
  return (
    <View accessibilityRole="image" accessibilityLabel={`Score ${score} out of 100`} style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute", transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} stroke={track ?? t.fill} />
        <Circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${filled} ${length}`} stroke={color ?? t.accent} />
      </Svg>
      <T weight="600" tabular style={{ fontSize, lineHeight: fontSize, color: textColor ?? t.text }}>
        {score}
      </T>
    </View>
  );
}

export type MenuItem = {
  label: string;
  hint?: string;
  icon?: LucideIcon;
  checked?: boolean;
  danger?: boolean;
  onPress: () => void;
};

// The web's popover menus, as a phone shows a menu: a sheet of its items rising from the bottom.
// `header` goes above the items (the Render menu's size estimate); `null` items draw a divider.
export function MenuSheet({ open, onClose, title, header, items }: { open: boolean; onClose: () => void; title?: string; header?: ReactNode; items: (MenuItem | null)[] }) {
  const t = useTokens();
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {header}
      {items.map((item, i) =>
        item === null ? (
          <View key={`divider-${i}`} style={{ height: 1, backgroundColor: t.border, marginVertical: 4, marginHorizontal: 8 }} />
        ) : (
          <Pressable
            key={item.label}
            accessibilityRole={item.checked === undefined ? "menuitem" : "radio"}
            accessibilityState={item.checked === undefined ? undefined : { checked: item.checked }}
            onPress={() => {
              onClose();
              item.onPress();
            }}
            style={({ pressed }) => ({ minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: pressed ? t.fill : "transparent" })}
          >
            {item.checked !== undefined ? (
              <View style={{ width: 16 }}>{item.checked ? <Check size={16} color={t.accentText} /> : null}</View>
            ) : item.icon ? (
              <item.icon size={16} color={item.danger ? t.danger : t.muted} />
            ) : null}
            <T tone={item.danger ? "danger" : "text"} numberOfLines={1} style={{ flex: 1 }}>
              {item.label}
            </T>
            {item.hint ? (
              <T size="xs" tone="muted">
                {item.hint}
              </T>
            ) : null}
          </Pressable>
        ),
      )}
    </Sheet>
  );
}

export interface Notice {
  // A new one for each notice, so that each stays its full time.
  id: number;
  text: string;
  action?: ReactNode;
  // Something under way: it stays, with a spinner, until the next notice.
  busy?: boolean;
}

const SHOW_MS = 8000;

// A short notice at the bottom of the screen (ChangeNotice.tsx): another editor changed this clip,
// or something the app is doing, or has done.
export function ChangeNotice({ notice, onClose }: { notice: Notice | null; onClose: () => void }) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!notice) return;
    rise.setValue(reduced ? 1 : 0);
    Animated.timing(rise, { toValue: 1, duration: 220, easing: Easing.bezier(0.32, 0.72, 0, 1), useNativeDriver: true }).start();
    if (notice.busy) return;
    const timer = setTimeout(onClose, SHOW_MS);
    return () => clearTimeout(timer);
  }, [notice, onClose, reduced, rise]);
  if (!notice) return null;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: insets.bottom + 80, alignItems: "center", paddingHorizontal: 16 }}>
      <Animated.View
        accessibilityLiveRegion="polite"
        style={[
          glass(t),
          {
            backgroundColor: t.dialog,
            maxWidth: 448,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            borderRadius: RADIUS.panel,
            paddingVertical: 8,
            paddingRight: 8,
            paddingLeft: 16,
            opacity: rise,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
          },
        ]}
      >
        {notice.busy ? <Spin icon={Loader2} color={t.text} /> : null}
        <T size="sm" style={{ flexShrink: 1 }}>
          {notice.text}
        </T>
        {notice.action}
        <Button variant="ghost" size="icon" onPress={onClose} accessibilityLabel="Close">
          <X size={16} color={t.muted} />
        </Button>
      </Animated.View>
    </View>
  );
}
