import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

// How wide a run of text is set, in its own pixels: what the web reads off a canvas's measureText
// (the caption's grab box, the highlight box behind the spoken Word). A phone has no canvas; each
// text asked for is set once, unseen, in a <Text> in the same Face and size, and its width kept.
// Until it is, an estimate stands in (ESTIMATE of the size per character).

const ESTIMATE = 0.55;
const widths = new Map<string, number>();
const queued = new Map<string, { family: string; size: number; text: string }>();
const listeners = new Set<() => void>();
let version = 0;
let notifying = false;

const keyOf = (family: string, size: number, text: string) => `${family}|${size.toFixed(2)}|${text}`;

function notify() {
  if (notifying) return;
  notifying = true;
  queueMicrotask(() => {
    notifying = false;
    version += 1;
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * The width of `text` set in `family` (null: the Face isn't loaded, so only estimated) at font size
 * `size`, in the size's units; asked for, unless known, from the MeasureHost.
 */
export function textWidth(family: string | null, size: number, text: string): number {
  if (!text) return 0;
  if (family) {
    const key = keyOf(family, size, text);
    const known = widths.get(key);
    if (known !== undefined) return known;
    if (!queued.has(key)) {
      queued.set(key, { family, size, text });
      notify();
    }
  }
  return text.length * size * ESTIMATE;
}

/** Draws again as widths come in. */
export function useMeasured(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** The unseen <Text>s that measure what was asked for: one per stage. */
export function MeasureHost() {
  useMeasured();
  const batch = [...queued.entries()].slice(0, 40);
  if (!batch.length) return null;
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: 100000, opacity: 0 }} aria-hidden importantForAccessibility="no-hide-descendants">
      {batch.map(([key, { family, size, text }]) => (
        <Text
          key={key}
          numberOfLines={1}
          style={{ position: "absolute", fontFamily: family, fontSize: size, includeFontPadding: false, alignSelf: "flex-start" }}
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
