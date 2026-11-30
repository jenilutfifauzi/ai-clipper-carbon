import { Clapperboard, Copy, Film, Link2, Plus, Scissors, Trash2, Unlink2, X } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { TranscriptPicker } from "@/features/job/TranscriptPicker";
import type { ClipSegment, Framing, MediaItem, Transcript } from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { useCanvas } from "@/shared/pages/job/editor/canvas";
import { fitted } from "@/shared/pages/job/editor/manual";
import { identity, mediaSize } from "@/shared/pages/job/editor/picture";
import type { Size } from "@/shared/pages/job/editor/pictureGestures";
import type { Playback } from "@/shared/pages/job/editor/playback";
import type { RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import { segmentLength } from "@/shared/pages/job/editor/segmentTime";
import { FADE_MAX_SECS } from "@/shared/pages/job/advanced/edits";
import { resetFraming, type KeySpan } from "@/shared/pages/job/advanced/keying";
import { Button, T } from "@/ui/components";
import { Hint, Slider } from "@/ui/fields";
import { RADIUS, useTokens } from "@/ui/theme";
import { KeyedVolume, MutedSwitch } from "./KeyCluster";
import { HoldFields, SpeedFields } from "./SpeedFields";
import { BackgroundFields, TransformFields, useKeyedTransform } from "./TransformFields";

// Ported from frontend/src/pages/job/advanced/MainTrack.tsx: its pure part (draggedSegments and
// its limits) is shared, mobile/src/shared/pages/job/advanced/MainTrack.ts.
export { draggedSegments, MEDIA_MIN_SECS, SEGMENT_MIN_SECS } from "@/shared/pages/job/advanced/MainTrack";

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

// The longest video Segment: the longest video the Media Library takes (MAX_SECS in backend/app/media.py).
const VIDEO_MAX_SECS = 180;

/**
 * The longest clip of a Job whose range goes up to `maxSecs`: on the Timeline, and a Segment's range
 * of the Source (MAX_CLIP_SECS and `longest` in backend/app/review.py).
 */
export const longestClip = (maxSecs: number) => Math.max(180, maxSecs);

/** A video from the Media Library as a Segment, from its start, as long as it is (and as fits), fitted over its blur on the Canvas `frame`. */
export function newMediaSegment(item: MediaItem, id: string, frame: Size): ClipSegment {
  return { id, start: 0, end: round(Math.min(item.duration ?? 1, VIDEO_MAX_SECS)), media: item.id, framing: fitted(frame), volume: 1 };
}

/**
 * The selected Segment: what it shows (of the episode, with how its Scene at the playhead is framed,
 * or of a video, with its Framing), its sound, its colour, and what can be done to it.
 */
export function SegmentFields({
  segment,
  item,
  index,
  count,
  sourceVolume,
  canSplit,
  onSplit,
  onDuplicate,
  onDelete,
  onSourceVolume,
  onVolume,
  onFade,
  onSpeed,
  onReverse,
  onHold,
  onChange,
  onCropMode,
  onDetach,
  onReattach,
  scene,
  captions,
  removeBackground,
  color,
  pictureEffects,
  effects,
  playback,
  span,
  copy,
}: {
  segment: ClipSegment;
  // Its video, for a video's Segment.
  item: MediaItem | undefined;
  index: number;
  count: number;
  sourceVolume: number;
  canSplit: boolean;
  onSplit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSourceVolume: (volume: number) => void;
  // Its own volume (a keyed one's as a Keyframe at the playhead).
  onVolume: (volume: number, group: string) => void;
  // A fade set (actions.ts' setFade), as its Fade Ramp's handle sets it.
  onFade: (fade: "fade_in" | "fade_out", secs: number, group: string) => void;
  // Its Speed set (actions.ts' setSpeed), a change of `group`.
  onSpeed: (speed: number, group: string) => void;
  // Its Reverse turned on or off (actions.ts' setReverse).
  onReverse: (reverse: boolean) => void;
  // A Freeze frame's hold set (actions.ts' setHold).
  onHold: (hold: number) => void;
  onChange: (segment: ClipSegment, group: string) => void;
  // A video's Segment's Crop mode on the stage, when it can be opened there.
  onCropMode?: () => void;
  // Its sound Detached onto a Music Clip, or the Music Clips Detached from it deleted (GLOSSARY.md,
  // Detach), each where it is offered.
  onDetach?: () => void;
  onReattach?: () => void;
  // A Segment of the episode's: how its Scene at the playhead is framed.
  scene?: ReactNode;
  // A video's Segment's captions: its Captions switch, its video's language and its Words status.
  captions?: ReactNode;
  // Its Remove background section, before its Color section: the Matte comes before the Grade.
  removeBackground?: ReactNode;
  // Its Grade's Color section (ColorFields), last but its Video Effects.
  color?: ReactNode;
  // Its frame's Video Effects section, after its Color section.
  pictureEffects?: ReactNode;
  // Its Audio Effects section, after its volume and fades; none for a Freeze frame or a video without sound.
  effects?: ReactNode;
  playback: Playback;
  // Where it plays on the Timeline (keying.ts' segmentSpan), which its Keyframes are set in.
  span: KeySpan | null;
  // The Retimed copy the preview plays it from, if any.
  copy: RetimedAsk | null;
}) {
  const t = useTokens();
  const Icon = segment.media ? Clapperboard : Film;
  // A Freeze frame holds one frame, silent: its Duration instead of a Speed, and no sound.
  const held = segment.hold != null;
  const range = (of: string) =>
    held
      ? `Holds ${formatPrecise(segment.start)} of ${of} · ${segmentLength(segment).toFixed(1)} s`
      : segment.reverse
        ? `${formatPrecise(segment.end)} back to ${formatPrecise(segment.start)} of ${of} · ${segmentLength(segment).toFixed(1)} s`
        : `${formatPrecise(segment.start)} – ${formatPrecise(segment.end)} of ${of} · ${segmentLength(segment).toFixed(1)} s`;
  const speed = held ? (
    <HoldFields hold={segment.hold!} onHold={onHold} />
  ) : (
    <SpeedFields
      speed={segment.speed ?? 1}
      pitch={segment.pitch ?? false}
      reverse={segment.reverse ?? false}
      heard={!segment.media || item?.has_audio !== false}
      group={`segment:${segment.id}:speed`}
      copy={copy}
      onSpeed={onSpeed}
      onPitch={(pitch) => onChange({ ...segment, pitch }, `segment:${segment.id}:pitch`)}
      onReverse={onReverse}
    />
  );
  const volume = (label: string) => (
    <KeyedVolume
      item={{ kind: "segment", id: segment.id }}
      span={span}
      keys={segment.keys?.volume ?? []}
      volume={segment.volume ?? 1}
      label={label}
      format={(v) => `${Math.round(v * 100)}%`}
      playback={playback}
      onChange={(next) => onVolume(next, `segment:${segment.id}:volume`)}
    />
  );
  const muteSwitch = (
    <>
      <MutedSwitch muted={segment.muted ?? false} onChange={(muted) => onChange({ ...segment, muted }, `segment:${segment.id}:muted`)} />
      <DetachButton onDetach={onDetach} onReattach={onReattach} />
    </>
  );
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, minWidth: 0 }}>
          <Icon size={17} color={t.muted} />
          <T weight="600" numberOfLines={1} role="header" style={{ flexShrink: 1 }}>
            {segment.media ? (item?.name ?? "Video") : `Segment ${index + 1} of ${count}`}
          </T>
        </View>
        <View style={{ flexDirection: "row", gap: 4 }}>
          <Button variant="ghost" size="icon" onPress={onSplit} disabled={!canSplit} accessibilityLabel="Split at the playhead">
            <Scissors size={17} color={t.muted} />
          </Button>
          <Button variant="ghost" size="icon" onPress={onDuplicate} accessibilityLabel="Duplicate Segment">
            <Copy size={17} color={t.muted} />
          </Button>
          <Button variant="ghost" size="icon" onPress={onDelete} disabled={count < 2} accessibilityLabel="Delete Segment">
            <Trash2 size={17} color={t.muted} />
          </Button>
        </View>
      </View>
      {segment.media ? (
        <>
          <Hint more="Drag its edges to trim it, or drag it to another place.">{range("the video")}</Hint>
          {speed}
          {segment.framing ? (
            <FramingFields segment={segment} framing={segment.framing} item={item} playback={playback} span={span} onChange={onChange} onCropMode={onCropMode} />
          ) : null}
          {held ? null : item?.has_audio === false ? (
            <T size="sm" tone="muted">
              This video has no sound.
            </T>
          ) : (
            <>
              {volume("Its sound")}
              {muteSwitch}
            </>
          )}
          {!held && item?.has_audio !== false ? <FadeFields segment={segment} onFade={onFade} /> : null}
          {effects}
          {!held && !segment.reverse && item?.has_audio !== false ? captions : null}
        </>
      ) : (
        <>
          <Hint
            more={
              held
                ? "Drag its edges to hold it longer or shorter, or drag it to another place."
                : "Drag its edges to trim it, or drag it to another place. Its ends snap to words."
            }
          >
            {range("the episode")}
          </Hint>
          {speed}
          {!held ? (
            <>
              {volume("This Segment's sound")}
              {muteSwitch}
              <FadeFields segment={segment} onFade={onFade} />
              <Slider
                label="The episode's sound, in every Segment"
                value={sourceVolume}
                min={0}
                max={2}
                step={0.05}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={onSourceVolume}
              />
              {effects}
            </>
          ) : null}
          {scene}
        </>
      )}
      {removeBackground}
      {color}
      {pictureEffects}
    </View>
  );
}

/**
 * Detach audio, or Reattach audio once its sound is Detached (GLOSSARY.md, Detach): whichever is
 * offered, if either is.
 */
function DetachButton({ onDetach, onReattach }: { onDetach?: () => void; onReattach?: () => void }) {
  if (onReattach) {
    return (
      <Button size="sm" leading={Link2} onPress={onReattach} style={{ alignSelf: "flex-start" }}>
        Reattach audio
      </Button>
    );
  }
  if (!onDetach) return null;
  return (
    <Button size="sm" leading={Unlink2} onPress={onDetach} style={{ alignSelf: "flex-start" }}>
      Detach audio
    </Button>
  );
}

/**
 * A Segment's fades, as a Music Clip's: each as long as 10 s, or as what the other leaves of it on the
 * Timeline (the plan fits them to it as heard, a Transition's overlap included).
 */
function FadeFields({ segment, onFade }: { segment: ClipSegment; onFade: (fade: "fade_in" | "fade_out", secs: number, group: string) => void }) {
  const length = segmentLength(segment);
  const most = (other: number) => Math.max(0, Math.min(FADE_MAX_SECS, length - other));
  const [fadeIn, fadeOut] = [segment.fade_in ?? 0, segment.fade_out ?? 0];
  const fade = (field: "fade_in" | "fade_out") => (secs: number) => onFade(field, secs, `segment:${segment.id}:${field}`);
  return (
    <>
      <Slider
        label="Fade in"
        value={Math.min(fadeIn, most(fadeOut))}
        min={0}
        max={most(fadeOut)}
        step={0.1}
        format={(v) => `${v.toFixed(1)} s`}
        onChange={fade("fade_in")}
      />
      <Slider
        label="Fade out"
        value={Math.min(fadeOut, most(fadeIn))}
        min={0}
        max={most(fadeIn)}
        step={0.1}
        format={(v) => `${v.toFixed(1)} s`}
        onChange={fade("fade_out")}
      />
    </>
  );
}

/**
 * A video's Segment's Framing: its Transform and Crop, and its Background, each field one group of
 * the history. Its Transform is shown as it is at the playhead, and its X, Y, Scale, Rotation and
 * Opacity have their ‹ ◆ › (ADR 0008): a keyed one is set as a Keyframe there. Reset drops the
 * Transform's Keyframes.
 */
export function FramingFields({
  segment,
  framing,
  item,
  playback,
  span,
  onChange,
  onCropMode,
}: {
  segment: ClipSegment;
  framing: Framing;
  item: MediaItem | undefined;
  playback: Playback;
  // Where it plays on the Timeline (keying.ts' segmentSpan), which its Keyframes are set in.
  span: KeySpan | null;
  onChange: (segment: ClipSegment, group: string) => void;
  onCropMode?: () => void;
}) {
  const canvas = useCanvas();
  const fields = useKeyedTransform({
    item: { kind: "segment", id: segment.id },
    span,
    transform: framing.transform,
    keys: segment.keys ?? {},
    playback,
    group: `segment:${segment.id}:transform`,
    onWritten: (written, group) => onChange({ ...segment, keys: written.keys, framing: { ...framing, transform: written.transform } }, group),
  });
  const set = <K extends keyof Framing>(part: K, value: Framing[K], field: string) =>
    onChange({ ...segment, framing: { ...framing, [part]: value } }, `segment:${segment.id}:${part}.${field}`);
  return (
    <>
      <TransformFields
        {...fields}
        crop={framing.crop}
        size={mediaSize(item)}
        defaults={identity(canvas)}
        onCrop={(crop, field, transform) =>
          onChange(transform ? resetFraming(segment, transform) : { ...segment, framing: { ...framing, crop } }, `segment:${segment.id}:crop.${field}`)
        }
        onCropMode={onCropMode}
      />
      <BackgroundFields background={framing.background} onChange={(background, field) => set("background", background, field)} />
    </>
  );
}

/**
 * "Add from the episode": the Transcript, on which a range is picked (a tap on its first and last
 * Word, or a drag across them) and added to the Main Track as a new Segment.
 */
export function SourcePicker({ transcript, near, onAdd }: { transcript: Transcript; near: ClipSegment; onAdd: (range: { start: number; end: number }) => void }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<{ first: number; last: number | null } | null>(null);
  const words = transcript.words;
  const range =
    pending && pending.last !== null
      ? { start: words[Math.min(pending.first, pending.last)].start, end: words[Math.max(pending.first, pending.last)].end }
      : null;
  if (!open) {
    return (
      <Button leading={Plus} onPress={() => setOpen(true)}>
        Add from the episode
      </Button>
    );
  }
  return (
    <View accessibilityLabel="Add from the episode" style={{ gap: 8, borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T size="sm" weight="600" role="header">
          Add from the episode
        </T>
        <Button variant="ghost" size="icon" onPress={() => setOpen(false)} accessibilityLabel="Close">
          <X size={16} color={t.muted} />
        </Button>
      </View>
      <T size="xs" tone="muted">
        Tap the first and the last word of the moment, or drag across them.
      </T>
      <ScrollView style={{ maxHeight: 288 }} nestedScrollEnabled>
        <TranscriptPicker
          words={words}
          segments={transcript.segments}
          start={near.start}
          end={near.end}
          pending={pending}
          onPick={(i) => setPending((old) => (old && old.last === null ? { first: old.first, last: i } : { first: i, last: null }))}
          onRange={setPending}
        />
      </ScrollView>
      <Button variant="primary" size="sm" disabled={!range} onPress={() => {
          if (!range) return;
          onAdd(range);
          setPending(null);
          setOpen(false);
        }}>
        {range ? `Add ${formatPrecise(range.start)} – ${formatPrecise(range.end)}` : "Pick a moment"}
      </Button>
    </View>
  );
}
