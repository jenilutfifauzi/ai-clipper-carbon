import { router } from "expo-router";
import { AlertTriangle, Plus, ScanSearch, SlidersHorizontal, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Animated, Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";

import { CaptionStylePanel } from "@/features/editor/CaptionStylePanel";
import { CaptionTextEditor } from "@/features/editor/CaptionTextEditor";
import { ClipColor } from "@/features/editor/ClipColor";
import { ClipPreview } from "@/features/editor/ClipPreview";
import { HookLook, HookMoreOptions, HookPosition } from "@/features/editor/HookStylePanel";
import { JoinTransitionPanel } from "@/features/editor/JoinTransitionPanel";
import { PresetBar } from "@/features/editor/PresetBar";
import { RevisionHistory } from "@/features/editor/RevisionHistory";
import { SaveFrameButton } from "@/features/editor/SaveFrameButton";
import { SceneLayoutPicker, ScenesTrack } from "@/features/editor/ScenesTrack";
import { StyleFieldsSkeleton } from "@/features/editor/StyleFields";
import { Timeline, type Range } from "@/features/editor/Timeline";
import { WatermarkPanel } from "@/features/editor/WatermarkPanel";
import { mainTrackOf, mediaUrl, type Candidate, type CandidateChange, type ClipSegment, type Grade, type JobDetail, type JobProgress, type Layout, type Transcript } from "@/shared/api";
import { useFonts } from "@/shared/fonts";
import { formatPrecise } from "@/shared/format";
import { clipTrimmed, layersOf } from "@/shared/pages/job/advanced/actions";
import { cutNote } from "@/shared/pages/job/advanced/speed";
import { canvasOf } from "@/shared/pages/job/editor/canvas";
import type { PickedOnStage, StageControls } from "@/shared/pages/job/editor/ClipPreview";
import { clipLayoutChange, pictureChange } from "@/shared/pages/job/editor/clipManual";
import { candidateDraft } from "@/shared/pages/job/editor/draft";
import { useEffectedCopies } from "@/shared/pages/job/editor/effectedCopy";
import { draftGrades, gradeOf } from "@/shared/pages/job/editor/grading";
import { offeredLayouts, portraitSource, shownLayout } from "@/shared/pages/job/editor/layouts";
import { useMagnetic } from "@/shared/pages/job/editor/magnetic";
import { sceneLayoutOverrides } from "@/shared/pages/job/editor/manual";
import { placedFields, watermarkPlaced } from "@/shared/pages/job/editor/placing";
import { Playback, playable, playedFrom } from "@/shared/pages/job/editor/playback";
import { sceneAt } from "@/shared/pages/job/editor/ScenesTrack";
import { segmentLength } from "@/shared/pages/job/editor/segmentTime";
import { pictureSource } from "@/shared/pages/job/editor/stagePicture";
import { useDraftSave } from "@/shared/pages/job/editor/useDraftSave";
import { usePreviewPlan } from "@/shared/pages/job/editor/usePreviewPlan";
import { useStyleDraft } from "@/shared/pages/job/editor/useStyleDraft";
import { Button, raised, Segmented, Switch, T, useReducedMotion } from "@/ui/components";
import { useScrollIntoView, type ViewHandle } from "@/ui/Shell";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";
import { Analysis } from "./Analysis";
import { candidateName } from "./CandidateList";
import { HookEditor, HookTimingFields, type HookTiming } from "./HookEditor";
import { PreviewPlayer } from "./PreviewPlayer";
import { SaveAudioButton } from "./RenderButton";
import { TranscriptPicker, type WordRange } from "./TranscriptPicker";

type Mode = "start" | "end" | "new";

const MODES = [
  { value: "start", label: "Start" },
  { value: "end", label: "End" },
  { value: "new", label: "New clip" },
] as const;

const MODE_HINTS: Record<Mode, string> = {
  start: "Tap the word the clip should start with.",
  end: "Tap the word the clip should end with.",
  new: "Tap the first and the last word of a new clip, or long-press and drag across them.",
};

type Tab = "text" | "captions" | "hook" | "watermark" | "transitions" | "color" | "trim";

const TABS: { value: Tab; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "captions", label: "Captions" },
  { value: "hook", label: "Hook" },
  { value: "watermark", label: "Watermark" },
  { value: "transitions", label: "Transitions" },
  { value: "color", label: "Color" },
  { value: "trim", label: "Trim" },
];

const VIEWS = [
  { value: "clip", label: "Clip" },
  { value: "source", label: "Source" },
] as const;

const LAYOUTS = [
  { value: "auto", label: "Auto" },
  { value: "track", label: "Track" },
  { value: "split", label: "Split" },
  { value: "split3", label: "Split 3" },
  { value: "blur", label: "Blur" },
  { value: "manual", label: "Manual" },
] as const;

const LAYOUT_HINTS: Record<Layout, string> = {
  auto: "Chosen per scene from the faces in it.",
  track: "A crop of the frame's shape following the speaker, in every scene.",
  split: "A panel per person, two or three, the leftmost on top (on the left on 1:1 and 16:9), in every scene.",
  split3: "Always three panels, for a shot of three: a face each, or the frame's thirds where faces go unseen (in profile), in every scene.",
  blur: "The wide shot over a blurred background, in every scene.",
  manual: "Framed by hand, in every scene: drag the picture on the preview to pan it, its corners to zoom.",
};

const PORTRAIT_HINT = "A portrait episode is shown as it was shot. Choose Manual to frame it by hand.";

/**
 * One Candidate under review (CandidateEditor.tsx): its preview (the Clip as it will look, or the
 * Source), the Transcript Picker for its edges and for new clips, its hook, layout and selection,
 * and the AI's reasoning and copy. Every change is saved at once. On a phone it is one column: the
 * preview, the editor's tabs, then the Timeline.
 */
export function CandidateEditor({
  job,
  transcript,
  candidate,
  synced,
  onRestore,
  index,
  progress,
  onSave,
  onAdd,
  onPrepare,
  exportPresetId,
}: {
  job: JobDetail;
  transcript: Transcript;
  candidate: Candidate;
  synced: number;
  onRestore: (revision: number) => Promise<string | null>;
  index: number;
  progress: JobProgress;
  onSave: (change: CandidateChange) => Promise<boolean>;
  onAdd: (range: { start: number; end: number }) => Promise<boolean>;
  onPrepare: (candidateId: string) => Promise<void>;
  exportPresetId?: string | null;
}) {
  const t = useTokens();
  const [mode, setMode] = useState<Mode>("start");
  const [view, setView] = useState<"clip" | "source">("clip");
  const [tab, setTab] = useState<Tab>("text");
  const fonts = useFonts();
  const [hookDraft, setHookDraft] = useState<string | null>(null);
  const [kickerDraft, setKickerDraft] = useState<string | null>(null);
  const drafts = `${candidate.id}:${synced}`;
  const style = useStyleDraft(candidate, (change) => void onSave(change), drafts);
  const [more, setMore] = useState({ captions: false, hook: false });
  const [trimDraft, setTrimDraft] = useState<Range | null>(null);
  const [captionFocus, setCaptionFocus] = useState<{ at: number } | null>(null);
  const [scene, setScene] = useState<number | null>(null);
  const [onStage, setOnStage] = useState<PickedOnStage | null>(null);
  const [pictureOn, setPictureOn] = useState(false);
  const [retyped, setRetyped] = useState(0);
  const [timing, setTiming] = useDraftSave<HookTiming>({ hook_start: candidate.hook_start, hook_secs: candidate.hook_secs }, (value) => void onSave(value), drafts);
  const [grade, setGrade] = useDraftSave<Grade>(gradeOf(candidate.grade), (value) => void onSave({ grade: value }), drafts);
  const [preparing, setPreparing] = useState<string | null>(null);
  const playback = useMemo(() => new Playback(), []);
  const cut = candidate.segments.length > 0;
  const clickMode: Mode = cut ? "new" : mode;
  const advanced = `/jobs/${job.id}/candidates/${candidate.id}/advanced` as const;
  const tabsAnchor = useRef<ViewHandle>(null);
  const scrollIntoView = useScrollIntoView();

  useEffect(() => {
    setCaptionFocus(null);
    setScene(null);
    setOnStage(null);
    setPictureOn(false);
  }, [candidate.id]);
  useEffect(() => {
    setHookDraft(null);
    setKickerDraft(null);
    setTrimDraft(null);
  }, [drafts]);
  useEffect(() => {
    if (progress.status !== "rendering") setPreparing(null);
  }, [progress.status]);

  function prepare() {
    setPreparing(candidate.id);
    onPrepare(candidate.id).catch(() => setPreparing(null));
  }

  const range = trimDraft ?? { start: candidate.start, end: candidate.end };
  const draft: CandidateChange = {
    ...candidateDraft(candidate),
    ...(trimDraft ?? {}),
    hook_text: hookDraft ?? candidate.hook_text,
    hook_kicker: kickerDraft ?? candidate.hook_kicker,
    preset_id: style.draft.preset_id,
    style_overrides: style.draft.style_overrides,
    hook_start: timing.hook_start,
    hook_secs: timing.hook_secs,
    grade,
  };
  const { preview, error: previewError, planned } = usePreviewPlan(job.id, candidate.id, draft, progress.status);
  useEffectedCopies(job.id, candidate.id, planned, preview?.plan ?? null);
  const graded = useMemo(() => preview && { ...preview, plan: draftGrades(preview.plan, [], [], grade) }, [preview, grade]);
  if (cut) playback.setSegments(preview?.plan.segments.length ? playable(preview.plan.segments) : playedFrom(candidate.segments));
  else playback.setRange(candidate.start, candidate.end);
  const [pending, setPending] = useState<{ first: number; last: number | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const words = transcript.words;
  const duration = job.source?.metadata.duration ?? Infinity;
  const length = cut ? playback.duration : segmentLength(candidate);
  const { min_secs, max_secs } = job.options;
  const name = candidateName(candidate, index);
  const magnetic = useMagnetic();
  const plan = preview?.plan ?? null;
  const portrait = portraitSource(plan);
  const framed = { segments: mainTrackOf(candidate), layout: candidate.layout, framing: candidate.framing, layout_overrides: candidate.layout_overrides };
  const pictureAt: StageControls["pictureAt"] = plan
    ? (segment, at) => {
        const source = pictureSource(framed, plan, segment, at);
        if (source?.kind !== "manual" || plan.scenes[at].layout !== "manual") return null;
        return {
          picked: pictureOn,
          onPick: () => {
            setPictureOn(true);
            setOnStage(null);
          },
          transform: source.transform,
          grips: "corners",
          onTransform: (transform) => {
            const change = pictureChange(framed, plan, source, transform);
            if (change) void onSave(change);
          },
        };
      }
    : undefined;

  // The uncut Clip's start or end moved: on the Magnetic timeline its layers and hook move with it.
  function trim(change: { start?: number; end?: number }): Promise<boolean> {
    if (!magnetic || cut) return onSave(change);
    const { start, end } = candidate;
    const { layers, notice } = clipTrimmed(layersOf(candidate), { start, end }, { start: change.start ?? start, end: change.end ?? end });
    if (notice) setNotice(notice);
    return onSave({ ...change, ...layers });
  }

  function pick(i: number) {
    setNotice(null);
    if (clickMode === "new") {
      setPending((old) => (old && old.last === null ? { first: old.first, last: i } : { first: i, last: null }));
      return;
    }
    const word = words[i];
    if (clickMode === "start") {
      if (word.start >= candidate.end) return setNotice("The start must come before the clip's end. Move the end first.");
      void trim({ start: word.start });
    } else {
      if (word.end <= candidate.start) return setNotice("The end must come after the clip's start. Move the start first.");
      void trim({ end: Math.min(word.end, duration) });
    }
  }

  function selectRange(picked: WordRange) {
    setNotice(null);
    setPending(picked);
  }

  async function addClip() {
    if (!pending || pending.last === null) return;
    const first = Math.min(pending.first, pending.last);
    const last = Math.max(pending.first, pending.last);
    setAdding(true);
    const added = await onAdd({ start: words[first].start, end: Math.min(words[last].end, duration) });
    setAdding(false);
    if (added) setPending(null);
  }

  const pendingRange =
    pending && pending.last !== null ? { start: words[Math.min(pending.first, pending.last)].start, end: words[Math.max(pending.first, pending.last)].end } : null;
  const canvas = canvasOf(preview?.plan, candidate.aspect);

  return (
    <View style={{ gap: 24 }}>
      <View style={{ gap: 4 }}>
        <T size="lg" weight="600" role="header" style={{ letterSpacing: -0.45 }}>
          <T size="lg" weight="600" tone="muted" tabular>{`#${index + 1}`}</T> {name}
        </T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 8, marginTop: 4 }}>
          <Button size="sm" leading={SlidersHorizontal} onPress={() => router.push(advanced)}>
            Edit Advanced
          </Button>
          <RevisionHistory jobId={job.id} candidateId={candidate.id} revision={candidate.revision} here="clip-editor" onRestore={onRestore} size="sm" />
          <SaveAudioButton jobId={job.id} candidate={candidate} exportPresetId={exportPresetId} />
          <Switch checked={candidate.selected} onChange={(selected) => void onSave({ selected })} label="Render this clip">
            <T size="sm">Render this clip</T>
          </Switch>
        </View>
        <T size="sm" tone="muted" tabular>
          {cut && candidate.segments.length > 1 ? `${candidate.segments.length} Segments` : `${formatPrecise(candidate.start)} – ${formatPrecise(candidate.end)}`} ·{" "}
          {length.toFixed(1)} s{candidate.predicted_score !== null ? ` · score ${candidate.predicted_score}` : ""}
          {candidate.origin === "manual" ? " · added by hand" : ""}
        </T>
        {length < min_secs || length > max_secs ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={15} color={t.accentText} />
            <T size="sm" tone="accent" style={{ flex: 1 }}>
              Outside this Job's {min_secs}–{max_secs} s range. It can still be rendered.
            </T>
          </View>
        ) : null}
      </View>

      {job.source ? (
        <View accessibilityLabel="Preview" style={{ gap: 12 }}>
          {!cut ? <Segmented options={VIEWS} value={view} onChange={setView} style={{ maxWidth: 320 }} /> : null}
          {view === "clip" || cut ? (
            <ClipPreview
              src={mediaUrl(job.id, job.source.preview ?? job.source.video)}
              jobId={job.id}
              preview={graded}
              fonts={fonts}
              playback={playback}
              aspect={candidate.aspect}
              onWatermarkMove={tab === "watermark" && style.controls ? (x, y) => style.controls?.setMany("watermark", watermarkPlaced(canvasOf(preview?.plan), x, y)) : undefined}
              stage={
                tab !== "watermark" && style.controls
                  ? {
                      selected: onStage ? [onStage] : [],
                      onSelect: (id) => {
                        setOnStage(id);
                        setPictureOn(false);
                        if (id === "hook" || id === "captions") setTab(id);
                      },
                      onPlace: (id, place) => style.controls?.setMany(id === "hook" ? "hook" : "caption", placedFields(place, canvasOf(preview?.plan))),
                      retype: {
                        textOf: (id) => (id === "hook" ? (hookDraft ?? candidate.hook_text) : (kickerDraft ?? candidate.hook_kicker)),
                        onText: (id, text) => {
                          if (id === "hook") setHookDraft(text);
                          else if (id === "kicker") setKickerDraft(text);
                          else return;
                          void onSave(id === "hook" ? { hook_text: text } : { hook_kicker: text }).then(() => setRetyped((n) => n + 1));
                        },
                        onWords: (update) => void onSave({ word_edits: update(candidate.word_edits) }),
                      },
                      pictureAt,
                    }
                  : undefined
              }
            />
          ) : (
            <PreviewPlayer src={mediaUrl(job.id, job.source.preview ?? job.source.video)} start={candidate.start} end={candidate.end} />
          )}
          {view === "clip" || cut ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <SaveFrameButton jobId={job.id} candidateId={candidate.id} title={name} draft={draft} at={() => playback.time} />
            </View>
          ) : null}
          {view === "clip" || cut ? (
            <PreviewNotes
              wordsFromTranscript={preview?.words_source === "transcript" && job.options.captions}
              unanalysed={preview?.analysed === false}
              error={previewError}
              preparing={preparing === candidate.id}
              onPrepare={prepare}
            />
          ) : null}
        </View>
      ) : null}

      <View style={{ gap: 12 }}>
        <PresetBar style={style.controls} error={style.error} />
        <View ref={tabsAnchor} collapsable={false}>
          <Tabs value={tab} onChange={setTab} />
        </View>
        <View accessibilityRole="none" style={{ gap: 24 }}>
          {tab === "text" && preview && job.options.captions ? (
            <View style={{ gap: 12 }}>
              <T weight="600" role="header">
                Caption text
              </T>
              <CaptionTextEditor key={candidate.id} preview={preview} edits={candidate.word_edits} playback={playback} focus={captionFocus} onChange={(word_edits) => void onSave({ word_edits })} />
            </View>
          ) : null}
          {tab === "text" && !job.options.captions ? (
            <T size="sm" tone="muted">
              This Job's captions are off: turn them on in a new Job to caption its clips.
            </T>
          ) : null}
          {tab === "captions" ? (
            style.controls ? (
              <CaptionStylePanel style={style.controls} fonts={fonts} more={more.captions} onMore={(open) => setMore((old) => ({ ...old, captions: open }))} canvas={canvas} />
            ) : !style.error ? (
              <StyleFieldsSkeleton />
            ) : null
          ) : null}
          {tab === "hook" ? (
            <>
              <View style={{ gap: 12 }}>
                <T weight="600" role="header">
                  Words
                </T>
                <HookEditor
                  key={`${drafts}:${retyped}`}
                  value={candidate.hook_text}
                  onSave={(hook_text) => void onSave({ hook_text })}
                  onDraft={setHookDraft}
                  kicker={candidate.hook_kicker}
                  onKickerSave={(hook_kicker) => void onSave({ hook_kicker })}
                  onKickerDraft={setKickerDraft}
                  fit={
                    preview?.plan.hook
                      ? { lines: preview.plan.hook.lines.length, max_lines: preview.plan.hook_style.max_lines, fits: preview.plan.hook.size >= preview.plan.hook_style.size }
                      : null
                  }
                />
              </View>
              <View style={{ gap: 12 }}>
                <T weight="600" role="header">
                  Look
                </T>
                {style.controls ? <HookLook style={style.controls} fonts={fonts} /> : !style.error ? <StyleFieldsSkeleton /> : null}
              </View>
              <View style={{ gap: 12 }}>
                <T weight="600" role="header">
                  When and where
                </T>
                {style.controls ? <HookPosition style={style.controls} canvas={canvas} /> : null}
                <HookTimingFields timing={timing} duration={length} onTiming={setTiming} blank={(hookDraft ?? candidate.hook_text).trim() === ""} />
              </View>
              {style.controls ? <HookMoreOptions style={style.controls} open={more.hook} onToggle={(open) => setMore((old) => ({ ...old, hook: open }))} /> : null}
            </>
          ) : null}
          {tab === "watermark" ? (
            style.controls ? (
              <WatermarkPanel style={style.controls} fonts={fonts} aspect={candidate.aspect} />
            ) : !style.error ? (
              <StyleFieldsSkeleton />
            ) : null
          ) : null}
          {tab === "transitions" ? (style.controls ? <JoinTransitionPanel style={style.controls} /> : !style.error ? <StyleFieldsSkeleton /> : null) : null}
          {tab === "color" ? <ClipColor grade={grade} onGrade={setGrade} /> : null}
          {tab === "trim" ? (
            <>
              <View style={{ gap: 6 }}>
                <Segmented
                  legend="Layout"
                  options={offeredLayouts(LAYOUTS, portrait)}
                  value={shownLayout(candidate.layout, portrait)}
                  onChange={(layout) => void onSave(clipLayoutChange(candidate, plan, plan ? sceneAt(plan, playback.shownTime, playback.shownSegmentIndex) : 0, layout))}
                />
                <T size="sm" tone="muted">
                  {portrait && candidate.layout !== "manual" ? PORTRAIT_HINT : LAYOUT_HINTS[candidate.layout]}
                </T>
              </View>
              {cut ? <CutNote segments={candidate.segments} onOpen={() => router.push(advanced)} /> : null}
              <View style={{ gap: 12 }}>
                <T weight="600" role="header">
                  Transcript
                </T>
                <Segmented
                  legend="Tapping a word sets"
                  options={cut ? MODES.filter((option) => option.value === "new") : MODES}
                  value={clickMode}
                  onChange={(value) => {
                    setMode(value);
                    setNotice(null);
                    if (value !== "new") setPending((old) => (old && old.last === null ? null : old));
                  }}
                />
                <T size="sm" tone="muted">
                  {MODE_HINTS[clickMode]}
                </T>
                <TranscriptPicker key={candidate.id} words={words} segments={transcript.segments} start={candidate.start} end={candidate.end} pending={pending} onPick={pick} onRange={selectRange} />
                <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
                  {notice ? (
                    <T size="sm" tone="accent">
                      {notice}
                    </T>
                  ) : null}
                  {pending ? (
                    <View
                      style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 8, borderRadius: RADIUS.control, borderWidth: 1, borderStyle: "dashed", borderColor: t.waiting, backgroundColor: t.waitingSurface, padding: 12 }}
                    >
                      <T size="sm" tabular style={{ flexShrink: 1 }}>
                        {pendingRange
                          ? `New clip ${formatPrecise(pendingRange.start)} – ${formatPrecise(pendingRange.end)} · ${(pendingRange.end - pendingRange.start).toFixed(1)} s`
                          : `New clip from ${formatPrecise(words[pending.first].start)}: now tap its last word.`}
                      </T>
                      <View style={{ marginLeft: "auto", flexDirection: "row", gap: 8 }}>
                        <Button variant="ghost" size="sm" leading={X} onPress={() => setPending(null)}>
                          Cancel
                        </Button>
                        <Button variant="primary" size="sm" leading={Plus} onPress={() => void addClip()} disabled={!pendingRange || adding}>
                          {adding ? "Adding…" : "Add manual clip"}
                        </Button>
                      </View>
                    </View>
                  ) : null}
                </View>
              </View>
            </>
          ) : null}
        </View>
      </View>

      {job.source ? (
        <Timeline
          words={cut ? [] : words}
          range={cut ? { start: 0, end: length } : range}
          saved={cut ? { start: 0, end: length } : { start: candidate.start, end: candidate.end }}
          sourceDuration={cut ? length : job.source.metadata.duration}
          cut={cut ? { segments: playback.segments, to: advanced } : undefined}
          plan={preview?.plan ?? null}
          playback={playback}
          timing={timing}
          onTrimDraft={setTrimDraft}
          onTrim={trim}
          onTiming={setTiming}
          scenes={(geometry) => (
            <ScenesTrack
              plan={preview?.plan ?? null}
              geometry={geometry}
              analysed={preview?.analysed ?? true}
              overrides={candidate.layout_overrides}
              selected={scene}
              preparing={preparing === candidate.id}
              onSelect={(i) => setScene((old) => (old === i ? null : i))}
              onPrepare={prepare}
            />
          )}
          onCaption={(at) => {
            setTab("text");
            setCaptionFocus({ at });
            requestAnimationFrame(() => scrollIntoView(tabsAnchor));
          }}
        />
      ) : null}

      {preview && scene !== null ? (
        <SceneLayoutPicker
          plan={preview.plan}
          index={scene}
          clipLayout={candidate.layout}
          overrides={candidate.layout_overrides}
          onChange={(layout) => {
            const layout_overrides = sceneLayoutOverrides(candidate.layout_overrides, preview.plan, scene, layout);
            if (layout_overrides) void onSave({ layout_overrides });
          }}
        />
      ) : null}

      {candidate.origin === "ai" ? <Analysis candidate={candidate} /> : null}
    </View>
  );
}

// The editor's sections, as tabs (CandidateEditor.tsx's Tabs): as wide as their labels, scrolling
// sideways where they don't fit, the raised thumb sliding to the chosen one.
function Tabs({ value, onChange }: { value: Tab; onChange: (tab: Tab) => void }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [frames, setFrames] = useState<Record<string, { x: number; width: number }>>({});
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const left = useState(() => new Animated.Value(4))[0];
  const width = useState(() => new Animated.Value(0))[0];
  const frame = frames[value];
  useEffect(() => {
    if (!frame) return;
    const to = (v: Animated.Value, n: number) => (reduced ? v.setValue(n) : Animated.spring(v, { toValue: n, damping: 18, stiffness: 180, useNativeDriver: false }).start());
    to(left, frame.x);
    to(width, frame.width);
    scroll.current?.scrollTo({ x: Math.max(0, frame.x - 40), animated: !reduced });
  }, [frame?.x, frame?.width, reduced]);
  const measure = (tab: Tab) => (event: LayoutChangeEvent) => {
    const { x, width: w } = event.nativeEvent.layout;
    setFrames((old) => (old[tab]?.x === x && old[tab]?.width === w ? old : { ...old, [tab]: { x, width: w } }));
  };
  return (
    <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} style={{ borderRadius: RADIUS.control, backgroundColor: t.fill }} contentContainerStyle={{ padding: 4, gap: 4, flexGrow: 1 }}>
      <View accessibilityRole="tablist" accessibilityLabel="Edit" style={{ flexDirection: "row", gap: 4, flexGrow: 1 }}>
        {frame ? <Animated.View pointerEvents="none" style={[raised(t), { position: "absolute", top: 0, bottom: 0, left, width, borderRadius: 10 }]} /> : null}
        {TABS.map((tab) => (
          <Pressable hitSlop={hitSlopFor(36)}
            key={tab.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: value === tab.value }}
            onLayout={measure(tab.value)}
            onPress={() => onChange(tab.value)}
            style={{ minHeight: 36, flexGrow: 1, alignItems: "center", justifyContent: "center", borderRadius: 10, paddingHorizontal: 8 }}
          >
            <T size="sm" weight="500" tone={value === tab.value ? "text" : "muted"} numberOfLines={1}>
              {tab.label}
            </T>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

// A Clip cut into Segments is trimmed and timed in the Advanced Edit.
function CutNote({ segments, onOpen }: { segments: readonly ClipSegment[]; onOpen: () => void }) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 8, borderRadius: RADIUS.control, backgroundColor: t.fill, padding: 12 }}>
      <T size="sm" style={{ flex: 1, minWidth: 160 }}>
        {cutNote(segments)}, edited in the Advanced Edit.
      </T>
      <Button size="sm" leading={SlidersHorizontal} onPress={onOpen}>
        Edit Advanced
      </Button>
    </View>
  );
}

// How close the preview is to the Clip, and the way to make it closer.
function PreviewNotes({
  wordsFromTranscript,
  unanalysed,
  error,
  preparing,
  onPrepare,
}: {
  wordsFromTranscript: boolean;
  unanalysed: boolean;
  error: string | null;
  preparing: boolean;
  onPrepare: () => void;
}) {
  const t = useTokens();
  if (error)
    return (
      <T size="sm" tone="danger">
        Couldn't preview: {error}
      </T>
    );
  if (!wordsFromTranscript && !unanalysed) return null;
  const notes = [
    wordsFromTranscript && "captions use the episode transcript, which the clip's own transcription may differ from",
    unanalysed && "the clip is framed as one scene until its cuts and faces are found",
  ].filter(Boolean);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 8, borderRadius: RADIUS.control, backgroundColor: t.waitingSurface, padding: 12 }}>
      <T size="sm" style={{ flex: 1, minWidth: 160 }}>
        Until it is prepared, {notes.join(", and ")}.
      </T>
      <Button size="sm" leading={ScanSearch} onPress={onPrepare} disabled={preparing}>
        {preparing ? "Preparing…" : "Prepare clip"}
      </Button>
    </View>
  );
}
