import { ChevronLeft, ChevronRight, Diamond } from "lucide-react-native";
import { createContext, useContext, useRef } from "react";
import { Pressable, View } from "react-native";

import type { Keyframe, KeyProperty } from "@/shared/api";
import { valueAt } from "@/shared/pages/job/editor/keyframes";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import type { Outcome } from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { keysAround, keyState } from "@/shared/pages/job/advanced/keyActions";
import { heldKeyTime, keyedItem, keyTime, manualSceneAt, pickedKeyed, toggleItemKey, type KeyedRef, type KeyScene, type KeySpan } from "@/shared/pages/job/advanced/keying";
import { onlyItem } from "@/shared/pages/job/advanced/pick";
import { Switch, T } from "@/ui/components";
import { Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";

// Ported from frontend/src/pages/job/advanced/KeyCluster.tsx. A phone has no K key, and every
// cluster is in a sheet: its buttons are the sheet's 44 px tall, as the web's `in-data-sheet:`.

/**
 * What the ‹ ◆ › clusters of the inspector and the Keyframes pane edit in: the edits and the Pick,
 * the locked Tracks, the playback, and where a Keyframe edit goes, as one change (of `group`, for a
 * drag or a field's typing). Without it (outside the Advanced Edit) there are no clusters.
 *
 * `touched` is the property last touched (a cluster used, a row of the Keyframes pane tapped), which
 * the active row is made of (see activeKey). `onNotice` tells the owner why an edit was refused (a
 * 101st Keyframe).
 */
export interface Keying extends KeyScene {
  playback: Playback;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
  touched?: KeyProperty | null;
  onTouch?: (property: KeyProperty) => void;
  onNotice?: (text: string) => void;
}

export const KeyingContext = createContext<Keying | null>(null);

/** A Keyframe edit's outcome in `keying`: its edits as one change (of `group`), or, refused, its notice told. */
export function applyKeyed(keying: Keying, outcome: Outcome | null, group?: string) {
  if (outcome?.notice) keying.onNotice?.(outcome.notice);
  else if (outcome) keying.onEdits(outcome.edits, group);
}

/** What a keyable field tells the owner with when its edit is refused (a 101st Keyframe). Nothing outside the Advanced Edit. */
export function useKeyNotice(): (text: string) => void {
  const keying = useContext(KeyingContext);
  return (text) => keying?.onNotice?.(text);
}

/**
 * The one item picked that can have Keyframes (`pickedKeyed`): for a Segment of the Source, its
 * Manual Scene under the playhead when its own override frames it, followed as the playhead moves.
 */
export function usePickedKeyed(scene: KeyScene, playback: Playback): KeyedRef | null {
  const only = onlyItem(scene.pick);
  const id = only?.kind === "segment" ? only.id : null;
  const index = usePlayback(playback, (time) => (id !== null && scene.plan ? manualSceneAt(scene.edits, scene.plan, id, time) : null));
  return pickedKeyed(scene.pick, index);
}

/** What a keyable field calls as it changes: its property touched (the active row). Nothing outside the Advanced Edit. */
export function useTouch(): (property: KeyProperty) => void {
  const keying = useContext(KeyingContext);
  return (property) => {
    if (keying?.touched !== property) keying?.onTouch?.(property);
  };
}

/**
 * The time Keyframes are shown and set at: the playhead's while paused, and the last one paused at
 * while playing, so that a frame doesn't draw the inspector again.
 */
export function useKeyTime(playback: Playback): number {
  const paused = useRef(playback.time);
  const time = usePlayback(playback, (now, p) => (p.playing ? null : now));
  if (time !== null) paused.current = time;
  return paused.current;
}

/**
 * The Keyframe cluster of `property` of item `item` (its field's `label`): ‹ moves the playhead to the
 * property's Keyframe before it, › to the one after, and the diamond adds a Keyframe at the playhead
 * with the value shown there, or removes the one there. The diamond is filled on a Keyframe,
 * outlined between them, and grey on a constant property. Off with the playhead outside the item.
 */
export function KeyCluster(props: { item: KeyedRef; property: KeyProperty; label: string }) {
  const keying = useContext(KeyingContext);
  return keying ? <Cluster keying={keying} {...props} /> : null;
}

function Cluster({ keying, item, property, label }: { keying: Keying; item: KeyedRef; property: KeyProperty; label: string }) {
  const t = useTokens();
  const time = useKeyTime(keying.playback);
  const keyed = keyedItem(keying.edits, item, keying.track, keying.plan);
  const at = keyed && keyTime(keyed, time);
  const keys = keyed?.keys[property] ?? [];
  const live = at != null;
  const state = live ? keyState(keys, at) : keys.length ? "elsewhere" : "constant";
  const { before, after } = live ? keysAround(keys, at) : { before: null, after: null };
  const seek = (to: number | null) => {
    keying.onTouch?.(property);
    if (keyed && to !== null) keying.playback.seek(keyed.start + to);
  };
  const toggle = () => {
    keying.onTouch?.(property);
    applyKeyed(keying, toggleItemKey(keying, item, property, time));
  };
  // As tall as a sheet's other buttons (44 px), and narrow enough for three beside "Rotation".
  const button = (disabled: boolean, pressed: boolean) => ({
    width: 32,
    height: 44,
    borderRadius: 16,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: pressed && !disabled ? t.fill : "transparent",
    opacity: disabled ? 0.35 : 1,
  });
  const diamond = state === "constant" ? t.muted : t.accentText;
  return (
    <View accessibilityRole="none" accessibilityLabel={`${label} Keyframes`} style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: previous Keyframe`}
        accessibilityState={{ disabled: before === null }}
        disabled={before === null}
        onPress={() => seek(before)}
        style={({ pressed }) => button(before === null, pressed)}
      >
        <ChevronLeft size={14} color={t.muted} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={state === "here" ? `${label}: remove the Keyframe here` : `${label}: add a Keyframe here`}
        accessibilityHint={!live ? "Put the playhead on it to key it" : undefined}
        accessibilityState={{ disabled: !live, selected: state === "here" }}
        disabled={!live}
        onPress={toggle}
        style={({ pressed }) => button(!live, pressed)}
      >
        <Diamond size={13} strokeWidth={2.25} color={diamond} fill={state === "here" ? diamond : "none"} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: next Keyframe`}
        accessibilityState={{ disabled: after === null }}
        disabled={after === null}
        onPress={() => seek(after)}
        style={({ pressed }) => button(after === null, pressed)}
      >
        <ChevronRight size={14} color={t.muted} />
      </Pressable>
    </View>
  );
}

/**
 * A keyable volume's slider (a Music Clip's, an Overlay video's or a Segment's sound, `item`
 * playing over `span`): its value at the playhead (at the item's nearer end outside it), from its
 * Keyframes `keys` or its constant `volume`, with its ‹ ◆ ›; off outside the item once it is keyed.
 * `onChange` gets the playhead in the item's own seconds there (null outside it), where a keyed
 * change is written.
 */
export function KeyedVolume({
  item,
  span,
  keys,
  volume,
  label,
  format,
  playback,
  onChange,
}: {
  item: KeyedRef;
  span: KeySpan | null;
  keys: readonly Keyframe[];
  volume: number;
  label: string;
  format: (volume: number) => string;
  playback: Playback;
  onChange: (volume: number, at: number | null) => void;
}) {
  const time = useKeyTime(playback);
  const at = span && keyTime(span, time);
  return (
    <Slider
      label={label}
      value={valueAt(keys, at ?? (span ? heldKeyTime(span, time) : 0), volume)}
      min={0}
      max={2}
      step={0.05}
      format={format}
      onChange={(value) => onChange(value, at)}
      after={<KeyCluster item={item} property="volume" label={label} />}
      disabled={!!keys.length && at === null}
    />
  );
}

/**
 * The Muted switch beside a sound's volume (a Segment's, a Music Clip's or a video Overlay's): what
 * the toolbar's Mute does to the Pick, for this one item. Muted, it keeps its volume, Keyframes and fades.
 * (The web's M key hint is hidden in a sheet, as every phone's is.)
 */
export function MutedSwitch({ muted, onChange }: { muted: boolean; onChange: (muted: boolean) => void }) {
  return (
    <Switch checked={muted} onChange={onChange} label="Muted">
      <T size="sm" weight="500" style={{ flex: 1 }}>
        Muted
      </T>
    </Switch>
  );
}
