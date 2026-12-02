import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

import { fontMetrics, hasMetrics } from "@/local/render/fonts";
import type { FontInfo } from "@/shared/api";

import { cssWidth } from "./runLayout";

// How wide a run of text is set, in its own pixels: what the web reads off a canvas's measureText
// (where each coloured part of a line starts, the caption's grab box, the highlight box behind the
// spoken Word). A phone has no canvas. A Face whose file the local backend has read is measured
// from its advance widths, at once and as the export's planner measures it (render/fonts.ts). Else
// each text asked for is set once, unseen, in a <Text> in the same Face and size (the system's font
// when the Face isn't loaded, as the preview then draws it), and its width kept; until it is, an
// estimate stands in (ESTIMATE of the size per character).
//
// What was measured and what is asked for are read as a value that is replaced, never changed, through
// a hook (useMeasured): the React Compiler keeps what a component worked out until what it read
// through its props and hooks changes, so a width looked up in a table changed in place would stay the
// estimate, and the host would never set a text.

const ESTIMATE = 0.55;
// How many texts the host sets at once.
const BATCH = 40;

// The system's font, which a Face not loaded is drawn in.
const SYSTEM = "";

interface Asked {
  key: string;
  family: string;
  size: number;
  text: string;
}

/** The widths measured so far, and the texts the host sets now. */
export interface Measured {
  widths: ReadonlyMap<string, number>;
  asked: readonly Asked[];
}

const widths = new Map<string, number>();
const queued = new Map<string, Asked>();
const listeners = new Set<() => void>();
let measured: Measured = { widths: new Map(), asked: [] };
let notifying = false;

const keyOf = (family: string, size: number, text: string) => `${family}|${size.toFixed(2)}|${text}`;

function notify() {
  if (notifying) return;
  notifying = true;
  queueMicrotask(() => {
    notifying = false;
    measured = { widths: new Map(widths), asked: [...queued.values()].slice(0, BATCH) };
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What was measured so far; draws again as widths come in. */
export function useMeasured(): Measured {
  return useSyncExternalStore(subscribe, () => measured);
}

/**
 * The width of `text` set in `family` (null: the Face isn't loaded, so the system's font) at font size
 * `size`, in the size's units, as `known` has it; asked for, unless known, from the MeasureHost.
 */
export function textWidth(known: Measured, family: string | null, size: number, text: string): number {
  if (!text) return 0;
  const face = family ?? SYSTEM;
  const key = keyOf(face, size, text);
  const width = known.widths.get(key) ?? widths.get(key);
  if (width !== undefined) return width;
  if (!queued.has(key)) {
    queued.set(key, { key, family: face, size, text });
    notify();
  }
  return text.length * size * ESTIMATE;
}

/**
 * How text set in `font` at CSS font size `size` is measured: from the Face's advance widths when it
 * is drawn in its own file (`family`) and the local backend has read it, else by textWidth in `known`.
 */
export function widthOf(known: Measured, font: FontInfo, family: string | null, size: number): (text: string) => number {
  if (family && hasMetrics(font.id)) {
    const metrics = fontMetrics(font.id);
    return (text) => cssWidth(metrics, text, size);
  }
  return (text) => textWidth(known, family, size, text);
}

/** The unseen <Text>s that measure what was asked for: one per stage. */
export function MeasureHost() {
  const { asked } = useMeasured();
  if (!asked.length) return null;
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: 100000, opacity: 0 }} aria-hidden importantForAccessibility="no-hide-descendants">
      {asked.map(({ key, family, size, text }) => (
        <Text
          key={key}
          numberOfLines={1}
          // react-native-svg sets the preview's text at its size whatever the phone's font scale is.
          allowFontScaling={false}
          style={{ position: "absolute", fontFamily: family || undefined, fontSize: size, includeFontPadding: false, alignSelf: "flex-start" }}
          onLayout={(event) => {
            widths.set(key, event.nativeEvent.layout.width);
            queued.delete(key);
            notify();
          }}
        >
          {text}
        </Text>
      ))}
    </View>
  );
}
