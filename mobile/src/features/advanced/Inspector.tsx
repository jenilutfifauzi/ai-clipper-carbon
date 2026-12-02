// Ported from frontend/src/pages/job/advanced/Inspector.tsx (keep in step with the web).
import { ClipboardCopy, Copy, LayoutTemplate, RotateCcw, Trash2 } from "lucide-react-native";
import { useContext, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import type { AdjustmentLayer, Candidate, ClipSegment, FontInfo, MediaItem, MusicClip, Overlay, PreviewPlan, RenderPlan, Shape, TemplateInfo, TextLayer } from "@/shared/api";
import { InspectorLayout } from "@/shared/components/inspectorLayout";
import {
  applyTextStyle,
  reshape,
  restyle,
  setAdjustment,
  setBehind,
  setBlend,
  setDuck,
  setFade,
  setSpeech,
  setVolume,
  sharedBehind,
  sharedBlend,
  type Detacher,
  type ItemActions,
  type Outcome,
  type SpeedRef,
  type StackRef,
} from "@/shared/pages/job/advanced/actions";
import type { AgentThreads } from "@/shared/pages/job/advanced/agent/threads";
import type { AgentStream } from "@/shared/pages/job/advanced/agent/useAgentStream";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { keyedGroup, keyedInPick, keyedItem, segmentSpan, writeItemKey } from "@/shared/pages/job/advanced/keying";
import { itemsOf, onlyItem, type ItemKind, type Pick } from "@/shared/pages/job/advanced/pick";
import { pickedTemplate, templateNote } from "@/shared/pages/job/advanced/templating";
import type { TrackKind } from "@/shared/pages/job/advanced/trackState";
import { layout } from "@/shared/pages/job/advanced/workspaceLayout";
import { canvasOf, useCanvas } from "@/shared/pages/job/editor/canvas";
import { isPlaced, unplacedOverrides } from "@/shared/pages/job/editor/placing";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import type { RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import type { StyleControls } from "@/shared/pages/job/editor/useStyleDraft";
import { Button, raised, T } from "@/ui/components";
import { Hint } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { useStored } from "@/ui/stored";
import { CaptionStylePanel } from "@/features/editor/CaptionStylePanel";
import { PresetBar } from "@/features/editor/PresetBar";
import { StyleFieldsSkeleton } from "@/features/editor/StyleFields";
import { HookTimingFields } from "@/features/job/HookEditor";
import { AdjustmentLayerFields } from "./AdjustmentLayers";
import { AgentTab } from "./agent/AgentTab";
import type { UndoTurn } from "./agent/TurnView";
import { audioEffectChanges, AudioEffectsFields } from "./AudioEffectsFields";
import { colorChanges, ColorFields } from "./ColorFields";
import { CueFields } from "./CueFields";
import { KeyingContext, useKeyTime } from "./KeyCluster";
import { SegmentFields } from "./MainTrack";
import { MusicFields } from "./Music";
import { BehindSwitch, BlendModeField, OverlayFields } from "./Overlays";
import { backgroundRemovalChanges, RemoveBackground } from "./RemoveBackgroundFields";
import { SceneFields } from "./SceneFields";
import { ShapeFields, ShapesFields } from "./Shapes";
import { TextLayerFields, TextLayersFields } from "./TextLayers";
import { videoEffectChanges, VideoEffectsFields } from "./VideoEffectsFields";

/**
 * The picked item's properties: a Segment's, a Text Layer's, a Shape's, a Music Clip's, an Overlay's, an Adjustment Layer's,
 * the hook's, or a join's Transition; or, with several picked, what they are and what can be done to them
 * (several Text Layers, or several Shapes, have their look edited together). Its fields are inline
 * rows, in groups that fold, each group's fold remembered (inspectorLayout.ts) — on a phone's sheet
 * too, whose width fits them.
 */
export function Inspector({
  templates = null,
  agent,
  footer,
  ...fields
}: InspectorFieldsProps & {
  templates?: TemplateInfo[] | null;
  // What follows the picked item's properties (the phone sheet's Save sound as WAV, the desktop's
  // context menu entry): with them, under the Properties tab.
  footer?: ReactNode;
  // The Job and Candidate the Agent tab chats about, the editor's Agent stream and Threads, how a turn
  // is undone, the Candidate as the editor holds it, with its name (for the Agent's show_ui), and the
  // Job's other Candidates (which a message can reference); without it there is no Agent tab.
  agent?: {
    job: string;
    candidate: string;
    stream: AgentStream;
    threads: AgentThreads;
    onUndo: UndoTurn;
    current?: { value: Candidate; name: string };
    others?: Candidate[];
  };
}) {
  const [tab, setTab] = useState<InspectorTab>("properties");
  const marked = pickedTemplate(fields.edits, fields.pick);
  const { foldedGroups } = useStored(layout);
  const inline = useMemo(() => ({ folded: foldedGroups, onFold: layout.setGroupFolded }), [foldedGroups]);
  const properties = (
    <InspectorLayout.Provider value={inline}>
      {marked ? <TemplateNote templateId={marked} templates={templates} /> : null}
      <InspectorFields {...fields} />
      {footer}
    </InspectorLayout.Provider>
  );
  if (!agent) return properties;
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 12 }}>
      <InspectorTabs value={tab} onChange={setTab} />
      <View accessibilityLabel={tab === "agent" ? "Agent" : "Properties"} style={{ flex: 1, minHeight: 0 }}>
        {tab === "agent" ? (
          <AgentTab
            jobId={agent.job}
            candidateId={agent.candidate}
            stream={agent.stream}
            threads={agent.threads}
            onUndo={agent.onUndo}
            candidate={agent.current}
            others={agent.others}
          />
        ) : (
          // The Inspector fills its parent (the phone's sheet) for the Agent tab: the properties scroll in it.
          <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingBottom: 16 }} keyboardShouldPersistTaps="handled" overScrollMode="never">
            {properties}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

type InspectorTab = "properties" | "agent";

const INSPECTOR_TABS: { value: InspectorTab; label: string }[] = [
  { value: "properties", label: "Properties" },
  { value: "agent", label: "Agent" },
];

/** The Inspector's tabs, in the Bottom tabs' hand-built look (ADR 0024/0025): the picked item's properties, and the Agent. */
function InspectorTabs({ value, onChange }: { value: InspectorTab; onChange: (tab: InspectorTab) => void }) {
  const t = useTokens();
  return (
    <View accessibilityRole="tablist" accessibilityLabel="Inspector" style={{ marginTop: -6, flexDirection: "row", flexShrink: 0, gap: 4 }}>
      {INSPECTOR_TABS.map((tab) => {
        const selected = value === tab.value;
        return (
          <Pressable
            key={tab.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.value)}
            style={({ pressed }) => [
              { minHeight: 44, borderRadius: 10, paddingHorizontal: 12, justifyContent: "center" },
              selected ? raised(t) : pressed && { backgroundColor: t.fill },
            ]}
          >
            <T size="sm" weight="500" tone={selected ? "text" : "muted"}>
              {tab.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A Template item's note: the Template that put it there, by name, or that it was deleted. */
export function TemplateNote({ templateId, templates }: { templateId: string; templates: TemplateInfo[] | null }) {
  const t = useTokens();
  return (
    <View style={{ marginBottom: 12, flexDirection: "row", alignItems: "center", gap: 6 }}>
      <LayoutTemplate size={14} color={t.muted} />
      <T size="xs" tone="muted" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }}>
        {templateNote(templateId, templates)}
      </T>
    </View>
  );
}

// The Inspector's fields' props (the web's `Parameters<typeof InspectorFields>[0]`).
export interface InspectorFieldsProps {
  pick: Pick;
  edits: AdvancedEdits;
  duration: number;
  preview: PreviewPlan | null;
  fonts: FontInfo[] | null;
  // The Caption Style panel's and the Preset bar's controls, writing the edits; null while the Presets load.
  captionStyle: StyleControls | null;
  presetsError: string | null;
  actions: ItemActions | null;
  mediaById: Map<string, MediaItem>;
  // The Source's length, which a Music Clip of the Source reads within.
  sourceLength: number;
  playback: Playback;
  // The Transitions' panel, for a picked join.
  transition: ReactNode;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
  onText: (layer: TextLayer, group?: string) => void;
  onShape: (shape: Shape, group?: string) => void;
  onAdjustment: (layer: AdjustmentLayer, group?: string) => void;
  onMusic: (clip: MusicClip, group?: string) => void;
  onOverlay: (overlay: Overlay, group?: string) => void;
  onSegment: (segment: ClipSegment, group?: string) => void;
  // A Segment's, video Overlay's or Music Clip's Speed set (actions.ts' setSpeed), a change of `group`.
  onSpeed: (item: SpeedRef, speed: number, group: string) => void;
  // A Segment's, video Overlay's or Music Clip's Reverse turned on or off (actions.ts' setReverse).
  onReverse: (item: SpeedRef, reverse: boolean) => void;
  // The Retimed copy the preview plays a Segment, video Overlay or Music Clip from, as the plan has it, if any.
  copyOf: (item: SpeedRef) => RetimedAsk | null;
  // A Freeze frame's hold set (actions.ts' setHold).
  onHold: (id: string, hold: number) => void;
  // What opens Crop mode on the stage for a picked Segment's or Overlay's picture: none where it can't be.
  cropMode?: (kind: "segment" | "overlay", id: string) => (() => void) | undefined;
  // The locked Tracks: a picked Cue's actions are refused on a locked Captions Track.
  locked?: TrackKind[];
  // A picked Cue's action applied: its edits as one change (of `group`) and what it picks.
  onCue: (outcome: Outcome, group?: string) => void;
  // A video's Segment's caption controls (MediaCaptionFields).
  captionsOf?: (segment: ClipSegment, item: MediaItem) => ReactNode;
  // Detach and Reattach of a Segment's sound (GLOSSARY.md).
  detaching?: Detacher;
  // Whether any of these items' Effected copies is being made: "Preparing effects…" (ticket 03 feeds it; none until then).
  effectsPreparing?: (items: StackRef[]) => boolean;
  // On a phone, the Audio Effects section is the toolbar's Audio effects sheet, not here.
  effectsElsewhere?: boolean;
  // Whether the Video Effects section is shown: on a desktop only (a phone plays them, not edits them).
  videoEffectsShown?: boolean;
  // The Job and Candidate whose Matte the Remove background section follows (ADR 0015).
  matte?: { job: string; candidate: string };
}

// A section's heading and its text (the web's `flex flex-col gap-1`, `h2.font-semibold`).
function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <T weight="600" role="header">
        {title}
      </T>
      {children}
    </View>
  );
}

function InspectorFields({
  pick,
  edits,
  duration,
  preview,
  fonts,
  captionStyle,
  presetsError,
  actions,
  mediaById,
  sourceLength,
  playback,
  transition,
  onEdits,
  onText,
  onShape,
  onAdjustment,
  onMusic,
  onOverlay,
  onSegment,
  onSpeed,
  onReverse,
  copyOf,
  onHold,
  cropMode,
  locked = [],
  onCue,
  captionsOf,
  detaching,
  effectsPreparing,
  effectsElsewhere = false,
  videoEffectsShown = true,
  matte,
}: InspectorFieldsProps) {
  const splittable = usePlayback(playback, (time) => actions?.canSplit(time) ?? false);
  const only = onlyItem(pick);
  const find = <I extends { id: string }>(items: I[], kind: string) => (only?.kind === kind ? items.find((item) => item.id === only.id) : undefined);
  const keyTime = useKeyTime(playback);
  // Where the Segments play on the Timeline, which their Keyframes are set in.
  const keying = useContext(KeyingContext);
  const track = keying?.track;
  // An item's volume set from its slider, as its Volume Line sets it; a keyed Music Clip's or
  // Segment's, as a Keyframe at the playhead.
  const volumeOf = (item: { kind: "music" | "segment"; id: string }) => (volume: number, group: string) => {
    const keyed = !!keyedItem(edits, item, track)?.keys.volume?.length;
    const outcome = keyed ? writeItemKey({ edits, pick, track }, item, "volume", volume, keyTime) : setVolume({ edits, pick }, item, volume);
    if (outcome?.notice) keying?.onNotice?.(outcome.notice);
    else if (outcome) onEdits(outcome.edits, keyedGroup(group, keyed, keyTime));
  };

  // A Detached sound's Segment, while it is there to Reattach it to.
  const detachedOf = ({ detached_from }: MusicClip) => {
    const index = edits.segments.findIndex((segment) => segment.id === detached_from);
    return detached_from && index !== -1 && detaching ? { index, onReattach: () => detaching.reattach(detached_from) } : undefined;
  };

  // The picked Segments' and Overlays' Remove background section: the Source Segments' switch and
  // feather (each one change) and their Matte's progress, and the person model.
  const removeBackgroundOf = () => <RemoveBackground removal={backgroundRemovalChanges({ edits, pick }, onEdits)} matte={matte} />;

  // The picked Segments', Overlays' and Adjustment Layers' Color section: a dial set on all of them, or all reset, each one change.
  const colorOf = () => <ColorFields {...colorChanges({ edits, pick }, onEdits)} />;

  // The picked items' Audio Effects section, for those with sound (a Freeze frame and an image have none): null without any.
  const sounded = (media: string) => mediaById.get(media)?.has_audio === true;
  const effectsOf = () => {
    if (effectsElsewhere) return null;
    const controls = audioEffectChanges({ edits, pick }, sounded, onEdits, effectsPreparing);
    return controls && <AudioEffectsFields {...controls} />;
  };

  // The picked pictures' (Segments', Overlays' and Adjustment Layers') Video Effects section, after their Color section: null without any, or on a phone.
  const pictureEffectsOf = () => {
    if (!videoEffectsShown) return null;
    const controls = videoEffectChanges({ edits, pick }, onEdits);
    return controls && <VideoEffectsFields {...controls} />;
  };

  const items = itemsOf(pick);
  if (items.length > 1 && actions) {
    if (items.every((item) => item.kind === "text")) {
      return (
        <TextLayersFields
          layers={edits.text_layers.filter((layer) => items.some((item) => item.id === layer.id))}
          fonts={fonts}
          onChange={(change, group) => onEdits(restyle({ edits, pick }, change).edits, group)}
          onApplyTextStyle={(style) => onEdits(applyTextStyle({ edits, pick }, style).edits)}
          onDuplicate={actions.duplicate}
          onCopy={actions.copy}
          onDelete={actions.remove}
        />
      );
    }
    if (items.every((item) => item.kind === "shape")) {
      return (
        <ShapesFields
          shapes={edits.shapes.filter((shape) => items.some((item) => item.id === shape.id))}
          onChange={(change, group) => onEdits(reshape({ edits, pick }, change).edits, group)}
          frame={canvasOf(preview?.plan)}
          onDuplicate={actions.duplicate}
          onCopy={actions.copy}
          onDelete={actions.remove}
        />
      );
    }
    const summary = <PickSummary pick={pick} edits={edits} plan={preview?.plan ?? null} actions={actions} />;
    // The picked Overlays' Blend Mode, set on them all.
    const blend = sharedBlend({ edits, pick });
    const blendField = blend ? (
      <BlendModeField
        value={blend}
        onChange={(mode) => {
          const outcome = setBlend({ edits, pick }, mode);
          if (outcome) onEdits(outcome.edits, "overlays:blend");
        }}
      />
    ) : null;
    // The picked Overlays Behind the Main Track or over it, switched for them all: its own step of undo, refused onto or off a locked Track.
    const behind = sharedBehind({ edits, pick });
    const behindField =
      behind !== null ? (
        <BehindSwitch
          behind={behind}
          onChange={(on) => {
            const outcome = setBehind({ edits, pick, locked }, on);
            if (outcome?.notice) keying?.onNotice?.(outcome.notice);
            else if (outcome) onEdits(outcome.edits);
          }}
        />
      ) : null;
    // Several Segments and Overlays: their Remove background section.
    const cut = items.every((item) => item.kind === "segment" || item.kind === "overlay");
    // Several Segments, Overlays and Adjustment Layers: their Grades edited together.
    const graded = items.every((item) => item.kind === "segment" || item.kind === "overlay" || item.kind === "adjustment");
    // Those with sound: their Audio Effects edited together.
    const effects = effectsOf();
    if (!graded && !effects && !blendField) return summary;
    return (
      <View style={{ gap: 16 }}>
        {summary}
        {blendField}
        {behindField}
        {cut ? removeBackgroundOf() : null}
        {graded ? colorOf() : null}
        {graded ? pictureEffectsOf() : null}
        {effects}
      </View>
    );
  }
  if (pick?.kind === "join") {
    return (
      <View style={{ gap: 12 }}>
        <T weight="600" role="header">
          Transition
        </T>
        {transition}
      </View>
    );
  }
  const segment = find(edits.segments, "segment");
  if (segment && actions) {
    const item = segment.media ? mediaById.get(segment.media) : undefined;
    return (
      <SegmentFields
        key={segment.id}
        segment={segment}
        item={item}
        index={edits.segments.indexOf(segment)}
        count={edits.segments.length}
        sourceVolume={edits.source_volume}
        canSplit={splittable}
        onSplit={actions.split}
        onDuplicate={actions.duplicate}
        onDelete={actions.remove}
        onChange={onSegment}
        onVolume={volumeOf({ kind: "segment", id: segment.id })}
        onFade={(fade, secs, group) => {
          const outcome = setFade({ edits, pick }, segment.id, fade, secs);
          if (outcome) onEdits(outcome.edits, group);
        }}
        onSpeed={(speed, group) => onSpeed({ kind: "segment", id: segment.id }, speed, group)}
        onReverse={(reverse) => onReverse({ kind: "segment", id: segment.id }, reverse)}
        copy={copyOf({ kind: "segment", id: segment.id })}
        onHold={(hold) => onHold(segment.id, hold)}
        onSourceVolume={(source_volume) => onEdits({ ...edits, source_volume }, "source-volume")}
        onCropMode={cropMode?.("segment", segment.id)}
        onDetach={detaching?.canDetach(segment.id) ? () => detaching.detach(segment.id) : undefined}
        onReattach={detaching?.canReattach(segment.id) ? () => detaching.reattach(segment.id) : undefined}
        playback={playback}
        span={segmentSpan(edits.segments, segment.id, track)}
        captions={item ? captionsOf?.(segment, item) : undefined}
        removeBackground={removeBackgroundOf()}
        color={colorOf()}
        pictureEffects={pictureEffectsOf()}
        effects={effectsOf()}
        scene={
          <SceneFields
            plan={preview?.plan ?? null}
            index={edits.segments.indexOf(segment)}
            count={edits.segments.length}
            playback={playback}
            edits={edits}
            onEdits={onEdits}
            onCropMode={cropMode?.("segment", segment.id)}
          />
        }
      />
    );
  }
  const layer = find(edits.text_layers, "text");
  if (layer && actions) {
    return (
      <TextLayerFields
        key={layer.id}
        layer={layer}
        duration={duration}
        fonts={fonts}
        onChange={onText}
        onApplyTextStyle={(style) => onEdits(applyTextStyle({ edits, pick }, style).edits)}
        onDuplicate={actions.duplicate}
        onDelete={actions.remove}
      />
    );
  }
  const shape = find(edits.shapes, "shape");
  if (shape && actions) {
    return <ShapeFields key={shape.id} shape={shape} duration={duration} onChange={onShape} frame={canvasOf(preview?.plan)} onDuplicate={actions.duplicate} onDelete={actions.remove} />;
  }
  const adjustment = find(edits.adjustment_layers ?? [], "adjustment");
  if (adjustment && actions) {
    return (
      <AdjustmentLayerFields
        key={adjustment.id}
        layer={adjustment}
        duration={duration}
        color={colorOf()}
        pictureEffects={pictureEffectsOf()}
        onChange={onAdjustment}
        onMix={(change, group) => {
          const outcome = setAdjustment({ edits, pick }, adjustment.id, change);
          if (outcome) onEdits(outcome.edits, group);
        }}
        onDuplicate={actions.duplicate}
        onDelete={actions.remove}
      />
    );
  }
  const clip = find(edits.music, "music");
  if (clip && actions) {
    return (
      <MusicFields
        key={clip.id}
        clip={clip}
        item={clip.media ? mediaById.get(clip.media) : undefined}
        sourceLength={sourceLength}
        duration={duration}
        playback={playback}
        onChange={onMusic}
        onSpeed={(speed, group) => onSpeed({ kind: "music", id: clip.id }, speed, group)}
        onReverse={(reverse) => onReverse({ kind: "music", id: clip.id }, reverse)}
        copy={copyOf({ kind: "music", id: clip.id })}
        onVolume={volumeOf({ kind: "music", id: clip.id })}
        onFade={(fade, secs, group) => {
          const outcome = setFade({ edits, pick }, clip.id, fade, secs);
          if (outcome) onEdits(outcome.edits, group);
        }}
        onDuck={(duck, group) => {
          const outcome = setDuck({ edits, pick }, clip.id, duck);
          if (outcome) onEdits(outcome.edits, group);
        }}
        onSpeech={(speech) => {
          const outcome = setSpeech({ edits, pick }, clip.id, speech);
          if (outcome) onEdits(outcome.edits);
        }}
        onDuplicate={actions.duplicate}
        onDelete={actions.remove}
        detached={detachedOf(clip)}
        effects={effectsOf()}
      />
    );
  }
  const overlay = find(edits.overlays, "overlay");
  if (overlay && actions) {
    return (
      <OverlayFields
        key={overlay.id}
        overlay={overlay}
        item={mediaById.get(overlay.media)}
        duration={duration}
        playback={playback}
        onChange={onOverlay}
        onSpeed={(speed, group) => onSpeed({ kind: "overlay", id: overlay.id }, speed, group)}
        onReverse={(reverse) => onReverse({ kind: "overlay", id: overlay.id }, reverse)}
        copy={copyOf({ kind: "overlay", id: overlay.id })}
        onDuplicate={actions.duplicate}
        onDelete={actions.remove}
        onCropMode={cropMode?.("overlay", overlay.id)}
        removeBackground={removeBackgroundOf()}
        color={colorOf()}
        pictureEffects={pictureEffectsOf()}
        effects={effectsOf()}
        onBehind={(behind) => {
          // Its own step of undo; refused onto a locked Track.
          const outcome = setBehind({ edits, pick, locked }, behind);
          if (outcome?.notice) keying?.onNotice?.(outcome.notice);
          else if (outcome) onEdits(outcome.edits);
        }}
      />
    );
  }
  if (pick?.kind === "hook") {
    return (
      <View style={{ gap: 16 }}>
        <Heading title="Hook">
          <T size="sm">{`“${preview?.plan.hook?.lines.join(" ") ?? edits.hook_text}”`}</T>
          <Hint more="Drag it to move it, or a corner to resize it; arrow keys nudge it. Its look is changed in the clip editor.">Double-click it on the preview to change its words.</Hint>
        </Heading>
        <ResetPlace edits={edits} part="hook" onEdits={onEdits} />
        <HookTimingFields timing={edits} duration={duration} onTiming={(timing) => onEdits({ ...edits, ...timing }, "hook-timing")} blank={edits.hook_text.trim() === ""} />
      </View>
    );
  }
  if (pick?.kind === "captions") {
    return <CaptionsFields edits={edits} style={captionStyle} error={presetsError} fonts={fonts} onEdits={onEdits} />;
  }
  if (pick?.kind === "cue") {
    return <CueFields cueKey={pick.key} edits={edits} preview={preview} locked={locked} playback={playback} onCue={onCue} />;
  }
  // Nothing picked: the Candidate's own Grade (ADR 0013), over the whole Main Track, each dial one change.
  return (
    <View style={{ gap: 16 }}>
      <Heading title="Nothing selected">
        <T size="sm" tone="muted">
          Select an item on the timeline or the preview to change it. The Color here grades the whole clip, not its Overlays.
        </T>
      </Heading>
      <ColorFields {...colorChanges({ edits, pick: null }, onEdits)} />
    </View>
  );
}

/**
 * The picked captions: their Style Preset and their whole Caption Style, the clip editor's Preset bar
 * and panel, each change one step of undo; and "Reset position".
 */
function CaptionsFields({
  edits,
  style,
  error,
  fonts,
  onEdits,
}: {
  edits: AdvancedEdits;
  style: StyleControls | null;
  error: string | null;
  fonts: FontInfo[] | null;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
}) {
  const [more, setMore] = useState(false);
  const canvas = useCanvas();
  return (
    <View style={{ gap: 16 }}>
      <Heading title="Captions">
        <Hint more="Drag one to move them all, or a corner to resize them; arrow keys nudge them.">Double-click a line on the preview to correct its words.</Hint>
      </Heading>
      <ResetPlace edits={edits} part="caption" onEdits={onEdits} />
      <PresetBar style={style} error={error} />
      {style ? <CaptionStylePanel style={style} fonts={fonts} more={more} onMore={setMore} inspector canvas={canvas} /> : !error ? <StyleFieldsSkeleton /> : null}
    </View>
  );
}

/** "Reset position": the hook or the captions back where their Style Preset puts them, once moved. */
function ResetPlace({ edits, part, onEdits }: { edits: AdvancedEdits; part: "hook" | "caption"; onEdits: (edits: AdvancedEdits, group?: string) => void }) {
  return (
    <Button
      size="sm"
      style={{ alignSelf: "flex-start" }}
      disabled={!isPlaced(edits.style_overrides, part)}
      onPress={() => onEdits({ ...edits, style_overrides: unplacedOverrides(edits.style_overrides, part) })}
      leading={RotateCcw}
    >
      Reset position
    </Button>
  );
}

// Each kind of item's name, one and several.
const NAMES: Record<ItemKind, [string, string]> = {
  segment: ["Segment", "Segments"],
  text: ["Text Layer", "Text Layers"],
  shape: ["Shape", "Shapes"],
  music: ["Music Clip", "Music Clips"],
  overlay: ["Overlay", "Overlays"],
  adjustment: ["Adjustment Layer", "Adjustment Layers"],
};

/**
 * Several items picked: how many of each kind, and what can be done to them all. Keyframes are edited
 * with one item picked: a note says so when some picked item has them.
 */
function PickSummary({ pick, edits, plan, actions }: { pick: Pick; edits: AdvancedEdits; plan: RenderPlan | null; actions: ItemActions }) {
  const items = itemsOf(pick);
  const keyed = keyedInPick(edits, pick, plan);
  const counts = (Object.keys(NAMES) as ItemKind[])
    .map((kind) => [kind, items.filter((item) => item.kind === kind).length] as const)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${NAMES[kind][count === 1 ? 0 : 1]}`);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T weight="600" role="header">{`${items.length} items`}</T>
        <View style={{ flexDirection: "row", gap: 4 }}>
          <Button variant="ghost" size="icon" onPress={actions.duplicate} accessibilityLabel="Duplicate them" icon={Copy} />
          <Button variant="ghost" size="icon" onPress={actions.copy} accessibilityLabel="Copy them" icon={ClipboardCopy} />
          <Button variant="ghost" size="icon" onPress={actions.remove} accessibilityLabel="Delete them" icon={Trash2} />
        </View>
      </View>
      <T size="sm" tone="muted">
        {counts.join(", ")}
      </T>
      {keyed ? (
        <T size="sm" tone="muted">
          Some of them have Keyframes: pick one alone to change its keyed fields.
        </T>
      ) : null}
    </View>
  );
}
