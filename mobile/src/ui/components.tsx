import { LinearGradient } from "expo-linear-gradient";
import { AlertCircle, CheckCircle2, ChevronDown, CirclePause, Clock, Hourglass, Loader2, Check, type LucideIcon } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";

import type { JobStatus } from "@/shared/api";
import { RADIUS, TAP, useTokens, type Tokens, hitSlopFor } from "./theme";

// The web's components (frontend/src/components) drawn natively: same tokens, sizes and copy.

// Whether motion is welcome (prefers-reduced-motion).
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => subscription.remove();
  }, []);
  return reduced;
}

// The web's spring for things that slide (--ease-spring, damping 0.72).
const SPRING = { damping: 18, stiffness: 180, mass: 1, useNativeDriver: true } as const;

/* ---------------------------------------------------------------- text */

// Type sizes of the Tailwind scale the web uses (text-sm, text-base, text-lg, text-2xl, ...).
export const TYPE = {
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 24 },
  lg: { fontSize: 18, lineHeight: 28 },
  xl: { fontSize: 20, lineHeight: 28 },
  "2xl": { fontSize: 24, lineHeight: 32 },
  "3xl": { fontSize: 30, lineHeight: 36 },
} as const;

type TextProps = {
  children?: ReactNode;
  size?: keyof typeof TYPE;
  weight?: "400" | "500" | "600" | "700";
  tone?: "text" | "muted" | "accent" | "danger" | "success" | "waiting" | "onAccent";
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  tabular?: boolean;
  role?: "header" | "alert" | "text";
  selectable?: boolean;
};

export function T({ children, size = "base", weight = "400", tone = "text", style, numberOfLines, tabular, role, selectable }: TextProps) {
  const t = useTokens();
  const color = {
    text: t.text,
    muted: t.muted,
    accent: t.accentText,
    danger: t.danger,
    success: t.success,
    waiting: t.waiting,
    onAccent: t.onAccent,
  }[tone];
  return (
    <Text
      accessibilityRole={role}
      numberOfLines={numberOfLines}
      selectable={selectable}
      style={[TYPE[size], { color, fontWeight: weight }, tabular && { fontVariant: ["tabular-nums"] }, style]}
    >
      {children}
    </Text>
  );
}

/* ---------------------------------------------------------------- page */

// `color` (an `rgba(r,g,b,a)` of the theme's) at `weight` of its opacity, and at none.
function faded(color: string, weight: number): [string, string] {
  const [r, g, b, a = "1"] = color.replace(/^rgba?\(|\)$/g, "").split(",").map((part) => part.trim());
  return [`rgba(${r},${g},${b},${Number(a) * weight})`, `rgba(${r},${g},${b},0)`];
}

// Orange blobs behind the glass (index.css .blobs): two soft radial gradients, top left and bottom
// right. A background of the view's, which Android draws on the GPU: as an <Svg> they were a bitmap
// of the whole screen, filled on the UI thread each time a page opened and kept by every page open.
export function Blobs() {
  const t = useTokens();
  const { width, height } = useWindowDimensions();
  const vmax = Math.max(width, height) / 100;
  const radius = Math.round(35 * vmax);
  const blob = (x: number, y: number, weight: number) => {
    const [from, to] = faded(t.blob, weight);
    return `radial-gradient(circle ${radius}px at ${Math.round(x)}px ${Math.round(y)}px, ${from}, ${to})`;
  };
  const background = `${blob(13 * vmax, 3 * vmax, 1)}, ${blob(width - 5 * vmax, height + 3 * vmax, 0.75)}`;
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { experimental_backgroundImage: background }]} />;
}

// The glass panel holding one section of a page (Panel.tsx): p-5, rounded-panel.
export function Panel({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  return <View style={[glass(t), { borderRadius: RADIUS.panel, padding: 20 }, style]}>{children}</View>;
}

export function glass(t: Tokens): ViewStyle {
  return {
    backgroundColor: t.surface,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: t.border,
    borderTopColor: t.highlight,
    shadowColor: t.shadow,
    shadowOpacity: 0.35,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 12 },
  };
}

// No `elevation`: Android's shadow shows through a see-through fill, as a box behind what is drawn over it.
export function raised(t: Tokens): ViewStyle {
  return {
    backgroundColor: t.surfaceRaised,
    borderWidth: 1,
    borderColor: t.border,
    shadowColor: t.shadow,
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  };
}

/* ---------------------------------------------------------------- button */

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost" | "solid";
export type ButtonSize = "md" | "sm" | "xs" | "icon" | "icon-sm" | "icon-round";

const SIZES: Record<ButtonSize, ViewStyle> = {
  md: { minHeight: 44, gap: 8, borderRadius: RADIUS.control, paddingHorizontal: 16 },
  sm: { minHeight: 40, gap: 8, borderRadius: RADIUS.control, paddingHorizontal: 12 },
  xs: { minHeight: 36, gap: 6, borderRadius: 10, paddingHorizontal: 8 },
  icon: { width: 44, height: 44, borderRadius: 22 },
  "icon-sm": { width: 28, height: 28, borderRadius: 6 },
  "icon-round": { width: 32, height: 32, borderRadius: 16 },
};

// The button (Button.tsx). Its label is a string or nodes; `icon` goes after the label as on the web,
// `leading` before it. The colour of what's inside is given to icons through `useButtonColor`.
export function Button({
  children,
  onPress,
  variant = "secondary",
  size = "md",
  disabled,
  accessibilityLabel,
  icon: Icon,
  leading: Leading,
  style,
}: {
  children?: ReactNode;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  accessibilityLabel?: string;
  icon?: LucideIcon;
  leading?: LucideIcon;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const scale = useState(() => new Animated.Value(1))[0];
  const press = (to: number) => Animated.timing(scale, { toValue: to, duration: 150, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  const color = { primary: t.onAccent, secondary: t.text, danger: "#ffffff", ghost: t.muted, solid: t.bg }[variant];
  const textSize = size === "sm" || size === "xs" ? TYPE.sm : TYPE.base;
  const iconSize = size === "icon-sm" ? 16 : 18;
  const background: ViewStyle =
    variant === "secondary" ? raised(t) : variant === "danger" ? { backgroundColor: t.danger } : variant === "solid" ? { backgroundColor: t.text } : {};
  return (
    <Animated.View style={[{ transform: [{ scale }] }, disabled && { opacity: 0.5 }, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        onPressIn={() => press(0.97)}
        onPressOut={() => press(1)}
        hitSlop={size === "icon-sm" ? 8 : undefined}
        style={({ pressed }) => [
          styles.button,
          SIZES[size],
          background,
          variant === "primary" && { shadowColor: t.accentEnd, shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: disabled ? 0 : 4 },
          pressed && variant === "ghost" && { backgroundColor: t.fill },
          pressed && variant !== "ghost" && variant !== "primary" && { opacity: 0.9 },
        ]}
      >
        {variant === "primary" ? (
          <LinearGradient colors={[t.accent, t.accentEnd]} style={[StyleSheet.absoluteFill, { borderRadius: SIZES[size].borderRadius }]} />
        ) : null}
        {Leading ? <Leading size={iconSize} color={color} /> : null}
        {typeof children === "string" ? <Text style={[textSize, { color, fontWeight: "500" }]}>{children}</Text> : children}
        {Icon ? <Icon size={iconSize} color={color} /> : null}
      </Pressable>
    </Animated.View>
  );
}

/* ---------------------------------------------------------------- fields */

// The inset field look (the web's INPUT): rounded-control, a hairline edge, the fill, 16 px text.
export function Field({ style, invalid, suffix, ...props }: TextInputProps & { invalid?: boolean; suffix?: string }) {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ justifyContent: "center" }}>
      <TextInput
        placeholderTextColor={t.muted}
        selectionColor={t.accent}
        cursorColor={t.accent}
        {...props}
        onFocus={(event) => {
          setFocused(true);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        style={[
          TYPE.base,
          {
            minHeight: 46,
            borderRadius: RADIUS.control,
            borderWidth: 1,
            borderColor: invalid ? t.danger : focused ? t.focus : t.border,
            backgroundColor: t.fill,
            paddingHorizontal: 14,
            paddingVertical: 10,
            paddingRight: suffix ? 32 : 14,
            color: t.text,
          },
          style,
        ]}
      />
      {suffix ? (
        <Text pointerEvents="none" style={[TYPE.base, { position: "absolute", right: 14, color: t.muted }]}>
          {suffix}
        </Text>
      ) : null}
    </View>
  );
}

export function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <T size="sm" weight="500">
      {children}
      {hint ? <T size="sm" tone="muted">{` ${hint}`}</T> : null}
    </T>
  );
}

// A segmented control (Segmented.tsx): one choice of a few; the raised thumb springs to the choice.
export function Segmented<V extends string>({
  legend,
  options,
  value,
  onChange,
  disabled,
  style,
}: {
  legend?: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const index = Math.max(0, options.findIndex((option) => option.value === value));
  const segment = width > 0 ? (width - 8) / options.length : 0;
  const x = useState(() => new Animated.Value(0))[0];
  useEffect(() => {
    if (reduced) x.setValue(index * segment);
    else Animated.spring(x, { ...SPRING, toValue: index * segment }).start();
  }, [index, segment, reduced, x]);
  return (
    <View style={[{ gap: 6 }, disabled && { opacity: 0.6 }, style]} pointerEvents={disabled ? "none" : "auto"}>
      {legend ? <Label>{legend}</Label> : null}
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={legend}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: "row", borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 4 }}
      >
        {segment > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[raised(t), { position: "absolute", top: 4, bottom: 4, left: 4, width: segment, borderRadius: 10, transform: [{ translateX: x }] }]}
          />
        ) : null}
        {options.map((option) => {
          const checked = option.value === value;
          return (
            <Pressable hitSlop={hitSlopFor(36)}
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ checked }}
              onPress={() => onChange(option.value)}
              style={{ flex: 1, minHeight: 36, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 }}
            >
              <Text numberOfLines={1} style={[TYPE.sm, { fontWeight: "500", color: checked ? t.text : t.muted }]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// An on/off switch (Switch.tsx): a 50×30 track, orange when on, and a white thumb that springs across.
export function Switch({
  checked,
  onChange,
  children,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const x = useState(() => new Animated.Value(checked ? 20 : 0))[0];
  useEffect(() => {
    if (reduced) x.setValue(checked ? 20 : 0);
    else Animated.spring(x, { ...SPRING, toValue: checked ? 20 : 0 }).start();
  }, [checked, reduced, x]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={[{ minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12 }, disabled && { opacity: 0.5 }]}
    >
      <View style={{ width: 50, height: 30, borderRadius: 15, backgroundColor: t.fill, overflow: "hidden" }}>
        {checked ? <LinearGradient colors={[t.accent, t.accentEnd]} style={StyleSheet.absoluteFill} /> : null}
        <Animated.View
          style={{
            position: "absolute",
            top: 2,
            left: 2,
            width: 26,
            height: 26,
            borderRadius: 13,
            backgroundColor: "#fff",
            shadowColor: "#000",
            shadowOpacity: 0.2,
            shadowRadius: 4,
            shadowOffset: { width: 0, height: 3 },
            elevation: 2,
            transform: [{ translateX: x }],
          }}
        />
      </View>
      {children}
    </Pressable>
  );
}

// A labelled select (Select.tsx), as a field that opens a sheet of the choices: Android has no
// inline <select>.
export function Select<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  style,
}: {
  label: string;
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (value: V) => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const shown = options.find((option) => option.value === value)?.label ?? "";
  return (
    <View style={[{ gap: 4 }, style]}>
      <Label>{label}</Label>
      <Pressable hitSlop={hitSlopFor(40)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${shown}`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={{
          minHeight: 40,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: t.border,
          backgroundColor: t.fill,
          paddingVertical: 8,
          paddingLeft: 12,
          paddingRight: 36,
          justifyContent: "center",
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <Text numberOfLines={1} style={[TYPE.base, { color: t.text }]}>
          {shown}
        </Text>
        <View style={{ position: "absolute", right: 12 }}>
          <ChevronDown size={16} color={t.muted} />
        </View>
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: option.value === value }}
            onPress={() => {
              onChange(option.value);
              setOpen(false);
            }}
            style={({ pressed }) => [
              { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: RADIUS.control },
              pressed && { backgroundColor: t.fill },
            ]}
          >
            <Text style={[TYPE.base, { flex: 1, color: t.text }]}>{option.label}</Text>
            {option.value === value ? <Check size={18} color={t.accentText} /> : null}
          </Pressable>
        ))}
      </Sheet>
    </View>
  );
}

/* ---------------------------------------------------------------- overlays */

// How a popup comes and goes: a sheet rises (the web's --ease-drawer), a dialog fades in a little
// smaller. Going is quicker than coming.
const DRAWER = Easing.bezier(0.32, 0.72, 0, 1);
const POPUP = {
  sheet: { enter: 320, exit: 220, easing: DRAWER },
  dialog: { enter: 200, exit: 140, easing: Easing.out(Easing.cubic) },
} as const;

// What a sheet and a dialog are drawn in: a window over the page, a scrim that fades, and the glass
// panel, which rises from the bottom (`sheet`) or fades in at the centre (`dialog`). The motion is
// the app's own, on the native driver, and starts once the panel is laid out: Android's (the
// Modal's `animationType`) slid the scrim up with the sheet, while the content was still mounting.
// The popup stays, with what it showed, until it has gone.
export function Popup({
  open,
  onClose,
  kind,
  label,
  style,
  avoidKeyboard,
  children,
}: {
  open: boolean;
  // Back, and for a sheet a tap outside it.
  onClose: () => void;
  kind: "sheet" | "dialog";
  label?: string;
  style?: StyleProp<ViewStyle>;
  // The dialog makes room for the keyboard (one with a field in it).
  avoidKeyboard?: boolean;
  children: ReactNode;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const { height } = useWindowDimensions();
  const [mounted, setMounted] = useState(open);
  const [ready, setReady] = useState(false);
  const [kept, setKept] = useState(children);
  if (open && kept !== children) setKept(children);
  if (open && !mounted) setMounted(true);
  const shown = useState(() => new Animated.Value(0))[0];
  // How far below its place a sheet starts: its own height, known once it is laid out.
  const travel = useState(() => new Animated.Value(height))[0];

  useEffect(() => {
    if (!mounted) return;
    const gone = () => {
      setMounted(false);
      setReady(false);
    };
    if (!open && (!ready || reduced)) {
      shown.setValue(0);
      gone();
      return;
    }
    if (!ready) return;
    if (reduced) {
      shown.setValue(1);
      return;
    }
    const { enter, exit, easing } = POPUP[kind];
    const animation = Animated.timing(shown, { toValue: open ? 1 : 0, duration: open ? enter : exit, easing, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished && !open) gone();
    });
    return () => animation.stop();
  }, [open, mounted, ready, reduced, kind, shown]);

  const sheet = kind === "sheet";
  const panel = (
    <Animated.View
      accessibilityViewIsModal
      accessibilityLabel={label}
      onLayout={(event) => {
        travel.setValue(event.nativeEvent.layout.height);
        setReady(true);
      }}
      style={[
        glass(t),
        { backgroundColor: t.dialog },
        sheet
          ? { borderTopLeftRadius: RADIUS.panel, borderTopRightRadius: RADIUS.panel, paddingBottom: 24 }
          : { borderRadius: RADIUS.panel, width: "100%" },
        style,
        sheet
          ? { transform: [{ translateY: Animated.multiply(travel, shown.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })) }] }
          : { opacity: shown, transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] },
      ]}
    >
      {sheet ? <View style={{ alignSelf: "center", width: 36, height: 5, borderRadius: 3, backgroundColor: t.fill, marginTop: 8 }} /> : null}
      {kept}
    </Animated.View>
  );
  const centre: ViewStyle = { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 };
  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent={sheet}>
      <View style={{ flex: 1 }} pointerEvents={open ? "auto" : "none"}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim, opacity: shown }]} />
        {sheet ? (
          <>
            <Pressable accessibilityLabel="Close" style={{ flex: 1 }} onPress={onClose} />
            {panel}
          </>
        ) : avoidKeyboard ? (
          <KeyboardAvoidingView behavior="height" style={centre}>
            {panel}
          </KeyboardAvoidingView>
        ) : (
          <View style={centre}>{panel}</View>
        )}
      </View>
    </Modal>
  );
}

// A bottom sheet on glass, rising from the bottom (the Advanced Edit's sheet-in).
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  return (
    <Popup open={open} onClose={onClose} kind="sheet" style={{ maxHeight: "75%" }}>
      {title ? (
        <T size="lg" weight="600" role="header" style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 }}>
          {title}
        </T>
      ) : null}
      <ScrollView contentContainerStyle={{ paddingHorizontal: 8 }}>{children}</ScrollView>
    </Popup>
  );
}

// A modal confirmation for a destructive action (ConfirmDialog.tsx): back cancels unless busy.
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busyLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Popup
      open={open}
      kind="dialog"
      onClose={() => {
        if (!busy) onCancel();
      }}
      style={{ padding: 24, gap: 16, maxWidth: 448 }}
    >
      <T size="lg" weight="600" role="header">
        {title}
      </T>
      <View>{typeof children === "string" ? <T tone="muted">{children}</T> : children}</View>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button onPress={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" onPress={onConfirm} disabled={busy}>
          {busy ? busyLabel : confirmLabel}
        </Button>
      </View>
    </Popup>
  );
}

// The web's error box: rounded-control bg-danger-surface p-3 text-sm text-danger.
export function ErrorNote({ children }: { children: ReactNode }) {
  const t = useTokens();
  return (
    <View accessibilityRole="alert" style={{ borderRadius: RADIUS.control, backgroundColor: t.dangerSurface, padding: 12 }}>
      <T size="sm" tone="danger">
        {children}
      </T>
    </View>
  );
}

/* ---------------------------------------------------------------- progress */

// A spinning icon (motion-safe:animate-spin).
export function Spin({ icon: Icon = Loader2, size = 16, color }: { icon?: LucideIcon; size?: number; color: string }) {
  const reduced = useReducedMotion();
  const turn = useState(() => new Animated.Value(0))[0];
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon size={size} color={color} />
    </Animated.View>
  );
}

// A thin bar (ProgressBar.tsx): filled to `percent`, or a sweeping stripe while it's unknown (null).
export function ProgressBar({ percent, label, style }: { percent: number | null; label: string; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const sweep = useState(() => new Animated.Value(0))[0];
  useEffect(() => {
    if (percent !== null || reduced) return;
    const loop = Animated.loop(Animated.timing(sweep, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.ease), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [percent, reduced, sweep]);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: Math.round(percent) }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[{ height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: t.fill }, style]}
    >
      {percent === null ? (
        <Animated.View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            width: width * 0.4,
            transform: [{ translateX: sweep.interpolate({ inputRange: [0, 1], outputRange: [-width * 0.4, width] }) }],
          }}
        >
          <LinearGradient start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} colors={["transparent", t.accent, "transparent"]} style={StyleSheet.absoluteFill} />
        </Animated.View>
      ) : (
        <LinearGradient
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          colors={[t.accent, t.accentEnd]}
          style={{ height: "100%", borderRadius: 3, width: `${Math.min(100, Math.max(0, percent))}%` }}
        />
      )}
    </View>
  );
}

// A placeholder block the size of what it stands in for, pulsing (Skeleton.tsx).
export function Skeleton({ style }: { style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const pulse = useState(() => new Animated.Value(1))[0];
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.5, duration: 1000, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 1000, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduced, pulse]);
  return <Animated.View style={[{ borderRadius: RADIUS.control, backgroundColor: t.fill, opacity: pulse }, style]} />;
}

/* ---------------------------------------------------------------- status */

const BADGES: Record<JobStatus, { label: string; tone: TextProps["tone"]; Icon: LucideIcon }> = {
  queued: { label: "Queued", tone: "muted", Icon: Hourglass },
  downloading: { label: "Downloading", tone: "accent", Icon: Loader2 },
  transcribing: { label: "Transcribing", tone: "accent", Icon: Loader2 },
  analyzing: { label: "Analyzing", tone: "accent", Icon: Loader2 },
  review: { label: "Ready for review", tone: "success", Icon: CheckCircle2 },
  rendering: { label: "Rendering", tone: "accent", Icon: Loader2 },
  waiting_quota: { label: "Waiting for quota", tone: "waiting", Icon: Clock },
  stopped: { label: "Stopped", tone: "muted", Icon: CirclePause },
  error: { label: "Failed", tone: "danger", Icon: AlertCircle },
};

// The Job's status as an icon and a word (StatusBadge.tsx).
export function StatusBadge({ status, uploaded = false }: { status: JobStatus; uploaded?: boolean }) {
  const t = useTokens();
  const { label, tone, Icon } = BADGES[status];
  const color = { muted: t.muted, accent: t.accentText, success: t.success, waiting: t.waiting, danger: t.danger }[tone as "muted"];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {Icon === Loader2 ? <Spin color={color} /> : <Icon size={16} color={color} />}
      <T size="sm" weight="500" tone={tone}>
        {uploaded && status === "downloading" ? "Preparing file" : label}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
