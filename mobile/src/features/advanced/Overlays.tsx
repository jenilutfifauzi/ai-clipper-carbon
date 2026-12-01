// Ported from frontend/src/pages/job/advanced/Overlays.tsx (keep in step with the web).
import { Copy, Layers, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import type { BlendMode, MediaItem, Overlay } from "@/shared/api";
import { newId, round } from "@/shared/pages/job/advanced/edits";
import { tooManyKeys, writeKey } from "@/shared/pages/job/advanced/keyActions";
import { keyedGroup, resetOverlay } from "@/shared/pages/job/advanced/keying";
import { useCanvas } from "@/shared/pages/job/editor/canvas";
import { NO_CROP } from "@/shared/pages/job/editor/cropGestures";
import { mediaSize, overlayPlacement } from "@/shared/pages/job/editor/picture";
import type { Size } from "@/shared/pages/job/editor/pictureGestures";
import type { Playback } from "@/shared/pages/job/editor/playback";
import type { RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import { Group, Mixed } from "@/features/editor/StyleFields";
import { Switch, T } from "@/ui/components";
import { SelectField } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { DecorationFields } from "./DecorationFields";
import { KeyedVolume, MutedSwitch, useKeyNotice, useTouch } from "./KeyCluster";
import { SpeedFields } from "./SpeedFields";
import { FieldsHeading, IconAction, MotionFields } from "./TextLayers";
import { TimingFields } from "./TimingFields";
import { TransformFields, useKeyedTransform } from "./TransformFields";

// A new still shows this long, or to the Clip's end.
const STILL_SECS = 3;

/**
 * An Overlay of `item` at `at` (the playhead) on the Canvas `frame`: placed as `overlayPlacement`
 * says (half the frame wide, in its upper middle); a video as long as it is (and fits), its sound at
 * full volume and Muted, so that unmuting it gives its sound at once. `behind` puts it Behind the Main
 * Track (ADR 0015), on the Behind Track.
 */
export function newOverlay(item: MediaItem, at: number, duration: number, frame: Size, behind = false): Overlay {
  const length = item.duration ?? STILL_SECS;
  const start = Math.max(0, Math.min(at, duration - Math.min(length, duration)));
  const sound = item.kind === "video" ? { volume: 1, muted: true } : { volume: 0 };
  return {
    id: newId(),
    media: item.id,
    start: round(start),
    secs: round(Math.min(length, duration - start)),
    offset: 0,
    transform: overlayPlacement(mediaSize(item), frame),
    crop: NO_CROP,
    ...sound,
    radius: 0,
    border: null,
    shadow: null,
    keys: {},
    ...(behind && { behind }),
  };
}

/**
 * "Behind the Main Track" (ADR 0015): on, the Overlay moves to the Behind Track and shows only where a
 * Segment is cut out or its picture doesn't cover the frame; off, back over the Main Track. On a Pick
 * of several, Mixed (and off) while only some are Behind: switched on, they all are.
 */
export function BehindSwitch({ behind, onChange }: { behind: boolean | "mixed"; onChange: (behind: boolean) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Switch checked={behind === true} label="Behind the Main Track" onChange={onChange}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
          <T size="sm" weight="500">
            Behind the Main Track
          </T>
          {behind === "mixed" ? <Mixed /> : null}
        </View>
      </Switch>
      <T size="sm" tone="muted">
        Shows only where a Segment is cut out or doesn’t cover the frame.
      </T>
    </View>
  );
}

// `overlay` laid by `blend`: Normal leaves it without the field, as one saved before Blend Modes.
const reblended = ({ blend: _was, ...overlay }: Overlay, blend: BlendMode): Overlay => (blend === "normal" ? overlay : { ...overlay, blend });

const percent = (value: number) => `${Math.round(value * 100)}%`;

const BLEND_OPTIONS: readonly { value: BlendMode; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "multiply", label: "Multiply" },
  { value: "screen", label: "Screen" },
  { value: "add", label: "Add" },
  { value: "lighten", label: "Lighten" },
  { value: "darken", label: "Darken" },
];

/**
 * The Blend Mode menu of one Overlay or of several (ADR 0014): how it is laid over what is under it.
 * Several that differ show Normal, marked Mixed, until one is chosen for all.
 */
export function BlendModeField({ value, onChange }: { value: BlendMode | "mixed"; onChange: (blend: BlendMode) => void }) {
  return (
    <SelectField
      label="Blend Mode"
      value={value === "mixed" ? "normal" : value}
      options={BLEND_OPTIONS}
      onChange={onChange}
      marker={value === "mixed" ? <Mixed /> : undefined}
    />
  );
}

/**
 * An Overlay's Transform and Crop in the inspector and the phone's Transform sheet, keyed (ADR 0008):
 * its fields show it at the playhead, and a change to a keyed field writes a Keyframe there
 * (writtenTransform). Reset also drops the Transform's Keyframes. Each change is one `group` of the
 * history, named after its field.
 */
export function OverlayTransform({
  overlay,
  item,
  playback,
  onChange,
  onCropMode,
  blend,
}: {
  overlay: Overlay;
  item: MediaItem | undefined;
  playback: Playback;
  onChange: (overlay: Overlay, group: string) => void;
  onCropMode?: () => void;
  // Its Blend Mode menu, next to its opacity.
  blend?: ReactNode;
}) {
  const canvas = useCanvas();
  const fields = useKeyedTransform({
    item: { kind: "overlay", id: overlay.id },
    span: overlay,
    transform: overlay.transform,
    keys: overlay.keys,
    playback,
    group: `overlay:${overlay.id}:transform`,
    onWritten: (written, group) => onChange({ ...overlay, ...written }, group),
  });
  const size = mediaSize(item);
  return (
    <TransformFields
      {...fields}
      crop={overlay.crop}
      size={size}
      defaults={overlayPlacement(size, canvas)}
      onCrop={(crop, field, transform) => onChange(transform ? resetOverlay(overlay, transform) : { ...overlay, crop }, `overlay:${overlay.id}:crop.${field}`)}
      onCropMode={onCropMode}
      blend={blend}
    />
  );
}

/** The selected Overlay's Transform and Blend Mode, corners, border and shadow, sound, a video's Speed, and time. */
export function OverlayFields({
  overlay,
  item,
  duration,
  playback,
  copy,
  onChange,
  onSpeed,
  onReverse,
  onDuplicate,
  onDelete,
  onCropMode,
  removeBackground,
  color,
  pictureEffects,
  effects,
  onBehind,
}: {
  overlay: Overlay;
  item: MediaItem | undefined;
  duration: number;
  playback: Playback;
  // The Retimed copy the preview plays a video's from, if any.
  copy: RetimedAsk | null;
  onChange: (overlay: Overlay, group: string) => void;
  // A video's Speed set (actions.ts' setSpeed), a change of `group`.
  onSpeed: (speed: number, group: string) => void;
  // A video's Reverse turned on or off (actions.ts' setReverse).
  onReverse: (reverse: boolean) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  // Crop mode on the stage, when it can be opened there.
  onCropMode?: () => void;
  // Its Remove background section (RemoveBackgroundFields), before its Color section: the Matte comes before the Grade.
  removeBackground?: ReactNode;
  // Its Color section (ColorFields: its Grade's dials).
  color?: ReactNode;
  // Its picture's Video Effects section (VideoEffectsFields), after its Color section.
  pictureEffects?: ReactNode;
  // A video's Audio Effects section (AudioEffectsFields), after its sound; none for an image or a video without sound.
  effects?: ReactNode;
  // Moved Behind the Main Track or back over it (actions.ts' setBehind); without it, no switch.
  onBehind?: (behind: boolean) => void;
}) {
  const t = useTokens();
  const video = item?.kind === "video";
  const length = item?.duration ?? Infinity;
  // Its sound at the playhead, and set there once it is keyed.
  const touch = useTouch();
  const notify = useKeyNotice();
  const canvas = useCanvas();
  const setVolume = (value: number, at: number | null) => {
    touch("volume");
    const { keys, constant, full } = writeKey(overlay.keys, "volume", at ?? 0, value, overlay.volume, canvas);
    if (full) return notify(tooManyKeys(full));
    onChange({ ...overlay, keys, volume: constant }, keyedGroup(`overlay:${overlay.id}:volume`, keys !== overlay.keys, at));
  };
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading
        title={
          <View style={{ minWidth: 0, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Layers size={17} color={t.muted} />
            <T weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
              {item?.name ?? "Overlay"}
            </T>
          </View>
        }
      >
        <IconAction label="Duplicate overlay" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Delete overlay" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      <T size="sm" tone="muted">
        Drag it on the video to place it: its corners scale it, its edges stretch it and the handle above turns it. Double-tap it to crop it.
      </T>
      <OverlayTransform
        overlay={overlay}
        item={item}
        playback={playback}
        onChange={onChange}
        onCropMode={onCropMode}
        blend={<BlendModeField value={overlay.blend ?? "normal"} onChange={(blend) => onChange(reblended(overlay, blend), `overlay:${overlay.id}:blend`)} />}
      />
      <DecorationFields overlay={overlay} onChange={onChange} />
      {onBehind ? <BehindSwitch behind={overlay.behind ?? false} onChange={onBehind} /> : null}
      {removeBackground}
      {color}
      {pictureEffects}
      <MotionFields item={overlay} kind="overlay" onChange={onChange} />
      {video ? (
        <Group title="Sound">
          {item?.has_audio ? (
            <>
              <KeyedVolume
                item={{ kind: "overlay", id: overlay.id }}
                span={overlay}
                keys={overlay.keys.volume ?? []}
                volume={overlay.volume}
                label="Its sound"
                format={(v) => (overlay.muted ? `Muted · ${percent(v)}` : percent(v))}
                playback={playback}
                onChange={setVolume}
              />
              <MutedSwitch muted={overlay.muted ?? false} onChange={(muted) => onChange({ ...overlay, muted }, `overlay:${overlay.id}:muted`)} />
            </>
          ) : (
            <T size="sm" tone="muted">
              This video has no sound.
            </T>
          )}
        </Group>
      ) : null}
      {video ? effects : null}
      {video ? (
        <SpeedFields
          speed={overlay.speed ?? 1}
          pitch={overlay.pitch ?? false}
          reverse={overlay.reverse ?? false}
          heard={!!item?.has_audio}
          group={`overlay:${overlay.id}:speed`}
          copy={copy}
          onSpeed={onSpeed}
          onPitch={(pitch) => onChange({ ...overlay, pitch }, `overlay:${overlay.id}:pitch`)}
          onReverse={onReverse}
        />
      ) : null}
      <TimingFields
        item={overlay}
        duration={duration}
        length={video ? length : undefined}
        labels={{ start: "Comes on at", secs: "Stays for", offset: overlay.reverse ? "Ends in the video at" : "Starts in the video at" }}
        onChange={onChange}
      />
    </View>
  );
}
