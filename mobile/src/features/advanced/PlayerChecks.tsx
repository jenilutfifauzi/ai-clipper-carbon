// Ported from frontend/src/pages/job/advanced/PlayerChecks.tsx (keep in step with the web).
import { Eye, Loader2, SquareSplitHorizontal, X } from "lucide-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Image, PanResponder, Pressable, StyleSheet, View, type LayoutChangeEvent } from "react-native";

import { CompareRender, type CompareState, type FetchFrame } from "@/shared/pages/job/editor/compareRender";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import { Button, Spin, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { blobDataUrl } from "./nativeBlob";

// How far an accessibility increment moves the split line, as a fraction of the frame.
const SPLIT_STEP = 0.02;

// A Compare render's pictures on a phone: React Native makes no object URL of a Blob, so the frame's
// Blob is kept under a name of its own (its `url` in the state) and drawn as a data: URL.
const pictures = new Map<string, Blob>();
let pictureCount = 0;
const PHONE_PICTURES = {
  make: (blob: Blob) => {
    const url = `compare-frame:${++pictureCount}`;
    pictures.set(url, blob);
    return url;
  },
  drop: (url: string) => void pictures.delete(url),
};

// The picture kept as `url`, as a data: URL once read (null until then).
function usePicture(url: string | null): string | null {
  const [shown, setShown] = useState<{ url: string; uri: string } | null>(null);
  useEffect(() => {
    const blob = url ? pictures.get(url) : undefined;
    if (!url || !blob) return;
    let current = true;
    blobDataUrl(blob).then(
      (uri) => current && setShown({ url, uri }),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [url]);
  return shown && shown.url === url ? shown.uri : null;
}

/**
 * The Advanced Edit player's two checks of a Grade (.scratch/color-adjust/spec.md, "Preview"): the
 * before view's hold flag, and a Compare render of the draft (`key`, its JSON), cleared on any
 * playhead move or edit.
 */
export function usePlayerChecks(playback: Playback, key: string) {
  const [original, setOriginal] = useState(false);
  const [compare] = useState(() => new CompareRender(playback, key, PHONE_PICTURES));
  useEffect(() => compare.watch(), [compare]);
  useEffect(() => compare.edited(key), [compare, key]);
  const state = useSyncExternalStore(compare.subscribe, () => compare.state);
  return { original, setOriginal, compare, state };
}

/** The before view's button: the preview drawn without any Grade while it is held (pressed down). */
export function HoldOriginalButton({ held, onHold }: { held: boolean; onHold: (held: boolean) => void }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Hold to see the original"
      accessibilityHint="Shows the preview without any Grade while held"
      accessibilityState={{ selected: held }}
      onPressIn={() => onHold(true)}
      onPressOut={() => onHold(false)}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: held || pressed ? t.fill : "transparent",
      })}
    >
      <Eye size={18} color={held ? t.text : t.muted} />
    </Pressable>
  );
}

/**
 * Compare render's button: while paused, asks for the frame at the playhead (`fetch`); again, takes
 * it away. Off while playing; spinning while the frame is on its way.
 */
export function CompareButton({
  playback,
  compare,
  state,
  fetch,
}: {
  playback: Playback;
  compare: CompareRender;
  state: CompareState;
  fetch: FetchFrame;
}) {
  const t = useTokens();
  const playing = usePlayback(playback, (_, p) => p.playing);
  const on = state.kind !== "idle";
  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={playing}
      accessibilityLabel={playing ? "Compare render: pause first" : on ? "Hide Compare render" : "Compare render"}
      onPress={() => (on ? compare.clear() : compare.request(fetch))}
      style={on ? { borderRadius: 22, backgroundColor: t.fill } : undefined}
    >
      {state.kind === "loading" ? <Spin icon={Loader2} size={18} color={t.text} /> : <SquareSplitHorizontal size={18} color={on ? t.text : t.muted} />}
    </Button>
  );
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Compare render over the stage (GLOSSARY): the server's frame right of a draggable split line, the
 * preview left of it; a note while it is on its way, and why it failed. Only the line and the notes
 * take touches: the stage under it stays live (and an edit there clears it).
 */
export function CompareSplit({ state, onClose }: { state: CompareState; onClose: () => void }) {
  const [split, setSplit] = useState(0.5);
  const [width, setWidth] = useState(0);
  const room = useRef({ width: 0 });
  const uri = usePicture(state.kind === "shown" ? state.url : null);
  // The pan moves the line by the gesture's change since its last move.
  const moved = useRef(0);
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        moved.current = 0;
      },
      onPanResponderMove: (_event, gesture) => {
        const { width: w } = room.current;
        if (w <= 0) return;
        const step = (gesture.dx - moved.current) / w;
        moved.current = gesture.dx;
        setSplit((now) => clamp(now + step));
      },
    }),
  ).current;
  if (state.kind === "idle") return null;
  if (state.kind !== "shown") {
    return (
      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, top: 12, alignItems: "center" }}>
        <View
          accessibilityRole={state.kind === "failed" ? "alert" : "text"}
          accessibilityLiveRegion="polite"
          style={{ maxWidth: "90%", flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.75)", paddingVertical: 4, paddingLeft: 12, paddingRight: 4 }}
        >
          {state.kind === "loading" ? (
            <>
              <Spin icon={Loader2} size={14} color="#ffffff" />
              <T size="sm" style={{ color: "#ffffff", paddingRight: 8, paddingVertical: 2 }}>
                Rendering the frame…
              </T>
            </>
          ) : (
            <>
              <T size="sm" numberOfLines={1} style={{ color: "#ffffff", flexShrink: 1 }}>
                {`Couldn't render the frame: ${state.message}`}
              </T>
              <CloseButton onClose={onClose} />
            </>
          )}
        </View>
      </View>
    );
  }
  const at = split * width;
  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={(event: LayoutChangeEvent) => {
        const w = event.nativeEvent.layout.width;
        room.current.width = w;
        setWidth(w);
      }}
    >
      {uri ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: at, right: 0, overflow: "hidden" }}>
          <Image
            accessibilityLabel="Compare render: the server's frame"
            source={{ uri }}
            resizeMode="stretch"
            style={{ position: "absolute", top: 0, bottom: 0, left: -at, width }}
          />
        </View>
      ) : null}
      <Label side="left" text="Preview" />
      <Label side="right" text="Render" />
      <View
        {...pan.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Compare render split: the preview left of it, the render right"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(split * 100) }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => setSplit((now) => clamp(now + (event.nativeEvent.actionName === "increment" ? SPLIT_STEP : -SPLIT_STEP)))}
        style={{ position: "absolute", top: 0, bottom: 0, left: at - 16, width: 32, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            width: 2,
            backgroundColor: "#ffffff",
            shadowColor: "#000",
            shadowOpacity: 0.4,
            shadowRadius: 1,
            elevation: 1,
          }}
        />
        <View style={{ width: 12, height: 32, borderRadius: 6, backgroundColor: "#ffffff", shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 4, elevation: 3 }} />
      </View>
      <View style={{ position: "absolute", top: 8, right: 8 }}>
        <CloseButton onClose={onClose} />
      </View>
    </View>
  );
}

function Label({ side, text }: { side: "left" | "right"; text: string }) {
  return (
    <View
      pointerEvents="none"
      style={[{ position: "absolute", bottom: 8, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.6)", paddingHorizontal: 8, paddingVertical: 2 }, side === "left" ? { left: 8 } : { right: 8 }]}
    >
      <T size="xs" style={{ color: "#ffffff" }}>
        {text}
      </T>
    </View>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close Compare render"
      onPress={onClose}
      hitSlop={8}
      style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? "rgba(0,0,0,0.8)" : "rgba(0,0,0,0.6)" })}
    >
      <X size={14} color="#ffffff" />
    </Pressable>
  );
}
