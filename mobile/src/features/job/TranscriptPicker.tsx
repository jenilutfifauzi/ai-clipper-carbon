// Ported from frontend/src/pages/job/TranscriptPicker.tsx (keep in step with the web).
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { FlatList, Pressable, Text, View, type FlatListProps, type GestureResponderEvent, type LayoutRectangle, type ViewInstance } from "react-native";

import type { Segment, Word } from "@/shared/api";
import { formatClock, formatPrecise } from "@/shared/format";
import { Button, T, TYPE } from "@/ui/components";
import { RADIUS, useTokens, type Tokens } from "@/ui/theme";

// The transcript shown around the Candidate, and how far "Earlier" and "Later" reach further.
const CONTEXT_SECS = 30;
const MORE_SECS = 60;
// A line longer than this breaks at the next Word, for Segments that run on (Whisper's can).
const LINE_MAX_SECS = 12;
// Words and edges are compared to the millisecond the backend rounds to.
const EPS = 0.001;

// The box's padding (p-3), the time column (3.5rem) and the gap after it (gap-2).
const PAD = 12;
const CLOCK_W = 56;
const GAP = 8;
// A line of Words is leading-8 (the web's on a touch screen): a Word's highlight is 24 of it, as an
// inline span's background is on the web.
const LINE_H = 32;

export interface WordRange {
  first: number;
  last: number;
}

const clipFill = (t: Tokens) => `${t.accent}33`;
const clipPressed = (t: Tokens) => `${t.accent}66`;
const pendingFill = (t: Tokens) => `${t.waiting}40`;

/**
 * The Words around a Candidate, by line, with the Candidate's Words highlighted and its first and
 * last marked. Only a window around the Candidate is rendered, never a whole 3-hour Transcript:
 * about a minute either side, reaching further on request, and of that only the lines in view
 * (a virtualised list of lines).
 *
 * Tapping a Word calls `onPick`. Pressing a Word long and dragging to another selects the Words
 * between and calls `onRange`; pressing one long and letting go waits for a tap on the range's other
 * end (the web's drag across Words). `pending` is a range being chosen for a new clip. Key it by the
 * Candidate's id, so that another Candidate starts from a fresh window.
 */
export function TranscriptPicker({
  words,
  segments,
  start,
  end,
  pending,
  onPick,
  onRange,
}: {
  words: Word[];
  segments: Segment[];
  start: number;
  end: number;
  pending: { first: number; last: number | null } | null;
  onPick: (index: number) => void;
  onRange: (range: WordRange) => void;
}) {
  const t = useTokens();
  const starts = useMemo(() => words.map((word) => word.start), [words]);
  // Which Words begin a Segment, so each Segment starts a line.
  const opensLine = useMemo(() => {
    const opens = new Uint8Array(words.length);
    for (const segment of segments) {
      const i = lowerBound(starts, segment.start - EPS);
      if (i < words.length) opens[i] = 1;
    }
    return opens;
  }, [segments, starts, words.length]);

  const [view, setView] = useState({ from: start - CONTEXT_SECS, to: end + CONTEXT_SECS });
  // An edge moved outside the window: widen it.
  useEffect(() => {
    setView((old) => ({ from: Math.min(old.from, start - CONTEXT_SECS), to: Math.max(old.to, end + CONTEXT_SECS) }));
  }, [start, end]);

  const first = lowerBound(starts, start - EPS);
  const last = lowerBound(starts, end - EPS) - 1;

  const lo = lowerBound(starts, view.from);
  const hi = lowerBound(starts, view.to);
  const lines = useMemo(() => {
    const grouped: number[][] = [];
    for (let i = lo; i < hi; i++) {
      const line = grouped[grouped.length - 1];
      if (!line || opensLine[i] || words[i].start - words[line[0]].start > LINE_MAX_SECS) grouped.push([i]);
      else line.push(i);
    }
    return grouped;
  }, [lo, hi, opensLine, words]);

  // A range being chosen here: from the Word pressed long (`anchor`) to `to`; `dragging` while the
  // finger is still down, otherwise waiting for a tap on the other end.
  const [choosing, setChoosingState] = useState<Choosing | null>(null);
  // As set, for the handlers called before the next render (a finger lifted at once).
  const choosingRef = useRef<Choosing | null>(null);
  const setChoosing = (next: Choosing | null) => {
    choosingRef.current = next;
    setChoosingState(next);
  };
  // Whether the drag has been taken from the Word's press by the list (so that the page's scroll
  // can't take it).
  const taken = useRef(false);

  const [pendingFirst, pendingLast] = choosing
    ? [Math.min(choosing.anchor, choosing.to), Math.max(choosing.anchor, choosing.to)]
    : pending
      ? [Math.min(pending.first, pending.last ?? pending.first), Math.max(pending.first, pending.last ?? pending.first)]
      : [-1, -2];

  // Where the lines and their Words are laid out, for finding the Word under a finger.
  const geometry = useRef<Geometry>({ rows: new Map(), words: new Map(), onRow: () => {} });
  const list = useRef<FlatList<number[]>>(null);
  const box = useRef<ViewInstance>(null);
  const origin = useRef({ x: 0, y: 0 });
  const scrollY = useRef(0);

  // On mount, scroll the Candidate's first Word's line into view (a line of context above it).
  const firstLine = useMemo(() => Math.max(0, lines.findIndex((line) => line[line.length - 1] >= first)), []);
  const scrolled = useRef(false);
  geometry.current.onRow = (key, rect) => {
    if (scrolled.current || key !== lines[firstLine]?.[0]) return;
    scrolled.current = true;
    if (rect.y - 56 > PAD) list.current?.scrollToOffset({ offset: rect.y - 56, animated: false });
  };

  function wordAt(pageX: number, pageY: number): number | null {
    const x = pageX - origin.current.x;
    const y = pageY - origin.current.y + scrollY.current;
    const keys = new Set(lines.map((line) => line[0]));
    let row: { key: number; rect: LayoutRectangle } | null = null;
    for (const [key, rect] of geometry.current.rows) {
      if (!keys.has(key)) continue;
      if (y >= rect.y && y < rect.y + rect.height) {
        row = { key, rect };
        break;
      }
      // Above every line, or below: the nearest.
      if (!row || Math.abs(y - (rect.y + rect.height / 2)) < Math.abs(y - (row.rect.y + row.rect.height / 2))) row = { key, rect };
    }
    if (!row) return null;
    const line = lines.find((candidate) => candidate[0] === row.key);
    if (!line) return null;
    const wx = x - row.rect.x - CLOCK_W - GAP;
    const wy = Math.min(Math.max(y - row.rect.y, 0), row.rect.height - 1);
    let found: number | null = null;
    for (const i of line) {
      const rect = geometry.current.words.get(i);
      if (!rect || wy < rect.y || wy >= rect.y + rect.height) continue;
      // The last Word on this visual line that starts before the finger, else its first.
      if (found === null || rect.x <= wx) found = i;
    }
    return found ?? line[line.length - 1];
  }

  function beginRange(i: number) {
    taken.current = false;
    setChoosing({ anchor: i, to: i, dragging: true });
    box.current?.measure((_x, _y, _width, _height, pageX, pageY) => {
      origin.current = { x: pageX, y: pageY };
    });
  }

  function endRange(range: { anchor: number; to: number }) {
    setChoosing(null);
    onRange({ first: Math.min(range.anchor, range.to), last: Math.max(range.anchor, range.to) });
  }

  // The finger is lifted: a drag to another Word chooses the range; otherwise the range waits for a
  // tap on its other end.
  function release() {
    const now = choosingRef.current;
    if (!now || !now.dragging) return;
    if (now.to !== now.anchor) endRange(now);
    else setChoosing({ ...now, dragging: false });
  }

  function onTap(i: number) {
    const now = choosingRef.current;
    if (now && !now.dragging) return endRange({ anchor: now.anchor, to: i });
    onPick(i);
  }

  const dragMove = (event: GestureResponderEvent) => {
    const i = wordAt(event.nativeEvent.pageX, event.nativeEvent.pageY);
    const now = choosingRef.current;
    if (i !== null && now && i !== now.to) setChoosing({ ...now, to: i });
  };

  // The Words' handlers, the same functions from render to render (so that lines not changed aren't
  // drawn again), calling this render's.
  const latest = useRef({ onTap, beginRange, release, taken });
  latest.current = { onTap, beginRange, release, taken };
  const actions = useMemo<LineActions>(
    () => ({
      tap: (i) => latest.current.onTap(i),
      longPress: (i) => latest.current.beginRange(i),
      pressOut: () => {
        if (!latest.current.taken.current) latest.current.release();
      },
    }),
    [],
  );

  return (
    <View style={{ gap: 8 }}>
      {lo > 0 ? (
        <Button variant="ghost" size="xs" style={{ alignSelf: "flex-start" }} onPress={() => setView((old) => ({ ...old, from: old.from - MORE_SECS }))}>
          <ChevronUp size={16} color={t.muted} />
          <T size="sm" weight="500" tone="muted">
            Earlier
          </T>
        </Button>
      ) : null}
      <View
        ref={box}
        accessibilityLabel="Transcript around the clip"
        // Once a long press has begun a range, the first move takes the touch from the Word's press,
        // and holds it from the scroll views (a grant returning true blocks native responders).
        onMoveShouldSetResponderCapture={() => !!choosingRef.current?.dragging}
        onResponderGrant={() => {
          taken.current = true;
          return true;
        }}
        onResponderMove={dragMove}
        onResponderRelease={release}
        onResponderTerminationRequest={() => false}
        onResponderTerminate={release}
        style={{ maxHeight: 320, borderRadius: RADIUS.control, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, overflow: "hidden" }}
      >
        <GeometryContext.Provider value={geometry.current}>
          <FlatList
            ref={list}
            data={lines}
            keyExtractor={(line) => String(line[0])}
            extraData={`${first}:${last}:${pendingFirst}:${pendingLast}`}
            CellRendererComponent={Cell}
            initialNumToRender={Math.max(10, firstLine + 6)}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            nestedScrollEnabled
            scrollEnabled={!choosing?.dragging}
            overScrollMode="never"
            onScroll={(event) => {
              scrollY.current = event.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            contentContainerStyle={{ padding: PAD }}
            renderItem={({ item: line }) => {
              // The edges as this line sees them (none, or just past its ends when they are on other
              // lines), so that a line the clip's or the range's edges don't touch isn't drawn again.
              const a = line[0];
              const b = line[line.length - 1];
              const [clipFirst, clipLast] = last < a || first > b ? [-1, -2] : [Math.max(first, a - 1), Math.min(last, b + 1)];
              const [rangeFirst, rangeLast] =
                pendingLast < a || pendingFirst > b ? [-1, -2] : [Math.max(pendingFirst, a - 1), Math.min(pendingLast, b + 1)];
              return (
                <Line
                  line={line}
                  words={words}
                  first={clipFirst}
                  last={clipLast}
                  pendingFirst={rangeFirst}
                  pendingLast={rangeLast}
                  tokens={t}
                  actions={actions}
                />
              );
            }}
          />
        </GeometryContext.Provider>
      </View>
      {choosing && !choosing.dragging ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
            Tap the other end of the range.
          </T>
          <Button variant="ghost" size="xs" onPress={() => setChoosing(null)}>
            Cancel
          </Button>
        </View>
      ) : null}
      {hi < words.length ? (
        <Button variant="ghost" size="xs" style={{ alignSelf: "flex-start" }} onPress={() => setView((old) => ({ ...old, to: old.to + MORE_SECS }))}>
          <ChevronDown size={16} color={t.muted} />
          <T size="sm" weight="500" tone="muted">
            Later
          </T>
        </Button>
      ) : null}
    </View>
  );
}

type Choosing = { anchor: number; to: number; dragging: boolean };

interface Geometry {
  // Each line's cell in the list's content, by its first Word.
  rows: Map<number, LayoutRectangle>;
  // Each Word in its line's Words.
  words: Map<number, LayoutRectangle>;
  // Told of each line's cell as it is laid out.
  onRow: (key: number, rect: LayoutRectangle) => void;
}

interface LineActions {
  tap: (i: number) => void;
  longPress: (i: number) => void;
  pressOut: () => void;
}

const GeometryContext = createContext<Geometry>({ rows: new Map(), words: new Map(), onRow: () => {} });

// The list's cell, keeping where its line is in the list's content.
type CellProps = ComponentProps<NonNullable<FlatListProps<number[]>["CellRendererComponent"]>>;

function Cell({ item, onLayout, style, children }: CellProps) {
  const geometry = useContext(GeometryContext);
  return (
    <View
      style={style}
      onLayout={(event) => {
        geometry.rows.set(item[0], event.nativeEvent.layout);
        geometry.onRow(item[0], event.nativeEvent.layout);
        onLayout?.(event);
      }}
    >
      {children}
    </View>
  );
}

const Line = memo(function Line({
  line,
  words,
  first,
  last,
  pendingFirst,
  pendingLast,
  tokens: t,
  actions,
}: {
  line: number[];
  words: Word[];
  first: number;
  last: number;
  pendingFirst: number;
  pendingLast: number;
  tokens: Tokens;
  actions: LineActions;
}) {
  const geometry = useContext(GeometryContext);
  return (
    <View style={{ flexDirection: "row", gap: GAP }}>
      <Text style={[TYPE.sm, { width: CLOCK_W, lineHeight: LINE_H, color: t.muted, fontVariant: ["tabular-nums"] }]}>{formatClock(words[line[0]].start)}</Text>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap" }}>
        {line.map((i) => {
          const inPending = i >= pendingFirst && i <= pendingLast;
          const inClip = i >= first && i <= last;
          // The space after a Word is highlighted with it when the next Word is too, so a range
          // reads as one stretch.
          const space = inPending && i < pendingLast ? pendingFill(t) : inClip && i < last ? clipFill(t) : undefined;
          return (
            <View
              key={i}
              onLayout={(event) => geometry.words.set(i, event.nativeEvent.layout)}
              style={{ flexDirection: "row", paddingVertical: 4 }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={i === first ? `${words[i].text}, clip start` : i === last ? `${words[i].text}, clip end` : words[i].text}
                accessibilityHint={formatPrecise(words[i].start)}
                onPress={() => actions.tap(i)}
                onLongPress={() => actions.longPress(i)}
                onPressOut={actions.pressOut}
                style={({ pressed }) => [
                  { paddingVertical: 2 },
                  inPending
                    ? { backgroundColor: pendingFill(t) }
                    : inClip
                      ? { backgroundColor: pressed ? clipPressed(t) : clipFill(t) }
                      : { borderRadius: 4, backgroundColor: pressed ? t.surfaceRaised : undefined },
                  i === first && { borderTopLeftRadius: 4, borderBottomLeftRadius: 4, borderLeftWidth: 3, borderLeftColor: t.accent, paddingLeft: 4 },
                  i === last && { borderTopRightRadius: 4, borderBottomRightRadius: 4, borderRightWidth: 3, borderRightColor: t.accent, paddingRight: 4 },
                ]}
              >
                <Text style={[TYPE.base, { lineHeight: 20, color: t.text }]}>{words[i].text}</Text>
              </Pressable>
              <View style={{ width: 4.5, backgroundColor: space }} />
            </View>
          );
        })}
      </View>
    </View>
  );
});

// The first index whose value is at least `value`, in a sorted array.
export function lowerBound(values: number[], value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
