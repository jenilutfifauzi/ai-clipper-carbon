// Ported from frontend/src/pages/job/advanced/SpeedFields.tsx (keep in step with the web).
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import type { ClipSegment, MediaItem, MusicClip, Overlay } from "@/shared/api";
import type { SpeedRef } from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { octaveOf, SPEED_CHIPS, SPEED_OCTAVES, SPEED_RANGE, speedAtOctave, speedLabel, speedOf } from "@/shared/pages/job/advanced/speed";
import { copyProgress, useRetimedCopies, type RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import { raised, T, TYPE } from "@/ui/components";
import { Slider, SwitchField } from "@/ui/fields";
import { RADIUS, TAP, useTokens } from "@/ui/theme";
import { Group } from "@/features/editor/StyleFields";

/**
 * A Segment's, a video Overlay's or a Music Clip's Speed section (docs/adr/0009, 0016): chips of the
 * common Speeds, a slider over its octaves (0.0625–16×) and the Speed typed in, each a change of
 * `group`; for an item with sound (`heard`), the switch "Change pitch with speed"; and the switch
 * Reverse, with the progress of the Retimed copy the preview plays it from (`copy`), while it is
 * made. (The web's R key cap is not drawn: a phone has no keyboard shortcut, as in its sheet.)
 */
export function SpeedFields({
  speed,
  pitch,
  reverse,
  heard,
  group,
  copy,
  what,
  onSpeed,
  onPitch,
  onReverse,
}: {
  speed: number;
  pitch: boolean;
  reverse: boolean;
  heard: boolean;
  group: string;
  // The preview's copy of the item, as its plan plays it (retimedCopy.ts); null when it plays its own file.
  copy: RetimedAsk | null;
  // What the copy is of, as its failure names it: a "video" or a "Segment" by default, by `copy`.
  what?: string;
  onSpeed: (speed: number, group: string) => void;
  onPitch: (pitch: boolean) => void;
  onReverse: (reverse: boolean) => void;
}) {
  const t = useTokens();
  const [made] = useRetimedCopies([copy]);
  const set = (value: number) => {
    if (value !== speed) onSpeed(value, group);
  };
  return (
    <Group title="Speed">
      <View accessibilityLabel="Common speeds" style={{ flexDirection: "row", gap: 2, borderRadius: 10, backgroundColor: t.fill, padding: 2 }}>
        {SPEED_CHIPS.map((chip) => {
          const on = speed === chip;
          return (
            <Pressable
              key={chip}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => set(chip)}
              style={[{ flex: 1, minHeight: TAP, borderRadius: 8, alignItems: "center", justifyContent: "center" }, on && raised(t)]}
            >
              <T size="sm" weight="500" tabular tone={on ? "text" : "muted"}>
                {speedLabel(chip)}
              </T>
            </Pressable>
          );
        })}
      </View>
      <Slider
        label="Any speed"
        value={octaveOf(speed)}
        min={SPEED_OCTAVES[0]}
        max={SPEED_OCTAVES[1]}
        step={0.01}
        format={(octave) => speedLabel(2 ** octave)}
        onChange={(octave) => set(speedAtOctave(octave))}
      />
      <SpeedNumber speed={speed} onChange={set} />
      {heard ? <SwitchField strong label="Change pitch with speed" checked={pitch} onChange={onPitch} /> : null}
      <SwitchField strong label="Reverse" checked={reverse} onChange={onReverse} />
      {copy && made && !made.url ? (
        <T size="xs" tabular tone={made.error ? "danger" : "muted"} style={{ flexShrink: 1 }}>
          {copyProgress(copy.range, made, what ?? ("media" in copy ? "video" : "Segment"))}
        </T>
      ) : null}
    </Group>
  );
}

/**
 * The phone's Speed sheet, of `item` (actions.ts' `speedSheetItem`): the inspector's Speed section,
 * with each change the same history group as there; a Freeze frame's Duration instead.
 */
export function SpeedPanel({
  item,
  edits,
  mediaById,
  copyOf,
  onSpeed,
  onReverse,
  onHold,
  onSegment,
  onOverlay,
  onMusic,
}: {
  item: SpeedRef;
  edits: AdvancedEdits;
  mediaById: Map<string, MediaItem>;
  copyOf: (item: SpeedRef) => RetimedAsk | null;
  onSpeed: (item: SpeedRef, speed: number, group: string) => void;
  onReverse: (item: SpeedRef, reverse: boolean) => void;
  onHold: (id: string, hold: number) => void;
  onSegment: (segment: ClipSegment, group: string) => void;
  onOverlay: (overlay: Overlay, group: string) => void;
  onMusic: (clip: MusicClip, group: string) => void;
}) {
  const segment = item.kind === "segment" ? edits.segments.find((other) => other.id === item.id) : undefined;
  const overlay = item.kind === "overlay" ? edits.overlays.find((other) => other.id === item.id) : undefined;
  const clip = item.kind === "music" ? edits.music.find((other) => other.id === item.id) : undefined;
  if (segment?.hold != null) return <HoldFields key={segment.id} hold={segment.hold} onHold={(hold) => onHold(segment.id, hold)} />;
  const fields = segment
    ? {
        chosen: segment,
        heard: !segment.media || mediaById.get(segment.media)?.has_audio !== false,
        onPitch: (pitch: boolean) => onSegment({ ...segment, pitch }, `segment:${segment.id}:pitch`),
      }
    : overlay
      ? {
          chosen: overlay,
          heard: !!mediaById.get(overlay.media)?.has_audio,
          onPitch: (pitch: boolean) => onOverlay({ ...overlay, pitch }, `overlay:${overlay.id}:pitch`),
        }
      : clip && {
          chosen: clip,
          heard: true,
          onPitch: (pitch: boolean) => onMusic({ ...clip, pitch }, `music:${clip.id}:pitch`),
        };
  if (!fields) return null;
  const { chosen, heard, onPitch } = fields;
  return (
    <SpeedFields
      key={chosen.id}
      speed={chosen.speed ?? 1}
      pitch={chosen.pitch ?? false}
      reverse={chosen.reverse ?? false}
      heard={heard}
      group={`${item.kind}:${item.id}:speed`}
      copy={copyOf(item)}
      onSpeed={(speed, group) => onSpeed(item, speed, group)}
      onPitch={onPitch}
      onReverse={(reverse) => onReverse(item, reverse)}
    />
  );
}

// A number typed in with its unit inside, 7 rem wide (the web's `relative w-28` number input).
function UnitInput({
  label,
  unit,
  value,
  onChangeText,
  onBlur,
  onSubmit,
}: {
  label: string;
  unit: string;
  value: string;
  onChangeText: (text: string) => void;
  onBlur: () => void;
  onSubmit?: () => void;
}) {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ width: 112, justifyContent: "center" }}>
      <TextInput
        accessibilityLabel={label}
        keyboardType="decimal-pad"
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          onBlur();
        }}
        onSubmitEditing={onSubmit}
        selectionColor={t.accent}
        cursorColor={t.accent}
        style={[
          TYPE.base,
          {
            minHeight: TAP,
            borderRadius: RADIUS.control,
            borderWidth: 1,
            borderColor: focused ? t.focus : t.border,
            backgroundColor: t.fill,
            paddingVertical: 8,
            paddingLeft: 12,
            paddingRight: 32,
            color: t.text,
            fontVariant: ["tabular-nums"],
          },
        ]}
      />
      <T size="sm" tone="muted" style={{ position: "absolute", right: 12 }}>
        {unit}
      </T>
    </View>
  );
}

/**
 * The Speed typed in (×). What is typed stays as it is while the field has focus; each number within
 * the Speed's range it makes is a change, and one outside it waits, so that "0.5" passes no 0.0625×
 * on its way.
 */
function SpeedNumber({ speed, onChange }: { speed: number; onChange: (speed: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [low, high] = SPEED_RANGE;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <T size="sm" weight="500">
        Exact speed
      </T>
      <UnitInput
        label="Exact speed"
        unit="×"
        value={typed ?? String(speed)}
        onChangeText={(text) => {
          setTyped(text);
          const number = text.trim() === "" ? NaN : Number(text.replace(",", "."));
          if (number >= low && number <= high) onChange(speedOf(number));
        }}
        onBlur={() => setTyped(null)}
      />
    </View>
  );
}

/**
 * A Freeze frame's Duration, in place of the Speed section: how long it holds its frame, typed in
 * seconds and set when the field is left or the keyboard's Done is pressed (one change, its ripple
 * included). The edit keeps it within 0.1 s and the longest clip.
 */
export function HoldFields({ hold, onHold }: { hold: number; onHold: (hold: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => {
    const number = Number(typed?.replace(",", "."));
    if (typed !== null && typed.trim() !== "" && Number.isFinite(number) && number !== hold) onHold(number);
    setTyped(null);
  };
  return (
    <Group title="Freeze frame">
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <T size="sm" weight="500">
          Duration
        </T>
        <UnitInput label="Duration" unit="s" value={typed ?? String(hold)} onChangeText={setTyped} onBlur={commit} onSubmit={commit} />
      </View>
      <T size="xs" tone="muted">
        It holds one frame, silent, while the music plays on. Drag either of its edges to change it too.
      </T>
    </Group>
  );
}
