// Ported from frontend/src/pages/job/advanced/KeyframesPane.tsx (keep in step with the web). The web's
// pointer drags are the responder system's touches here; a box is measured on screen as a drag
// begins (measureInWindow), as the web reads getBoundingClientRect.
import { useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, TextInput, View, type GestureResponderEvent, type ViewProps } from "react-native";
import Svg, { G, Line, Path } from "react-native-svg";

import type { Ease, Keyframe, KeyProperty, MediaItem } from "@/shared/api";
import { curvePath, curveRange, easeHandles, handleShares, plotPoint, plotValue, type Plot, type PlotPoint } from "@/shared/pages/job/advanced/curves";
import { easedKey, easeName, handleEase, keyAt, keyedRange, moveKey, setEase, type EaseName, type KeyGrid } from "@/shared/pages/job/advanced/keyActions";
import { activeKey, canvasIn, clearItemKeys, heldKeyTime, keyedGroup, keyedItem, keyRows, keyTime, refName, setItemKeys, writeItemKey, type KeyedItem, type KeyedRef } from "@/shared/pages/job/advanced/keying";
import { onFrame } from "@/shared/pages/job/advanced/playhead";
import { valueAt } from "@/shared/pages/job/editor/keyframes";
import { usePlayback } from "@/shared/pages/job/editor/playback";
import { Button, raised, T, TYPE } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens, hitSlopFor } from "@/ui/theme";
import { applyKeyed, KeyCluster, useKeyTime, usePickedKeyed, type Keying } from "./KeyCluster";
import { EaseSelect, KEY_FIELDS } from "./KeyEase";

/**
 * The Keyframes pane (ADR 0008), the desktop's bottom tab beside the Timeline: the Keyframes of the
 * one picked Overlay, Music Clip, Segment or Manual Scene, with room to work on them. A row per property it can key (its
 * value at the playhead, and its own ‹ ◆ ›), and over the item's own seconds either the Dopesheet (a
 * lane per row, its diamonds dragged to retime them) or the Curves (each keyed row's value over time;
 * the active row's Keyframes dragged in time and value, and its Eases' handles). Its tool strip
 * switches the view, keys the active row, sets the Ease of the Keyframe at the playhead (or of the
 * next eased one) and clears every Keyframe. Each drag, and Clear all, is one step of undo; the
 * edits are off while the playhead is outside the item, and pressing a Keyframe brings it there.
 * (The web's phone layout has no Keyframes pane: its sheets have SheetEase instead.)
 */
export function KeyframesPane({ keying, fps, mediaById }: { keying: Keying; fps: number; mediaById: Map<string, MediaItem> }) {
  // A Segment of the Source picked: its Manual Scene under the playhead, framed by its own override.
  const ref = usePickedKeyed(keying, keying.playback);
  // A Freeze frame of the Source has none: keyedItem gives null for it.
  const item = ref && keyedItem(keying.edits, ref, keying.track, keying.plan);
  if (!ref || !item) {
    return (
      <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <T size="sm" tone="muted">
          Pick one item to edit its Keyframes
        </T>
      </View>
    );
  }
  return <Pane key={refName(ref)} keying={keying} fps={fps} item={ref} keyed={item} rows={keyRows(keying.edits, ref, mediaById)} />;
}

// A row's height: the rows' column and the Dopesheet's lanes line up by it.
const ROW_PX = 32;

let gestures = 0;

// A View as a ref holds it.
type ViewHandle = ComponentRef<typeof View>;

type Box = { left: number; top: number; width: number; height: number };

// A drag under way: of a Keyframe (in a lane, or a dot of the Curves) or an Ease handle, from the
// Keyframes it began with, and the plot it began over (held still while it lasts).
type Drag = {
  group: string;
  prop: KeyProperty;
  index: number;
  list: Keyframe[];
  x: number;
  y: number;
  // The lane's or the plot's box on screen; null until it is measured.
  box: Box | null;
  plot: Plot;
  handle?: 1 | 2;
  curves: boolean;
  // Whether it has gone further than a tap's wobble: until then, nothing changes.
  moved: boolean;
};

// A press that moves less than this, in dp, is a tap.
const SLOP_PX = 3;

// What a drag's begin is told: where the finger is on screen.
type Begin = (x: number, y: number) => void;

function Pane({ keying, fps, item: ref, keyed, rows }: { keying: Keying; fps: number; item: KeyedRef; keyed: KeyedItem; rows: KeyProperty[] }) {
  const t = useTokens();
  const [view, setView] = useState<"dopesheet" | "curves">("dopesheet");
  const time = useKeyTime(keying.playback);
  const at = keyTime(keyed, time);
  const held = at ?? heldKeyTime(keyed, time);
  const active = activeKey(rows, keyed.keys, keying.touched ?? null);
  const drag = useRef<Drag | null>(null);
  const grid: KeyGrid = { fps, start: keyed.start, secs: keyed.secs };
  const listOf = (prop: KeyProperty) => keyed.keys[prop] ?? [];
  // Each keyed row's plot, its own range; the one being dragged over keeps the one it began with.
  const plotOf = (prop: KeyProperty): Plot => {
    if (drag.current?.prop === prop) return drag.current.plot;
    const [low, high] = curveRange(prop, listOf(prop), canvasIn(keying));
    return { secs: keyed.secs, low, high };
  };
  const seek = (secs: number) => keying.playback.seek(keyed.start + Math.min(Math.max(secs, keyed.first ?? 0), keyed.secs));
  const save = (prop: KeyProperty, list: Keyframe[], group?: string) => {
    const outcome = setItemKeys(keying, ref, prop, list);
    if (outcome) keying.onEdits(outcome.edits, group);
  };

  // The Ease the strip shows: of the active row's Keyframe at the playhead, or the next eased one.
  const activeList = listOf(active);
  const eased = easedKey(activeList, held);
  const easeShown: EaseName | null = eased >= 0 ? easeName(activeList[eased].ease) : null;
  const anyKeys = rows.some((prop) => listOf(prop).length);

  // A press on a Keyframe or a handle: the drag starts from where it is, and the playhead goes to the Keyframe.
  function startDrag(x: number, y: number, prop: KeyProperty, index: number, box: ViewHandle | null, curves: boolean, handle?: 1 | 2) {
    keying.onTouch?.(prop);
    const list = listOf(prop);
    const gesture: Drag = { group: `drag:keyframes:${++gestures}`, prop, index, list, x, y, box: null, plot: plotOf(prop), handle, curves, moved: false };
    drag.current = gesture;
    box?.measureInWindow((left, top, width, height) => {
      gesture.box = { left, top, width, height };
    });
    if (!handle) seek(list[index].at);
  }
  function moveDrag(x: number, y: number) {
    const gesture = drag.current;
    if (!gesture?.box) return;
    const { box, plot, list, index, prop, curves } = gesture;
    gesture.moved ||= Math.hypot(x - gesture.x, y - gesture.y) > SLOP_PX;
    if (!gesture.moved) return;
    if (gesture.handle) {
      const point: PlotPoint = { x: (x - box.left) / box.width, y: (y - box.top) / box.height };
      const shares = handleShares(list, index, plot, point);
      const ease: Ease = list[index].ease;
      const shareY = shares.y ?? ease[gesture.handle === 1 ? 1 : 3];
      save(prop, setEase(list, index, handleEase(ease, gesture.handle, shares.x, shareY)), gesture.group);
      return;
    }
    const to = list[index].at + ((x - gesture.x) / box.width) * keyed.secs;
    const start = plotPoint(plot, list[index].at, list[index].value).y;
    // In the Curves, its value too: held to the plot, to a thousandth of its range (a power of ten).
    const digits = Math.max(0, -Math.floor(Math.log10(Math.max(plot.high - plot.low, 1e-6) / 1000)));
    const dragged = plotValue(plot, Math.min(Math.max(start + (y - gesture.y) / box.height, 0), 1));
    const value = curves ? { prop, value: Number(dragged.toFixed(digits)), frame: canvasIn(keying) } : undefined;
    const moved = moveKey(list, index, to, grid, value);
    save(prop, moved, gesture.group);
    seek(moved[index].at);
  }
  const endDrag = () => {
    drag.current = null;
  };
  // A touch target's responder: it takes the touch, keeps it from the scroll, and drags.
  const dragging = (begin: Begin): ViewProps => ({
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => begin(event.nativeEvent.pageX, event.nativeEvent.pageY),
    onResponderMove: (event: GestureResponderEvent) => moveDrag(event.nativeEvent.pageX, event.nativeEvent.pageY),
    onResponderRelease: endDrag,
    onResponderTerminate: endDrag,
  });

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ minHeight: 44, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, borderBottomWidth: 1, borderBottomColor: t.border, paddingHorizontal: 8, paddingVertical: 4 }}>
        <View accessibilityLabel="View" style={{ flexDirection: "row", borderRadius: 10, backgroundColor: t.fill, padding: 2 }}>
          {(["dopesheet", "curves"] as const).map((name) => (
            <Pressable hitSlop={hitSlopFor(32)}
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: view === name }}
              onPress={() => setView(name)}
              style={[{ minHeight: 32, borderRadius: 8, paddingHorizontal: 10, justifyContent: "center" }, view === name && raised(t)]}
            >
              <T size="sm" weight="500" tone={view === name ? "text" : "muted"}>
                {name === "dopesheet" ? "Dopesheet" : "Curves"}
              </T>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <T size="sm" tone="muted">
            {KEY_FIELDS[active].label}
          </T>
          <KeyCluster item={ref} property={active} label={KEY_FIELDS[active].label} />
        </View>
        <EaseSelect value={easeShown} disabled={easeShown === null || at === null} onChange={(ease) => save(active, setEase(activeList, eased, ease))} />
        {at === null ? (
          <T size="sm" tone="muted">
            Put the playhead on the item to change its Keyframes.
          </T>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          style={{ marginLeft: "auto" }}
          disabled={!anyKeys || at === null}
          onPress={() => {
            const outcome = clearItemKeys(keying, ref, time);
            if (outcome) keying.onEdits(outcome.edits);
          }}
        >
          Clear all Keyframes
        </Button>
      </View>
      <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={{ flexDirection: "row", flexGrow: 1 }}>
          <View style={{ width: "40%", maxWidth: 288, minWidth: 180, flexShrink: 0, borderRightWidth: 1, borderRightColor: t.border }}>
            <View style={{ height: 28, borderBottomWidth: 1, borderBottomColor: t.border }} />
            {rows.map((prop) => (
              <Row
                key={prop}
                keying={keying}
                item={ref}
                keyed={keyed}
                prop={prop}
                active={prop === active}
                value={valueAt(listOf(prop), held, keyed.constant(prop))}
                off={!!listOf(prop).length && at === null}
                at={at}
                time={time}
              />
            ))}
          </View>
          <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 16 }}>
            <Ruler secs={keyed.secs} onSeek={seek} />
            {view === "dopesheet" ? (
              rows.map((prop) => <Lane key={prop} prop={prop} active={prop === active} list={listOf(prop)} keyed={keyed} at={at} keying={keying} dragging={dragging} startDrag={startDrag} />)
            ) : (
              <Curves rows={rows} active={active} listOf={listOf} plotOf={plotOf} at={at} dragging={dragging} startDrag={startDrag} minHeight={rows.length * ROW_PX} />
            )}
            <PaneHead playback={keying.playback} fps={fps} keyed={keyed} />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

type StartDrag = (x: number, y: number, prop: KeyProperty, index: number, box: ViewHandle | null, curves: boolean, handle?: 1 | 2) => void;

// A row's lane of the Dopesheet: its Keyframes' diamonds, each pressed to go to it and dragged to move it.
function Lane({
  prop,
  active,
  list,
  keyed,
  at,
  keying,
  dragging,
  startDrag,
}: {
  prop: KeyProperty;
  active: boolean;
  list: Keyframe[];
  keyed: KeyedItem;
  at: number | null;
  keying: Keying;
  dragging: (begin: Begin) => ViewProps;
  startDrag: StartDrag;
}) {
  const t = useTokens();
  const lane = useRef<ViewHandle>(null);
  return (
    <View
      ref={lane}
      onTouchStart={() => keying.onTouch?.(prop)}
      style={{ height: ROW_PX, borderBottomWidth: 1, borderBottomColor: withAlpha(t.border, 0.6), backgroundColor: active ? withAlpha(t.accent, 0.05) : "transparent" }}
    >
      <View style={{ position: "absolute", left: 0, right: 0, top: ROW_PX / 2 - 1, height: 2, borderRadius: 1, backgroundColor: list.length ? t.border : withAlpha(t.border, 0.4) }} />
      {list.map((key, index) => (
        <View
          key={index}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${KEY_FIELDS[prop].label} Keyframe at ${key.at.toFixed(2)} s`}
          accessibilityHint="Tap to go to it, drag to move it"
          style={{ position: "absolute", top: ROW_PX / 2 - 12, left: `${(key.at / keyed.secs) * 100}%`, marginLeft: -12, width: 24, height: 24, alignItems: "center", justifyContent: "center" }}
          {...dragging((x, y) => startDrag(x, y, prop, index, lane.current, false))}
        >
          <DiamondMark filled={at !== null && keyAt(list, at) === index} />
        </View>
      ))}
    </View>
  );
}

function DiamondMark({ filled, small }: { filled: boolean; small?: boolean }) {
  const t = useTokens();
  const size = small ? 8 : 10;
  return (
    <View
      style={{
        width: size,
        height: size,
        transform: [{ rotate: "45deg" }],
        borderRadius: 2,
        borderWidth: 1.5,
        borderColor: t.accentText,
        backgroundColor: filled ? t.accentText : t.surfaceRaised,
      }}
    />
  );
}

// The playhead over the ruler and the views, where it is in the item; not drawn outside it.
function PaneHead({ playback, fps, keyed }: { playback: Keying["playback"]; fps: number; keyed: KeyedItem }) {
  const t = useTokens();
  const time = usePlayback(playback, (now) => onFrame(now, fps));
  const share = (time - keyed.start) / keyed.secs;
  if (!(share >= 0 && share <= 1)) return null;
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 16, right: 16 }}>
      <View style={{ position: "absolute", top: 0, bottom: 0, left: `${share * 100}%`, width: 2, marginLeft: -1, backgroundColor: t.text, zIndex: 20 }}>
        <View style={{ position: "absolute", top: -2, left: -4, width: 10, height: 10, transform: [{ rotate: "45deg" }], borderRadius: 2, backgroundColor: t.text }} />
      </View>
    </View>
  );
}

/** The ruler in the item's own seconds: a press or a drag on it moves the playhead there. */
function Ruler({ secs, onSeek }: { secs: number; onSeek: (secs: number) => void }) {
  const t = useTokens();
  const ruler = useRef<ViewHandle>(null);
  const box = useRef<{ left: number; width: number } | null>(null);
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => secs / s <= 8) ?? 60;
  const ticks = [];
  for (let tick = 0; tick <= secs + 1e-6; tick += step) ticks.push(Math.round(tick * 100) / 100);
  const seekAt = (x: number) => box.current && onSeek(((x - box.current.left) / box.current.width) * secs);
  return (
    <View
      ref={ruler}
      importantForAccessibility="no-hide-descendants"
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        const x = event.nativeEvent.pageX;
        ruler.current?.measureInWindow((left, _top, width) => {
          box.current = { left, width };
          seekAt(x);
        });
      }}
      onResponderMove={(event) => seekAt(event.nativeEvent.pageX)}
      onResponderRelease={() => (box.current = null)}
      onResponderTerminate={() => (box.current = null)}
      style={{ height: 28, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: t.border }}
    >
      {ticks.map((tick) => (
        <View key={tick} pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: `${(tick / secs) * 100}%`, borderLeftWidth: 1, borderLeftColor: t.border, paddingLeft: 4, justifyContent: "center" }}>
          <T tone="muted" tabular style={{ fontSize: 11, lineHeight: 28 }}>
            {`${step < 1 ? tick.toFixed(step < 0.25 ? 1 : 2).replace(/0$/, "") : tick}s`}
          </T>
        </View>
      ))}
    </View>
  );
}

/**
 * The Curves: every keyed row's curve, faint, each over its own range, and the active row's bold,
 * with its range's labels, its Keyframes as dots dragged in time and value, and two Ease handles per
 * span. A dot pressed takes the playhead to it.
 */
function Curves({
  rows,
  active,
  listOf,
  plotOf,
  at,
  dragging,
  startDrag,
  minHeight,
}: {
  rows: KeyProperty[];
  active: KeyProperty;
  listOf: (prop: KeyProperty) => Keyframe[];
  plotOf: (prop: KeyProperty) => Plot;
  at: number | null;
  dragging: (begin: Begin) => ViewProps;
  startDrag: StartDrag;
  minHeight: number;
}) {
  const t = useTokens();
  const box = useRef<ViewHandle>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const list = listOf(active);
  const plot = plotOf(active);
  const { label, unit, scale } = KEY_FIELDS[active];
  const shown = (value: number) => `${Math.round(value * scale * 10) / 10}${unit}`;
  const percent = (point: PlotPoint) => ({ left: `${point.x * 100}%` as const, top: `${point.y * 100}%` as const });
  const spans = list.map((_, index) => easeHandles(list, index, plot)).filter((span) => span !== null);
  return (
    <View style={{ flex: 1, paddingVertical: 16, minHeight }}>
      <View ref={box} onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })} style={{ flex: 1 }}>
        {size ? (
          <Svg pointerEvents="none" width={size.width} height={size.height} viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
            {[0, 0.25, 0.5, 0.75, 1].map((y) => (
              <Line key={y} x1={0} x2={1} y1={y} y2={y} stroke={t.border} strokeWidth={1} vectorEffect="non-scaling-stroke" opacity={y % 1 ? 0.5 : 1} />
            ))}
            {rows
              .filter((prop) => prop !== active && listOf(prop).length)
              .map((prop) => (
                <Path key={prop} d={curvePath(listOf(prop), plotOf(prop))} fill="none" stroke={t.accent} strokeWidth={1} opacity={0.3} vectorEffect="non-scaling-stroke" />
              ))}
            {list.length > 0 ? <Path d={curvePath(list, plot)} fill="none" stroke={t.accent} strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
            {spans.map((span, index) => (
              <G key={index} stroke={t.muted} strokeWidth={1}>
                <Line x1={span.from.x} y1={span.from.y} x2={span.first.x} y2={span.first.y} vectorEffect="non-scaling-stroke" />
                <Line x1={span.to.x} y1={span.to.y} x2={span.second.x} y2={span.second.y} vectorEffect="non-scaling-stroke" />
              </G>
            ))}
          </Svg>
        ) : null}
        {list.length > 0 ? (
          <>
            <T tone="muted" tabular style={{ position: "absolute", left: 4, top: -16, fontSize: 11, lineHeight: 16 }}>
              {shown(plot.high)}
            </T>
            <T tone="muted" tabular style={{ position: "absolute", left: 4, bottom: -16, fontSize: 11, lineHeight: 16 }}>
              {shown(plot.low)}
            </T>
          </>
        ) : (
          <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
            <T size="sm" tone="muted">{`${label} has no Keyframes: its ◆ adds one at the playhead.`}</T>
          </View>
        )}
        {/* A handle can sit on its Keyframe's dot (a Linear span's do): it is over the dot, and smaller, so both can be taken. */}
        {spans.map((span, index) =>
          ([1, 2] as const).map((handle) => (
            <View
              key={`${index}:${handle}`}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={`${label}: Ease handle ${handle} of the span to Keyframe ${index + 2}`}
              accessibilityHint="Drag to shape the Ease"
              hitSlop={8}
              style={{ position: "absolute", ...percent(handle === 1 ? span.first : span.second), marginLeft: -7, marginTop: -7, width: 14, height: 14, alignItems: "center", justifyContent: "center", zIndex: 20 }}
              {...dragging((x, y) => startDrag(x, y, active, index + 1, box.current, true, handle))}
            >
              <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: t.muted }} />
            </View>
          )),
        )}
        {list.map((key, index) => (
          <View
            key={index}
            accessible
            accessibilityRole="button"
            accessibilityLabel={`${label} Keyframe at ${key.at.toFixed(2)} s, ${shown(key.value)}`}
            accessibilityHint="Tap to go to it, drag to move it in time and value"
            style={{ position: "absolute", ...percent(plotPoint(plot, key.at, key.value)), marginLeft: -12, marginTop: -12, width: 24, height: 24, alignItems: "center", justifyContent: "center", zIndex: 10 }}
            {...dragging((x, y) => startDrag(x, y, active, index, box.current, true))}
          >
            <View
              style={{
                width: 12,
                height: 12,
                borderRadius: 6,
                borderWidth: 2,
                borderColor: t.accentText,
                backgroundColor: at !== null && keyAt(list, at) === index ? t.accentText : t.surfaceRaised,
              }}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * A row of the pane: its property's value at the playhead, typed in (auto-keyed as in the inspector:
 * a Keyframe at the playhead once it has some, else its constant), and its own ‹ ◆ ›. Touching it
 * makes it the active row.
 */
function Row({
  keying,
  item,
  keyed,
  prop,
  active,
  value,
  off,
  at,
  time,
}: {
  keying: Keying;
  item: KeyedRef;
  keyed: KeyedItem;
  prop: KeyProperty;
  active: boolean;
  value: number;
  off: boolean;
  at: number | null;
  time: number;
}) {
  const t = useTokens();
  const { label, unit, scale } = KEY_FIELDS[prop];
  const isKeyed = !!keyed.keys[prop]?.length;
  // A keyed turn may go further than the Transform's own ±360°.
  const [low, high] = keyedRange(prop, isKeyed, canvasIn(keying));
  const write = (shown: number) => {
    const outcome = writeItemKey(keying, item, prop, Math.min(Math.max(shown / scale, low), high), time);
    applyKeyed(keying, outcome, keyedGroup(`keyframes:${refName(item)}:${prop}`, isKeyed, at));
  };
  return (
    <View
      onTouchStart={() => keying.onTouch?.(prop)}
      style={{
        height: ROW_PX,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderBottomWidth: 1,
        borderBottomColor: withAlpha(t.border, 0.6),
        paddingLeft: 12,
        paddingRight: 4,
        backgroundColor: active ? withAlpha(t.accent, 0.1) : "transparent",
      }}
    >
      <T size="sm" weight={active ? "600" : "400"} tone={active ? "text" : "muted"} numberOfLines={1} style={{ width: 64, flexShrink: 0 }}>
        {label}
      </T>
      <ValueField label={label} unit={unit} value={value * scale} range={[low * scale, high * scale]} disabled={off} onChange={write} />
      <KeyCluster item={item} property={prop} label={label} />
    </View>
  );
}

/** A number typed in, as the inspector's: kept within `range`, shown to a tenth, what is typed kept while it has the focus. */
function ValueField({
  label,
  unit,
  value,
  range,
  disabled,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  range: readonly [number, number];
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const t = useTokens();
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <View style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
      <TextInput
        accessibilityLabel={label}
        keyboardType="numeric"
        editable={!disabled}
        value={typed ?? String(Math.round(value * 10) / 10)}
        onChangeText={(text) => {
          setTyped(text);
          const number = Number(text.replace(",", "."));
          if (text.trim() !== "" && Number.isFinite(number)) onChange(Math.min(Math.max(number, range[0]), range[1]));
        }}
        onBlur={() => setTyped(null)}
        selectionColor={t.accent}
        cursorColor={t.accent}
        style={[
          TYPE.sm,
          {
            height: 28,
            width: "100%",
            minWidth: 0,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: t.border,
            backgroundColor: t.fill,
            paddingVertical: 2,
            paddingLeft: 8,
            paddingRight: 28,
            color: t.text,
            fontVariant: ["tabular-nums"],
            opacity: disabled ? 0.5 : 1,
          },
        ]}
      />
      <T size="xs" tone="muted" style={{ position: "absolute", right: 8 }}>
        {unit}
      </T>
    </View>
  );
}
