import { Minus, Plus, UnfoldHorizontal } from "lucide-react-native";
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react";
import {
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { formatClock } from "@/shared/format";
import type { LoopRegion } from "@/shared/pages/job/editor/loop";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import type { Area, TimelineView } from "@/shared/pages/job/advanced/AdvancedTimeline";
import { useAgentMark, type PresenceMark } from "@/shared/pages/job/advanced/agent/presence";
import { onFrame, revealScroll, type LoopMarks } from "@/shared/pages/job/advanced/playhead";
import { MAX_ZOOM, zoomAboutPlayhead, type ZoomedView } from "@/shared/pages/job/advanced/timelineView";
import { Button, useReducedMotion } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens } from "@/ui/theme";

// Ported from frontend/src/pages/job/advanced/AdvancedTimeline.tsx, as its phone mode is: no mouse,
// no rubber band, no Skim, no drag and drop, no keyboard. The web's one scroller with a sticky ruler
// and sticky labels is, on a phone, the ruler above a vertical ScrollView holding a horizontal one;
// the labels are moved along with the horizontal scroll (natively, an Animated value), and the ruler
// against it. Pointer events are React Native's responder events: a press that should scroll leaves
// the touch to the scroll views, a press that holds (the ruler, a handle) blocks them at once, and an
// item lifted by a long press stills them while it is dragged.

export type { Area, TimelineView };

// The labels' column, by default (a phone's), in dp: its Tracks' names.
const LABEL_WIDTH = 64;
// An edge comes within this many dp of a snap point to snap to it.
const SNAP_PX = 8;
// A touch held this long without moving lifts the item under it, to be dragged; one that moves
// sooner scrolls the timeline.
const LONG_PRESS_MS = 350;
const SLOP_PX = 8;
// A touch that moves further than this before it lifts is a swipe, not a tap.
const TAP_SLOP_PX = 8;
// The accessibility actions move an item this far.
const STEP_SECS = 0.1;
// The zoom buttons zoom in or out by this much.
const ZOOM_STEP = 1.5;
// The ruler's height (the web's h-7).
const RULER_HEIGHT = 28;
// A finger on a picked item's edge, this many dp in from it, trims it (its grip is drawn 12 dp wide).
const EDGE_HIT = 16;
const EDGE_WIDTH = 12;
// A Loop Region's end, as wide for a finger.
const LOOP_END_HIT = 24;

/**
 * How the tracks are drawn: dp a second, and how a time snaps. All times are Timeline time. On a
 * phone `timeAt` takes a touch's `pageX` (the web's clientX), and `xAt` gives where a touch is in dp
 * from 0 s, unclamped (an item's own edge test).
 */
export interface TimeGeometry {
  pps: number;
  duration: number;
  // `time`, moved onto the nearest snap point (the playhead, the Clip's ends, items' edges but
  // `own`) within SNAP_PX, or as it is.
  snap: (time: number, own?: number[]) => number;
  timeAt: (pageX: number) => number;
  xAt: (pageX: number) => number;
  view: TimelineView;
  // The Video Track's row's top, in dp from the top of the tracks' content, once laid out (the web's
  // `[data-track=video]`, which the Agent's cursor goes to for a Segment or a Transition).
  videoTop: () => number | null;
  // The labels' column's width, where 0 s is in the tracks' content.
  labelWidth: number;
}

// What the rows, items and handles of a Timeline share with it.
interface Frame {
  labelWidth: number;
  // The horizontal scroll, natively: the labels move with it.
  scrollX: Animated.Value;
  // An item lifted (or a pinch) stills the scroll views while it lasts.
  hold: (held: boolean) => void;
  // The Video Track's row, where it is laid out in the rows.
  videoRow: (y: number, height: number) => void;
}

const FrameContext = createContext<Frame | null>(null);

/**
 * The Advanced Edit's multi-track Timeline, in Timeline time (seconds into the output): a ruler, the
 * tracks `children` draws, and the playhead over them. A tap anywhere off the items (on the ruler or
 * the tracks) moves the playhead there, and dragging on the ruler scrubs; a swipe on the tracks
 * scrolls. Zoomed by its buttons or by pinching with two fingers, about them; its Fit button (or
 * `fitRef`, called) zooms and scrolls to what `toFit` gives for its width and zoom (Zoom to fit); and
 * `zoomStepRef`, called, zooms in (1) or out (-1) a button's step about the playhead. While paused, a
 * playhead moved out of view (a frame step, a jump) is scrolled back into it. With `loop`, the ruler
 * shows the Loop Region as a band, lit while Loop is on, whose ends are dragged. With `keyMarks`, the
 * picked item's Keyframes are diamonds on the ruler's floor (KeyMarks).
 *
 * `onBand`, `onClear` and `skimmable` are the web's desktop props (a mouse's rubber band, its click
 * off the items, the Skim): taken so the shell passes the same props, and not used on a phone.
 */
export function AdvancedTimeline({
  duration,
  playback,
  fps,
  snapPoints,
  history,
  tools,
  modes,
  adds,
  toFit,
  fitRef,
  zoomStepRef,
  labelWidth = LABEL_WIDTH,
  loop,
  keyMarks,
  children,
}: {
  duration: number;
  playback: Playback;
  // The Clip's frame rate: the playhead is drawn on its frames.
  fps: number;
  // Edges items snap to, besides the playhead and the Clip's ends.
  snapPoints: number[];
  // The bar's groups above the tracks, each set off by a divider: undo and redo (`history`); the
  // picked items' buttons (`tools`); the Timeline's switches (`modes`); what adds an asset (`adds`).
  // The zoom buttons are on the right.
  history?: ReactNode;
  tools?: ReactNode;
  modes?: ReactNode;
  adds?: ReactNode;
  onBand?: (items: (Area & { key: string })[], band: Area, add: boolean) => void;
  onClear?: () => void;
  // The view Zoom to fit gives on a Timeline `width` dp wide for its times, now at `zoom`; and, set
  // to Zoom to fit, a ref for its shortcut.
  toFit: (timeline: { width: number; zoom: number }) => ZoomedView;
  fitRef: Ref<() => void>;
  // Set to zoom in (1) or out (-1) about the playhead.
  zoomStepRef: Ref<(direction: 1 | -1) => void>;
  skimmable?: boolean;
  // The labels' column's width, in dp.
  labelWidth?: number;
  // The Loop Region (none without marks), whether Loop is on, and the marks its ends are dragged to.
  loop?: { region: LoopRegion | null; on: boolean; onMarks: (marks: LoopMarks) => void };
  // While the Pick is one item with Keyframes: its diamonds on the ruler, and what a drag of one does.
  keyMarks?: KeyMarksOf;
  children: (geometry: TimeGeometry) => ReactNode;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const horizontal = useRef<ScrollViewInstance>(null);
  const vertical = useRef<ScrollViewInstance>(null);
  const body = useRef<ComponentRef<typeof View>>(null);
  const [width, setWidth] = useState(360);
  const [rowsHeight, setRowsHeight] = useState(0);
  const [zoom, setZoom] = useState(1);
  // While an item is lifted or two fingers pinch: the scroll views keep still.
  const [held, setHeld] = useState(false);
  // The horizontal scroll: natively for what moves with it, and here for the maths.
  const [scrollX] = useState(() => new Animated.Value(0));
  const scrolled = useRef(0);
  // The body's left edge in the window, for a touch's pageX.
  const bodyLeft = useRef(0);
  // A zoom about a point: the time under it and where it is in the view, kept there after the zoom.
  const anchor = useRef<{ time: number; offset: number } | null>(null);
  // A scroll waiting for the content to be laid out at its new width.
  const pending = useRef<{ x: number; width: number } | null>(null);
  // The tracks' width for the whole Clip at 1×, and its dp a second then.
  const usable = Math.max(width - labelWidth - 16, 100);
  const fit = usable / Math.max(duration, 1);
  const pps = fit * zoom;
  const total = Math.max(duration * pps, 0);
  const contentWidth = total + labelWidth + 16;
  const sizes = useRef({ width, labelWidth, pps, reduced });
  sizes.current = { width, labelWidth, pps, reduced };
  const [scrollListeners] = useState(() => new Set<() => void>());
  const [byHand] = useState(() => new Set<() => void>());
  const movedByHand = () => {
    for (const listener of byHand) listener();
  };

  const view = useMemo<TimelineView>(
    () => ({
      visible: () => {
        const { width, labelWidth } = sizes.current;
        return { left: scrolled.current, right: scrolled.current + width - labelWidth };
      },
      subscribe: (listener) => {
        scrollListeners.add(listener);
        return () => void scrollListeners.delete(listener);
      },
      scrollTo: (left) => horizontal.current?.scrollTo({ x: Math.max(0, left), animated: !sizes.current.reduced }),
      byHand: (listener) => {
        byHand.add(listener);
        return () => void byHand.delete(listener);
      },
    }),
    [byHand, scrollListeners],
  );

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
        useNativeDriver: true,
        listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrolled.current = event.nativeEvent.contentOffset.x;
          for (const listener of scrollListeners) listener();
        },
      }),
    [scrollX, scrollListeners],
  );

  // Scrolled to `x` at once, here as well as on screen.
  const scrollNow = (x: number) => {
    const to = Math.max(0, x);
    scrolled.current = to;
    horizontal.current?.scrollTo({ x: to, animated: false });
  };

  // The time under a touch, and where it is in dp from 0 s.
  const xAt = (pageX: number) => pageX - bodyLeft.current - labelWidth + scrolled.current;
  const timeAt = (pageX: number) => Math.min(Math.max(xAt(pageX) / pps, 0), duration);

  const zoomRef = useRef({ zoom, timeAt });
  zoomRef.current = { zoom, timeAt };
  function zoomTo(next: number, pageX?: number) {
    movedByHand();
    const clamped = Math.min(Math.max(next, 1), MAX_ZOOM);
    const x = pageX ?? bodyLeft.current + labelWidth + (width - labelWidth) / 2;
    anchor.current = { time: zoomRef.current.timeAt(x), offset: x - bodyLeft.current - labelWidth };
    setZoom(clamped);
  }
  const zoomToRef = useRef(zoomTo);
  zoomToRef.current = zoomTo;

  // While paused, a playhead that moved out of view is brought back into it. A time that stays (an
  // edit re-seeking it) leaves the view where the owner scrolled it.
  useEffect(() => {
    let shown = playback.time;
    return playback.subscribe(() => {
      if (playback.playing || Math.abs(playback.time - shown) < 1e-3) return;
      shown = playback.time;
      const { left, right } = view.visible();
      const scroll = revealScroll(shown * sizes.current.pps, { scroll: left, width: right - left });
      if (scroll !== left) scrollNow(scroll);
    });
  }, [playback, view]);

  // At a new zoom, the anchor kept where it was: at once, and again once the content is laid out
  // at its new width (a scroll past the old width would stop short).
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const x = Math.max(0, anchor.current.time * pps - anchor.current.offset);
    anchor.current = null;
    pending.current = { x, width: contentWidth };
    scrollNow(x);
    for (const listener of scrollListeners) listener();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pps]);

  // Zoom to fit: at a new zoom, the scroll is kept for once it is drawn.
  function fitView() {
    movedByHand();
    const fitted = toFit({ width: usable, zoom });
    if (fitted.zoom === zoom) {
      view.scrollTo(fitted.scroll);
      return;
    }
    anchor.current = { time: fitted.scroll / (fit * fitted.zoom), offset: 0 };
    setZoom(fitted.zoom);
  }
  useImperativeHandle(fitRef, () => fitView);

  // A zoom step's: about the playhead, the scroll kept for once it is drawn.
  function zoomAbout(direction: 1 | -1) {
    movedByHand();
    const factor = direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
    const next = zoomAboutPlayhead({ zoom, scroll: scrolled.current, width: usable, duration, playhead: playback.time, factor });
    if (next.zoom === zoom) return;
    anchor.current = { time: next.scroll / (fit * next.zoom), offset: 0 };
    setZoom(next.zoom);
  }
  useImperativeHandle(zoomStepRef, () => zoomAbout);

  // Two fingers pinch, about their middle: taken from whatever had the touch, and coalesced to a frame.
  const pinch = useRef<{ distance: number; zoom: number; frame: number; target: { zoom: number; middle: number } | null } | null>(null);
  const spread = (event: GestureResponderEvent) => {
    const [a, b] = event.nativeEvent.touches;
    return { distance: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY), middle: (a.pageX + b.pageX) / 2 };
  };
  const endPinch = () => {
    if (pinch.current?.frame) cancelAnimationFrame(pinch.current.frame);
    pinch.current = null;
    setHeld(false);
  };
  const pinching = {
    onStartShouldSetResponderCapture: (event: GestureResponderEvent) => event.nativeEvent.touches.length >= 2,
    onMoveShouldSetResponderCapture: (event: GestureResponderEvent) => event.nativeEvent.touches.length >= 2,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => {
      if (event.nativeEvent.touches.length >= 2) pinch.current = { distance: spread(event).distance, zoom: zoomRef.current.zoom, frame: 0, target: null };
      movedByHand();
      setHeld(true);
      return true;
    },
    onResponderMove: (event: GestureResponderEvent) => {
      if (event.nativeEvent.touches.length < 2) return;
      const { distance, middle } = spread(event);
      if (!pinch.current) pinch.current = { distance, zoom: zoomRef.current.zoom, frame: 0, target: null };
      const gesture = pinch.current;
      gesture.target = { zoom: (gesture.zoom * distance) / Math.max(gesture.distance, 1), middle };
      if (gesture.frame) return;
      gesture.frame = requestAnimationFrame(() => {
        gesture.frame = 0;
        if (gesture.target) zoomToRef.current(gesture.target.zoom, gesture.target.middle);
      });
    },
    onResponderRelease: endPinch,
    onResponderTerminate: endPinch,
  };

  // A press on the tracks off the items: a tap moves the playhead where it lifts, a swipe scrolls
  // (the scroll view takes it). The labels' column isn't time.
  const tap = useRef<{ x: number; y: number } | null>(null);
  const tapping = {
    onStartShouldSetResponder: (event: GestureResponderEvent) => event.nativeEvent.pageX >= bodyLeft.current + labelWidth,
    onResponderGrant: (event: GestureResponderEvent) => {
      tap.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const start = tap.current;
      if (start && Math.hypot(event.nativeEvent.pageX - start.x, event.nativeEvent.pageY - start.y) > TAP_SLOP_PX) tap.current = null;
    },
    onResponderRelease: (event: GestureResponderEvent) => {
      if (tap.current) playback.seek(timeAt(event.nativeEvent.pageX));
      tap.current = null;
    },
    onResponderTerminate: () => {
      tap.current = null;
    },
  };

  // The ruler scrubs at once and while dragged; it keeps the touch from the scroll views.
  const scrubbing = {
    onStartShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => {
      playback.seek(timeAt(event.nativeEvent.pageX));
      return true;
    },
    onResponderMove: (event: GestureResponderEvent) => playback.seek(timeAt(event.nativeEvent.pageX)),
  };

  // Once, as it first has room: the Video Track scrolled into view under the ruler, when the Tracks
  // above it push it out of a short Timeline.
  const videoShown = useRef(false);
  const rowsHeightRef = useRef(0);
  rowsHeightRef.current = rowsHeight;
  const videoAt = useRef<{ y: number; height: number } | null>(null);
  const revealVideo = () => {
    const row = videoAt.current;
    const room = rowsHeightRef.current;
    if (videoShown.current || !row || !room) return;
    videoShown.current = true;
    // Its bottom at the view's, or its top under the ruler when it can't all show.
    if (row.y + row.height > room) vertical.current?.scrollTo({ y: Math.min(row.y + row.height - room, row.y), animated: false });
  };
  useEffect(revealVideo, [rowsHeight]);

  const frame = useMemo<Frame>(
    () => ({
      labelWidth,
      scrollX,
      hold: setHeld,
      videoRow: (y, height) => {
        videoAt.current = { y, height };
        revealVideo();
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labelWidth, scrollX],
  );

  const geometry: TimeGeometry = {
    pps,
    duration,
    timeAt,
    xAt,
    view,
    videoTop: () => videoAt.current?.y ?? null,
    labelWidth,
    snap: (time, own = []) => {
      const points = [0, duration, playback.time, ...snapPoints].filter((point) => !own.some((o) => Math.abs(o - point) < 1e-6));
      let best = time;
      let distance = SNAP_PX / pps;
      for (const point of points) {
        if (Math.abs(point - time) < distance) {
          best = point;
          distance = Math.abs(point - time);
        }
      }
      return best;
    },
  };

  const against = useMemo(() => Animated.multiply(scrollX, -1), [scrollX]);
  const groups = [history, tools, modes, adds].filter(Boolean);

  return (
    <FrameContext.Provider value={frame}>
      <View style={{ flex: 1, minHeight: 0 }}>
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 8 }}>
          {/* The tools scroll sideways, so that the zoom's buttons always show. */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexShrink: 1 }} contentContainerStyle={{ alignItems: "center", gap: 4 }}>
            {groups.map((group, i) => (
              <Fragment key={i}>
                {i > 0 && <ToolDivider />}
                {group}
              </Fragment>
            ))}
          </ScrollView>
          <View accessibilityLabel="Zoom" style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <Button size="icon" variant="ghost" onPress={() => zoomTo(zoom / ZOOM_STEP)} disabled={zoom <= 1} accessibilityLabel="Zoom out">
              <Minus size={16} color={t.muted} />
            </Button>
            <Button size="icon" variant="ghost" onPress={() => zoomTo(zoom * ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} accessibilityLabel="Zoom in">
              <Plus size={16} color={t.muted} />
            </Button>
            <Button size="icon" variant="ghost" onPress={fitView} accessibilityLabel="Zoom to fit">
              <UnfoldHorizontal size={16} color={t.muted} />
            </Button>
          </View>
        </View>
        <View
          ref={body}
          {...pinching}
          onLayout={(event: LayoutChangeEvent) => {
            setWidth(event.nativeEvent.layout.width);
            body.current?.measureInWindow((x) => {
              bodyLeft.current = x;
            });
          }}
          style={{ flex: 1, minHeight: 0 }}
        >
          {/* The ruler stays at the top as the Tracks scroll under it. */}
          <View style={{ height: RULER_HEIGHT, flexDirection: "row", backgroundColor: t.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border, zIndex: 30 }}>
            <View style={{ width: labelWidth, backgroundColor: t.bg }} />
            <View {...scrubbing} accessibilityLabel="Ruler: tap or drag to move the playhead" style={{ flex: 1, overflow: "hidden" }}>
              <Animated.View style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: total + 16, transform: [{ translateX: against }] }}>
                <Ruler duration={duration} pps={pps} />
                {loop?.region ? <LoopBand region={loop.region} on={loop.on} pps={pps} fps={fps} timeAt={timeAt} onMarks={loop.onMarks} /> : null}
                {keyMarks ? <KeyMarks {...keyMarks} duration={duration} pps={pps} playback={playback} /> : null}
                <PlayheadHead playback={playback} fps={fps} pps={pps} />
              </Animated.View>
            </View>
          </View>
          <ScrollView
            ref={vertical}
            scrollEnabled={!held}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            onLayout={(event) => setRowsHeight(event.nativeEvent.layout.height)}
            style={{ flex: 1 }}
            contentContainerStyle={{ flexGrow: 1 }}
          >
            <Animated.ScrollView
              ref={horizontal}
              horizontal
              scrollEnabled={!held}
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              overScrollMode="never"
              scrollEventThrottle={16}
              onScroll={onScroll}
              onScrollBeginDrag={movedByHand}
              onContentSizeChange={(contentW) => {
                const waiting = pending.current;
                if (waiting && Math.abs(contentW - waiting.width) < 1) {
                  pending.current = null;
                  scrollNow(waiting.x);
                }
              }}
            >
              <View {...tapping} style={{ width: contentWidth, minHeight: rowsHeight, paddingBottom: 8 }}>
                {children(geometry)}
                <PlayheadLine playback={playback} fps={fps} pps={pps} labelWidth={labelWidth} />
              </View>
            </Animated.ScrollView>
          </ScrollView>
        </View>
      </View>
    </FrameContext.Provider>
  );
}

/** A divider between the bar's groups (the web's ToolDivider). */
function ToolDivider() {
  const t = useTokens();
  return <View style={{ marginHorizontal: 4, height: 24, width: StyleSheet.hairlineWidth * 2, backgroundColor: t.border, flexShrink: 0 }} />;
}

/**
 * A track: its label, kept at the left as the Timeline scrolls, and its items, placed by time. On a
 * phone its height is in dp (the web's Tailwind class: h-9 is 36, h-18 72, h-8 32), and `track`
 * names the Video Track's row (the web's `data-track`), scrolled into view. Nothing is dropped on it.
 */
export function TrackRow({
  label,
  height = 36,
  style,
  track,
  dimmed = false,
  locked = false,
  children,
}: {
  label: ReactNode;
  height?: number;
  style?: StyleProp<ViewStyle>;
  track?: string;
  // Its items faded: its Track is hidden in the preview.
  dimmed?: boolean;
  // Its items out of reach: its Track is locked (a tap there moves the playhead).
  locked?: boolean;
  children: ReactNode;
}) {
  const t = useTokens();
  const frame = useContext(FrameContext);
  const labelWidth = frame?.labelWidth ?? LABEL_WIDTH;
  return (
    <View
      onLayout={track === "video" && frame ? (event) => frame.videoRow(event.nativeEvent.layout.y, event.nativeEvent.layout.height) : undefined}
      style={[{ height, flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border }, style]}
    >
      <View pointerEvents={locked ? "none" : "box-none"} style={{ flex: 1, marginLeft: labelWidth, opacity: dimmed ? 0.4 : 1 }}>
        {children}
      </View>
      <Animated.View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 0,
          width: labelWidth,
          zIndex: 20,
          justifyContent: "center",
          paddingHorizontal: 8,
          backgroundColor: withAlpha(t.bg, 0.9),
          transform: frame ? [{ translateX: frame.scrollX }] : [],
        }}
      >
        {typeof label === "string" ? (
          <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.muted }}>
            {label}
          </Text>
        ) : (
          label
        )}
      </Animated.View>
    </View>
  );
}

// Ticks every 0.5, 1, 2, 5, 10, 15, 30 or 60 s, whichever leaves room for the labels.
function Ruler({ duration, pps }: { duration: number; pps: number }) {
  const t = useTokens();
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 56) ?? 60;
  const ticks = [];
  for (let at = 0; at <= duration + 1e-6; at += step) ticks.push(Math.round(at * 10) / 10);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {ticks.map((at) => (
        <View key={at} style={{ position: "absolute", top: 0, bottom: 0, left: at * pps, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border, paddingLeft: 4 }}>
          <Text style={{ fontSize: 11, lineHeight: RULER_HEIGHT, color: t.muted, fontVariant: ["tabular-nums"] }}>
            {step < 1 && at % 1 ? at.toFixed(1) : formatClock(at)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The Loop Region on the ruler: a band from In to Out, lit while Loop is on. Its ends are dragged,
 * on the Clip's frames, to move In or Out (past the other, they swap); the band itself lets the
 * ruler scrub through it, and a drag of an end isn't a scrub.
 */
function LoopBand({
  region,
  on,
  pps,
  fps,
  timeAt,
  onMarks,
}: {
  region: LoopRegion;
  on: boolean;
  pps: number;
  fps: number;
  timeAt: (pageX: number) => number;
  onMarks: (marks: LoopMarks) => void;
}) {
  const t = useTokens();
  // The end being dragged, and where the other one stays.
  const drag = useRef<{ end: keyof LoopMarks; fixed: number } | null>(null);
  const end = (which: keyof LoopMarks) => (
    <View
      key={which}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={() => {
        drag.current = { end: which, fixed: which === "in" ? region.out : region.in };
        return true;
      }}
      onResponderMove={(event) => {
        const gesture = drag.current;
        if (!gesture) return;
        const time = onFrame(timeAt(event.nativeEvent.pageX), fps);
        onMarks(gesture.end === "in" ? { in: time, out: gesture.fixed } : { in: gesture.fixed, out: time });
      }}
      onResponderRelease={() => {
        drag.current = null;
      }}
      onResponderTerminate={() => {
        drag.current = null;
      }}
      style={{ position: "absolute", top: 0, bottom: 0, width: LOOP_END_HIT, left: region[which] * pps - LOOP_END_HIT / 2, alignItems: "center" }}
    >
      <View pointerEvents="none" style={{ width: 2, height: "100%", backgroundColor: on ? t.accent : t.muted }} />
    </View>
  );
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: 0, bottom: 0, left: region.in * pps, width: (region.out - region.in) * pps, backgroundColor: on ? withAlpha(t.accent, 0.25) : t.fill }}
      />
      {end("in")}
      {end("out")}
    </View>
  );
}

/**
 * The picked item's Keyframes on the ruler: its diamonds (`marks`, Timeline times, from keyMarks in
 * timelineView.ts), and `onMove`, which moves every Keyframe at the instant `from` to `to` as one
 * `group` of changes.
 */
export interface KeyMarksOf {
  marks: number[];
  onMove: (from: number, to: number, group: string) => void;
}

let keyMarkGestures = 0;

/**
 * The picked item's diamonds on the ruler's floor, those within the Clip: a tap moves the playhead to
 * one; a drag moves every Keyframe at its instant (`onMove`, from the edits as they were when it was
 * grabbed), as one step of undo. A diamond is pressed anywhere down the ruler, 32 dp wide, as the
 * web's are under a finger.
 */
function KeyMarks({ marks, onMove, duration, pps, playback }: KeyMarksOf & { duration: number; pps: number; playback: Playback }) {
  const t = useTokens();
  const drag = useRef<{ mark: number; x: number; moved: boolean; move: KeyMarksOf["onMove"]; group: string } | null>(null);
  const end = (lifted: boolean) => {
    const gesture = drag.current;
    drag.current = null;
    if (gesture && !gesture.moved && lifted) playback.seek(gesture.mark);
  };
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {marks
        .filter((mark) => mark <= duration + 1e-6)
        .map((mark, i) => (
          <View
            key={i}
            accessibilityRole="button"
            accessibilityLabel="Keyframe: tap to go to it, drag to move every Keyframe here"
            onStartShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onResponderGrant={(event) => {
              drag.current = { mark, x: event.nativeEvent.pageX, moved: false, move: onMove, group: `drag:keys:${++keyMarkGestures}` };
              return true;
            }}
            onResponderMove={(event) => {
              const gesture = drag.current;
              if (!gesture) return;
              const dx = event.nativeEvent.pageX - gesture.x;
              if (!gesture.moved && Math.abs(dx) < TAP_SLOP_PX) return;
              gesture.moved = true;
              gesture.move(gesture.mark, gesture.mark + dx / pps, gesture.group);
            }}
            onResponderRelease={() => end(true)}
            onResponderTerminate={() => end(false)}
            style={{ position: "absolute", top: 0, bottom: 0, width: 32, left: mark * pps - 16, alignItems: "center", justifyContent: "flex-end", paddingBottom: 3 }}
          >
            <View
              pointerEvents="none"
              style={{ width: 10, height: 10, borderRadius: 1, backgroundColor: t.accent, borderWidth: 1, borderColor: t.bg, transform: [{ rotate: "45deg" }] }}
            />
          </View>
        ))}
    </View>
  );
}

// The playhead's head on the ruler.
function PlayheadHead({ playback, fps, pps }: { playback: Playback; fps: number; pps: number }) {
  const t = useTokens();
  const time = usePlayback(playback, (now) => onFrame(now, fps));
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: time * pps - 5, width: 10, alignItems: "center", zIndex: 30 }}>
      <View style={{ position: "absolute", top: -2, width: 10, height: 10, borderRadius: 2, backgroundColor: t.text, transform: [{ rotate: "45deg" }] }} />
      <View style={{ width: 2, flex: 1, backgroundColor: t.text }} />
    </View>
  );
}

// The playhead's line down the tracks.
function PlayheadLine({ playback, fps, pps, labelWidth }: { playback: Playback; fps: number; pps: number; labelWidth: number }) {
  const t = useTokens();
  const time = usePlayback(playback, (now) => onFrame(now, fps));
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: labelWidth + time * pps - 1, width: 2, backgroundColor: t.text, zIndex: 30 }} />;
}

export type ItemTone = "accent" | "waiting" | "text" | "shape" | "adjustment" | "audio" | "neutral" | "video" | "overlay";

// Each tone's fill and ring (the web's oklch colours, in sRGB).
function toneOf(tone: ItemTone, t: ReturnType<typeof useTokens>): { fill: string; ring: string } {
  switch (tone) {
    case "accent":
      return { fill: withAlpha(t.accent, 0.25), ring: withAlpha(t.accent, 0.7) };
    case "waiting":
      return { fill: t.waitingSurface, ring: withAlpha(t.waiting, 0.7) };
    case "text":
      return { fill: "rgba(151,105,220,0.28)", ring: "rgba(151,105,220,0.8)" };
    case "audio":
      return { fill: "rgba(46,178,122,0.28)", ring: "rgba(46,178,122,0.8)" };
    case "neutral":
      return { fill: t.surfaceRaised, ring: t.border };
    // Over the Scenes drawn under it.
    case "video":
      return { fill: "transparent", ring: withAlpha(t.text, 0.4) };
    case "overlay":
      return { fill: "rgba(37,158,214,0.3)", ring: "rgba(37,158,214,0.85)" };
    case "shape":
      return { fill: "rgba(231,139,48,0.28)", ring: "rgba(231,139,48,0.8)" };
    case "adjustment":
      return { fill: "rgba(222,119,171,0.26)", ring: "rgba(222,119,171,0.8)" };
  }
}

/** An item's size on the Timeline, for what is drawn on it (its handles). */
const ItemSize = createContext<{ width: number; height: number }>({ width: 0, height: 0 });

/** The size of the Timeline item this is drawn in. */
export const useItemSize = () => useContext(ItemSize);

let gestures = 0;

/**
 * An item on a track from `start` to `end`: picked by a tap (in picking mode, added to the Pick or
 * taken out of it: Tracks' `choose`); lifted by a long press, so that a swipe still scrolls the
 * timeline, then dragged to move it, or by its edges, once it is picked, to trim it (both snap).
 * Dragging a picked item keeps the Pick. Each drag is one `group` of changes, undone as one. A screen
 * reader's actions pick it, move it (a tenth of a second) and delete it.
 *
 * As the web's, but: `pickKey` (a rubber band's) and `onMenu` (a right-click's) are taken and not
 * used on a phone.
 */
export function TimelineItem({
  geometry,
  start,
  end,
  min = 0,
  max,
  minSecs = 0.1,
  maxSecs = Infinity,
  trimMin,
  trimMax,
  trim = true,
  tone,
  selected,
  changed = false,
  agent,
  label,
  onSelect,
  onChange,
  onDelete,
  children,
}: {
  geometry: TimeGeometry;
  start: number;
  end: number;
  // Where it may go.
  min?: number;
  max: number;
  minSecs?: number;
  // The longest it can be, how early its start can be trimmed (a song's start, for music), and how
  // late its end.
  maxSecs?: number;
  trimMin?: number;
  trimMax?: number;
  // Whether its edges can be dragged.
  trim?: boolean;
  tone: ItemTone;
  selected: boolean;
  pickKey?: string;
  // Just changed in another editor (another tab, the agent): shown for a moment.
  changed?: boolean;
  // Its id as the Agent's presence names it (ADR 0029): marked while a tool call pulses it or a
  // Revision flashes it.
  agent?: string;
  // What a screen reader calls it.
  label: string;
  // Picked alone, or (`toggle`) added to the Pick or taken out of it.
  onSelect: (toggle: boolean) => void;
  onChange?: (range: { start: number; end: number; edge: "move" | "start" | "end" }, group: string) => void;
  onDelete?: (rippled: boolean) => void;
  onMenu?: (at: { x: number; y: number }) => void;
  children: ReactNode;
}) {
  const t = useTokens();
  const frame = useContext(FrameContext);
  const [lifted, setLifted] = useState(false);
  const [height, setHeight] = useState(0);
  const drag = useRef<{
    edge: "move" | "start" | "end";
    x: number;
    y: number;
    from: { start: number; end: number };
    armed: boolean;
    // Lifted by a long press, which picked it.
    lifted: boolean;
    moved: boolean;
    group: string;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const { pps, snap } = geometry;
  const mark = useAgentMark(agent);
  // What the long press's timer reads when it fires.
  const latest = useRef({ selected, onSelect });
  latest.current = { selected, onSelect };

  function range(edge: "move" | "start" | "end", from: { start: number; end: number }, delta: number) {
    const own = [from.start, from.end];
    if (edge === "move") {
      const length = from.end - from.start;
      let next = Math.min(Math.max(from.start + delta, min), max - length);
      const byStart = snap(next, own) - next;
      const byEnd = snap(next + length, own) - (next + length);
      const shift = [byStart, byEnd].filter((d) => d !== 0).sort((a, b) => Math.abs(a) - Math.abs(b))[0] ?? 0;
      next = Math.min(Math.max(next + shift, min), max - length);
      return { start: next, end: next + length };
    }
    if (edge === "start") {
      const lo = Math.max(min, from.end - maxSecs, trimMin ?? -Infinity);
      const next = Math.min(Math.max(snap(from.start + delta, own), lo), from.end - minSecs);
      return { start: next, end: from.end };
    }
    const hi = Math.min(max, from.start + maxSecs, trimMax ?? Infinity);
    const next = Math.max(Math.min(snap(from.end + delta, own), hi), from.start + minSecs);
    return { start: from.start, end: next };
  }

  function stop() {
    const gesture = drag.current;
    if (gesture?.timer) clearTimeout(gesture.timer);
    if (gesture?.lifted) frame?.hold(false);
    drag.current = null;
    setLifted(false);
  }

  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const width = Math.max(4, (end - start) * pps - 1);
  const edges = trim && !!onChange && selected;

  const responder = {
    onStartShouldSetResponder: () => true,
    // Once lifted, the drag is the item's: no scroll view takes it.
    onResponderTerminationRequest: () => !drag.current?.armed,
    onResponderGrant: (event: GestureResponderEvent) => {
      const { pageX, pageY } = event.nativeEvent;
      // A picked item's edges trim it; elsewhere it moves.
      const x = geometry.xAt(pageX) - start * pps;
      const edge = !edges ? "move" : x <= Math.min(EDGE_HIT, width / 2) ? "start" : x >= width - Math.min(EDGE_HIT, width / 2) ? "end" : "move";
      const gesture: NonNullable<typeof drag.current> = {
        edge,
        x: pageX,
        y: pageY,
        from: { start, end },
        armed: false,
        lifted: false,
        moved: false,
        group: `drag:${++gestures}`,
      };
      if (onChange) {
        gesture.timer = setTimeout(() => {
          if (drag.current !== gesture) return;
          gesture.armed = true;
          gesture.lifted = true;
          setLifted(true);
          frame?.hold(true);
          if (!latest.current.selected) latest.current.onSelect(false);
          Vibration.vibrate(10);
        }, LONG_PRESS_MS);
      }
      drag.current = gesture;
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const gesture = drag.current;
      if (!gesture) return;
      const { pageX, pageY } = event.nativeEvent;
      if (!gesture.armed) {
        // A touch that moves before it is lifted scrolls instead.
        if (Math.hypot(pageX - gesture.x, pageY - gesture.y) > SLOP_PX) {
          if (gesture.timer) clearTimeout(gesture.timer);
          gesture.moved = true;
        }
        return;
      }
      const delta = (pageX - gesture.x) / pps;
      if (!gesture.moved && Math.abs(pageX - gesture.x) < 2) return;
      // An item being dragged is picked (with the rest of the Pick, when it is in it).
      if (!gesture.moved && !selected) onSelect(false);
      gesture.moved = true;
      onChange?.({ ...range(gesture.edge, gesture.from, delta), edge: gesture.edge }, gesture.group);
    },
    onResponderRelease: () => {
      const gesture = drag.current;
      if (gesture && !gesture.moved && !gesture.lifted) onSelect(false);
      stop();
    },
    onResponderTerminate: stop,
  };

  const step = (direction: 1 | -1) => {
    if (!onChange) return;
    const next = Math.min(Math.max(start + direction * STEP_SECS, min), max - (end - start));
    onChange({ start: next, end: next + (end - start), edge: "move" }, "key:move");
  };

  const { fill, ring } = toneOf(tone, t);
  return (
    <View
      {...responder}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      accessibilityActions={[
        { name: "activate" },
        ...(onChange ? [{ name: "increment", label: "Move later" }, { name: "decrement", label: "Move earlier" }] : []),
        ...(onDelete ? [{ name: "delete", label: "Delete" }] : []),
      ]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "activate") onSelect(false);
        else if (nativeEvent.actionName === "increment") step(1);
        else if (nativeEvent.actionName === "decrement") step(-1);
        else if (nativeEvent.actionName === "delete") onDelete?.(false);
      }}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={{
        position: "absolute",
        top: 4,
        bottom: 4,
        left: start * pps,
        width,
        overflow: "hidden",
        borderRadius: 6,
        backgroundColor: fill,
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? t.text : ring,
        zIndex: lifted ? 10 : undefined,
        elevation: lifted ? 6 : 0,
        shadowColor: "#000",
        shadowOpacity: lifted ? 0.35 : 0,
        shadowRadius: 4,
        shadowOffset: { width: 0, height: 2 },
        transform: lifted ? [{ scaleY: 1.1 }] : [],
      }}
    >
      <ItemSize.Provider value={{ width, height }}>
        <View pointerEvents="box-none" style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 4, overflow: "hidden", paddingHorizontal: 8 }}>
          {children}
        </View>
      </ItemSize.Provider>
      {edges ? (
        <>
          <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: EDGE_WIDTH, backgroundColor: withAlpha(t.text, 0.7) }} />
          <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: EDGE_WIDTH, backgroundColor: withAlpha(t.text, 0.7) }} />
        </>
      ) : null}
      <ChangedRing changed={changed} />
      <AgentRing mark={mark} />
    </View>
  );
}

// An item changed in another editor (another tab, the agent): a ring that fades over 1.6 s; with
// reduced motion, a still ring while it is marked.
function ChangedRing({ changed }: { changed: boolean }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!changed) {
      opacity.setValue(0);
      return;
    }
    opacity.setValue(1);
    if (reduced) return;
    const fade = Animated.timing(opacity, { toValue: 0, duration: 1600, easing: Easing.bezier(0.32, 0.72, 0, 1), useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [changed, reduced, opacity]);
  if (!changed) return null;
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 6, borderWidth: reduced ? 2 : 3, borderColor: t.accent, opacity }]} />;
}

/**
 * Agent Presence (ADR 0029) on an item the Agent is at work on: a ring inside its edge, whose opacity
 * breathes while a tool call runs (pulse, 1.4 s), or fades once when a Revision lands (flash and
 * reflash, 700 ms; a second flash starts it over). With reduced motion, a still ring for as long as
 * the mark lasts.
 */
export function AgentRing({ mark, radius = 6 }: { mark: PresenceMark | null; radius?: number }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!mark) return;
    if (reduced) {
      opacity.setValue(1);
      return;
    }
    if (mark === "pulse") {
      opacity.setValue(0.25);
      const ease = Easing.inOut(Easing.ease);
      const breathe = Animated.loop(
        Animated.sequence([
          Animated.timing(opacity, { toValue: 1, duration: 700, easing: ease, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 0.25, duration: 700, easing: ease, useNativeDriver: true }),
        ]),
      );
      breathe.start();
      return () => breathe.stop();
    }
    opacity.setValue(1);
    const fade = Animated.timing(opacity, { toValue: 0, duration: 700, easing: Easing.bezier(0.32, 0.72, 0, 1), useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [mark, reduced, opacity]);
  if (!mark) return null;
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, borderWidth: 2, borderColor: t.accent, opacity }]} />;
}

/**
 * What each move of a handle's drag does: given how far the finger is from where it went down, in dp.
 */
export type HandleMove = (moved: { dx: number; dy: number }, group: string) => void;

let handleGestures = 0;

/**
 * A handle on a Timeline item, such as its Volume Line: a hit area dragged on its own, at once by a
 * touch, instead of the item being moved or trimmed (or the Timeline scrolled). `onGrab`, given the
 * height of the item it is on (the web gives the handle's element, whose parent's height it reads),
 * gives what each move of it does; each drag is one `group` of changes, undone as one. While it
 * lasts, `label` shows beside where it was grabbed: after it, or before it (`labelBefore`, for a
 * handle at an item's end). `children` are what it shows of itself.
 */
export function ItemHandle({
  style,
  label,
  labelBefore = false,
  onGrab,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  label?: ReactNode;
  labelBefore?: boolean;
  onGrab: (handle: { parentHeight: number }) => HandleMove;
  children?: ReactNode;
}) {
  const size = useItemSize();
  const [box, setBox] = useState({ width: 0 });
  const drag = useRef<{ x: number; y: number; move: HandleMove; group: string } | null>(null);
  // Where it was grabbed, in dp from its left edge (its right, with `labelBefore`), while the drag lasts.
  const [grabbed, setGrabbed] = useState<number | null>(null);
  const stop = () => {
    drag.current = null;
    setGrabbed(null);
  };
  return (
    <View
      onLayout={(event) => setBox({ width: event.nativeEvent.layout.width })}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        const { pageX, pageY, locationX } = event.nativeEvent;
        drag.current = { x: pageX, y: pageY, move: onGrab({ parentHeight: size.height }), group: `drag:handle:${++handleGestures}` };
        setGrabbed(labelBefore ? box.width - locationX : locationX);
        // Not the item's drag, nor the scroll views'.
        return true;
      }}
      onResponderMove={(event) => {
        const gesture = drag.current;
        if (!gesture) return;
        gesture.move({ dx: event.nativeEvent.pageX - gesture.x, dy: event.nativeEvent.pageY - gesture.y }, gesture.group);
      }}
      onResponderRelease={stop}
      onResponderTerminate={stop}
      style={style}
    >
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}>
        {children}
      </View>
      {grabbed !== null && label != null ? (
        <View
          pointerEvents="none"
          style={[
            { position: "absolute", top: "50%", transform: [{ translateY: -9 }], borderRadius: 4, backgroundColor: "rgba(0,0,0,0.75)", paddingHorizontal: 4, paddingVertical: 2 },
            labelBefore ? { right: grabbed + 12 } : { left: grabbed + 12 },
          ]}
        >
          <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, fontWeight: "500", color: "#fff", fontVariant: ["tabular-nums"] }}>
            {label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
