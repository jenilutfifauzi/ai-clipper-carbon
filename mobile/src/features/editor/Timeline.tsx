import { router, type Href } from "expo-router";
import { Minus, Plus, SlidersHorizontal } from "lucide-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import type { HookTiming } from "@/features/job/HookEditor";
import type { RenderPlan, Word } from "@/shared/api";
import { formatClock, formatPrecise } from "@/shared/format";
import { cueText } from "@/shared/pages/job/editor/cues";
import { usePlayback, type Playback, type PlayedSegment } from "@/shared/pages/job/editor/playback";
import { Button, T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";
import { withAlpha } from "./colour";
import { MagneticToggle } from "./MagneticToggle";
import { touchProps } from "./touch";

// Ported from frontend/src/pages/job/editor/Timeline.tsx, by touch. The track labels are a column
// beside the scrolling tracks (the web's sticky labels); the ruler is dragged to scrub as well as
// tapped; the clip's edges and the hook are dragged by a finger (no arrow keys: a screen reader's
// adjust steps a Word, or a tenth of a second, at a time).

const CONTEXT_SECS = 10;
const MAX_CLIP_SECS = 180;
const ZOOMS = [1, 1.5, 2, 3, 4, 6, 8];
const HOOK_MIN_SECS = 0.5;
const HOOK_MAX_SECS = 30;
const STEP_SECS = 0.1;
const LABEL_WIDTH = 72;
const ROW = 36;
// A finger's hit width on a clip edge, in dp.
const EDGE_HIT = 28;

export interface Range {
  start: number;
  end: number;
}

export interface Geometry {
  viewStart: number;
  // Pixels per second.
  pps: number;
  // The clip's start on the Source's timeline.
  clipStart: number;
  // How far the tracks are scrolled, in dp (a phone's stand-in for the web's sticky placing).
  scrolled?: number;
}

/**
 * The clip on a timeline of the Source, with the playhead of the preview's playback:
 * - Clip: its range, with handles that snap to Word edges, saved on release;
 * - Captions: the plan's lines; tapping one opens it in the caption text editor;
 * - Hook: dragged to move it, its right edge to change how long it stays;
 * - `scenes`: a track of the clip's Scenes, given by the editor.
 * Tapping or dragging the ruler moves the playhead there. A Clip cut into Segments in the Advanced
 * Edit (`cut`) shows its Segments, read-only.
 */
export function Timeline({
  words,
  range,
  saved,
  sourceDuration,
  plan,
  playback,
  timing,
  scenes,
  onTrimDraft,
  onTrim,
  onTiming,
  onCaption,
  cut,
}: {
  words: Word[];
  range: Range;
  saved: Range;
  sourceDuration: number;
  plan: RenderPlan | null;
  playback: Playback;
  timing: HookTiming;
  scenes?: (geometry: Geometry) => ReactNode;
  onTrimDraft: (range: Range | null) => void;
  onTrim: (change: Partial<Range>) => Promise<boolean>;
  onTiming: (timing: HookTiming) => void;
  onCaption: (at: number) => void;
  cut?: { segments: PlayedSegment[]; to: string };
}) {
  const t = useTokens();
  const [width, setWidth] = useState(300);
  const [zoom, setZoom] = useState(0);
  const [scrolled, setScrolled] = useState(0);
  const viewStart = Math.max(0, saved.start - CONTEXT_SECS);
  const viewEnd = Math.min(sourceDuration, saved.end + CONTEXT_SECS);
  const pps = (Math.max(width, 100) / Math.max(viewEnd - viewStart, 1)) * ZOOMS[zoom];
  const geometry: Geometry = { viewStart, pps, clipStart: range.start, scrolled };
  const x = (time: number) => (time - viewStart) * pps;
  const timeAt = (at: number) => viewStart + at / pps;
  const total = (viewEnd - viewStart) * pps;
  const labels = ["", "Clip", ...(scenes ? ["Scenes"] : []), "Captions", "Hook"];

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <T weight="600" role="header">
          Timeline
        </T>
        {cut ? (
          <Button size="xs" leading={SlidersHorizontal} onPress={() => router.push(cut.to as Href)} style={{ marginRight: "auto" }}>
            Edit in Advanced
          </Button>
        ) : null}
        <View accessibilityRole="toolbar" accessibilityLabel="Zoom" style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Button size="icon" variant="ghost" onPress={() => setZoom((z) => Math.max(0, z - 1))} disabled={zoom === 0} accessibilityLabel="Zoom out">
            <Minus size={16} color={t.muted} />
          </Button>
          <T size="sm" tone="muted" tabular style={{ width: 40, textAlign: "center" }}>
            {`${ZOOMS[zoom]}×`}
          </T>
          <Button size="icon" variant="ghost" onPress={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} disabled={zoom === ZOOMS.length - 1} accessibilityLabel="Zoom in">
            <Plus size={16} color={t.muted} />
          </Button>
        </View>
      </View>
      <View style={{ flexDirection: "row", borderRadius: RADIUS.control, backgroundColor: t.fill, overflow: "hidden" }}>
        <View style={{ width: LABEL_WIDTH, backgroundColor: t.surface }}>
          {labels.map((label, i) => (
            <View key={`${label}${i}`} style={[styles.row, { borderBottomColor: t.border, paddingHorizontal: 8, justifyContent: "center" }, i === labels.length - 1 && { borderBottomWidth: 0 }]}>
              <T size="xs" weight="500" tone="muted">
                {label}
              </T>
            </View>
          ))}
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          overScrollMode="never"
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          onScroll={(event) => setScrolled(event.nativeEvent.contentOffset.x)}
          scrollEventThrottle={64}
          style={{ flex: 1 }}
        >
          <View style={{ width: total }}>
            <Track border={t.border}>
              <Ruler viewStart={viewStart} viewEnd={viewEnd} pps={pps} total={total} onSeek={(time) => playback.seek(Math.max(0, time - range.start))} timeAt={timeAt} />
            </Track>
            <Track border={t.border}>
              {cut ? <CutTrack segments={cut.segments} x={x} /> : <ClipTrack words={words} range={range} x={x} timeAt={timeAt} sourceDuration={sourceDuration} onTrimDraft={onTrimDraft} onTrim={onTrim} />}
            </Track>
            {scenes ? <Track border={t.border}>{scenes(geometry)}</Track> : null}
            <Track border={t.border}>
              {plan?.captions.map((event, i) => (
                <Pressable
                  key={i}
                  accessibilityRole="button"
                  accessibilityLabel={`Caption: ${cueText(event)}`}
                  onPress={() => {
                    playback.seek(event.start);
                    onCaption(event.start);
                  }}
                  style={({ pressed }) => [
                    styles.block,
                    { left: x(range.start + event.start), width: Math.max(2, (event.end - event.start) * pps - 1), backgroundColor: pressed ? t.fill : t.surfaceRaised, borderColor: t.border },
                  ]}
                >
                  <Text numberOfLines={1} style={[styles.blockText, { color: t.text }]}>
                    {cueText(event)}
                  </Text>
                </Pressable>
              ))}
            </Track>
            <Track border={t.border} last>
              {plan?.hook ? (
                <HookBlock
                  timing={timing}
                  duration={range.end - range.start}
                  left={x(range.start + plan.hook.start)}
                  width={(plan.hook.end - plan.hook.start) * pps}
                  pps={pps}
                  text={plan.hook.lines.join(" ")}
                  onTiming={onTiming}
                />
              ) : null}
            </Track>
            <Playhead playback={playback} x={(time) => x(range.start + time)} />
          </View>
        </ScrollView>
      </View>
      {cut ? (
        <T size="sm" tone="muted">
          Drag the hook to move it, its right edge to change how long it stays. Its Segments are trimmed, reordered and joined in the Advanced Edit.
        </T>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <T size="sm" tone="muted" style={{ flex: 1 }}>
            Drag the clip's edges to trim it (they snap to words). Drag the hook to move it, its right edge to change how long it stays. With the Magnetic timeline on, a trim moves the hook and the Advanced Edit's layers with it.
          </T>
          <MagneticToggle />
        </View>
      )}
    </View>
  );
}

function Track({ children, border, last = false }: { children?: ReactNode; border: string; last?: boolean }) {
  return <View style={[styles.row, { borderBottomColor: border }, last && { borderBottomWidth: 0 }]}>{children}</View>;
}

// Ticks every 1, 2, 5, 10, 15, 30 or 60 s, whichever leaves room for the labels; a tap or a drag moves the playhead.
function Ruler({ viewStart, viewEnd, pps, total, onSeek, timeAt }: { viewStart: number; viewEnd: number; pps: number; total: number; onSeek: (time: number) => void; timeAt: (x: number) => number }) {
  const t = useTokens();
  const step = [1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 56) ?? 60;
  const ticks: number[] = [];
  for (let tick = Math.ceil(viewStart / step) * step; tick <= viewEnd; tick += step) ticks.push(tick);
  const handlers = touchProps("timeline-ruler", { x: total / 2, y: ROW / 2, width: total, height: ROW, rotation: 0 }, 1, {
    down: (finger) => onSeek(timeAt(finger.point.x)),
    move: (fingers) => onSeek(timeAt(fingers[0].point.x)),
    up: () => {},
    cancel: () => {},
  });
  return (
    <View accessibilityLabel="Ruler: tap or drag to move the playhead" {...handlers} style={StyleSheet.absoluteFill}>
      {ticks.map((tick) => (
        <View key={tick} pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: (tick - viewStart) * pps, borderLeftWidth: 1, borderLeftColor: t.border, paddingLeft: 4, justifyContent: "center" }}>
          <Text style={{ fontSize: 11, color: t.muted, fontVariant: ["tabular-nums"] }}>{formatClock(tick)}</Text>
        </View>
      ))}
    </View>
  );
}

function Playhead({ playback, x }: { playback: Playback; x: (time: number) => number }) {
  const t = useTokens();
  const time = usePlayback(playback, (now) => Math.round(now * 20) / 20);
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, width: 2, left: x(time) - 1, backgroundColor: t.accent, zIndex: 20 }} />;
}

/** The clip's range, with a handle at each edge that snaps to Word edges. */
function ClipTrack({
  words,
  range,
  x,
  timeAt,
  sourceDuration,
  onTrimDraft,
  onTrim,
}: {
  words: Word[];
  range: Range;
  x: (time: number) => number;
  timeAt: (x: number) => number;
  sourceDuration: number;
  onTrimDraft: (range: Range | null) => void;
  onTrim: (change: Partial<Range>) => Promise<boolean>;
}) {
  const t = useTokens();
  const dragging = useRef<{ edge: "start" | "end"; from: number; last: number | null } | null>(null);

  function snap(edge: "start" | "end", time: number): number | null {
    const edges =
      edge === "start"
        ? words.map((w) => w.start).filter((at) => at < range.end - 0.1 && range.end - at <= MAX_CLIP_SECS)
        : words.map((w) => Math.min(w.end, sourceDuration)).filter((at) => at > range.start + 0.1 && at - range.start <= MAX_CLIP_SECS);
    if (edges.length === 0) return null;
    return edges.reduce((best, at) => (Math.abs(at - time) < Math.abs(best - time) ? at : best));
  }

  function stepped(edge: "start" | "end", direction: 1 | -1): number | null {
    const current = range[edge];
    const edges = (edge === "start" ? words.map((w) => w.start) : words.map((w) => w.end)).filter((at) => (direction > 0 ? at > current + 0.01 : at < current - 0.01));
    const next = direction > 0 ? edges[0] : edges[edges.length - 1];
    return next === undefined ? null : snap(edge, next);
  }

  async function commit(edge: "start" | "end", time: number) {
    await onTrim({ [edge]: time });
    onTrimDraft(null);
  }

  const left = x(range.start);
  const width = x(range.end) - left;
  return (
    <>
      <View pointerEvents="none" style={[styles.block, { left, width, backgroundColor: withAlpha(t.accent, 0.25), borderColor: t.accent }]} />
      {(["start", "end"] as const).map((edge) => {
        const at = edge === "start" ? left : left + width;
        const handlers = touchProps(`clip-${edge}`, { x: at, y: ROW / 2, width: EDGE_HIT, height: ROW, rotation: 0 }, 1, {
          down: () => {
            dragging.current = { edge, from: range[edge], last: null };
          },
          move: (fingers) => {
            const drag = dragging.current;
            if (drag?.edge !== edge) return;
            const time = snap(edge, timeAt(fingers[0].point.x));
            if (time === null) return;
            drag.last = time;
            onTrimDraft({ ...range, [edge]: time });
          },
          up: (finger) => {
            const drag = dragging.current;
            if (drag?.edge !== edge) return;
            dragging.current = null;
            const time = snap(edge, timeAt(finger.point.x)) ?? drag.last;
            if (time !== null && Math.abs(time - drag.from) > 0.005) void commit(edge, time);
            else onTrimDraft(null);
          },
          cancel: () => {
            dragging.current = null;
            onTrimDraft(null);
          },
        });
        return (
          <View
            key={edge}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={edge === "start" ? "Clip start" : "Clip end"}
            accessibilityValue={{ text: formatPrecise(range[edge]) }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(event) => {
              const time = stepped(edge, event.nativeEvent.actionName === "increment" ? 1 : -1);
              if (time === null) return;
              onTrimDraft({ ...range, [edge]: time });
              void commit(edge, time);
            }}
            {...handlers}
            style={{ position: "absolute", top: 0, bottom: 0, left: at - EDGE_HIT / 2, width: EDGE_HIT, alignItems: "center", zIndex: 10 }}
          >
            <View pointerEvents="none" style={{ position: "absolute", top: 6, bottom: 6, width: 4, borderRadius: 2, backgroundColor: t.accent }} />
          </View>
        );
      })}
    </>
  );
}

/** A cut Clip's Segments, read-only, each labelled with where it starts in the episode. */
function CutTrack({ segments, x }: { segments: PlayedSegment[]; x: (time: number) => number }) {
  const t = useTokens();
  return (
    <>
      {segments.map((segment, i) => (
        <View
          key={i}
          accessibilityLabel={segment.media ? "A video from the Media Library" : `${formatPrecise(segment.source_start)} – ${formatPrecise(segment.source_end)}`}
          style={[styles.block, { left: x(segment.start), width: Math.max(2, x(segment.end) - x(segment.start) - 1), backgroundColor: withAlpha(t.accent, 0.2), borderColor: withAlpha(t.accent, 0.6) }]}
        >
          <Text numberOfLines={1} style={[styles.blockText, { color: t.text }]}>
            {segment.media ? "Video" : formatPrecise(segment.source_start)}
          </Text>
        </View>
      ))}
    </>
  );
}

/** The hook's time: dragged to move it, its right edge to resize it. */
function HookBlock({ timing, duration, left, width, pps, text, onTiming }: { timing: HookTiming; duration: number; left: number; width: number; pps: number; text: string; onTiming: (timing: HookTiming) => void }) {
  const t = useTokens();
  const drag = useRef<{ kind: "move" | "resize"; x: number; from: HookTiming } | null>(null);
  const clampStart = (start: number) => Math.round(Math.min(Math.max(0, start), Math.max(0, duration - HOOK_MIN_SECS)) * 10) / 10;
  const clampSecs = (secs: number) => Math.round(Math.min(Math.max(HOOK_MIN_SECS, secs), HOOK_MAX_SECS) * 10) / 10;
  const shown = Math.max(8, width);
  const handlers = (kind: "move" | "resize", box: { x: number; width: number }) =>
    touchProps(`hook-${kind}`, { x: box.x + box.width / 2, y: ROW / 2, width: box.width, height: ROW, rotation: 0 }, 1, {
      down: (finger) => {
        drag.current = { kind, x: finger.point.x, from: timing };
      },
      move: (fingers) => {
        const current = drag.current;
        if (!current) return;
        const delta = (fingers[0].point.x - current.x) / pps;
        onTiming(current.kind === "move" ? { ...current.from, hook_start: clampStart(current.from.hook_start + delta) } : { ...current.from, hook_secs: clampSecs(current.from.hook_secs + delta) });
      },
      up: () => {
        drag.current = null;
      },
      cancel: () => {
        drag.current = null;
      },
    });
  // The right edge's hit area: wider under a finger than the web's 8 px, inside the block.
  const grip = Math.min(20, shown / 2);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Hook: adjust moves it"
      accessibilityValue={{ text: `from ${timing.hook_start.toFixed(1)} s for ${timing.hook_secs.toFixed(1)} s` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => onTiming({ ...timing, hook_start: clampStart(timing.hook_start + (event.nativeEvent.actionName === "increment" ? STEP_SECS : -STEP_SECS)) })}
      {...handlers("move", { x: left, width: shown })}
      style={[styles.block, { left, width: shown, backgroundColor: t.waitingSurface, borderColor: t.waiting }]}
    >
      <Text pointerEvents="none" numberOfLines={1} style={[styles.blockText, { color: t.text }]}>
        {text}
      </Text>
      <View {...handlers("resize", { x: left + shown - grip, width: grip })} style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: grip, alignItems: "flex-end" }}>
        <View pointerEvents="none" style={{ width: 8, height: "100%", backgroundColor: withAlpha(t.waiting, 0.4) }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: ROW, borderBottomWidth: StyleSheet.hairlineWidth },
  block: { position: "absolute", top: 4, bottom: 4, borderRadius: 6, borderWidth: 1, paddingHorizontal: 4, overflow: "hidden", justifyContent: "center" },
  blockText: { fontSize: 12, lineHeight: 28 },
});
