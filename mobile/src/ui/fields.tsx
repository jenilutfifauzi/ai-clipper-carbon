import { LinearGradient } from "expo-linear-gradient";
import { Check, ChevronDown, ChevronRight, Info } from "lucide-react-native";
import { Children, Fragment, isValidElement, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { useInline } from "@/shared/components/inspectorLayout";
import { Button, Segmented, Sheet, Switch, T, TYPE, useReducedMotion } from "./components";
import { RADIUS, TAP, useTokens, type Tokens, hitSlopFor } from "./theme";

// The web's generic field controls (frontend/src/components: Slider, ColorField, AnchorGrid, InfoTip,
// MoreOptions, and Select and Segmented with a `marker`) drawn natively, with the same sizes and copy.
// In the Inspector (shared/components/inspectorLayout.ts) Slider, ColorField and SelectField are one
// inline row each, their label a fixed share on the left, as on the web.

/* ---------------------------------------------------------------- helpers */

// `hex` (#RRGGBB) at `alpha`, as Tailwind's `bg-accent/15`.
export function withAlpha(hex: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const n = parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// The web's `sm:` breakpoint (640 px of viewport).
const SM = 640;

/** Whether the window is as wide as the web's `sm:` breakpoint. */
export function useWide(): boolean {
  return useWindowDimensions().width >= SM;
}

// The children of `children`, fragments opened and nothing (false, null) left out.
function flatten(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === "boolean") return;
    if (isValidElement(child) && child.type === Fragment) out.push(...flatten((child.props as { children?: ReactNode }).children));
    else out.push(child);
  });
  return out;
}

/** A field of a FieldGrid that takes its whole row (the web's `sm:col-span-2`). */
export function Full({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/**
 * The web's `grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-N`: one field to a row on a phone, `columns`
 * to a row from the `sm:` width (none in the Inspector). A child wrapped in Full takes its whole row.
 */
export function FieldGrid({
  children,
  columns = 2,
  inspector = false,
  alignEnd = false,
  style,
}: {
  children: ReactNode;
  columns?: 2 | 3;
  inspector?: boolean;
  // `items-end`: the fields of a row lined up at their bottoms.
  alignEnd?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const wide = useWide() && !inspector;
  const items = flatten(children);
  if (!items.length) return null;
  if (!wide) return <View style={[{ gap: 12 }, style]}>{items}</View>;
  const share = `${100 / columns}%` as const;
  return (
    <View style={[{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -8, rowGap: 12, alignItems: alignEnd ? "flex-end" : "flex-start" }, style]}>
      {items.map((item, i) => {
        const full = isValidElement(item) && item.type === Full;
        return (
          <View key={(isValidElement(item) && item.key) || i} style={{ width: full ? "100%" : share, paddingHorizontal: 8, minWidth: 0 }}>
            {item as ReactElement}
          </View>
        );
      })}
    </View>
  );
}

// A field's label and its marker (`flex items-center gap-1.5 text-sm font-medium`).
export function FieldLabel({ children, marker, muted = false, inline = false }: { children: ReactNode; marker?: ReactNode; muted?: boolean; inline?: boolean }) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 }, inline && { width: "38%", flexShrink: 0 }]}>
      <T size="sm" weight="500" tone={muted ? "muted" : "text"} numberOfLines={inline ? 1 : undefined} style={inline ? { flexShrink: 1 } : undefined}>
        {children}
      </T>
      {marker}
    </View>
  );
}

/* ---------------------------------------------------------------- slider */

// The thumb's size and the track's thickness of Chrome's input[type=range], as the web draws it.
const THUMB = 24;
const TRACK = 4;

const decimalsOf = (step: number) => (String(step).split(".")[1] ?? "").length;

// `raw` snapped to `step` from `min`, within min..max.
function stepped(raw: number, min: number, max: number, step: number): number {
  const snapped = Math.round((raw - min) / step) * step + min;
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(decimalsOf(step)));
}

/**
 * The range input itself: a 4 px track filled orange to the value and a 24 px white thumb, dragged or
 * tapped anywhere along it; the screen reader's adjust gestures move it a step.
 */
export function RangeTrack({
  label,
  value,
  min,
  max,
  step = 1,
  format = String,
  onChange,
  disabled = false,
  height = 28,
  style,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (value: number) => string;
  onChange: (value: number) => void;
  disabled?: boolean;
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const [width, setWidth] = useState(0);
  // What the responder, made once, reads: the latest props and the track's left edge on the screen.
  const latest = useRef({ value, min, max, step, onChange, disabled, width, left: 0 });
  latest.current = { ...latest.current, value, min, max, step, onChange, disabled, width };

  const responder = useMemo(() => {
    const moveTo = (pageX: number) => {
      const { min, max, step, onChange, width, left, value } = latest.current;
      if (width <= THUMB) return;
      const share = Math.min(1, Math.max(0, (pageX - left - THUMB / 2) / (width - THUMB)));
      const next = stepped(min + share * (max - min), min, max, step);
      if (next !== value) {
        latest.current.value = next;
        onChange(next);
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.disabled,
      onMoveShouldSetPanResponder: () => !latest.current.disabled,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event: GestureResponderEvent) => {
        latest.current.left = event.nativeEvent.pageX - event.nativeEvent.locationX;
        moveTo(event.nativeEvent.pageX);
      },
      onPanResponderMove: (_event, gesture) => moveTo(gesture.moveX),
    });
  }, []);

  const span = max - min || 1;
  const share = Math.min(1, Math.max(0, (value - min) / span));
  const thumbLeft = share * Math.max(0, width - THUMB);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      accessibilityValue={{ min, max, now: value, text: format(value) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (disabled) return;
        const next = stepped(value + (event.nativeEvent.actionName === "increment" ? step : -step), min, max, step);
        if (next !== value) onChange(next);
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      hitSlop={{ top: 8, bottom: 8 }}
      style={[{ height, justifyContent: "center" }, disabled && { opacity: 0.5 }, style]}
      {...responder.panHandlers}
    >
      <View pointerEvents="none" style={{ height: TRACK, borderRadius: TRACK / 2, backgroundColor: t.fill, overflow: "hidden" }}>
        <View style={{ width: thumbLeft + THUMB / 2, height: TRACK, backgroundColor: t.accent }} />
      </View>
      {width > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: thumbLeft,
            top: (height - THUMB) / 2,
            width: THUMB,
            height: THUMB,
            borderRadius: THUMB / 2,
            backgroundColor: "#ffffff",
            borderWidth: 0.5,
            borderColor: "rgba(0,0,0,0.12)",
            shadowColor: "#000",
            shadowOpacity: 0.25,
            shadowRadius: 3,
            shadowOffset: { width: 0, height: 1 },
            elevation: 2,
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * A labelled range with its value shown beside the label (Slider.tsx). `marker` goes after the label,
 * `after` after the value. In the Inspector it is one inline row, label, track, value; with an `after`
 * the track keeps the full width under its row.
 */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  format = String,
  onChange,
  marker,
  after,
  disabled,
  style,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (value: number) => string;
  onChange: (value: number) => void;
  marker?: ReactNode;
  after?: ReactNode;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const inline = useInline();
  const track = <RangeTrack label={label} value={value} min={min} max={max} step={step} format={format} onChange={onChange} disabled={disabled} style={inline && !after ? { flex: 1, minWidth: 0 } : undefined} />;
  if (inline && !after) {
    return (
      <View style={[{ minHeight: 36, flexDirection: "row", alignItems: "center", gap: 8 }, style]}>
        <FieldLabel marker={marker} inline>
          {label}
        </FieldLabel>
        {track}
        <T size="sm" tone="muted" tabular style={{ minWidth: 32, textAlign: "right" }}>
          {format(value)}
        </T>
      </View>
    );
  }
  return (
    <View style={[{ gap: 4, minWidth: 0 }, style]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <FieldLabel marker={marker}>{label}</FieldLabel>
        <T size="sm" tone="muted" tabular style={{ marginLeft: "auto" }}>
          {format(value)}
        </T>
        {after}
      </View>
      {track}
    </View>
  );
}

/* ---------------------------------------------------------------- colour */

const HEX = /^#[0-9a-f]{6}$/i;

// Colours a tap away in the picker: neutrals, then the system's hues.
const SWATCHES = [
  "#FFFFFF",
  "#D1D1D6",
  "#8E8E93",
  "#3A3A3C",
  "#000000",
  "#FF453A",
  "#FF9F0A",
  "#FFD60A",
  "#30D158",
  "#64D2FF",
  "#0A84FF",
  "#5E5CE6",
  "#BF5AF2",
  "#FF375F",
];

type Hsv = { h: number; s: number; v: number };

function hexToHsv(hex: string): Hsv {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = match ? parseInt(match[1], 16) : 0;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255);
  const top = Math.max(r, g, b);
  const delta = top - Math.min(r, g, b);
  let h = 0;
  if (delta) {
    if (top === r) h = ((g - b) / delta) % 6;
    else if (top === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: top ? delta / top : 0, v: top };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return `#${[f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

// A plane dragged in two directions (the saturation and brightness square) or one (the hue bar):
// `onMove` gets the touch's share across and down, 0..1.
function usePlane(onMove: (x: number, y: number) => void) {
  const size = useRef({ width: 0, height: 0, left: 0, top: 0 });
  const move = useRef(onMove);
  move.current = onMove;
  const responder = useMemo(() => {
    const at = (pageX: number, pageY: number) => {
      const { width, height, left, top } = size.current;
      if (!width) return;
      move.current(Math.min(1, Math.max(0, (pageX - left) / width)), height ? Math.min(1, Math.max(0, (pageY - top) / height)) : 0);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        size.current.left = event.nativeEvent.pageX - event.nativeEvent.locationX;
        size.current.top = event.nativeEvent.pageY - event.nativeEvent.locationY;
        at(event.nativeEvent.pageX, event.nativeEvent.pageY);
      },
      onPanResponderMove: (_event, gesture) => at(gesture.moveX, gesture.moveY),
    });
  }, []);
  return {
    ...responder.panHandlers,
    onLayout: (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      size.current.width = event.nativeEvent.layout.width;
      size.current.height = event.nativeEvent.layout.height;
    },
  };
}

// The picker the swatch opens, standing in for the browser's: a saturation and brightness square over
// the hue, a hue bar, colours a tap away, and the code. Each change is the field's at once, as the
// browser's colour input's `input` events are.
function ColorSheet({ open, onClose, label, value, onChange }: { open: boolean; onClose: () => void; label: string; value: string; onChange: (value: string) => void }) {
  const t = useTokens();
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const [typed, setTyped] = useState<string | null>(null);
  // From the field's colour each time it opens; while open, from the picker (a grey keeps its hue).
  useEffect(() => {
    if (open) {
      setHsv(hexToHsv(value));
      setTyped(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const pick = (next: Hsv) => {
    setHsv(next);
    setTyped(null);
    onChange(hsvToHex(next));
  };
  const square = usePlane((x, y) => pick({ h: hsv.h, s: x, v: 1 - y }));
  const hueBar = usePlane((x) => pick({ ...hsv, h: Math.min(359.9, x * 360) }));
  const [squareWidth, setSquareWidth] = useState(0);
  const [barWidth, setBarWidth] = useState(0);
  const hue = hsvToHex({ h: hsv.h, s: 1, v: 1 });
  const current = hsvToHex(hsv);
  return (
    <Sheet open={open} onClose={onClose} title={label}>
      <View style={{ gap: 16, paddingHorizontal: 12, paddingBottom: 8 }}>
        <View
          accessibilityLabel={`${label}: saturation and brightness`}
          {...square}
          onLayout={(event) => {
            square.onLayout(event);
            setSquareWidth(event.nativeEvent.layout.width);
          }}
          style={{ height: 180, borderRadius: RADIUS.control, overflow: "hidden", backgroundColor: hue }}
        >
          <LinearGradient pointerEvents="none" colors={["#ffffff", "rgba(255,255,255,0)"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
          <LinearGradient pointerEvents="none" colors={["rgba(0,0,0,0)", "#000000"]} start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }} style={StyleSheet.absoluteFill} />
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: hsv.s * squareWidth - 11,
              top: (1 - hsv.v) * 180 - 11,
              width: 22,
              height: 22,
              borderRadius: 11,
              borderWidth: 3,
              borderColor: "#ffffff",
              backgroundColor: current,
              shadowColor: "#000",
              shadowOpacity: 0.3,
              shadowRadius: 3,
              elevation: 3,
            }}
          />
        </View>
        <View
          accessibilityLabel={`${label}: hue`}
          {...hueBar}
          onLayout={(event) => {
            hueBar.onLayout(event);
            setBarWidth(event.nativeEvent.layout.width);
          }}
          style={{ height: 28, justifyContent: "center" }}
        >
          <LinearGradient
            pointerEvents="none"
            colors={["#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={{ height: 12, borderRadius: 6 }}
          />
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: (hsv.h / 360) * barWidth - 12,
              top: 2,
              width: 24,
              height: 24,
              borderRadius: 12,
              borderWidth: 3,
              borderColor: "#ffffff",
              backgroundColor: hue,
              shadowColor: "#000",
              shadowOpacity: 0.3,
              shadowRadius: 3,
              elevation: 3,
            }}
          />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {SWATCHES.map((swatch) => {
            const picked = swatch === value.toUpperCase();
            return (
              <Pressable hitSlop={hitSlopFor(36)}
                key={swatch}
                accessibilityRole="radio"
                accessibilityLabel={swatch}
                accessibilityState={{ checked: picked }}
                onPress={() => pick(hexToHsv(swatch))}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  backgroundColor: swatch,
                  borderWidth: picked ? 2 : 1,
                  borderColor: picked ? t.accent : t.border,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {picked ? <Check size={16} color={hexToHsv(swatch).v > 0.6 && hexToHsv(swatch).s < 0.5 ? "#000000" : "#ffffff"} /> : null}
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 40, height: 40, borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: value }} />
          <HexInput
            label={label}
            value={typed ?? value}
            invalid={typed !== null && !HEX.test(typed)}
            onChange={(code) => {
              setTyped(code);
              if (HEX.test(code)) {
                setHsv(hexToHsv(code));
                onChange(code.toUpperCase());
              }
            }}
            onBlur={() => setTyped(null)}
          />
          <Button size="sm" variant="primary" onPress={onClose}>
            Done
          </Button>
        </View>
      </View>
    </Sheet>
  );
}

// The #RRGGBB code, editable: min-h-10, rounded-[10px], monospace, upper case; its edge orange while
// what is typed is not yet a whole colour.
function HexInput({ label, value, invalid, onChange, onBlur }: { label: string; value: string; invalid: boolean; onChange: (code: string) => void; onBlur: () => void }) {
  const t = useTokens();
  return (
    <TextInput
      accessibilityLabel={`${label}: code`}
      value={value.toUpperCase()}
      maxLength={7}
      autoCorrect={false}
      autoCapitalize="characters"
      autoComplete="off"
      spellCheck={false}
      selectionColor={t.accent}
      cursorColor={t.accent}
      onChangeText={(text) => onChange(text.trim())}
      onBlur={onBlur}
      style={[
        TYPE.base,
        {
          flex: 1,
          minWidth: 0,
          minHeight: 40,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: invalid ? t.accent : t.border,
          backgroundColor: t.fill,
          paddingHorizontal: 12,
          paddingVertical: 6,
          color: t.text,
          fontFamily: "monospace",
          fontVariant: ["tabular-nums"],
        },
      ]}
    />
  );
}

/**
 * A colour (ColorField.tsx): a swatch that opens a picker, and its #RRGGBB code, editable, taken once
 * it is a whole colour. `after` goes beside the code (a key colour's eyedropper). In the Inspector the
 * label goes left of the swatch and code.
 */
export function ColorField({
  label,
  value,
  onChange,
  marker,
  after,
  style,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  marker?: ReactNode;
  after?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const inline = useInline();
  const [typed, setTyped] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <View style={[inline ? { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 } : { gap: 4, minWidth: 0 }, style]}>
      <FieldLabel marker={marker} inline={inline}>
        {label}
      </FieldLabel>
      <View style={[{ flexDirection: "row", alignItems: "center", gap: 8 }, inline && { flex: 1, minWidth: 0 }]}>
        <Pressable hitSlop={hitSlopFor(40)}
          accessibilityRole="button"
          accessibilityLabel={`${label}: pick`}
          onPress={() => setOpen(true)}
          style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, padding: 4 }}
        >
          <View style={{ flex: 1, borderRadius: 6, backgroundColor: HEX.test(value) ? value : "#000000" }} />
        </Pressable>
        <HexInput
          label={label}
          value={typed ?? value}
          invalid={typed !== null && !HEX.test(typed)}
          onChange={(code) => {
            setTyped(code);
            if (HEX.test(code)) onChange(code.toUpperCase());
          }}
          onBlur={() => setTyped(null)}
        />
        {after}
      </View>
      <ColorSheet
        open={open}
        onClose={() => setOpen(false)}
        label={label}
        value={value}
        onChange={(next) => {
          setTyped(null);
          onChange(next);
        }}
      />
    </View>
  );
}

/* ---------------------------------------------------------------- anchor grid */

/**
 * Nine places on a frame, as a 3x3 group of radio buttons (AnchorGrid.tsx), each drawn as a dot where
 * it puts the thing. `value` null checks none: it was placed some other way. The grid has the frame's
 * shape, `frame` (9:16 by default); a wide one is wider, so that its rows keep their room.
 */
export function AnchorGrid<V extends string>({
  legend,
  options,
  value,
  onChange,
  marker,
  frame = { width: 9, height: 16 },
  style,
}: {
  legend: string;
  // In rows, from the top-left corner.
  options: readonly { value: V; label: string }[];
  value: V | null;
  onChange: (value: V) => void;
  marker?: ReactNode;
  frame?: { width: number; height: number };
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const width = frame.width > frame.height ? 160 : 96;
  const rows = [0, 1, 2].map((row) => options.slice(row * 3, row * 3 + 3));
  return (
    <View style={[{ gap: 6, minWidth: 0 }, style]}>
      <View style={{ marginBottom: 6 }}>
        <FieldLabel marker={marker}>{legend}</FieldLabel>
      </View>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={legend}
        style={{ width, aspectRatio: frame.width / frame.height, borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 6, gap: 4 }}
      >
        {rows.map((row, r) => (
          <View key={r} style={{ flex: 1, flexDirection: "row", gap: 4 }}>
            {row.map((option, c) => {
              const checked = value === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="radio"
                  accessibilityLabel={option.label}
                  accessibilityState={{ checked }}
                  onPress={() => onChange(option.value)}
                  style={({ pressed }) => ({
                    flex: 1,
                    borderRadius: 7,
                    padding: 6,
                    alignItems: (["flex-start", "center", "flex-end"] as const)[c],
                    justifyContent: (["flex-start", "center", "flex-end"] as const)[r],
                    backgroundColor: checked ? withAlpha(t.accent, 0.15) : pressed ? t.border : "transparent",
                  })}
                >
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: checked ? t.accent : t.muted, opacity: checked ? 1 : 0.5 }} />
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

/* ---------------------------------------------------------------- info */

/**
 * An (i) button with more about a short hint beside it (InfoTip.tsx). A phone has no hover: a tap opens
 * the tip in a small sheet, which a tap outside or back closes.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        hitSlop={10}
        style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", marginVertical: -4 }}
      >
        {({ pressed }) => <Info size={15} color={pressed ? t.text : t.muted} />}
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)}>
        <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8 }}>
          {typeof children === "string" ? <T size="sm">{children}</T> : children}
        </View>
      </Sheet>
    </>
  );
}

/** A hint of one sentence, with more in an InfoTip when there is more to say (Hint in InfoTip.tsx). */
export function Hint({ children, more, label = "More about this" }: { children: ReactNode; more?: ReactNode; label?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
      <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
        {children}
      </T>
      {more ? <InfoTip label={label}>{more}</InfoTip> : null}
    </View>
  );
}

/* ---------------------------------------------------------------- disclosure */

// A chevron that turns a quarter while `open` (group-open:rotate-90, 150 ms ease-out).
export function TurningChevron({ open, size, color }: { open: boolean; size: number; color: string }) {
  const reduced = useReducedMotion();
  const turn = useState(() => new Animated.Value(open ? 1 : 0))[0];
  useEffect(() => {
    if (reduced) turn.setValue(open ? 1 : 0);
    else Animated.timing(turn, { toValue: open ? 1 : 0, duration: 150, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [open, reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <ChevronRight size={size} color={color} />
    </Animated.View>
  );
}

/**
 * A disclosure for the controls used less often (MoreOptions.tsx): `contents` names what is inside;
 * `changed` counts the fields in it that differ from their defaults, so a change is seen while it is
 * closed.
 */
export function MoreOptions({
  open,
  onToggle,
  contents,
  changed = 0,
  children,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  contents: string;
  changed?: number;
  children: ReactNode;
}) {
  const t = useTokens();
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`More options: ${contents}${changed > 0 ? `, ${changed} changed` : ""}`}
        onPress={() => onToggle(!open)}
        style={({ pressed }) => ({
          marginHorizontal: -8,
          minHeight: TAP,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          borderRadius: 10,
          paddingHorizontal: 8,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        <TurningChevron open={open} size={16} color={t.muted} />
        <T weight="600" numberOfLines={1} style={{ flexShrink: 0 }}>
          More options
        </T>
        <T size="sm" tone="muted" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }}>
          {contents}
        </T>
        {changed > 0 ? (
          <View style={{ marginLeft: "auto", flexShrink: 0, borderRadius: 999, backgroundColor: t.fill, paddingHorizontal: 8, paddingVertical: 2 }}>
            <T size="xs" weight="500" tone="accent" tabular>
              {`${changed} changed`}
            </T>
          </View>
        ) : null}
      </Pressable>
      {open ? <View style={{ gap: 20, paddingTop: 12, paddingBottom: 4 }}>{children}</View> : null}
    </View>
  );
}

/* ---------------------------------------------------------------- choices */

export type SelectOption<V extends string> = { value: V; label: string };
export type SelectGroup<V extends string> = { group: string; options: readonly SelectOption<V>[] };

/**
 * A labelled select (Select.tsx) with the web's `marker`, as a field that opens a sheet of the choices,
 * `options`, or `groups` of them under headings (an <optgroup>). `size` "md" is the 44 px field with
 * the control radius (the Preset picker, the Join Transition's), "sm" the 40 px one. `optionStyle`
 * styles the field and each choice by its value (a font drawn in its face). In the Inspector the label
 * goes on the left.
 */
export function SelectField<V extends string>({
  label,
  value,
  options = [],
  groups = [],
  onChange,
  marker,
  disabled,
  size = "sm",
  shown,
  optionStyle,
  style,
}: {
  label: string;
  value: V;
  options?: readonly SelectOption<V>[];
  groups?: readonly SelectGroup<V>[];
  onChange: (value: V) => void;
  marker?: ReactNode;
  disabled?: boolean;
  size?: "md" | "sm";
  // What the field shows, when not the picked option's label.
  shown?: string;
  optionStyle?: (value: V) => object | undefined;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const inline = useInline();
  const [open, setOpen] = useState(false);
  const all = [...options, ...groups.flatMap((group) => group.options)];
  const text = shown ?? all.find((option) => option.value === value)?.label ?? value;
  const choose = (next: V) => {
    setOpen(false);
    if (next !== value) onChange(next);
  };
  const row = (option: SelectOption<V>) => (
    <Pressable
      key={option.value}
      accessibilityRole="radio"
      accessibilityState={{ checked: option.value === value }}
      onPress={() => choose(option.value)}
      style={({ pressed }) => [
        { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: RADIUS.control },
        pressed && { backgroundColor: t.fill },
      ]}
    >
      <Text style={[TYPE.base, { flex: 1, color: t.text }, optionStyle?.(option.value)]}>{option.label}</Text>
      {option.value === value ? <Check size={18} color={t.accentText} /> : null}
    </Pressable>
  );
  return (
    <View style={[inline ? { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 } : { gap: 4, minWidth: 0 }, style]}>
      <FieldLabel marker={marker} inline={inline}>
        {label}
      </FieldLabel>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[
          {
            minHeight: size === "md" ? 44 : 40,
            borderRadius: size === "md" ? RADIUS.control : 10,
            borderWidth: 1,
            borderColor: t.border,
            backgroundColor: t.fill,
            paddingVertical: 8,
            paddingLeft: 12,
            paddingRight: 36,
            justifyContent: "center",
            opacity: disabled ? 0.6 : 1,
          },
          inline && { flex: 1, minWidth: 0 },
        ]}
      >
        <Text numberOfLines={1} style={[TYPE.base, { color: t.text }, optionStyle?.(value)]}>
          {text}
        </Text>
        <View pointerEvents="none" style={{ position: "absolute", right: 12 }}>
          <ChevronDown size={16} color={t.muted} />
        </View>
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        {options.map(row)}
        {groups.map((group) => (
          <View key={group.group}>
            <T size="sm" weight="600" tone="muted" style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 }}>
              {group.group}
            </T>
            {group.options.map(row)}
          </View>
        ))}
      </Sheet>
    </View>
  );
}

/** A segmented control with its legend and the web's `marker` after it (Segmented.tsx). */
export function SegmentedField<V extends string>({
  legend,
  options,
  value,
  onChange,
  marker,
  maxWidth,
  style,
}: {
  legend: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
  marker?: ReactNode;
  // The web's max-w-* (max-w-48 = 192, max-w-xs = 320, max-w-sm = 384, max-w-md = 448).
  maxWidth?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ gap: 6, minWidth: 0, width: "100%", maxWidth }, style]}>
      <View style={{ marginBottom: 6 }}>
        <FieldLabel marker={marker}>{legend}</FieldLabel>
      </View>
      <Segmented options={options} value={value} onChange={onChange} />
    </View>
  );
}

/** An on/off switch with its label (text-sm) and the web's `marker` after it. */
export function SwitchField({
  checked,
  onChange,
  label,
  marker,
  strong = false,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  marker?: ReactNode;
  // font-medium (the Inspector's).
  strong?: boolean;
  disabled?: boolean;
}) {
  return (
    <Switch checked={checked} onChange={onChange} label={label} disabled={disabled}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
        <T size="sm" weight={strong ? "500" : "400"} style={{ flexShrink: 1 }}>
          {label}
        </T>
        {marker}
      </View>
    </Switch>
  );
}

// A raised radio card's look (HookShapePicker's, LogoPicker's): the edge orange with a 1 px ring when
// picked.
export function cardLook(t: Tokens, picked: boolean, pressed: boolean): ViewStyle {
  return {
    borderRadius: RADIUS.control,
    borderWidth: picked ? 2 : 1,
    borderColor: picked ? t.accent : t.border,
    backgroundColor: picked || pressed ? t.fill : "transparent",
    padding: picked ? 5 : 6,
  };
}
