import { Eye, EyeOff, Lock, LockOpen, Mic, Music, Palette, Square, Type, Volume2, VolumeX } from "lucide-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import Svg, { Defs, Path, Pattern, Polygon, Polyline, Rect } from "react-native-svg";

import {
  jobFilmstripUrl,
  jobPeaksUrl,
  mediaFilmstripUrl,
  mediaPeaksUrl,
  mediaThumbnailUrl,
  type AdjustmentLayer,
  type CueKey,
  type MediaItem,
  type MusicClip,
  type Overlay,
  type RenderPlan,
  type Retiming,
  type Shape,
  type ShapeKind,
  type SourceMetadata,
  type TextLayer,
  type Transition,
  type TransitionKind,
} from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { useLooks } from "@/shared/looks";
import { useVideoEffects } from "@/shared/videoEffects";
import { cueText } from "@/shared/pages/job/editor/cues";
import { valueAt } from "@/shared/pages/job/editor/keyframes";
import { setMagnetic, useMagnetic } from "@/shared/pages/job/editor/magnetic";
import type { PlayedSegment, Playback } from "@/shared/pages/job/editor/playback";
import { TRANSITIONS } from "@/shared/pages/job/editor/transitions";
import { offsetAt, overlayTime, rangeOf, transitionOverlap } from "@/shared/pages/job/editor/segmentTime";
import { keyText, sameKey } from "@/shared/pages/job/editor/timelineKey";
import { fadesHalved, gestureRetime } from "@/shared/pages/job/advanced/actions";
import { cueEditOf, shownCues, type CueDragStart } from "@/shared/pages/job/advanced/cueEdits";
import { fadesWithin, ITEM_MIN_SECS, keptOffset, round, type AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { keyTime } from "@/shared/pages/job/advanced/keying";
import { MEDIA_MIN_SECS, SEGMENT_MIN_SECS } from "@/shared/pages/job/advanced/MainTrack";
import { clicked, isPicked, itemsOf, keyOf, listOf, overlaysOn, picked, type ItemRef, type Pick } from "@/shared/pages/job/advanced/pick";
import { HOOK_MIN_SECS } from "@/shared/pages/job/advanced/ripple";
import { speedLabel } from "@/shared/pages/job/advanced/speed";
import { captionsShown, rowLanes, type LayerKind } from "@/shared/pages/job/advanced/timelineRows";
import {
  gainAt,
  musicDuck,
  seamDragged,
  segmentHeard,
  sourceGain,
  sourceHeard,
  underSourceVolume,
  underVolumeLine,
  volumeDragged,
  volumeHeight,
  volumeLine,
  type Heard,
} from "@/shared/pages/job/advanced/timelineView";
import { TRACKS, type TrackControl, type TrackKind, type TrackState } from "@/shared/pages/job/advanced/trackState";
import { ApiImage } from "@/ui/ApiImage";
import { Button, Switch, T } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { TAP, useTokens } from "@/ui/theme";
import { ItemHandle, TimelineItem, TrackRow, useItemSize, type TimeGeometry } from "./AdvancedTimeline";
import { filmstripLayer, ItemCanvas, stillLayer, waveformLayer } from "./ItemCanvas";
import { useKeyTime } from "./KeyCluster";
import type { NativeMediaCache } from "./nativeMediaCache";

// Ported from frontend/src/pages/job/advanced/Tracks.tsx, as a phone draws it: nothing is dragged in
// from the asset panel (so an empty Track never shows a row to drop on), a Segment's Scene tags show
// while it is picked (no hover), and the media is drawn by the phone's ItemCanvas from a
// NativeMediaCache.

// The hook's longest time (hook_secs in backend/app/api.py).
const HOOK_MAX_SECS = 30;

// Where a Media Library item dropped on the timeline goes.
export type DropTrack = "segment" | "overlay" | "behind" | "music";

/**
 * What the Tracks do with what is done on them: the web's. The drops (`onDrop…`, a desktop's drag and
 * drop) and `onItemMenu` (a right-click's) are optional here: a phone never calls them.
 */
export interface TrackHandlers {
  onSelect: (pick: Pick) => void;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
  onText: (layer: TextLayer, group?: string) => void;
  onShape: (shape: Shape, group?: string) => void;
  onAdjustment: (layer: AdjustmentLayer, group?: string) => void;
  onMusic: (clip: MusicClip, group?: string) => void;
  onOverlay: (overlay: Overlay, group?: string) => void;
  onSegment: (id: string, moved: { start: number; end: number; edge: "move" | "start" | "end" }, group: string) => void;
  // The picked Text Layers, Shapes, Music Clips and Overlays moved `delta` seconds, together.
  onMove: (delta: number, group: string) => void;
  // A Music Clip's or media Segment's volume set by its Volume Line.
  onVolume: (item: { kind: "music" | "segment"; id: string }, volume: number, group: string) => void;
  // A Music Clip's or Segment's fade in or fade out set by its Fade Ramp's handle. `heard`: the
  // seconds of it heard, where the Clip's end cuts it short or a Transition after it carries it on.
  onFade: (id: string, fade: "fade_in" | "fade_out", secs: number, heard: number, group: string) => void;
  onJoin: (after: string) => void;
  // A picked Cue's edge or body dragged to `range`, from where the drag began.
  onCue: (key: CueKey, range: { start: number; end: number; edge: "move" | "start" | "end" }, group: string, from: CueDragStart) => void;
  // A Transition's length set by its Seam's grips: one change, as the drag ends.
  onTransition: (transition: Transition) => void;
  onDropTransition?: (after: string, kind: TransitionKind) => void;
  onDropMedia?: (track: DropTrack, media: string, time: number) => void;
  onDropText?: (preset: string, time: number) => void;
  onDropShape?: (kind: ShapeKind, time: number) => void;
  onDropLook?: (look: string, time: number) => void;
  onDropEffect?: (effect: string, time: number) => void;
  // Deletes the picked items; `rippled`, closing their gaps.
  onDelete?: (rippled: boolean) => void;
  onItemMenu?: (item: ItemRef, at: { x: number; y: number }) => void;
}

// A Waveform's colour on a Music Clip (its lane's), and on a media or Source Segment, where it takes
// the bottom MEDIA_WAVE_BAND dp of the frames.
const SONG_WAVE = "rgba(46,178,122,0.75)";
const MEDIA_WAVE = "rgba(255,255,255,0.8)";
const MEDIA_WAVE_BAND = 14;
// The Volume Line's and Fade Ramps' yellow (oklch(0.88 0.16 90)), and a ducked stretch's shade.
const VOLUME = "rgb(255,210,66)";
const DUCKED = "rgba(255,210,66,0.28)";

// How far into a caption line a tap on it seeks, so that the line shows.
const CAPTION_SEEK_IN = 0.05;

// A Timeline item's own text: the web's text-xs, medium, on one line.
const ITEM_TEXT: TextStyle = { fontSize: 12, lineHeight: 14, fontWeight: "500", flexShrink: 1 };

/**
 * The tracks, top to bottom: the Text Layers' lanes, the Shapes' lanes, the Adjustment Layers' lanes
 * (the Adjust Track), the Overlays' lanes, the Main Track (its Segments as played over their Scenes,
 * and the joins between them), the Behind Track's lanes (the Overlays Behind the Main Track, ADR
 * 0015), the caption lines, the hook, and the Music Clips' lanes. Only the Tracks with something on
 * them are drawn, and the Video Track always (./timelineRows.ts).
 *
 * As the web's, but `mediaCache` is the phone's NativeMediaCache.
 */
export function Tracks({
  geometry,
  duration,
  plan,
  edits,
  pick,
  track,
  played,
  pending = [],
  failed = new Set(),
  captioned = true,
  playback,
  mediaById,
  mediaCache,
  source,
  handlers,
  changed,
  picking = false,
  tracks,
  onTrack,
}: {
  geometry: TimeGeometry;
  duration: number;
  plan: RenderPlan | null;
  edits: AdvancedEdits;
  pick: Pick;
  // The Main Track as planned (overlapping at Transitions once the plan has it), and as it plays:
  // snapped to Words once the plan has it, cut short at Transitions.
  track: PlayedSegment[];
  played: PlayedSegment[];
  // Where the Segments whose captions are on their way play (their Media Words being transcribed).
  pending?: { id: string; start: number; end: number }[];
  // The Segments whose video's transcription failed, by id.
  failed?: Set<string>;
  // Whether the Job is captioned: the Captions Track is drawn before the plan comes when it is.
  captioned?: boolean;
  playback: Playback;
  // The Media Library, by id: names, lengths and stills.
  mediaById: Map<string, MediaItem>;
  // The Filmstrips' and Peaks' chunks.
  mediaCache: NativeMediaCache;
  // The Job, and its Source's length and size, for the Source Segments' Filmstrips.
  source: { job: string; metadata: SourceMetadata };
  handlers: TrackHandlers;
  // The items just changed in another editor, by id ("hook" for the hook).
  changed: Set<string>;
  // In picking mode (a phone's), where a tap adds an item to the Pick or takes it out.
  picking?: boolean;
  // What is hidden, muted and locked; with `onTrack` (a desktop's), each Track's label has its buttons.
  tracks: TrackState;
  onTrack?: (control: TrackControl, kind: TrackKind) => void;
}) {
  const t = useTokens();
  const { pps } = geometry;
  const { onSelect, onDelete } = handlers;
  // A Shape, Music Clip or Overlay trimmed: its Keyframes re-anchored from where they were as the drag began.
  const [retime] = useState(gestureRetime);
  // A picked Cue's drag: where it began, which each of its steps goes on from.
  const cueDrag = useRef<(CueDragStart & { group: string }) | null>(null);
  // An item tapped: picked alone, or added to the Pick or taken out of it (always, in picking mode).
  const choose = (item: ItemRef) => (toggle: boolean) => onSelect(clicked(pick, item, toggle || picking));
  // A picked item of several dragged or trimmed (or a Segment moved): picked alone.
  const alone = (item: ItemRef) => {
    if (itemsOf(pick).length > 1) onSelect(picked(item));
  };
  // A Text Layer, Shape, Music Clip or Overlay dragged or trimmed, from `now` (its start): moved with the
  // other picked ones when it is picked with others, else changed alone by `update`.
  const layerChanged = (item: ItemRef, now: number, { start, edge }: { start: number; edge: "move" | "start" | "end" }, group: string, update: () => void) => {
    if (edge === "move" && isPicked(pick, item.kind, item.id) && itemsOf(pick).length > 1) {
      handlers.onMove(round(start) - now, group);
      return;
    }
    alone(item);
    update();
  };
  const hookEnd = Math.min(edits.hook_start + edits.hook_secs, duration);
  // The first lane next to the video, later ones above it; none when empty (nothing is dragged in).
  const lanes = <T extends { start: number; secs: number }>(items: T[], kind: LayerKind, upward: boolean) => rowLanes(items, kind, upward, null);
  const label = (kind: TrackKind) => <TrackLabel kind={kind} tracks={tracks} onTrack={onTrack} />;
  const dimmed = (kind: TrackKind) => tracks.hidden.includes(kind);
  const locked = (kind: TrackKind) => tracks.locked.includes(kind);
  const textLanes = lanes(edits.text_layers, "text", true);
  const shapeLanes = lanes(edits.shapes, "shape", true);
  const adjustLanes = lanes(listOf(edits, "adjustment"), "adjust", true);
  // An Adjustment Layer is named by its Look, else by its first Video Effect.
  const looks = useLooks();
  const lookNames = new Map((looks ?? []).map((look) => [look.id, look.name]));
  const effects = useVideoEffects();
  const effectNames = new Map((effects ?? []).map((effect) => [effect.id, effect.name]));
  const musicLanes = lanes(edits.music, "music", false);
  const cues = plan ? shownCues(plan) : [];
  const captionsRow = captionsShown({ planned: !!plan, cues: cues.length, pending: pending.length, captioned });
  const itemText = [ITEM_TEXT, { color: t.text }];
  const icon = (Icon: typeof Type) => <Icon size={12} color={t.text} style={{ flexShrink: 0 }} />;
  // An Overlay Track's lanes: the Overlay Track's above the Video Track (its first lane next to it,
  // later ones above), or the Behind Track's under it (ADR 0015; its first lane next to it, later ones below).
  const overlayRows = (kind: "overlay" | "behind", upward: boolean) => {
    const overlayLanes = lanes(overlaysOn(edits.overlays, kind), kind, upward);
    return overlayLanes.map((lane, i) => (
      <TrackRow
        key={`${kind}${upward ? overlayLanes.length - i : i + 1}`}
        label={i === (upward ? overlayLanes.length - 1 : 0) ? label(kind) : ""}
        dimmed={dimmed(kind)}
        locked={locked(kind)}
      >
        {lane.map((overlay) => {
          const selected = isPicked(pick, "overlay", overlay.id);
          const item = mediaById.get(overlay.media);
          const length = item?.duration ?? Infinity;
          // A video at a Speed plays that many of its seconds in each of the Timeline's. In
          // Reverse its left edge shows the end of its part of the video, and its right edge the
          // start (its offset): trimmed, each reaches as far as the video goes that way, to where
          // it would show the video's start or end.
          const video = item?.duration != null;
          const until = overlay.start + overlay.secs;
          const time = overlayTime(overlay);
          const reach = {
            before: overlay.start + offsetAt(time, overlay.reverse ? length : 0),
            after: overlay.start + offsetAt(time, overlay.reverse ? 0 : length),
          };
          return (
            <TimelineItem
              key={overlay.id}
              geometry={geometry}
              start={overlay.start}
              end={Math.min(until, duration)}
              max={duration}
              minSecs={ITEM_MIN_SECS}
              trimMin={video ? reach.before : undefined}
              trimMax={video ? reach.after : undefined}
              tone="overlay"
              selected={selected}
              changed={changed.has(overlay.id)}
              agent={overlay.id}
              label={`${kind === "behind" ? "Behind Overlay" : "Overlay"} ${item?.name ?? ""}, from ${overlay.start.toFixed(1)} s for ${overlay.secs.toFixed(1)} s${retimingName(overlay)}${overlay.muted ? ", Muted" : ""}`}
              pickKey={keyOf({ kind: "overlay", id: overlay.id })}
              onSelect={choose({ kind: "overlay", id: overlay.id })}
              onChange={({ start, end, edge }, group) =>
                layerChanged({ kind: "overlay", id: overlay.id }, overlay.start, { start, edge }, group, () =>
                  handlers.onOverlay(
                    retime(
                      overlay,
                      {
                        ...overlay,
                        start: round(start),
                        secs: round(end - start),
                        // Trimmed, a video shows the part of it its edges now reach.
                        offset: edge !== "move" && video ? keptOffset(overlay, start - overlay.start, end - overlay.start) : overlay.offset,
                      },
                      edge,
                      group,
                    ),
                    group,
                  ),
                )
              }
              onDelete={selected ? onDelete : undefined}
            >
              <ApiImage
                uri={mediaThumbnailUrl(overlay.media)}
                style={{ height: 20, aspectRatio: item?.width && item.height ? item.width / item.height : 16 / 9, borderRadius: 2, flexShrink: 0 }}
              />
              <Text numberOfLines={1} style={itemText}>
                {item?.name ?? "Overlay"}
              </Text>
              <RetimingBadge retiming={overlay} />
              {overlay.muted ? <MutedBadge /> : null}
            </TimelineItem>
          );
        })}
      </TrackRow>
    ));
  };
  return (
    <>
      {textLanes.map((lane, i) => (
        <TrackRow key={`text${textLanes.length - i}`} label={i === textLanes.length - 1 ? label("text") : ""} dimmed={dimmed("text")} locked={locked("text")}>
          {lane.map((layer) => {
            const selected = isPicked(pick, "text", layer.id);
            return (
              <TimelineItem
                key={layer.id}
                geometry={geometry}
                start={layer.start}
                end={Math.min(layer.start + layer.secs, duration)}
                max={duration}
                minSecs={ITEM_MIN_SECS}
                tone="text"
                selected={selected}
                changed={changed.has(layer.id)}
                agent={layer.id}
                label={`Text "${layer.text}", from ${layer.start.toFixed(1)} s for ${layer.secs.toFixed(1)} s`}
                pickKey={keyOf({ kind: "text", id: layer.id })}
                onSelect={choose({ kind: "text", id: layer.id })}
                onChange={(range, group) =>
                  layerChanged({ kind: "text", id: layer.id }, layer.start, range, group, () =>
                    handlers.onText({ ...layer, start: round(range.start), secs: round(range.end - range.start) }, group),
                  )
                }
                onDelete={selected ? onDelete : undefined}
              >
                {icon(Type)}
                <Text numberOfLines={1} style={itemText}>
                  {layer.text.split("\n").join(" ") || "Empty text"}
                </Text>
              </TimelineItem>
            );
          })}
        </TrackRow>
      ))}
      {shapeLanes.map((lane, i) => (
        <TrackRow key={`shape${shapeLanes.length - i}`} label={i === shapeLanes.length - 1 ? label("shape") : ""} dimmed={dimmed("shape")} locked={locked("shape")}>
          {lane.map((shape) => {
            const selected = isPicked(pick, "shape", shape.id);
            return (
              <TimelineItem
                key={shape.id}
                geometry={geometry}
                start={shape.start}
                end={Math.min(shape.start + shape.secs, duration)}
                max={duration}
                minSecs={ITEM_MIN_SECS}
                tone="shape"
                selected={selected}
                changed={changed.has(shape.id)}
                agent={shape.id}
                label={`Shape, ${shape.style.kind}, from ${shape.start.toFixed(1)} s for ${shape.secs.toFixed(1)} s`}
                pickKey={keyOf({ kind: "shape", id: shape.id })}
                onSelect={choose({ kind: "shape", id: shape.id })}
                onChange={({ start, end, edge }, group) =>
                  layerChanged({ kind: "shape", id: shape.id }, shape.start, { start, edge }, group, () =>
                    handlers.onShape(retime(shape, { ...shape, start: round(start), secs: round(end - start) }, edge, group), group),
                  )
                }
                onDelete={selected ? onDelete : undefined}
              >
                {icon(Square)}
                <Text numberOfLines={1} style={[itemText, { textTransform: "capitalize" }]}>
                  {shape.style.kind}
                </Text>
              </TimelineItem>
            );
          })}
        </TrackRow>
      ))}
      {adjustLanes.map((lane, i) => (
        <TrackRow key={`adjust${adjustLanes.length - i}`} label={i === adjustLanes.length - 1 ? label("adjust") : ""} dimmed={dimmed("adjust")} locked={locked("adjust")}>
          {lane.map((layer) => {
            const selected = isPicked(pick, "adjustment", layer.id);
            const look = layer.grade.look ? lookNames.get(layer.grade.look) : undefined;
            const effect = layer.video_effects?.[0] ? effectNames.get(layer.video_effects[0].id) : undefined;
            const name = look ?? effect ?? "Adjustment";
            return (
              <TimelineItem
                key={layer.id}
                geometry={geometry}
                start={layer.start}
                end={Math.min(layer.start + layer.secs, duration)}
                max={duration}
                minSecs={ITEM_MIN_SECS}
                tone="adjustment"
                selected={selected}
                changed={changed.has(layer.id)}
                agent={layer.id}
                label={`Adjustment Layer ${name}, from ${layer.start.toFixed(1)} s for ${layer.secs.toFixed(1)} s at ${Math.round(layer.strength)}%`}
                pickKey={keyOf({ kind: "adjustment", id: layer.id })}
                onSelect={choose({ kind: "adjustment", id: layer.id })}
                onChange={({ start, end, edge }, group) =>
                  layerChanged({ kind: "adjustment", id: layer.id }, layer.start, { start, edge }, group, () =>
                    // Trimmed, its fades are kept within half of it.
                    handlers.onAdjustment(fadesHalved({ ...layer, start: round(start), secs: round(end - start) }), group),
                  )
                }
                onDelete={selected ? onDelete : undefined}
              >
                {icon(Palette)}
                <Text numberOfLines={1} style={itemText}>
                  {name}
                </Text>
                {layer.strength < 100 ? <Text style={[ITEM_TEXT, { color: t.muted, flexShrink: 0, fontVariant: ["tabular-nums"] }]}>{Math.round(layer.strength)}%</Text> : null}
              </TimelineItem>
            );
          })}
        </TrackRow>
      ))}
      {overlayRows("overlay", true)}
      <TrackRow label={label("video")} height={72} track="video" dimmed={dimmed("video")} locked={locked("video")}>
        {/* The Scenes' lane, under the Segments. */}
        <View pointerEvents="none" style={{ position: "absolute", top: 4, bottom: 4, left: 0, width: duration * pps, borderRadius: 6, backgroundColor: t.surfaceRaised }} />
        {played.map((shown, i) => {
          const segment = edits.segments[i];
          if (!segment) return null;
          const selected = isPicked(pick, "segment", segment.id);
          const volume = segment.media ? 1 : sourceGain(edits, segment);
          // Heard on under the Transition into the next one, past what is drawn of it, as planned.
          const handsOver = edits.transitions.some((transition) => transition.after === segment.id);
          const whole = handsOver ? plan?.segments.find((other) => other.id === segment.id) : undefined;
          const tail = whole && Math.abs(whole.start - shown.start) < 1e-6 ? Math.max(0, whole.end - shown.end) : 0;
          // Its sound, by its volume Keyframes once it has some, through its fades.
          const heard = segmentHeard(segment, shown, tail);
          const keyed = !!segment.keys?.volume?.length;
          // A Freeze frame is silent: no Waveform, no Volume Line and no Fade Ramps.
          const held = segment.hold != null;
          // Muted, its Waveform is flat and dimmed, with no Volume Line nor Fade Ramps, and a crossed speaker.
          const muted = !held && !!segment.muted;
          return (
            <TimelineItem
              key={segment.id}
              geometry={geometry}
              start={shown.start}
              end={shown.end}
              min={-1e6}
              max={1e6}
              minSecs={held ? MEDIA_MIN_SECS : SEGMENT_MIN_SECS}
              tone="video"
              selected={selected}
              changed={changed.has(segment.id)}
              agent={segment.id}
              label={`Segment ${i + 1}, ${formatPrecise(shown.source_start)} to ${formatPrecise(shown.source_end)} of ${segment.media ? "its video" : "the episode"}${retimingName(segment)}${held ? `, held ${holdLabel(segment.hold!)}` : ""}${muted ? ", Muted" : ""}`}
              pickKey={keyOf({ kind: "segment", id: segment.id })}
              onSelect={choose({ kind: "segment", id: segment.id })}
              onChange={(moved, group) => {
                alone({ kind: "segment", id: segment.id });
                handlers.onSegment(segment.id, moved, group);
              }}
              onDelete={selected ? onDelete : undefined}
            >
              {segment.media ? (
                <MediaFilmstrip geometry={geometry} cache={mediaCache} shown={shown} media={segment.media} item={mediaById.get(segment.media)} heard={heard} muted={muted} />
              ) : (
                <SourceFilmstrip geometry={geometry} cache={mediaCache} shown={shown} source={source} heard={sourceHeard(edits, segment, shown, tail)} muted={muted} />
              )}
              {!held && !muted && (!segment.media || mediaById.get(segment.media)?.has_audio !== false) ? (
                <>
                  <VolumeLine
                    volume={segment.volume ?? 1}
                    keyed={keyed ? { heard, start: shown.start, playback } : undefined}
                    grab={selected && !locked("video")}
                    onVolume={(next, group) => handlers.onVolume({ kind: "segment", id: segment.id }, next, group)}
                  />
                  <FadeRamps
                    fades={heard}
                    pps={pps}
                    tail={tail}
                    band={MEDIA_WAVE_BAND}
                    grab={selected && !locked("video")}
                    onFade={(fade, secs, group) => handlers.onFade(segment.id, fade, secs, heard.secs + tail, group)}
                  />
                </>
              ) : null}
              <Badge tone="rgba(0,0,0,0.5)" weight="500">
                {segment.media ? (mediaById.get(segment.media)?.name ?? "Video") : formatPrecise(mediaAlong(shown).mediaStart)}
                {volume !== 1 && !keyed ? ` · ${Math.round(volume * 100)}%` : ""}
              </Badge>
              <RetimingBadge retiming={segment} />
              {held ? <HoldBadge hold={segment.hold!} /> : null}
              {muted ? <MutedBadge /> : null}
              {pending.some((span) => span.id === segment.id) ? <TranscribingBadge /> : null}
              {failed.has(segment.id) ? <FailedBadge /> : null}
              {/* Its Scenes' Layouts, shown while it is picked, so that a row of Segments reads as one label each. */}
              <SceneTags scenes={plan?.scenes ?? []} shown={shown} pps={pps} picked={selected} />
            </TimelineItem>
          );
        })}
        {/* Where the Scenes as planned meet, over the Segments' frames. */}
        <View pointerEvents="none" style={{ position: "absolute", top: 4, bottom: 4, left: 0, width: duration * pps, overflow: "hidden", borderRadius: 6 }}>
          {plan?.scenes.map((scene, i) =>
            i === 0 ? null : (
              <View key={i} style={{ position: "absolute", top: 0, bottom: 0, left: scene.start * pps, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }} />
            ),
          )}
        </View>
        {/* The joins, for Transitions: a Seam where one has a Transition, else a diamond. */}
        {played.slice(0, -1).map((shown, i) => {
          const after = edits.segments[i]?.id;
          if (!after) return null;
          const transition = edits.transitions.find((other) => other.after === after);
          const selected = pick?.kind === "join" && pick.after === after;
          if (transition) {
            return (
              <Seam
                key={`join-${after}`}
                onPress={() => handlers.onJoin(after)}
                number={i + 1}
                transition={transition}
                outgoing={track[i]}
                incoming={track[i + 1]}
                pps={pps}
                selected={selected}
                grips={!locked("video")}
                onLength={(secs) => handlers.onTransition({ ...transition, secs })}
              />
            );
          }
          return (
            <Pressable
              key={`join-${after}`}
              onPress={() => handlers.onJoin(after)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Join after Segment ${i + 1}: add a transition`}
              hitSlop={12}
              style={({ pressed }) => ({
                position: "absolute",
                top: "50%",
                marginTop: -10,
                left: shown.end * pps - 10,
                width: 20,
                height: 20,
                zIndex: 10,
                borderRadius: 4,
                borderWidth: 2,
                borderColor: selected ? t.text : t.bg,
                backgroundColor: pressed ? t.fill : t.surfaceRaised,
                transform: [{ rotate: "45deg" }],
              })}
            />
          );
        })}
      </TrackRow>
      {overlayRows("behind", false)}
      {/* Only with captions to show (none while the Job's captions are off), or captions on their way. */}
      {captionsRow ? (
        <TrackRow
          label={<TrackLabel kind="captions" tracks={tracks} onTrack={onTrack} onPick={() => onSelect({ kind: "captions" })} picked={pick?.kind === "captions"} />}
          height={32}
          dimmed={dimmed("captions")}
          locked={locked("captions")}
        >
          {/* Over a Segment whose captions are on their way. */}
          {pending.map((span) => (
            <Stripes key={span.id} id={span.id} left={span.start * pps} width={Math.max(2, (span.end - span.start) * pps - 1)} />
          ))}
          {plan
            ? cues.map(({ cue, shown }) => {
                const selected = pick?.kind === "cue" && sameKey(pick.key, cue.key);
                const text = cueText(cue);
                return (
                  <TimelineItem
                    key={keyText(cue.key)}
                    geometry={geometry}
                    start={shown.start}
                    end={shown.end}
                    min={shown.low}
                    max={shown.high}
                    minSecs={shown.minSecs}
                    trimMin={shown.low}
                    trimMax={shown.high}
                    tone="neutral"
                    selected={selected || pick?.kind === "captions"}
                    label={`Caption "${text}", from ${shown.start.toFixed(2)} s to ${shown.end.toFixed(2)} s${shown.edited ? ", edited" : ""}`}
                    onSelect={() => {
                      // Just inside the Cue, which a frame's rounding of its start can miss.
                      playback.seek(shown.start + Math.min(CAPTION_SEEK_IN, (shown.end - shown.start) / 2));
                      onSelect({ kind: "cue", key: cue.key });
                    }}
                    // Only a picked Cue is retimed: its edges write its Cue Edit's deltas, its body its shift.
                    onChange={
                      selected
                        ? (range, group) => {
                            if (cueDrag.current?.group !== group) {
                              cueDrag.current = { group, edit: cueEditOf(edits.cue_edits, plan, cue.key), start: shown.start, end: shown.end };
                            }
                            handlers.onCue(cue.key, range, group, cueDrag.current);
                          }
                        : undefined
                    }
                  >
                    {shown.edited ? <View accessibilityLabel="Retimed" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.accent, flexShrink: 0 }} /> : null}
                    <Text numberOfLines={1} style={[itemText, { fontSize: 11 }]}>
                      {text}
                    </Text>
                  </TimelineItem>
                );
              })
            : null}
        </TrackRow>
      ) : null}
      {/* Only with a hook. */}
      {plan?.hook ? (
        <TrackRow label={label("hook")} height={32} dimmed={dimmed("hook")} locked={locked("hook")}>
          <TimelineItem
            geometry={geometry}
            start={edits.hook_start}
            end={hookEnd}
            max={duration}
            minSecs={HOOK_MIN_SECS}
            maxSecs={HOOK_MAX_SECS}
            tone="waiting"
            selected={pick?.kind === "hook"}
            changed={changed.has("hook")}
            agent="hook"
            label={`Hook, from ${edits.hook_start.toFixed(1)} s for ${(hookEnd - edits.hook_start).toFixed(1)} s`}
            onSelect={() => onSelect({ kind: "hook" })}
            onChange={({ start, end }, group) => handlers.onEdits({ ...edits, hook_start: round(start), hook_secs: round(end - start) }, group)}
          >
            <Text numberOfLines={1} style={itemText}>
              {plan.hook.lines.join(" ")}
            </Text>
          </TimelineItem>
        </TrackRow>
      ) : null}
      {musicLanes.map((lane, i) => (
        <TrackRow key={`music${i}`} label={i === 0 ? label("music") : ""} locked={locked("music")}>
          {lane.map((clip) => {
            const selected = isPicked(pick, "music", clip.id);
            // Of a song, or of the Source's sound (the episode's).
            const episode = clip.media === null;
            const song = clip.media ? mediaById.get(clip.media) : undefined;
            // Its song at its Speed, in Reverse from its end, as an Overlay's video: trimmed, each edge
            // reaches as far as the song (or the episode) goes that way (as far as it plays now, while
            // the library loads).
            const time = overlayTime(clip);
            const length = episode ? source.metadata.duration : (song?.duration ?? time.end);
            const reach = {
              before: clip.start + offsetAt(time, clip.reverse ? length : 0),
              after: clip.start + offsetAt(time, clip.reverse ? 0 : length),
            };
            const end = Math.min(clip.start + clip.secs, duration);
            // Its fades over what is heard of it, as the planner has them.
            const fades = fadesWithin(clip, end - clip.start);
            const heard: Heard = { volume: clip.volume, secs: end - clip.start, ...fades, keys: clip.keys.volume };
            // Its Waveform's gain, ducked under the plan's speech (the Volume Line's stays as dragged).
            const duck = musicDuck(clip, plan?.audio.find((event) => event.id === clip.id), plan?.ducking);
            const ducked: Heard = duck ? { ...heard, duck } : heard;
            const muted = !!clip.muted;
            const name = musicName(clip, song);
            return (
              <TimelineItem
                key={clip.id}
                geometry={geometry}
                start={clip.start}
                end={end}
                max={duration}
                minSecs={ITEM_MIN_SECS}
                trimMin={reach.before}
                trimMax={reach.after}
                tone="audio"
                selected={selected}
                changed={changed.has(clip.id)}
                agent={clip.id}
                label={`${episode ? name : `Music ${song?.name ?? ""}`}, from ${clip.start.toFixed(1)} s for ${clip.secs.toFixed(1)} s${retimingName(clip)}${muted ? ", Muted" : ""}`}
                pickKey={keyOf({ kind: "music", id: clip.id })}
                onSelect={choose({ kind: "music", id: clip.id })}
                onChange={({ start, end, edge }, group) =>
                  layerChanged({ kind: "music", id: clip.id }, clip.start, { start, edge }, group, () =>
                    handlers.onMusic(
                      retime(
                        clip,
                        {
                          ...clip,
                          start: round(start),
                          secs: round(end - start),
                          // Trimmed, it plays the part of its song its edges now reach.
                          offset: edge !== "move" ? keptOffset(clip, start - clip.start, end - clip.start) : clip.offset,
                        },
                        edge,
                        group,
                      ),
                      group,
                    ),
                  )
                }
                onDelete={selected ? onDelete : undefined}
              >
                {episode ? (
                  // The Source's Peaks, at the Clip's own sound too, as its Segments' are.
                  <SongWaveform
                    geometry={geometry}
                    cache={mediaCache}
                    clip={clip}
                    heard={underSourceVolume(heard, edits)}
                    length={length}
                    peaks={(start) => jobPeaksUrl(source.job, start)}
                    muted={muted}
                  />
                ) : song?.has_audio && !!song.duration ? (
                  <SongWaveform
                    geometry={geometry}
                    cache={mediaCache}
                    clip={clip}
                    heard={ducked}
                    length={song.duration}
                    peaks={(start) => mediaPeaksUrl(song.id, start)}
                    muted={muted}
                  />
                ) : null}
                {!muted ? (
                  <>
                    <DuckedShade heard={ducked} />
                    <VolumeLine
                      volume={clip.volume}
                      keyed={clip.keys.volume?.length ? { heard, start: clip.start, playback } : undefined}
                      grab={selected && !locked("music")}
                      onVolume={(next, group) => handlers.onVolume({ kind: "music", id: clip.id }, next, group)}
                    />
                    <FadeRamps
                      fades={fades}
                      pps={pps}
                      grab={selected && !locked("music")}
                      onFade={(fade, secs, group) => handlers.onFade(clip.id, fade, secs, end - clip.start, group)}
                    />
                  </>
                ) : null}
                {icon(episode ? Mic : Music)}
                <Text numberOfLines={1} style={itemText}>
                  {name}
                </Text>
                {clip.volume !== 1 && !clip.keys.volume?.length ? (
                  <Text style={[ITEM_TEXT, { color: t.text, opacity: 0.7, flexShrink: 0, fontVariant: ["tabular-nums"] }]}>{Math.round(clip.volume * 100)}%</Text>
                ) : null}
                <RetimingBadge retiming={clip} />
                {muted ? <MutedBadge /> : null}
              </TimelineItem>
            );
          })}
        </TrackRow>
      ))}
    </>
  );
}

/** A Music Clip's name on the Timeline: its song's, or the episode's sound (Music.tsx' musicName). */
const musicName = (clip: MusicClip, item: MediaItem | undefined) => (clip.media === null ? "The episode's sound" : (item?.name ?? "Music"));

/** Where a Segment's captions are on their way: a striped outline over the Captions Track. */
function Stripes({ id, left, width }: { id: string; left: number; width: number }) {
  const t = useTokens();
  const pattern = `stripes-${id}`;
  return (
    <View
      accessibilityLabel="Transcribing this video for its captions"
      pointerEvents="none"
      style={{ position: "absolute", top: 4, bottom: 4, left, width, borderRadius: 4, borderWidth: 1, borderColor: t.border, overflow: "hidden" }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={pattern} patternUnits="userSpaceOnUse" width={8} height={8} patternTransform="rotate(135)">
            <Rect width={4} height={8} fill={t.fill} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${pattern})`} />
      </Svg>
    </View>
  );
}

/** A badge on a Timeline item: white text on a dark tag, at the item's top. */
function Badge({ children, tone = "rgba(0,0,0,0.7)", weight = "600", label }: { children: ReactNode; tone?: string; weight?: "500" | "600"; label?: string }) {
  return (
    <View accessibilityLabel={label} style={{ alignSelf: "flex-start", flexShrink: 0, borderRadius: 4, backgroundColor: tone, paddingHorizontal: 4, paddingTop: 2 }}>
      <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 13, fontWeight: weight, color: "#fff", fontVariant: ["tabular-nums"] }}>
        {children}
      </Text>
    </View>
  );
}

/**
 * The Layouts of the planned `scenes` under a Segment (as `shown`, at `pps` dp a second), each at its
 * Scene's start within it, where there is room: shown while the Segment is `picked` (a phone has no
 * hover), so that the Video Track reads as one label a Segment the rest of the time.
 */
function SceneTags({ scenes, shown, pps, picked }: { scenes: RenderPlan["scenes"]; shown: PlayedSegment; pps: number; picked: boolean }) {
  if (!picked) return null;
  const within = scenes.flatMap((scene) => {
    const start = Math.max(scene.start, shown.start);
    const end = Math.min(scene.end, shown.end);
    return (end - start) * pps > 48 && scene.layout !== "media" ? [{ start, layout: scene.layout }] : [];
  });
  if (!within.length) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {within.map(({ start, layout }) => (
        <View key={start} style={{ position: "absolute", top: 20, left: (start - shown.start) * pps + 6, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.5)", paddingHorizontal: 4, paddingVertical: 1 }}>
          <Text style={{ fontSize: 10, lineHeight: 10, fontWeight: "500", color: "rgba(255,255,255,0.9)", textTransform: "capitalize" }}>
            {layout === "passthrough" ? "As shot" : layout}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A Segment's, Overlay's or Music Clip's Speed and Reverse, as its accessible name says them: ", at 2×", ", reversed at 2×", or nothing at 1× forwards. */
function retimingName({ speed = 1, reverse }: Retiming): string {
  const atSpeed = speed !== 1 ? ` at ${speedLabel(speed)}` : "";
  return reverse ? `, reversed${atSpeed}` : atSpeed && `,${atSpeed}`;
}

/** A Segment's, Overlay's or Music Clip's badge on the Timeline at a Speed or in Reverse: "2×", "◀", "◀ 2×"; none at 1× forwards. */
function RetimingBadge({ retiming: { speed = 1, reverse } }: { retiming: Retiming }) {
  if (speed === 1 && !reverse) return null;
  return <Badge>{[reverse && "◀", speed !== 1 && speedLabel(speed)].filter(Boolean).join(" ")}</Badge>;
}

/** A media Segment's badge while its Media Words are being transcribed. */
function TranscribingBadge() {
  return <Badge>Transcribing…</Badge>;
}

/** A media Segment's badge when its Media Words failed to be transcribed: its inspector offers Retry. */
function FailedBadge() {
  const t = useTokens();
  return (
    <Badge tone={t.danger} label="Transcribing this video for its captions failed: pick it to retry">
      Captions failed
    </Badge>
  );
}

/** A Muted item's crossed speaker on the Timeline. */
function MutedBadge() {
  return (
    <View style={{ alignSelf: "flex-start", flexShrink: 0, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.7)", padding: 2 }}>
      <VolumeX size={12} color="#fff" />
    </View>
  );
}

/** A Freeze frame's hold, as its badge and name say it: "1 s", "2.5 s". */
const holdLabel = (hold: number) => `${Math.round(hold * 100) / 100} s`;

/** A Freeze frame's hold on the Timeline: "❚❚ 1 s". */
function HoldBadge({ hold }: { hold: number }) {
  return <Badge>❚❚ {holdLabel(hold)}</Badge>;
}

// How a Segment's Filmstrip and Waveform run along it: from what it shows at its left edge (its
// range's end, in Reverse) at its Speed, backwards in Reverse, or, for a Freeze frame, its one frame
// repeated.
const mediaAlong = (shown: PlayedSegment) => ({
  mediaStart: shown.reverse ? rangeOf(shown).end : shown.source_start,
  speed: shown.hold != null ? 0 : shown.speed,
  reverse: shown.reverse,
});

/**
 * A media Segment's picture: its video's frames along it (its Filmstrip), over the video's still,
 * tiled, which shows until they arrive. A video with sound has its Waveform along the bottom, as it
 * is `heard` (at its volume or by its volume Keyframes); flat and dimmed when `muted`.
 */
function MediaFilmstrip({
  geometry,
  cache,
  shown,
  media,
  item,
  heard,
  muted,
}: {
  geometry: TimeGeometry;
  cache: NativeMediaCache;
  shown: PlayedSegment;
  media: string;
  item?: MediaItem;
  heard: Heard;
  muted: boolean;
}) {
  const { pps } = geometry;
  const video = item?.kind === "video" && item.duration && item.width && item.height ? { duration: item.duration, width: item.width, height: item.height } : null;
  const aspect = item?.width && item.height ? item.width / item.height : 16 / 9;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: "#000", opacity: 0.8 }]}>
      <ItemCanvas
        view={geometry.view}
        cache={cache}
        left={shown.start * pps}
        width={(shown.end - shown.start) * pps}
        pps={pps}
        layers={[
          stillLayer({ cache, url: mediaThumbnailUrl(media), aspect }),
          ...(video
            ? [
                filmstripLayer({ cache, url: (start) => mediaFilmstripUrl(media, start), ...mediaAlong(shown), media: video }),
                ...(item?.has_audio && shown.hold == null
                  ? [
                      waveformLayer({
                        cache,
                        url: (start) => mediaPeaksUrl(media, start),
                        ...mediaAlong(shown),
                        duration: video.duration,
                        gain: (time) => gainAt(time, heard),
                        color: MEDIA_WAVE,
                        band: MEDIA_WAVE_BAND,
                        muted,
                      }),
                    ]
                  : []),
              ]
            : []),
        ]}
      />
    </View>
  );
}

/**
 * A Source Segment's picture: the Source's frames along it (its Filmstrip), over the plain lane until
 * they arrive, and the speech's Waveform along its bottom as it is `heard` (its volume or volume
 * Keyframes, under the Clip's own sound); flat and dimmed when `muted`.
 */
function SourceFilmstrip({
  geometry,
  cache,
  shown,
  source,
  heard,
  muted,
}: {
  geometry: TimeGeometry;
  cache: NativeMediaCache;
  shown: PlayedSegment;
  source: { job: string; metadata: SourceMetadata };
  heard: Heard;
  muted: boolean;
}) {
  const { pps } = geometry;
  return (
    <ItemCanvas
      view={geometry.view}
      cache={cache}
      left={shown.start * pps}
      width={(shown.end - shown.start) * pps}
      pps={pps}
      layers={[
        filmstripLayer({ cache, url: (start) => jobFilmstripUrl(source.job, start), ...mediaAlong(shown), media: source.metadata }),
        ...(shown.hold != null
          ? []
          : [
              waveformLayer({
                cache,
                url: (start) => jobPeaksUrl(source.job, start),
                ...mediaAlong(shown),
                duration: source.metadata.duration,
                gain: (time) => gainAt(time, heard),
                color: MEDIA_WAVE,
                band: MEDIA_WAVE_BAND,
                muted,
              }),
            ]),
      ]}
    />
  );
}

/**
 * A Music Clip's Waveform: the part of its song it plays, across its body, at its Speed (from the
 * part's end, backwards, in Reverse), as `heard` over the secs it is heard for, at its volume or by
 * its volume Keyframes, through its fades; flat and dimmed when `muted`. `length` is the song's,
 * whose Peaks are at `peaks` (a Media Library item's, or the Source's for its sound).
 */
function SongWaveform({
  geometry,
  cache,
  clip,
  heard,
  length,
  peaks,
  muted,
}: {
  geometry: TimeGeometry;
  cache: NativeMediaCache;
  clip: MusicClip;
  heard: Heard;
  length: number;
  peaks: (start: number) => string;
  muted: boolean;
}) {
  const { pps } = geometry;
  return (
    <ItemCanvas
      view={geometry.view}
      cache={cache}
      left={clip.start * pps}
      width={heard.secs * pps}
      pps={pps}
      layers={[
        waveformLayer({
          cache,
          url: peaks,
          mediaStart: clip.reverse ? overlayTime(clip, length).end : clip.offset,
          speed: clip.speed,
          reverse: clip.reverse,
          duration: length,
          gain: (time) => gainAt(time, heard),
          color: SONG_WAVE,
          muted,
        }),
      ]}
    />
  );
}

// A Seam's grip, as wide as a finger needs (the web's pointer-coarse:w-10).
const GRIP_PX = 40;

/**
 * A join's Transition as the Timeline draws it, its Seam: a band over the two Segments' overlap, the
 * end of the `outgoing` one less the overlap to its end (`incoming`'s start, once the plan has it).
 * A tap picks the join. With `grips` (an unlocked Video Track), a grip at each edge drags the length
 * out or in from both edges at once (`seamDragged`), with its seconds shown; the band stays centred
 * where it was while it does, and `onLength` has it as the drag ends, one step of undo. No snapping.
 * (The web's `join` drop target is a desktop's; a phone takes the tap alone, as `onPress`.)
 */
function Seam({
  onPress,
  number,
  transition,
  outgoing,
  incoming,
  pps,
  selected,
  grips,
  onLength,
}: {
  onPress: () => void;
  // Which Segment it follows, counted from 1.
  number: number;
  transition: Transition;
  outgoing: PlayedSegment;
  incoming: PlayedSegment;
  pps: number;
  selected: boolean;
  grips: boolean;
  onLength: (secs: number) => void;
}) {
  const t = useTokens();
  const before = outgoing.end - outgoing.start;
  const after = incoming.end - incoming.start;
  const overlap = transitionOverlap(transition.secs, before, after);
  const drag = useRef<{ x: number; outward: 1 | -1; centre: number } | null>(null);
  // While a grip is dragged: the length it gives, about the band's centre as it was grabbed.
  const [live, setLive] = useState<{ secs: number; centre: number } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const centre = live?.centre ?? outgoing.end - overlap / 2;
  const secs = live?.secs ?? overlap;
  const width = Math.max(4, secs * pps);
  const left = centre * pps - width / 2;
  const stop = () => {
    drag.current = null;
    setLive(null);
  };
  const grip = (outward: 1 | -1) => (
    <View
      key={outward}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        drag.current = { x: event.nativeEvent.pageX, outward, centre };
        // Not the Timeline's scroll.
        return true;
      }}
      onResponderMove={(event) => {
        const gesture = drag.current;
        if (!gesture) return;
        const travel = (gesture.outward * (event.nativeEvent.pageX - gesture.x)) / pps;
        setLive({ secs: seamDragged(transition.secs, travel, before, after), centre: gesture.centre });
      }}
      onResponderRelease={() => {
        const shown = liveRef.current;
        if (shown && shown.secs !== transition.secs) onLength(shown.secs);
        stop();
      }}
      onResponderTerminate={stop}
      style={{ position: "absolute", top: 4, bottom: 4, width: GRIP_PX, left: (outward < 0 ? left : left + width) - GRIP_PX / 2, zIndex: 11, alignItems: "center" }}
    >
      <View pointerEvents="none" style={{ position: "absolute", top: 4, bottom: 4, width: 3, borderRadius: 2, backgroundColor: t.accent }} />
    </View>
  );
  const name = `${TRANSITIONS[transition.kind].label}, ${secs.toFixed(2)} s`;
  return (
    <>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={`Transition after Segment ${number}: ${name}`}
        style={{
          position: "absolute",
          top: 4,
          bottom: 4,
          left,
          width,
          zIndex: 10,
          borderRadius: 2,
          backgroundColor: withAlpha(t.accent, 0.3),
          borderWidth: selected ? 2 : 1,
          borderColor: selected ? t.text : t.accent,
          alignItems: "center",
        }}
      >
        <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, width: StyleSheet.hairlineWidth * 2, backgroundColor: withAlpha(t.text, 0.5) }} />
      </Pressable>
      {grips ? (
        <>
          {grip(-1)}
          {grip(1)}
        </>
      ) : null}
      {live ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", top: "50%", marginTop: -9, left: centre * pps - 30, width: 60, alignItems: "center", zIndex: 12 }}
        >
          <View style={{ borderRadius: 4, backgroundColor: "rgba(0,0,0,0.75)", paddingHorizontal: 4, paddingVertical: 2 }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, fontWeight: "500", color: "#fff", fontVariant: ["tabular-nums"] }}>
              {live.secs.toFixed(2)} s
            </Text>
          </View>
        </View>
      ) : null}
    </>
  );
}

/**
 * A ducked Music Clip's ducked stretches (the plan's, ramps included: musicDuck), shaded under its Volume
 * Line (GLOSSARY.md, Volume Line), as `heard` over the secs it is heard for.
 */
function DuckedShade({ heard }: { heard: Heard }) {
  const { width, height } = useItemSize();
  const { secs } = heard;
  const stretches = heard.duck?.stretches ?? [];
  if (!stretches.length || !width || !height) return null;
  const x = (time: number) => (time / secs) * width;
  return (
    <Svg pointerEvents="none" width={width} height={height} style={{ position: "absolute", top: 0, left: 0 }}>
      {stretches.map((stretch) => {
        const line = underVolumeLine(heard, stretch).map(({ time, height: h }) => `${x(time)},${(1 - h) * height}`);
        return <Polygon key={stretch[0]} points={`${x(stretch[0])},${height} ${line.join(" ")} ${x(stretch[1])},${height}`} fill={DUCKED} />;
      })}
    </Svg>
  );
}

// The Volume Line's hit area, at least this many dp tall, kept inside its item.
const VOLUME_HIT_PX = 24;

/**
 * A Music Clip's or Segment's Volume Line: a line at its `volume`, 100% at two thirds of its
 * height. On a picked item of an unlocked Track (`grab`), it drags up and down to set the volume, with
 * a % label while it does; elsewhere on the item, a drag moves or trims it as ever. With volume
 * Keyframes (`keyed`), it is their line (KeyedVolumeLine).
 */
function VolumeLine({
  volume,
  keyed,
  grab,
  onVolume,
}: {
  volume: number;
  // How it is heard, by its volume Keyframes, from `start` (Timeline time), with the playhead on `playback`.
  keyed?: { heard: Heard; start: number; playback: Playback };
  grab: boolean;
  onVolume: (volume: number, group: string) => void;
}) {
  const { height } = useItemSize();
  if (keyed) return <KeyedVolumeLine {...keyed} grab={grab} onVolume={onVolume} />;
  const top = (1 - volumeHeight(volume)) * height;
  const thick = grab ? 2 : 1;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: top - thick / 2, height: thick, backgroundColor: VOLUME }} />
      {grab ? (
        <ItemHandle
          style={{ position: "absolute", left: 0, right: 0, height: VOLUME_HIT_PX, top: Math.max(0, Math.min(top - VOLUME_HIT_PX / 2, height - VOLUME_HIT_PX)) }}
          label={`${Math.round(volume * 100)}%`}
          onGrab={({ parentHeight }) => {
            // From where it was when grabbed, by how far it is dragged.
            const from = volume;
            return ({ dy }, group) => onVolume(volumeDragged(from, dy, parentHeight), group);
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * The Volume Line of an item with volume Keyframes: their line through its fades (`volumeLine`) over
 * the secs it is `heard`. On a picked item of an unlocked Track (`grab`) with the playhead on it, a
 * knob on the line at the playhead drags up and down to write a volume Keyframe there (`onVolume`
 * auto-keys), with a % label while it does; with the playhead outside the item it doesn't drag.
 */
function KeyedVolumeLine({
  heard,
  start,
  playback,
  grab,
  onVolume,
}: {
  heard: Heard;
  start: number;
  playback: Playback;
  grab: boolean;
  onVolume: (volume: number, group: string) => void;
}) {
  const { width, height } = useItemSize();
  const { secs } = heard;
  const at = keyTime({ start, secs }, useKeyTime(playback));
  const points = volumeLine(heard)
    .map(({ time, height: h }) => `${(time / secs) * width},${(1 - h) * height}`)
    .join(" ");
  // The volume its Keyframes give at the playhead, which the knob drags from.
  const volume = at === null ? null : valueAt(heard.keys ?? [], at, heard.volume);
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {width && height ? (
        <Svg pointerEvents="none" width={width} height={height} style={{ position: "absolute", top: 0, left: 0 }}>
          <Polyline points={points} fill="none" stroke={VOLUME} strokeWidth={grab ? 2 : 1} />
        </Svg>
      ) : null}
      {grab && at !== null && volume !== null ? (
        <ItemHandle
          style={{ position: "absolute", width: 24, height: 24, left: (at / secs) * width - 12, top: (1 - volumeHeight(gainAt(at, heard))) * height - 12 }}
          label={`${Math.round(volume * 100)}%`}
          onGrab={({ parentHeight }) => {
            // From where it was when grabbed, by how far it is dragged.
            return ({ dy }, group) => onVolume(volumeDragged(volume, dy, parentHeight), group);
          }}
        >
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: VOLUME, borderWidth: 1, borderColor: "rgba(0,0,0,0.5)" }} />
        </ItemHandle>
      ) : null}
    </View>
  );
}

// A Fade Ramp's handle: a hit area as big as a finger needs (the web's pointer-coarse 44 px; the
// item's height cuts it), kept clear of the item's trim edges.
const FADE_HIT = 44;
const TRIM_EDGE_PX = 12;

/**
 * A Music Clip's or Segment's Fade Ramps: its fade in and fade out (`fades`, as heard), at `pps` dp a
 * second, as slopes at its ends that shade what they quieten; a Segment's over the sound `band` of its
 * Filmstrip, its fade out ending `tail` seconds past its drawn end (under the Transition into the
 * next). On a picked item of an unlocked Track (`grab`), a handle at the top of each slope drags that
 * fade's length, with its seconds while it does; elsewhere on the item, a drag moves or trims it.
 */
function FadeRamps({
  fades,
  pps,
  tail = 0,
  band,
  grab,
  onFade,
}: {
  fades: { fade_in: number; fade_out: number };
  pps: number;
  tail?: number;
  // Its height in dp, along the item's bottom; all of the item's without it.
  band?: number;
  grab: boolean;
  onFade: (fade: "fade_in" | "fade_out", secs: number, group: string) => void;
}) {
  const item = useItemSize();
  const tall = band ?? item.height;
  const ramp = (fade: "fade_in" | "fade_out") => {
    const width = fades[fade] * pps;
    // From the item's start for the fade in, from where it is last heard for the fade out.
    const side = fade === "fade_in" ? "left" : "right";
    const past = side === "right" ? tail * pps : 0;
    const across = Math.max(TRIM_EDGE_PX, Math.min(width - past - FADE_HIT / 2, item.width - TRIM_EDGE_PX - FADE_HIT));
    return [
      width > 0 && tall > 0 ? (
        <Svg key={`${fade}:ramp`} pointerEvents="none" width={width} height={tall} style={{ position: "absolute", top: 0, [side]: -past }}>
          <Path d={side === "left" ? `M0 0 H${width} L0 ${tall} Z` : `M0 0 H${width} V${tall} Z`} fill="rgba(0,0,0,0.35)" />
          <Path d={side === "left" ? `M0 ${tall} L${width} 0` : `M0 0 L${width} ${tall}`} stroke={VOLUME} strokeWidth={1.5} fill="none" />
        </Svg>
      ) : null,
      grab ? (
        <ItemHandle
          key={`${fade}:handle`}
          style={{
            position: "absolute",
            width: FADE_HIT,
            height: FADE_HIT,
            // Across the top of a band; at the top of the item without one.
            top: band ? -FADE_HIT / 2 : 0,
            [side]: across,
          }}
          label={`${fades[fade].toFixed(1)} s`}
          labelBefore={side === "right"}
          onGrab={() => {
            // From where it was when grabbed, by the dp dragged: inward lengthens it.
            const from = fades[fade];
            return ({ dx }, group) => onFade(fade, from + (side === "left" ? dx : -dx) / pps, group);
          }}
        >
          <View
            style={[
              { width: 10, height: 10, borderRadius: 5, backgroundColor: VOLUME, borderWidth: 1, borderColor: "rgba(0,0,0,0.5)" },
              band ? null : { position: "absolute", top: 2, left: FADE_HIT / 2 - 5 },
            ]}
          />
        </ItemHandle>
      ) : null,
    ];
  };
  return (
    <View pointerEvents="box-none" style={[{ position: "absolute", left: 0, right: 0, bottom: 0 }, band ? { height: band } : { top: 0 }]}>
      {ramp("fade_in")}
      {ramp("fade_out")}
    </View>
  );
}

/**
 * A Track's label: its name, and on a desktop (`onTrack`) its buttons to hide and mute it in the
 * preview, which leave the rendered Clip as it is, and to lock it against edits by hand.
 */
function TrackLabel({
  kind,
  tracks,
  onTrack,
  onPick,
  picked = false,
}: {
  kind: TrackKind;
  tracks: TrackState;
  onTrack?: (control: TrackControl, kind: TrackKind) => void;
  // A label that picks what its Track holds (the Captions Track's: the captions), and whether it is picked.
  onPick?: () => void;
  picked?: boolean;
}) {
  const t = useTokens();
  const { label, hide, mute } = TRACKS[kind];
  const hidden = tracks.hidden.includes(kind);
  const muted = tracks.muted.includes(kind);
  const locked = tracks.locked.includes(kind);
  const text: StyleProp<TextStyle> = { fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.muted };
  const name =
    onPick && !locked ? (
      <Pressable
        onPress={onPick}
        accessibilityRole="button"
        accessibilityState={{ selected: picked }}
        accessibilityLabel={`Pick all the ${label.toLowerCase()}`}
        hitSlop={8}
        style={({ pressed }) => ({ borderRadius: 4, marginHorizontal: -4, paddingHorizontal: 4, backgroundColor: pressed ? t.fill : "transparent" })}
      >
        <Text numberOfLines={1} style={[text, picked && { color: t.text }]}>
          {label}
        </Text>
      </Pressable>
    ) : (
      <Text numberOfLines={1} style={text}>
        {label}
      </Text>
    );
  if (!onTrack) return name;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingRight: 2 }}>
      <View style={{ flexShrink: 1 }}>{name}</View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
        {hide ? (
          <TrackButton on={hidden} onClick={() => onTrack("hidden", kind)} label={`Hide the ${label} Track`} title={hidden ? "Hidden in the preview: the clip still shows it" : "Hide in the preview (the clip still shows it)"}>
            {(color) => (hidden ? <EyeOff size={14} color={color} /> : <Eye size={14} color={color} />)}
          </TrackButton>
        ) : null}
        {mute ? (
          <TrackButton on={muted} onClick={() => onTrack("muted", kind)} label={`Mute the ${label} Track`} title={muted ? "Muted in the preview: the clip is still heard with it" : "Mute in the preview (the clip is still heard with it)"}>
            {(color) => (muted ? <VolumeX size={14} color={color} /> : <Volume2 size={14} color={color} />)}
          </TrackButton>
        ) : null}
        <TrackButton on={locked} onClick={() => onTrack("locked", kind)} label={`Lock the ${label} Track`} title={locked ? "Locked: its items can't be picked, moved or changed here" : "Lock against edits here"}>
          {(color) => (locked ? <Lock size={14} color={color} /> : <LockOpen size={14} color={color} />)}
        </TrackButton>
      </View>
    </View>
  );
}

/**
 * A Track's toggle in its label: lit while on. On a phone its icon is drawn by `children`, given the
 * colour (the web's text-accent-text or text-muted), and `title` is its accessibility hint.
 */
export function TrackButton({
  on,
  onClick,
  label,
  title,
  children,
}: {
  on: boolean;
  onClick: () => void;
  label: string;
  title: string;
  children: (color: string) => ReactNode;
}) {
  const t = useTokens();
  return (
    <Pressable
      onPress={onClick}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
      accessibilityHint={title}
      hitSlop={8}
      style={({ pressed }) => ({ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.fill : "transparent" })}
    >
      {children(on ? t.accentText : t.muted)}
    </Pressable>
  );
}

/**
 * A phone's Tracks sheet: each Track with its buttons to hide, mute and lock it, as a desktop's
 * labels have them, and the Magnetic timeline's switch.
 */
export function TracksPanel({ tracks, onTrack }: { tracks: TrackState; onTrack: (control: TrackControl, kind: TrackKind) => void }) {
  const t = useTokens();
  const magnetic = useMagnetic();
  return (
    <View style={{ gap: 8, paddingHorizontal: 16, paddingBottom: 16 }}>
      <Switch checked={magnetic} onChange={setMagnetic} label="Magnetic timeline">
        <View style={{ flex: 1 }}>
          <T weight="500">Magnetic timeline</T>
          <T size="sm" tone="muted">
            Deleting, trimming or inserting Segments moves the layers with them.
          </T>
        </View>
      </Switch>
      <View>
        {(Object.keys(TRACKS) as TrackKind[]).map((kind, i, all) => {
          const { label, hide, mute } = TRACKS[kind];
          const toggle = (control: TrackControl, name: string, on: typeof Eye, off: typeof Eye) => {
            const pressed = tracks[control].includes(kind);
            const Icon = pressed ? on : off;
            return (
              <Button variant="ghost" size="icon" onPress={() => onTrack(control, kind)} accessibilityLabel={`${name} the ${label} Track${pressed ? ", on" : ""}`}>
                <Icon size={18} color={pressed ? t.accentText : t.muted} />
              </Button>
            );
          };
          return (
            <View
              key={kind}
              style={{
                minHeight: TAP,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                borderBottomWidth: i < all.length - 1 ? StyleSheet.hairlineWidth : 0,
                borderBottomColor: t.border,
              }}
            >
              <T weight="500">{label}</T>
              <View style={{ flexDirection: "row" }}>
                {hide ? toggle("hidden", "Hide", EyeOff, Eye) : null}
                {mute ? toggle("muted", "Mute", VolumeX, Volume2) : null}
                {toggle("locked", "Lock", Lock, LockOpen)}
              </View>
            </View>
          );
        })}
      </View>
      <T size="sm" tone="muted">
        Hiding and muting change the preview only: the clip renders everything.
      </T>
    </View>
  );
}
