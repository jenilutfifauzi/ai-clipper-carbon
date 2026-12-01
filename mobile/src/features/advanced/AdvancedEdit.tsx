// Ported from frontend/src/pages/job/advanced/AdvancedEdit.tsx (keep in step with the web), as the
// web draws it on a phone (its `!wide` layout): the top bar, the player panel with its aspect picker,
// the Timeline, the Toolbar and its bottom sheets. The desktop's Workspace (side panels, Dividers,
// bottom tabs, the shortcuts sheet and keys, the context menu, drag and drop) has no phone
// counterpart. What differs on a phone:
// - Full screen is the player alone over the whole screen (no Fullscreen API), Android's back leaving it.
// - The Take's "silence the Clip" holds every player's sound (nativeMedia.ts' holdSound): no master bus.
// - Save sound as WAV and a waiting Take's Save WAV go to Android's share sheet (no download).
// - The Agent's cursor finds a Segment's or a Transition's row (the Video Track); for other items it
//   stays on the row it was on (the web finds each item's row in the DOM).
// - Leaving with a Take under way asks in a dialog (the web's beforeunload).
import { router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ArrowLeft, BookmarkPlus, Download, Loader2, Maximize, Minimize, Upload } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { BackHandler, Pressable, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  mediaUrl,
  staleCandidate,
  type AdjustmentLayer,
  type AgentTurnUndo,
  type Aspect,
  type Candidate,
  type CandidateChange,
  type ClipSegment,
  type ExportPresetList,
  type Grade,
  type JobDetail,
  type JoinTransition,
  type KeyProperty,
  type MediaItem,
  type MusicClip,
  type Overlay,
  type SavedBy,
  type Shape,
  type ShapeKind,
  type TemplateInfo,
  type TextLayer,
  type Transform,
  type Transition,
  type TransitionKind,
  type VideoEffectKind,
} from "@/shared/api";
import { useFonts } from "@/shared/fonts";
import {
  addAdjustmentLayer,
  addVideoEffect,
  appliedToAll,
  cardTarget,
  changeMusic,
  detacher,
  dragSegment,
  freezer,
  gestureSpeed,
  gradesOf,
  insertSegment,
  isKey,
  itemActions,
  keysPicked,
  landTake,
  move,
  muter,
  nudge,
  pickAll,
  picturedItems,
  placeAfter,
  randomCardKind,
  randomisedTransitions,
  relook,
  restyleCaptions,
  reversible,
  setFade,
  setHold,
  setReverse,
  speedSheetItem,
  splitter,
  toggleMute,
  videoEffectOf,
  type Outcome,
  type SegmentDrag,
  type SpeedRef,
} from "@/shared/pages/job/advanced/actions";
import { adoptionGroup } from "@/shared/pages/job/advanced/agent/adoption";
import type { AgentTurnView } from "@/shared/pages/job/advanced/agent/agentStream";
import { AgentFollow } from "@/shared/pages/job/advanced/agent/follow";
import { PresenceContext, presenceStore } from "@/shared/pages/job/advanced/agent/presence";
import { useAgentThreads } from "@/shared/pages/job/advanced/agent/threads";
import { touchedItems, touchedTarget } from "@/shared/pages/job/advanced/agent/touched";
import { useAgentStream } from "@/shared/pages/job/advanced/agent/useAgentStream";
import { copy, cut, paste, setClipboard, useClipboard } from "@/shared/pages/job/advanced/clipboard";
import { commandsOf } from "@/shared/pages/job/advanced/commands";
import { cueSplitter, deleteCue, retimeCue } from "@/shared/pages/job/advanced/cueEdits";
import { placedCaptions } from "@/shared/pages/job/advanced/cuePlace";
import { changedItems, editsOf, newId, type AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { attachmentName, sheetSound, type ItemSound } from "@/shared/pages/job/advanced/itemSound";
import {
  activeKey,
  heldTransform,
  keyAround,
  keyedItem,
  keyRows,
  moveItemKeys,
  sceneRef,
  toggleItemKey,
  writeItemKey,
  writeItemTransform,
  type KeyedRef,
} from "@/shared/pages/job/advanced/keying";
import { listenNarration, NarrateFlow, narratedTitle } from "@/shared/pages/job/advanced/narrate";
import {
  bandPick,
  clicked,
  isPicked,
  isPlaced,
  itemsOf,
  listOf,
  LISTS,
  picked,
  prunedCue,
  prunedPick,
  samePick,
  stageIdsOf,
  stageItem,
  trackOf,
  unlockedPick,
  type Pick,
  type PlacedKind,
} from "@/shared/pages/job/advanced/pick";
import { DEFAULT_FPS, loopRegion, onFrame, type LoopMarks } from "@/shared/pages/job/advanced/playhead";
import { addShape, resizeShape } from "@/shared/pages/job/advanced/shapeStyle";
import {
  asksBeforeLeaving,
  holdsMicrophone,
  IDLE as TAKE_IDLE,
  locksEditing,
  recording as takeRecording,
  TakeFlow,
  type LandedTake,
} from "@/shared/pages/job/advanced/takeFlow";
import { appliedNotice, appliedTo, withApplied } from "@/shared/pages/job/advanced/templating";
import { edgesOf, editPoints, keyMarks, zoomToFit } from "@/shared/pages/job/advanced/timelineView";
import { heardDraft, heardTrack, shownPlan, toggledTrack, TRACKS, UNTOUCHED, type TrackControl, type TrackKind, type TrackState } from "@/shared/pages/job/advanced/trackState";
import { lockedWhile, useEditHistory } from "@/shared/pages/job/advanced/useEditHistory";
import { atClipEnd } from "@/shared/pages/job/advanced/voiceover";
import { CanvasContext, useCanvasOf } from "@/shared/pages/job/editor/canvas";
import { candidateDraft } from "@/shared/pages/job/editor/draft";
import { effectsPreparing, useEffectedCopies, useEffectedVersion } from "@/shared/pages/job/editor/effectedCopy";
import { draftGrades } from "@/shared/pages/job/editor/grading";
import { PICTURE_KEYS } from "@/shared/pages/job/editor/keyframes";
import { useMagnetic } from "@/shared/pages/job/editor/magnetic";
import { collidedParts, mergeEdits, rebaseHistory } from "@/shared/pages/job/editor/merge";
import { placedOverrides, type Place } from "@/shared/pages/job/editor/placing";
import { playable, playedFrom, Playback, usePlayback, type PlayedSegment } from "@/shared/pages/job/editor/playback";
import { eventCopy, segmentCopy, soundAsk, type RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import { pictureCrop, pictureSource, withPictureCrop, withPictureTransform } from "@/shared/pages/job/editor/stagePicture";
import { boxStyle } from "@/shared/pages/job/editor/textBox";
import { changedText, savedByLabel, useCandidateEvents } from "@/shared/pages/job/editor/useCandidateEvents";
import { usePreviewPlan } from "@/shared/pages/job/editor/usePreviewPlan";
import { styleControls, usePresets } from "@/shared/pages/job/editor/useStyleDraft";
import { auditionedPlan, draftVideoEffects } from "@/shared/pages/job/editor/videoEffects";
import { failedSegments, pendingSpans, useReplanWhilePending } from "@/shared/pages/job/editor/wordsStatus";
import { batchParts, pickedPreset } from "@/shared/pages/job/exportPresets";
import { useTemplates } from "@/shared/templates";
import { useVideoEffects } from "@/shared/videoEffects";
import { ClipPreview, type StageControls } from "@/features/editor/ClipPreview";
import { ShowOriginal } from "@/features/editor/GradeFilters";
import { MagneticToggle } from "@/features/editor/MagneticToggle";
import { holdSound } from "@/features/editor/nativeMedia";
import { entryToRestore, RevisionHistory } from "@/features/editor/RevisionHistory";
import { SaveFrameButton } from "@/features/editor/SaveFrameButton";
import { candidateName } from "@/features/job/CandidateList";
import { RenderButton } from "@/features/job/RenderButton";
import { Button, ConfirmDialog, glass, Panel, Spin, T } from "@/ui/components";
import { ChangeNotice, type Notice } from "@/ui/extras";
import { RADIUS, useTokens } from "@/ui/theme";
import { AdvancedTimeline } from "./AdvancedTimeline";
import { AgentCursor } from "./agent/AgentCursor";
import type { UndoTurn } from "./agent/TurnView";
import { AspectPicker, changeAspect } from "./AspectPicker";
import { ASSET_TABS, AssetPanel, type AssetTab } from "./AssetPanel";
import { audioEffectChanges, AudioEffectsFields } from "./AudioEffectsFields";
import { AddTools, DeckButtons, HistoryTools, ItemTools, PlaybackPanel, previewFormat, PreviewHeader, SaveStatus, Sheet, Toolbar, TopBar } from "./Chrome";
import { AdjustPanel } from "./ColorFields";
import { EFFECT_GOES_ON, EffectsPanel } from "./EffectsPanel";
import { Downloads } from "./Downloads";
import { Inspector } from "./Inspector";
import { KeyingContext, usePickedKeyed, type Keying } from "./KeyCluster";
import { SheetEase } from "./KeyEase";
import { LOOK_GOES_ON, LookPanel, lookFrame, PhoneFilters } from "./LookPanel";
import { longestClip, newMediaSegment } from "./MainTrack";
import { MediaCaptionFields } from "./MediaCaptionFields";
import { MediaCategories, useMediaLibrary, type MediaCategory } from "./MediaLibrary";
import { Meters } from "./Meters";
import { newMusicClip } from "./Music";
import { NarratePanel } from "./NarratePanel";
import { blobFile, shareFile } from "./nativeBlob";
import { NativeMediaCache } from "./nativeMediaCache";
import { nativeCanRecord, nativeSettings, saveTake, writeTake } from "./nativeTake";
import { newOverlay } from "./Overlays";
import { CompareButton, CompareSplit, HoldOriginalButton, usePlayerChecks } from "./PlayerChecks";
import { SaveTemplateDialog } from "./SaveTemplateDialog";
import { SpeedPanel } from "./SpeedFields";
import { TakeButton, WaitingTakeNotice } from "./TakeButton";
import { TemplatesPanel } from "./TemplatesPanel";
import { newTextLayer, type UntimedTextLayer } from "./TextLayers";
import { Tracks, TracksPanel } from "./Tracks";
import { TransformPanel } from "./TransformPanel";
import { LibraryImages } from "./TransformFields";
import { TRANSITION_DEFAULT_SECS, TransitionPanel } from "./Transitions";

// The Job statuses in which its Candidates can be changed (EDITABLE in backend/app/api.py).
const EDITABLE = new Set(["review", "rendering"]);
// How a newer Revision came: saved elsewhere, carried by the refusal of a save here, restored here,
// or made by a change of aspect here.
type Taken = "elsewhere" | "refused" | "restored" | "reshaped";
// How long items changed in another editor are shown as changed on the Timeline.
const CHANGED_MS = 1600;
// What a store with nothing to follow subscribes with.
const noSubscription = () => () => {};
// What a hand edit refused while a Take is under way tells. (The web's names the keys: a phone has the buttons.)
const TAKE_LOCKED = "Editing is locked while the Take records. Stop it, or cancel its countdown, first.";
// How long the controls stay full screen after the screen was last touched (fullscreen.ts' CONTROLS_MS).
const CONTROLS_MS = 2000;
// The Timeline's share of the screen, and its least height (the web's h-[30dvh] min-h-44).
const TIMELINE_SHARE = 0.3;
const TIMELINE_MIN = 176;

// The phone's sheets: of an asset tab, of the inspector, of the picked picture's Transform, of the
// picked item's Speed or Audio effects, of the Tracks, of Playback, Compare or the Meters.
type SheetKind = AssetTab | "inspector" | "transform" | "speed" | "adjust" | "effects" | "tracks" | "playback" | "compare" | "meters";

const SHEET_TITLES: Partial<Record<SheetKind, string>> = {
  inspector: "Edit",
  transform: "Transform",
  speed: "Speed",
  adjust: "Adjust",
  effects: "Audio effects",
  tracks: "Tracks",
  playback: "Playback",
  compare: "Compare",
  meters: "Meters",
};
const sheetTitle = (sheet: SheetKind) => SHEET_TITLES[sheet] ?? ASSET_TABS.find((tab) => tab.value === sheet)?.label ?? "";

/**
 * The Advanced Edit of a Candidate (/jobs/:jobId/candidates/:candidateId/advanced): a CapCut-like
 * workspace over the same Candidate as the clip editor, saving through the same update and
 * previewing through the same Preview Plan. Full screen, outside the app's shell.
 */
export function AdvancedEditPage() {
  const { jobId = "", candidateId = "" } = useLocalSearchParams<{ jobId: string; candidateId: string }>();
  const t = useTokens();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getJob(jobId).then(setJob, (reason: Error) => setError(reason.message));
  }, [jobId]);

  const index = job?.candidates?.findIndex((candidate) => candidate.id === candidateId) ?? -1;
  const back = job?.project ? "/projects" : `/jobs/${jobId}${candidateId ? `?candidate=${candidateId}` : ""}`;
  if (error || (job && (index < 0 || !job.source || !EDITABLE.has(job.status)))) {
    return (
      <Ended title="Can't edit this clip here" text={error ?? (index < 0 ? "This Job has no such clip." : "Clips can be edited once the Job is in review.")}>
        <BackTo href={back}>{job?.project ? "Back to Projects" : "Back to the Job"}</BackTo>
      </Ended>
    );
  }
  if (!job || !job.candidates) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg }}>
        <View accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Spin icon={Loader2} size={18} color={t.muted} />
          <T tone="muted">Opening the editor</T>
        </View>
      </View>
    );
  }
  return <Workspace key={candidateId} job={job} initial={job.candidates[index]} index={index} />;
}

// A page with nothing to edit: why, and the way back.
function Ended({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  const t = useTokens();
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 16, backgroundColor: t.bg }}>
      <Panel style={{ gap: 12, width: "100%", maxWidth: 576, alignSelf: "center" }}>
        <T size="xl" weight="600" role="header">
          {title}
        </T>
        <T tone="muted">{text}</T>
        {children}
      </Panel>
    </View>
  );
}

// The way back to a page: dismissed to it where it is under this one, else in this one's place.
function leaveTo(href: string) {
  router.dismissTo(href as Parameters<typeof router.dismissTo>[0]);
}

function BackTo({ href, children }: { href: string; children: string }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => leaveTo(href)}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}
    >
      <ArrowLeft size={16} color={t.accentText} />
      <T tone="accent">{children}</T>
    </Pressable>
  );
}

// Whether the controls show while `on` (full screen): after the screen is touched (`wake`), for about 2 s.
function useControls(on: boolean) {
  const [shown, setShown] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wake = useCallback(() => {
    setShown(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShown(false), CONTROLS_MS);
  }, []);
  useEffect(() => {
    if (on) wake();
    return () => clearTimeout(timer.current);
  }, [on, wake]);
  return { shown: !on || shown, wake };
}

function Workspace({ job, initial, index }: { job: JobDetail; initial: Candidate; index: number }) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const [candidate, setCandidate] = useState(initial);
  const [saving, setSaving] = useState(0);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const fonts = useFonts();
  // The Join Transition of the Candidate's Style Preset, which each new join an action makes gets
  // (none until the Presets are loaded, and for a deleted Preset: Default has none).
  const [join, setJoin] = useState<JoinTransition | null>(null);
  useEffect(() => {
    let current = true;
    api.listPresets().then(
      (presets) => current && setJoin(presets.find((preset) => preset.id === candidate.preset_id)?.join_transition ?? null),
      () => {},
    );
    return () => void (current = false);
  }, [candidate.preset_id]);
  const [pickState, setPickState] = useState<Pick>(null);
  // The sheet open over the timeline.
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  // The Media tab's category, kept while other tabs are open.
  const [mediaCategory, setMediaCategory] = useState<MediaCategory>("all");
  // The Look a Filters card auditions, and the Video Effect an Effects card does: a phone's cards are
  // tapped, not hovered, so these are only ever cleared (the panels tell null), as on the web's phone.
  const [audition, setAudition] = useState<string | null>(null);
  const [effectAudition, setEffectAudition] = useState<VideoEffectKind | null>(null);
  // The player alone over the whole screen, its bar shown while it is touched.
  const [fullscreen, setFullscreenOn] = useState(false);
  const fullscreenBar = useControls(fullscreen);
  // Picking mode: a tap adds an item to the Pick or takes it out.
  const [pickingMode, setPickingMode] = useState(false);
  // Counted up by the inspector's Crop, which opens Crop mode on the stage.
  const [cropAsked, setCropAsked] = useState(0);
  // The property last touched, which the active row of a Keyframe edit is made of.
  const [touched, setTouched] = useState<KeyProperty | null>(null);
  // An asset tab opened from elsewhere (the timeline toolbar's Add Text and Add Audio): its sheet.
  const openAsset = (tab: AssetTab, category?: MediaCategory) => {
    if (category) setMediaCategory(category);
    setSheet(tab);
  };
  const picking = pickingMode;
  // What of the Tracks is hidden, muted or locked: in this editor only.
  const [tracks, setTracks] = useState<TrackState>(UNTOUCHED);
  // The In and Out marks, in Timeline time, and Loop on or off: in this editor only, never saved or undone.
  const [marks, setMarks] = useState<LoopMarks>(NO_MARKS);
  const [looping, setLooping] = useState(false);
  const library = useMediaLibrary();
  const mediaById = new Map((library.items ?? []).map((item) => [item.id, item]));
  // The images a Background may show (ADR 0015), offered by the Inspector's Background pickers.
  const libraryImages = useMemo(() => (library.items ?? []).filter((item) => item.kind === "image"), [library.items]);
  // The Timeline's Filmstrips and Peaks, fetched and decoded for as long as this editor is open.
  const [mediaCache] = useState(() => new NativeMediaCache());
  useEffect(() => () => mediaCache.clear(), [mediaCache]);

  // The Revision the next save is made from, and the saves, sent one after another so that each is
  // made from the Revision the one before made.
  const revision = useRef(initial.revision);
  const sending = useRef<Promise<void>>(Promise.resolve());
  // Saves asked for and not yet answered (queued ones too): a change from elsewhere waits for them.
  const unanswered = useRef(0);
  // How many changes from elsewhere were taken: a save asked for before the latest is left out, as
  // its edits are in the merge saved instead.
  const taken = useRef(0);
  // Changed elsewhere again after a merge was refused: saves wait for the next change from elsewhere.
  const stale = useRef(false);
  // The Job or this clip is gone: nothing more is saved.
  const gone = useRef(false);
  // Asking whether to leave with edits that weren't saved, or with a Take under way.
  const [leaving, setLeaving] = useState<"stale" | "take" | null>(null);
  // The edits as last saved here or taken from elsewhere: unsaved edits are merged from them.
  const savedEdits = useRef(editsOf(initial));
  // Refusals in a row: after a merge has been refused once more, the next change from elsewhere is
  // waited for instead.
  const refusals = useRef(0);
  // Theirs, while the merge of the edits here onto it is being saved: taken as it is if that fails.
  const merging = useRef<AdvancedEdits | null>(null);
  // A change from elsewhere that came while a save was unanswered: taken once it is answered.
  const postponed = useRef<{ next: Candidate; source: SavedBy; parts: string[]; adopt?: string } | null>(null);
  // This render's handlers, for a save answered after later renders.
  const latest = useRef({ incoming: (_next: Candidate, _source: SavedBy, _parts: string[], _how: Taken, _adopt?: string) => {} });
  function save(change: CandidateChange) {
    const asked = taken.current;
    unanswered.current += 1;
    const send = async () => {
      let refused: Candidate | null = null;
      try {
        if (gone.current || asked !== taken.current) return;
        setSaving((n) => n + 1);
        setSaveError(null);
        try {
          const answer = await api.updateCandidate(job.id, initial.id, { ...change, revision: revision.current }, "advanced-edit");
          revision.current = answer.revision;
          savedEdits.current = change as AdvancedEdits;
          refusals.current = 0;
          merging.current = null;
          setCandidate(answer);
          setSaved(true);
        } catch (reason) {
          refused = staleCandidate(reason);
          if (refused) {
            refusals.current += 1;
          } else if (merging.current) {
            // The merge isn't a valid edit (a Transition's join gone, say): theirs stays.
            history.elsewhere(merging.current, (step) => step, false);
            savedEdits.current = merging.current;
            merging.current = null;
            setSaveError("Your latest change couldn't be applied on top of the one made elsewhere: showing that one.");
          } else {
            setSaveError(`Not saved: ${(reason as Error).message}`);
          }
        } finally {
          setSaving((n) => n - 1);
        }
      } finally {
        unanswered.current -= 1;
      }
      // What the refusal or a change that came meanwhile brings: the newest of them, said by who.
      const waiting = postponed.current;
      postponed.current = null;
      if (refused && refusals.current > 1) {
        stale.current = true;
        setSaveError("Not saved: changed elsewhere again (another tab or the agent)");
      } else if (refused) {
        const told = waiting && waiting.next.revision >= refused.revision ? waiting : null;
        latest.current.incoming(told?.next ?? refused, told?.source ?? "unknown", told?.parts ?? [], "refused", told?.adopt);
      } else if (waiting && unanswered.current === 0) {
        latest.current.incoming(waiting.next, waiting.source, waiting.parts, "elsewhere", waiting.adopt);
      } else if (waiting) {
        postponed.current = waiting;
      }
    };
    sending.current = sending.current.then(send);
    return sending.current;
  }
  // The history as it is saved and synced, and as the editor's hands reach it: locked while a Take is
  // under way (ADR 0018), so that every hand edit, undo and redo is refused at this one gate, while a
  // change from elsewhere still applies (`elsewhere`) and a Take still lands (`edited.set`).
  const edited = useEditHistory<AdvancedEdits>(editsOf(initial), save);
  const history = lockedWhile(edited, () => lockedForTake());
  const edits = history.value;
  // The edits as this render has them, for an answer that comes after later renders (a Template applied).
  const latestEdits = useRef(edits);
  latestEdits.current = edits;
  // The owner's Templates: the names the Inspector gives Template items.
  const templates = useTemplates();
  // The "Save as Template…" dialog open.
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Kept in step with other editors (ADR 0003): a change saved elsewhere is taken at once; the edits
  // waiting here are merged onto it and saved from it, mine winning where both changed the same item.
  const [notice, setNotice] = useState<Notice | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  // The Job was deleted, or this clip is gone: nothing more is saved.
  const [ended, setEnded] = useState<"deleted" | "removed" | null>(null);
  function end(how: "deleted" | "removed") {
    gone.current = true;
    setEnded(how);
  }
  // Where the Agent is at work (ADR 0029): a store outside this page's state, fed by the Agent's
  // events (below) and by the diff of each Revision it saves (`incoming`), read only by what draws it.
  const [presence] = useState(() => presenceStore());
  useEffect(() => () => presence.dispose(), [presence]);
  // A newer Revision: saved elsewhere, the one a save here was refused for (then all the edits here
  // are unsaved), or a Restore or a change of aspect asked for here. The edits here not yet saved are
  // merged onto it. With `adopt` (the Agent's Revision for a turn this editor started, ADR 0028), it is
  // taken as an undo step of that group instead: Undo takes it back.
  function incoming(next: Candidate, source: SavedBy, parts: string[], how: Taken, adopt?: string) {
    if (next.revision <= revision.current) return;
    if (unanswered.current > 0 && how === "elsewhere") {
      postponed.current = { next, source, parts, adopt };
      return;
    }
    const base = savedEdits.current;
    const theirs = editsOf(next);
    const rebase = (step: AdvancedEdits) => rebaseHistory([step], base, theirs)[0];
    taken.current += 1;
    revision.current = next.revision;
    savedEdits.current = theirs;
    stale.current = false;
    setCandidate(next);
    const unsaved = how === "refused" || history.waiting();
    const { merged, collisions } = unsaved ? mergeEdits(base, edits, theirs) : { merged: theirs, collisions: [] };
    merging.current = unsaved ? theirs : null;
    if (adopt) history.adopt(merged, adopt, unsaved);
    else history.elsewhere(merged, rebase, unsaved);
    setChanged(changedItems(edits, merged));
    // The Agent's Revisions, adopted here or not, show what they changed from the one before.
    if (source === "agent") {
      const touchedNow = touchedItems(base, theirs);
      presence.revised(touchedNow, touchedTarget(touchedNow, base, theirs));
    }
    if (how === "restored" || how === "reshaped") return;
    // The chat says what the Agent did; only a collision with the edits here needs a notice.
    if (adopt && !collisions.length) return;
    if (collisions.length) {
      const who = source === "unknown" ? "a change made elsewhere" : `${savedByLabel(source, null, "advanced-edit")}'s change`;
      setNotice({
        id: Date.now(),
        text: `Your changes to ${collidedParts(collisions)} replaced ${who}`,
        action: restoreButton("theirs", next.revision),
      });
    } else {
      setNotice({ id: Date.now(), text: changedText(source, parts, "advanced-edit"), action: restoreButton("before", next.revision) });
    }
  }
  latest.current = { incoming };

  // Saves the clip as it was at Revision `entry` of its Revision History, once the edits waiting
  // here are saved; answers why it couldn't, or null. Edits made meanwhile are merged onto it.
  async function restore(entry: number): Promise<string | null> {
    await history.flush();
    await sending.current;
    try {
      const answer = await api.restoreRevision(job.id, initial.id, entry, revision.current, "advanced-edit");
      setSaveError(null);
      latest.current.incoming(answer, "restore", [], "restored");
      return null;
    } catch (reason) {
      return staleCandidate(reason) ? "This clip changed meanwhile (another tab or the agent): look again, then restore." : (reason as Error).message;
    }
  }

  // The aspect picker's change (docs/adr/0022): the edits waiting here saved first, then the aspect
  // alone, whose Revision (the Candidate rescaled onto its new Canvas by the backend) is taken as a
  // Restore's is. Restoring the Revision before it, in the Revision History, undoes it.
  const [reshaping, setReshaping] = useState(false);
  async function pickAspect(aspect: Aspect) {
    if (reshaping || lockedForTake()) return;
    setReshaping(true);
    try {
      const answer = await changeAspect(candidate.aspect, aspect, {
        flush: async () => {
          await history.flush();
          await sending.current;
        },
        send: (chosen) => api.updateCandidate(job.id, initial.id, { aspect: chosen, revision: revision.current }, "advanced-edit"),
      });
      if (answer) {
        setSaveError(null);
        latest.current.incoming(answer, "advanced-edit", [], "reshaped");
      }
    } catch (reason) {
      const text = staleCandidate(reason)
        ? "This clip changed meanwhile (another tab or the agent): look again, then change its aspect."
        : `Couldn't change the aspect: ${(reason as Error).message}`;
      setNotice({ id: Date.now(), text });
    } finally {
      setReshaping(false);
    }
  }

  // The Agent's chat of this clip, in the Agent Thread open: one stream per editor, handed to the
  // Inspector's Agent tab with the Threads. The turns it says this editor started have their Revisions
  // adopted as undo steps (`onCandidate` below). A finished turn reorders the Threads, and titles a new one.
  const agentThreads = useAgentThreads(job.id, initial.id);
  const agentChat = useAgentStream(job.id, initial.id, agentThreads.active?.id ?? null);
  const { subscribe: heardAgent } = agentChat;
  const { refresh: relistThreads } = agentThreads;
  useEffect(() => heardAgent((event) => presence.heard(event)), [heardAgent, presence]);
  useEffect(() => heardAgent((event) => event.type === "turn_finished" && relistThreads()), [heardAgent, relistThreads]);
  // A turn's Revert or Restore (ADR 0028), once the edits waiting here are saved: a Restore, taken
  // as one, with a notice saying how it went.
  async function undoTurn(turn: AgentTurnView, how: AgentTurnUndo) {
    await history.flush();
    await sending.current;
    try {
      const answer = await api.undoAgentTurn(job.id, initial.id, turn.id, how, "advanced-edit");
      setSaveError(null);
      latest.current.incoming(answer, "restore", [], "restored");
      setNotice({ id: Date.now(), text: how === "revert" ? "Reverted the Agent's turn: the clip is as it was before it" : "Restored what the Agent's turn made" });
    } catch (reason) {
      setNotice({ id: Date.now(), text: `Couldn't ${how} the Agent's turn: ${(reason as Error).message}` });
    }
  }
  const undoTurnRef = useRef(undoTurn);
  undoTurnRef.current = undoTurn;
  // Stable, so that the chat's finished turns don't render again with each edit.
  const onUndoTurn = useCallback<UndoTurn>((turn, how) => undoTurnRef.current(turn, how), []);

  // A notice's Restore: of the state before Revision `revision` came in, or of theirs from it on.
  function restoreButton(which: "before" | "theirs", at: number) {
    async function press() {
      const entry = await entryToRestore(job.id, initial.id, which, at).catch(() => null);
      const failed = entry === null ? "That version isn't in the Revision History." : await restore(entry);
      setNotice({ id: Date.now(), text: failed ?? "Restored the clip as it was" });
    }
    return (
      <Button size="xs" onPress={() => void press()}>
        Restore
      </Button>
    );
  }
  useEffect(() => {
    if (!changed.size) return;
    const timer = setTimeout(() => setChanged(new Set()), CHANGED_MS);
    return () => clearTimeout(timer);
  }, [changed]);
  const { lost } = useCandidateEvents(job.id, {
    onReady: (candidates) => {
      const now = candidates.find((c) => c.id === initial.id);
      if (now) incoming(now, "unknown", [], "elsewhere");
      else end("removed");
    },
    onCandidate: (event) => {
      if (event.candidate.id !== initial.id) return;
      const adopt = adoptionGroup({ source: event.source, tab: event.tab, revision: event.candidate.revision }, agentChat.ownTurns);
      incoming(event.candidate, event.source, event.parts, "elsewhere", adopt ?? undefined);
    },
    onRemoved: (id) => id === initial.id && end("removed"),
    onDeleted: () => end("deleted"),
  });
  const draft: CandidateChange = { ...candidateDraft(candidate), ...edits };
  // Counted up to plan again while a media Segment's Media Words are being transcribed.
  const [replan, setReplan] = useState(0);
  // Planned again on a change of aspect too: the draft doesn't hold it, and a Candidate with nothing to
  // rescale comes back from it with the same draft, on a Canvas the old plan doesn't show.
  const { preview, error: previewError, planned: plannedDraft } = usePreviewPlan(job.id, candidate.id, heardDraft(draft, tracks), `${job.status} ${replan} ${candidate.aspect}`);
  // The plan's items with Audio Effects heard from their Effected copies, as they are made.
  useEffectedCopies(job.id, candidate.id, plannedDraft, preview?.plan ?? null);
  useEffectedVersion();
  useReplanWhilePending(preview?.words_status, setReplan);
  // The Canvas the Candidate is drawn on (its aspect's until its plan comes), which new items are
  // placed on and the inspector's fields hold positions to.
  const canvas = useCanvasOf(preview?.plan, candidate.aspect);
  // What is picked of the edits as they are now: an undo or a change from elsewhere may have taken
  // some of it away (a Cue, once the plan has none of its key), and nothing on a locked Track is picked.
  const pick = prunedCue(unlockedPick(prunedPick(pickState, edits), tracks.locked, edits), preview?.plan ?? null);
  useEffect(() => {
    if (pick !== pickState) setPickState(pick);
  }, [pick, pickState]);
  // The clip as saved, prepared when this editor opens and when a video is added to its Main Track
  // (placed or pasted) or has its Captions switch turned on: its Source Segments transcribed and
  // analysed, and its captioned videos' Media Words transcribed, in the render queue, so that its
  // preview shows their own captions.
  const savedVideos = [...new Set(candidate.segments.flatMap((segment) => (segment.media && segment.captions !== false ? [segment.media] : [])))].sort().join(" ");
  useEffect(() => {
    api.prepareCandidate(job.id, candidate.id).then(
      () => setReplan((n) => n + 1),
      () => {},
    );
  }, [job.id, candidate.id, savedVideos]);
  // Save sound as WAV: the item alone as heard, from the draft (the unsaved edits too, but not the
  // Track mutes, a listening aid), made by the backend while a notice says so, then handed to the
  // share sheet (where "Save to Files" is).
  const [savingSound, setSavingSound] = useState(false);
  async function saveSound(sound: ItemSound) {
    setSavingSound(true);
    setNotice({ id: Date.now(), text: `Making a WAV of ${sound.name}…`, busy: true });
    try {
      const { wav, disposition } = await api.saveSound(job.id, candidate.id, sound.kind, sound.id, draft);
      const name = attachmentName(disposition) ?? `${sound.name}.wav`;
      await shareFile(await blobFile(wav, name), name, "audio/wav");
      setNotice({ id: Date.now(), text: `Saved a WAV of ${sound.name}` });
    } catch (reason) {
      setNotice({ id: Date.now(), text: `Couldn't save a WAV of ${sound.name}: ${(reason as Error).message}` });
    } finally {
      setSavingSound(false);
    }
  }
  // Export: render this clip with an Export Preset, its edits saved first; the editor stays open
  // while it renders, and a notice offers the job page, where the Clip is downloaded.
  const [exportPresets, setExportPresets] = useState<ExportPresetList | null>(null);
  const [pickedExport, setPickedExport] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  useEffect(() => void api.listExportPresets().then(setExportPresets, () => {}), []);
  async function exportClip(exportPresetId?: string) {
    if (exportPresetId) setPickedExport(exportPresetId);
    setExporting(true);
    try {
      await history.flush();
      await api.render(job.id, [initial.id], exportPresetId);
      const name = exportPresets?.presets.find((preset) => preset.id === exportPresetId)?.name;
      setNotice({
        id: Date.now(),
        text: name ? `Rendering this clip with ${name}` : "Rendering this clip",
        action: (
          <Button size="xs" onPress={() => void (job.project ? history.flush().then(() => leaveTo(`/projects/${job.id}/clips`)) : close())}>
            View clip
          </Button>
        ),
      });
    } catch (reason) {
      setNotice({ id: Date.now(), text: `Not queued: ${(reason as Error).message}` });
    } finally {
      setExporting(false);
    }
  }
  // The plan as the player draws it, the hidden Tracks left out, its Segments, Overlays, Adjustment
  // Layers and the Candidate in their Grades as edited (a dial drag shows before its plan comes), and
  // their Video Effects as edited too. An audition (none on a phone, whose cards are tapped) would be
  // drawn as a tap gives it.
  const looked = audition === null ? edits : (relook({ edits, pick }, { look: audition })?.edits ?? edits);
  const graded = effectAudition === null || pick === null ? looked : (addVideoEffect({ edits: looked, pick }, effectAudition)?.edits ?? looked);
  const framed = effectAudition !== null && pick === null && !isKey(effectAudition) ? effectAudition : null;
  const videoEffectKinds = useVideoEffects();
  const shown = useMemo(() => {
    if (!preview) return preview;
    const plan = draftVideoEffects(
      draftGrades(shownPlan(preview.plan, tracks), graded.segments, graded.overlays, graded.grade, graded.adjustment_layers),
      graded.segments,
      graded.overlays,
      videoEffectKinds,
      graded.adjustment_layers,
    );
    return { ...preview, plan: framed ? auditionedPlan(plan, videoEffectOf(framed)) : plan };
  }, [preview, tracks, graded.segments, graded.overlays, graded.grade, graded.adjustment_layers, videoEffectKinds, framed]);
  const playback = useMemo(() => new Playback(), []);
  // The player's checks of a Grade: the before view, held; and Compare render of the draft, cleared
  // on any playhead move or edit.
  const checks = usePlayerChecks(playback, JSON.stringify(draft));
  // The take flow (takeFlow.ts): a Take recorded from the playhead, landed as a Music Clip marked
  // Speech, on the phone's microphone (nativeTake.ts); null where it can't record. What it lands and
  // tells goes through `takeLatest`, this render's, as the upload answers after later ones.
  const takeLatest = useRef({
    upload: library.upload,
    added: library.added,
    land: (_take: LandedTake): number | null => null,
    tell: (_text: string) => {},
    atEnd: (): boolean => false,
  });
  // The recording settings beside the mic button (recordingSettings.ts): "Hear the Clip", and a test
  // meter that doesn't open while a Take holds the microphone.
  const [{ take, takeSettings }] = useState(() => {
    if (!nativeCanRecord()) return { take: null, takeSettings: null };
    let flow: TakeFlow | null = null;
    const settings = nativeSettings(() => !!flow && holdsMicrophone(flow.state));
    flow = new TakeFlow({
      open: (capped) => settings.openTake(capped),
      playback,
      silence: holdSound,
      hearClip: () => settings.hearClip,
      upload: (file) => takeLatest.current.upload(file),
      write: writeTake,
      land: (landed) => takeLatest.current.land(landed),
      tell: (text) => takeLatest.current.tell(text),
      // Save WAV of a Take waiting after its upload failed: handed to the share sheet.
      save: saveTake,
      atEnd: () => takeLatest.current.atEnd(),
    });
    return { take: flow, takeSettings: settings };
  });
  useEffect(() => () => take?.dispose(), [take]);
  // The Narrate tab's flow (narrate.ts): a script read aloud by the backend, landed as a Take lands,
  // through `takeLatest` (this render's), at the start fixed when Generate was pressed. Here, not in
  // the tab, so that closing the sheet still lands it.
  const [narrateFlow] = useState(
    () =>
      new NarrateFlow({
        start: api.startNarration,
        listen: listenNarration,
        cancel: api.cancelNarration,
        playhead: () => playback.time,
        land: (landed) => takeLatest.current.land(landed),
        added: (item) => takeLatest.current.added(item),
        tell: (text) => takeLatest.current.tell(text),
      }),
  );
  useEffect(() => () => narrateFlow.dispose(), [narrateFlow]);
  const readTake = () => take?.state ?? TAKE_IDLE;
  const takeState = useSyncExternalStore(take?.subscribe ?? noSubscription, readTake, readTake);
  const recordingTake = takeRecording(takeState);
  // Whether a hand edit is refused now, as a Take is under way: the owner is told.
  function lockedForTake() {
    if (!take || !locksEditing(take.state)) return false;
    tellOnce(TAKE_LOCKED);
    return true;
  }
  // A Template (or with null, "No Template") applied from the Templates sheet: once the edits waiting
  // here are saved, the server's dry run for this clip is put in as one draft change, one step of
  // undo, saved like any edit; its notices in a toast.
  async function applyTemplate(template: TemplateInfo | null) {
    if (lockedForTake()) return;
    await history.flush();
    await sending.current;
    const applied = await appliedTo(job.id, initial.id, template?.id ?? null);
    history.set(withApplied(latestEdits.current, applied.edits));
    setNotice({ id: Date.now(), text: appliedNotice(template?.name ?? null, applied.notices) });
    setSheet(null);
  }
  const fetchCompare = (at: number, signal: AbortSignal) => api.compareFrame(job.id, candidate.id, { at, draft }, signal);
  const magnetic = useMagnetic();
  // The Main Track as planned (snapped to Words, overlapping at Transitions) once the plan has the
  // draft's Segments, else as drafted; and as played, one Segment at a time. Everything placed on
  // the Main Track goes by these, as the playhead does (docs/adr/0002-segments-and-timeline-time.md).
  const planned = preview?.plan.segments ?? [];
  // As drafted, it overlaps at Transitions too, so that a Detach before the plan catches up covers them.
  const track: PlayedSegment[] = planned.length > 1 && planned.length === edits.segments.length ? planned : playedFrom(edits.segments, edits.transitions);
  const played = playable(track);
  // Heard as the plan is, the muted Tracks silent (Track mute, a listening aid).
  playback.setSegments(heardTrack(played, tracks));
  const duration = playback.duration;
  // The Clip's frame rate, the Source's, which the playhead steps by.
  const fps = preview?.plan.fps || DEFAULT_FPS;
  // The playhead at the Clip's end (where End puts it), where the mic button is off.
  const atEnd = usePlayback(playback, (time, p) => atClipEnd(time, p.duration, fps));
  // The picked Text Layer or hook the Narrate tab reads from and lands at the start of; Generate is off
  // when that start (else the playhead) is at the Clip's end.
  const narrated = narratedTitle(edits, pick);
  const narrateAtEnd = narrated ? atClipEnd(narrated.start, duration, fps) : atEnd;
  // The Loop Region the marks make, clamped inside the Clip as it is now; played while Loop is on.
  const region = useMemo(() => loopRegion(marks, { fps, duration }), [marks, fps, duration]);
  // A Take rolls from the playhead whatever the Loop: it is set again once the Take stops.
  useEffect(() => playback.setLoop(looping && !recordingTake ? region : null), [playback, looping, region, recordingTake]);
  const sourceLength = job.source?.metadata.duration ?? Infinity;
  const longest = longestClip(job.options.max_secs);
  // A Speed's steps, from the slider, the chips or the field, each made from where its group began.
  const [speedGesture] = useState(gestureSpeed);
  // The Main Track when the drag under way began, by its gesture.
  const dragOrigin = useRef<(SegmentDrag & { group: string }) | null>(null);
  // The Timeline's Zoom to fit, and its zoom in (1) or out (-1) about the playhead, for the commands.
  const fitTimeline = useRef<() => void>(null);
  const zoomTimeline = useRef<(direction: 1 | -1) => void>(null);

  function change(next: Partial<AdvancedEdits>, group?: string) {
    history.set({ ...edits, ...next }, group);
  }
  function select(next: Pick) {
    setPickState((old) => (samePick(old, next) ? old : next));
  }
  // An item added: picked, and the sheet closed (or, for a text, its fields opened to type in).
  function added(next: Pick, fields = false) {
    select(next);
    setSheet(fields ? "inspector" : null);
  }
  const replaced = <T extends { id: string }>(items: T[], item: T) => items.map((old) => (old.id === item.id ? item : old));
  // Whether `kind`'s Track is locked, which refuses what is added to it: the owner is told.
  function refused(kind: TrackKind): boolean {
    if (!tracks.locked.includes(kind)) return false;
    setNotice({ id: Date.now(), text: `The ${TRACKS[kind].label} Track is locked.` });
    return true;
  }
  // The captions, or a Cue, put where its Grips on the preview leave it: one `group` a gesture.
  function placeCaptions(target: Pick, place: Place, group: string) {
    const outcome = placedCaptions({ edits, plan: preview?.plan ?? null, locked: tracks.locked }, target, place);
    if (outcome) history.set(outcome.edits, group);
    else refused("captions");
  }
  function toggleTrack(control: TrackControl, kind: TrackKind) {
    setTracks((old) => toggledTrack(old, control, kind));
  }

  function addText(made: UntimedTextLayer, at = playback.time) {
    if (refused("text")) return;
    const layer = newTextLayer(made, at, duration);
    change({ text_layers: [...edits.text_layers, layer] });
    added(picked({ kind: "text", id: layer.id }), true);
  }
  // A Shape of `kind` at the playhead.
  function addNewShape(kind: ShapeKind, at = playback.time) {
    if (refused("shape")) return;
    const outcome = addShape(scene, kind, at, duration);
    history.set(outcome.edits);
    added(outcome.pick);
  }
  // An Adjustment Layer with `look` at `at` (the Filters sheet's Add as layer, ADR 0013).
  function addAdjustment(look: string, at: number) {
    if (refused("adjust")) return;
    const outcome = addAdjustmentLayer(scene, look, at);
    if (!outcome) return;
    history.set(outcome.edits);
    added(outcome.pick);
  }
  function addMusic(item: MediaItem, at = playback.time) {
    if (refused("music")) return;
    const clip = newMusicClip(item, at, duration);
    change({ music: [...edits.music, clip] });
    added(picked({ kind: "music", id: clip.id }));
  }
  // An Overlay of `item` at `at`: over the Main Track, or `behind` it on the Behind Track (ADR 0015).
  function addOverlay(item: MediaItem, at = playback.time, behind = false) {
    if (refused(behind ? "behind" : "overlay")) return;
    const overlay = newOverlay(item, at, duration, canvas, behind);
    change({ overlays: [...edits.overlays, overlay] });
    added(picked({ kind: "overlay", id: overlay.id }));
  }
  // A Segment at `place`: by default after the one at the playhead.
  function addSegment(segment: ClipSegment, place = placeAfter(played, playback.time)) {
    if (refused("video")) return;
    const outcome = insertSegment(scene, segment, place);
    history.set(outcome.edits);
    added(outcome.pick);
  }
  function moveSegment(id: string, moved: { start: number; end: number; edge: "move" | "start" | "end" }, group: string) {
    if (dragOrigin.current?.group !== group) dragOrigin.current = { group, edits, shown: played, planned: track };
    const lengthOf = (segment: ClipSegment) => (segment.media ? (mediaById.get(segment.media)?.duration ?? segment.end) : sourceLength);
    const outcome = dragSegment(scene, dragOrigin.current, id, moved, lengthOf, longest);
    history.set(outcome.edits, group);
    // Told once while the drag cuts the same layers out, not at every step.
    const text = outcome.notice;
    if (text) setNotice((old) => (old?.text === text ? old : { id: Date.now(), text }));
  }
  // The Transition at the join after Segment `after`: set to `kind` (its length and sound kept).
  function setTransition(after: string, kind: TransitionKind) {
    if (refused("video")) return;
    const old = edits.transitions.find((transition) => transition.after === after);
    const next = { ...old, after, kind, secs: old?.secs ?? TRANSITION_DEFAULT_SECS };
    change({ transitions: [...edits.transitions.filter((transition) => transition.after !== after), next] });
    select({ kind: "join", after });
  }
  function updateTransition(transition: Transition, group?: string) {
    change({ transitions: edits.transitions.map((old) => (old.after === transition.after ? transition : old)) }, group);
  }
  const joinedAfter = pick?.kind === "join" ? pick.after : null;
  const joinedTransition = edits.transitions.find((transition) => transition.after === joinedAfter) ?? null;
  // Every join's Transitions at once (one step of undo), refused on a locked Video Track.
  function setAllTransitions(transitions: Transition[]) {
    if (!refused("video")) change({ transitions });
  }
  const transitionPanel = (
    <TransitionPanel
      kinds
      joined={joinedAfter !== null}
      cuts={edits.segments.length > 1}
      any={edits.transitions.length > 0}
      locked={tracks.locked.includes("video")}
      transition={joinedTransition}
      // The picked join's, else the one nearest the playhead's, which becomes the Pick.
      onPick={(kind) => {
        const after = cardTarget(pick, edits.segments, played, playback.time);
        if (after) setTransition(after, kind);
      }}
      // The same join, a kind unlike its neighbours'.
      onRandom={() => {
        const after = cardTarget(pick, edits.segments, played, playback.time);
        if (after) setTransition(after, randomCardKind(edits.transitions, edits.segments, after));
      }}
      onChange={updateTransition}
      onRemove={() => change({ transitions: edits.transitions.filter((transition) => transition.after !== joinedAfter) })}
      onApplyAll={() => joinedTransition && setAllTransitions(appliedToAll(joinedTransition, edits.segments))}
      onRandomiseAll={() => joinedTransition && setAllTransitions(randomisedTransitions(joinedTransition, edits.segments))}
      onRemoveAll={() => setAllTransitions([])}
    />
  );
  const updateText = (layer: TextLayer, group?: string) => change({ text_layers: replaced(edits.text_layers, layer) }, group);
  const updateShape = (shape: Shape, group?: string) => change({ shapes: replaced(edits.shapes, shape) }, group);
  const updateAdjustment = (layer: AdjustmentLayer, group?: string) => change({ adjustment_layers: replaced(edits.adjustment_layers ?? [], layer) }, group);
  // Moved or trimmed, on the Timeline or in the inspector: its fades kept within it.
  const updateMusic = (clip: MusicClip, group?: string) => history.set(changeMusic({ edits, pick }, clip).edits, group);
  const updateOverlay = (overlay: Overlay, group?: string) => change({ overlays: replaced(edits.overlays, overlay) }, group);
  const updateSegment = (segment: ClipSegment, group?: string) => change({ segments: replaced(edits.segments, segment) }, group);
  // A video's language set for every Job (null: each Job's): its Media Words in it are then
  // transcribed for this clip, as saved, and the plan asked for again.
  const setMediaLanguage = (item: MediaItem, language: string | null) =>
    library.setLanguage(item, language).then(() =>
      api.prepareCandidate(job.id, candidate.id).then(
        () => setReplan((n) => n + 1),
        () => setReplan((n) => n + 1),
      ),
    );
  // A notice told once while the change that makes it keeps coming (a drag), not at every step.
  const tellOnce = (text: string) => setNotice((old) => (old?.text === text ? old : { id: Date.now(), text }));
  // A Segment's, video Overlay's or Music Clip's Speed set from the inspector: one change of `group`, its ripple included.
  function setItemSpeed(item: SpeedRef, speed: number, group: string) {
    const timed =
      item.kind === "overlay" ? edits.overlays.find((other) => other.id === item.id) : item.kind === "music" ? edits.music.find((other) => other.id === item.id) : undefined;
    // How far its file goes: its item's length, or the Source's for a Music Clip of the Source.
    const video = !timed ? undefined : timed.media ? (mediaById.get(timed.media)?.duration ?? undefined) : sourceLength;
    const outcome = speedGesture(scene, item, speed, group, { longest, video });
    if (!outcome) return;
    if (outcome.edits !== edits) history.set(outcome.edits, group);
    if (outcome.notice) tellOnce(outcome.notice);
  }
  // A Keyframe edit's outcome: its edits as one change (of `group`), or, refused (a 101st Keyframe), why.
  function applyKeyed(outcome: Outcome | null, group?: string) {
    if (outcome?.notice) tellOnce(outcome.notice);
    else if (outcome) history.set(outcome.edits, group);
  }
  // An action's outcome: its edits as one change, what it picks, and what it tells.
  function apply(outcome: Outcome) {
    if (outcome.edits !== edits) history.set(outcome.edits);
    select(outcome.pick);
    if (outcome.notice) setNotice({ id: Date.now(), text: outcome.notice });
  }
  // A Take or a Narration landed: its Music Clip added (one step of undo) and Picked; the take flow puts
  // the playhead at its start. Refused, like any addition, on a locked Music Track: the item stays in
  // the library.
  takeLatest.current = {
    upload: library.upload,
    added: library.added,
    // Past the editing lock, which holds until it has landed. Refused, the Take waits, uploaded, for Try again.
    land: (landed) => {
      if (refused("music")) return null;
      const outcome = landTake({ edits }, landed);
      const clip = outcome.edits.music.find((music) => music.id === outcome.id);
      if (!clip) return null;
      edited.set(outcome.edits);
      select(outcome.pick);
      return clip.start;
    },
    tell: (text) => setNotice({ id: Date.now(), text }),
    atEnd: () => atClipEnd(playback.time, playback.duration, fps),
  };
  const scene = { edits, pick, played, duration, gap: (time: number) => wordGap(job.transcript?.words ?? [], time), magnetic, locked: tracks.locked, join, canvas };
  // The captions' look, from the inspector's Caption Style panel and Preset bar: each change a step of undo.
  const presets = usePresets();
  const captionStyle =
    presets.presets &&
    styleControls(
      presets.presets,
      edits,
      (look, group) => {
        const outcome = restyleCaptions(scene, look);
        if (outcome) history.set(outcome.edits, group);
        else refused("captions");
      },
      presets.setPresets,
    );
  // The Clipboard, across Candidates and Jobs while the app is open.
  const here = { job: job.id, candidate: initial.id };
  // The Job's other Candidates, which a message to the Agent can reference.
  const others = useMemo(() => job.candidates?.filter((each) => each.id !== initial.id) ?? [], [job.candidates, initial.id]);
  const clipboard = useClipboard();
  const clip = {
    copy() {
      const copied = copy(scene, here);
      if (copied) setClipboard(copied);
    },
    cut() {
      const done = cut(scene, here);
      if (!done) return;
      setClipboard(done.clipboard);
      apply(done.outcome);
    },
  };
  const pasteHere = clipboard && (() => apply(paste(scene, clipboard, playback.time, here, job.transcript?.words ?? [])));
  const actions = itemActions(scene, () => playback.time, apply, clip);
  // A picked Cue's actions (cueEdits.ts): in the plan's Words, each one change, a field's run one of its group.
  const cueScene = { edits, plan: preview?.plan ?? null, words: preview?.words, locked: tracks.locked };
  function applyCue(outcome: Outcome, group?: string) {
    if (outcome.edits !== edits) history.set(outcome.edits, group);
    select(outcome.pick);
  }
  const splits = pick?.kind === "cue" ? cueSplitter(cueScene, pick.key, () => playback.time, apply) : splitter(scene, () => playback.time, apply);
  const freezes = freezer(scene, () => playback.time, apply, { longest });
  // Detach and Reattach (GLOSSARY.md), from the inspector.
  const detaching = detacher(scene, track, (media) => mediaById.get(media)?.has_audio === true, apply);
  // A Segment's, video Overlay's or Music Clip's Reverse turned on or off (the inspector's switch): one change.
  function setItemReverse(item: SpeedRef, reverse: boolean) {
    const outcome = setReverse(scene, item, reverse);
    if (outcome) history.set(outcome.edits);
  }
  // The one picked Segment, video Overlay or Music Clip, which the Reverse command reverses.
  const reversed = reversible(scene, (media) => mediaById.get(media)?.kind === "video");
  // The one picked Segment, video Overlay or Music Clip, whose Speed sheet the toolbar opens.
  const speedSheet = speedSheetItem(scene, (media) => mediaById.get(media)?.kind === "video");
  // The toolbar's Mute of the Pick; and the one picked item's Save sound as WAV in its sheet.
  const muting = muter(scene, (media) => mediaById.get(media)?.has_audio === true, apply);
  const savable = sheetSound(pick, edits, mediaById, true);
  // The Retimed copy the preview plays a Segment, Overlay or Music Clip from, as the plan has it (retimedCopy.ts).
  function copyOf(item: SpeedRef): RetimedAsk | null {
    const plan = preview?.plan;
    if (item.kind === "segment") {
      const shownSegment = plan?.segments.find((segment) => segment.id === item.id);
      const range = shownSegment && segmentCopy(shownSegment);
      if (!range) return null;
      return shownSegment.media ? { media: shownSegment.media, range } : { job: job.id, range };
    }
    if (item.kind === "music") {
      const heard = plan?.audio.find((sound) => sound.id === item.id);
      return heard ? soundAsk(heard, job.id) : null;
    }
    const event = plan?.overlays.find((overlay) => overlay.id === item.id);
    const range = event && !event.image ? eventCopy(event) : null;
    return event && range ? { media: event.media, range } : null;
  }
  // A Freeze frame's Duration typed in: one change, its ripple included.
  function setFreezeHold(id: string, hold: number) {
    const outcome = setHold(scene, id, hold, { longest });
    if (!outcome) return;
    history.set(outcome.edits);
    if (outcome.notice) setNotice({ id: Date.now(), text: outcome.notice });
  }
  // The picked Text Layers, Shapes, Music Clips and Overlays moved `delta` seconds, together.
  function moveLayers(delta: number, group: string) {
    const moved = move(scene, delta);
    if (moved) history.set(moved.edits, group);
  }
  // The preview full screen, or back.
  function setFullscreen(on: boolean) {
    setFullscreenOn(on);
    if (on) setSheet(null);
  }
  // Loop on or off; turned on with no marks, it marks the whole Clip.
  function toggleLoop() {
    if (!looping && !region) setMarks({ in: 0, out: duration });
    setLooping(!looping);
  }
  // In or Out marked at the playhead, on its frame.
  function mark(which: keyof LoopMarks) {
    setMarks(ordered({ ...marks, [which]: onFrame(playback.time, fps) }));
  }
  const points = editPoints(edits, played, { duration, hidden: tracks.hidden });
  // The one item picked that can have Keyframes: the ruler's diamonds work on it.
  const plan = preview?.plan ?? null;
  const keyedRef = usePickedKeyed({ edits, pick, plan }, playback);
  const keyed = keyedRef && keyedItem(edits, keyedRef, track, plan);
  const keyframes =
    keyedRef && keyed
      ? {
          toggle: () => {
            const outcome = toggleItemKey({ ...scene, track, plan }, keyedRef, activeKey(keyRows(edits, keyedRef, mediaById), keyed.keys, touched), playback.time);
            if (!outcome) return false;
            applyKeyed(outcome);
          },
          around: (time: number, direction: -1 | 1) => keyAround(keyed, time, direction),
        }
      : null;
  // A ruler diamond's drag, which holds this `moveKeys` from when it was grabbed: each move from the
  // edits as they were then, one change of its gesture once it has moved a Keyframe (so that a drag
  // back to where it began puts them back, and a drag that moves none leaves no step of undo).
  let keysMoved = false;
  const moveKeys = (from: number, to: number, group: string) => {
    const moved = keyedRef && moveItemKeys({ ...scene, track, plan }, keyedRef, from, to, fps);
    if (!moved || (!keysMoved && moved.edits === edits)) return;
    keysMoved = true;
    history.set(moved.edits, group);
  };
  // What the web's keys and the buttons that do the same do (commands.ts): here, the buttons'.
  const commands = commandsOf(history, playback, actions, {
    pickAll: () => select(pickAll(edits)),
    pickNone: () => select(null),
    paste: pasteHere,
    move: itemsOf(pick).some((item) => item.kind !== "segment") ? moveLayers : null,
    split: splits.split,
    removeCue:
      pick?.kind === "cue"
        ? () => {
            const outcome = deleteCue(cueScene, pick.key);
            if (!outcome) return false;
            apply(outcome);
          }
        : null,
    freeze: () => (freezes.canFreeze(playback.time) ? freezes.freeze() : false),
    reverse: () => {
      if (!reversed) return false;
      const items: { id: string; reverse?: boolean }[] = edits[LISTS[reversed.kind]];
      setItemReverse(reversed, !items.find((item) => item.id === reversed.id)?.reverse);
    },
    mute: () => {
      const outcome = toggleMute(scene, (media) => mediaById.get(media)?.has_audio === true);
      if (!outcome) return false;
      apply(outcome);
    },
    fit: () => fitTimeline.current?.(),
    zoom: (direction) => zoomTimeline.current?.(direction),
    // A phone has no keyboard shortcuts, nor the desktop's Workspace panels.
    shortcuts: () => {},
    editPoints: points,
    markIn: () => mark("in"),
    markOut: () => mark("out"),
    loop: toggleLoop,
    clearMarks: () => {
      setMarks(NO_MARKS);
      setLooping(false);
    },
    fps,
    setFullscreen,
    toggleAssets: () => {},
    toggleInspector: () => {},
    keyframes,
    take: take && { state: () => take.state, press: () => void take.press(), cancel: () => take.cancel(), refused: () => tellOnce(TAKE_LOCKED) },
  });

  async function close() {
    await history.flush();
    // Leaving drops the edits a refused save held, or a Take under way: only once the owner says so.
    if (stale.current) setLeaving("stale");
    else if (take && asksBeforeLeaving(take.state)) setLeaving("take");
    else leave();
  }

  function leave() {
    // A Project has no Job page to go back to: its list is where it was opened from.
    leaveTo(job.project ? "/projects" : `/jobs/${job.id}?candidate=${candidate.id}`);
  }

  // Android's back: out of full screen, else back to the Job (a sheet open closes itself first).
  const onBack = useRef<() => boolean>(() => false);
  onBack.current = () => {
    if (fullscreen) setFullscreen(false);
    else void close();
    return true;
  };
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => onBack.current());
    return () => subscription.remove();
  }, []);

  // Whether the Text Layer, Shape or Overlay `id` is one of several picked on the frame, which move with it.
  const placedTogether = (kind: PlacedKind, id: string) => isPicked(pick, kind, id) && itemsOf(pick).filter((item) => isPlaced(item.kind)).length > 1;
  function moveOnFrame(dx: number, dy: number, group: string) {
    const moved = nudge(scene, dx, dy);
    if (moved) history.set(moved.edits, group);
  }

  // The Overlays on the preview (the Behind ones too, ADR 0015), picked and transformed there; on a
  // locked Track (the Overlay Track, or the Behind Track), only drawn. One of several picked moves
  // them all. A keyed one is held where it is at the playhead, and its keyed fields are written
  // there as Keyframes (auto-key, ADR 0008).
  const overlayControls: StageControls["overlays"] =
    tracks.locked.includes("overlay") && tracks.locked.includes("behind")
      ? undefined
      : {
          transformOf: (id, time) => {
            const overlay = edits.overlays.find((other) => other.id === id);
            if (!overlay || tracks.locked.includes(trackOf("overlay", overlay))) return undefined;
            return heldTransform(overlay.transform, overlay.keys, overlay, time, canvas);
          },
          onTransform: (id, transform, group, time) => {
            const overlay = edits.overlays.find((other) => other.id === id);
            if (!overlay) return;
            const old = heldTransform(overlay.transform, overlay.keys, overlay, time, canvas);
            if (placedTogether("overlay", id)) moveOnFrame(transform.x - old.x, transform.y - old.y, group);
            else applyKeyed(writeItemTransform(scene, { kind: "overlay", id }, transform, time, old), group);
          },
          cropOf: (id) => edits.overlays.find((overlay) => overlay.id === id)?.crop,
          onCrop: (id, crop, transform, group) => {
            const overlay = edits.overlays.find((other) => other.id === id);
            if (!overlay) return;
            const cropped = { ...scene, edits: { ...edits, overlays: replaced(edits.overlays, { ...overlay, crop }) } };
            const held = heldTransform(overlay.transform, overlay.keys, overlay, playback.time, canvas);
            applyKeyed(writeItemTransform(cropped, { kind: "overlay", id }, transform, playback.time, held), group);
          },
        };
  // The Text Layers on the preview, moved, scaled and turned there; on a locked Track, only drawn.
  // One of several picked moves them all. A keyed one is held where it is at the playhead, and its
  // keyed fields are written there as Keyframes (auto-key), as an Overlay's are.
  const textControls: StageControls["texts"] = tracks.locked.includes("text")
    ? undefined
    : {
        transformOf: (id, time) => {
          const layer = edits.text_layers.find((other) => other.id === id);
          return layer && heldTransform(layer.transform, layer.keys, layer, time, canvas);
        },
        onTransform: (id, transform, group, time) => {
          const layer = edits.text_layers.find((other) => other.id === id);
          if (!layer) return;
          const old = heldTransform(layer.transform, layer.keys, layer, time, canvas);
          if (placedTogether("text", id)) moveOnFrame(transform.x - old.x, transform.y - old.y, group);
          else applyKeyed(writeItemTransform(scene, { kind: "text", id }, transform, time, old), group);
        },
        // Its box Grips: its wrap width or fixed height, its words rewrapped by the next plan.
        onBox: (id, edge, length, group) => {
          const layer = edits.text_layers.find((other) => other.id === id);
          if (layer) updateText({ ...layer, style: boxStyle(layer.style, edge, length) }, group);
        },
      };
  // The Shapes on the preview, moved, scaled and turned there as Text Layers are; on a locked Track,
  // only drawn. Their edges (a line's or an arrow's ends) set their Shape Style's size, with the
  // Transform that keeps the other edge or end in place, auto-keyed: one change.
  const shapeControls: StageControls["shapes"] = tracks.locked.includes("shape")
    ? undefined
    : {
        transformOf: (id, time) => {
          const shape = edits.shapes.find((other) => other.id === id);
          return shape && heldTransform(shape.transform, shape.keys, shape, time, canvas);
        },
        onTransform: (id, transform, group, time) => {
          const shape = edits.shapes.find((other) => other.id === id);
          if (!shape) return;
          const old = heldTransform(shape.transform, shape.keys, shape, time, canvas);
          if (placedTogether("shape", id)) moveOnFrame(transform.x - old.x, transform.y - old.y, group);
          else applyKeyed(writeItemTransform(scene, { kind: "shape", id }, transform, time, old), group);
        },
        onResize: (id, box, transform, group, time) => {
          const shape = edits.shapes.find((other) => other.id === id);
          if (shape) applyKeyed(resizeShape(scene, id, box, transform, time, heldTransform(shape.transform, shape.keys, shape, time, canvas)), group);
        },
      };
  // What the inspector's ‹ ◆ › edit in: each Keyframe edit one change, a drag one gesture.
  const keying: Keying = {
    edits,
    pick,
    locked: tracks.locked,
    track,
    plan,
    canvas,
    playback,
    onEdits: (next, group) => history.set(next, group),
    touched,
    onTouch: setTouched,
    onNotice: tellOnce,
  };
  // A video Segment keyed in its Framing's Transform, or a Manual Scene in its override's: held on
  // the stage where it is at the playhead, and its keyed fields written there as Keyframes, as a
  // keyed Overlay's are (a Manual Scene's in seconds from its Scene's start).
  const keyedPicture = (ref: KeyedRef) => {
    const item = keyedItem(edits, ref, track, plan);
    const transform = item?.transform;
    if (!item || !transform || !PICTURE_KEYS.some((prop) => item.keys[prop]?.length)) return null;
    return { ref, transform, held: (time: number) => heldTransform(transform, item.keys, item, time, canvas) };
  };
  // The picture behind the Overlays, the Segment under the playhead: picked there (its Video Track
  // unlocked), and transformed when it is a video's or a Manual Scene's (docs/adr/0007).
  const pictureAt: StageControls["pictureAt"] =
    tracks.locked.includes("video") || !plan
      ? undefined
      : (segment, at) => {
          const source = pictureSource(edits, plan, segment, at);
          if (!source) return null;
          const ref: KeyedRef | null = source.kind === "media" ? { kind: "segment", id: source.segment } : source.kind === "manual" ? sceneRef(source.scene) : null;
          const keyedNow = ref && keyedPicture(ref);
          const written = (next: AdvancedEdits, transform: Transform, group: string) => {
            if (keyedNow) applyKeyed(writeItemTransform({ ...scene, edits: next, track, plan }, keyedNow.ref, transform, playback.time, keyedNow.held(playback.time)), group);
          };
          return {
            picked: isPicked(pick, "segment", source.segment),
            onPick: (toggle) => select(clicked(pick, { kind: "segment", id: source.segment }, toggle || picking)),
            transform: source.kind === "auto" ? null : keyedNow ? keyedNow.held(playback.time) : source.transform,
            onTransform: (transform, group) => (keyedNow ? written(edits, transform, group) : history.set(withPictureTransform(edits, plan, source, transform), group)),
            crop: pictureCrop(edits, plan, source),
            onCrop: (crop, transform, group) =>
              keyedNow ? written(withPictureCrop(edits, plan, source, crop, keyedNow.transform), transform, group) : history.set(withPictureCrop(edits, plan, source, crop, transform), group),
          };
        };
  // The inspector's Crop for a Segment's or an Overlay's picture: the playhead put on it if it isn't,
  // the inspector's or the Transform sheet closed, and Crop mode opened on the stage. None where the
  // stage can't crop it (its Track locked, full screen).
  const cropMode = (kind: "segment" | "overlay", id: string): (() => void) | undefined => {
    if (fullscreen || !plan || tracks.locked.includes(kind === "overlay" ? "overlay" : "video")) return undefined;
    return () => {
      const overlay = kind === "overlay" ? edits.overlays.find((other) => other.id === id) : undefined;
      const at = edits.segments.findIndex((segment) => segment.id === id);
      const range = overlay ? { start: overlay.start, end: overlay.start + overlay.secs } : (plan.segments[at] ?? (at === 0 ? { start: 0, end: duration } : null));
      if (range && (playback.time < range.start || playback.time >= range.end)) playback.seek((range.start + range.end) / 2);
      setSheet((open) => (open === "inspector" || open === "transform" ? null : open));
      setCropAsked((count) => count + 1);
    };
  };
  const source = job.source!;
  const fullscreenButton = (
    <Button variant="ghost" size="icon" onPress={commands[fullscreen ? "fullscreen-exit" : "fullscreen"]} accessibilityLabel={fullscreen ? "Leave full screen" : "Full screen"}>
      {fullscreen ? <Minimize size={18} color={t.muted} /> : <Maximize size={18} color={t.muted} />}
    </Button>
  );
  const compareButton = <CompareButton playback={playback} compare={checks.compare} state={checks.state} fetch={fetchCompare} />;
  const player = (
    <ShowOriginal on={checks.original}>
      <ClipPreview
        src={mediaUrl(job.id, source.preview ?? source.video)}
        jobId={job.id}
        preview={shown}
        aspect={candidate.aspect}
        blank={tracks.hidden.includes("video")}
        fonts={fonts}
        playback={playback}
        // Full screen, nothing on the stage is picked, moved or retyped: it is watched.
        stage={
          fullscreen
            ? undefined
            : {
                selected: stageIdsOf(pick),
                onSelect: (id, toggle) => {
                  const item = stageItem(id);
                  select("id" in item ? clicked(pick, item, toggle || picking) : item);
                },
                onPlace: (id, place, group) =>
                  id === "hook" ? change({ style_overrides: placedOverrides(edits.style_overrides, "hook", place, canvas) }, group) : placeCaptions({ kind: "captions" }, place, group),
                // A Cue moved or scaled on its own: its Cue Edit.
                cues: { onPlace: (key, place, group) => placeCaptions({ kind: "cue", key }, place, group) },
                retype: {
                  textOf: (id) => (id === "hook" ? edits.hook_text : edits.hook_kicker),
                  onText: (id, text) => {
                    if (id === "hook") change({ hook_text: text });
                    else if (id === "kicker") change({ hook_kicker: text });
                    else {
                      const layer = edits.text_layers.find((other) => `text:${other.id}` === id);
                      if (layer) updateText({ ...layer, text });
                    }
                  },
                  onWords: (update) => change({ word_edits: update(edits.word_edits) }),
                },
                texts: textControls,
                shapes: shapeControls,
                fixed: tracks.locked.filter((kind): kind is "hook" | "captions" => kind === "hook" || kind === "captions"),
                overlays: overlayControls,
                pictureAt,
                cropAsked,
              }
        }
        // Its Play button: it stops a Take while one records.
        onPlay={() => void commands.play()}
        fit
        // The deck Transport (ADR 0025): no slider, the Timeline scrubs.
        deck={{
          before: <DeckButtons side="before" playback={playback} fps={fps} commands={commands} />,
          after: <DeckButtons side="after" playback={playback} fps={fps} commands={commands} />,
        }}
        tools={
          <>
            {compareButton}
            <TakeButton flow={take} atEnd={atEnd} settings={takeSettings} />
            <HoldOriginalButton held={checks.original} onHold={checks.setOriginal} />
            {fullscreenButton}
          </>
        }
        hideBar={!fullscreenBar.shown}
        over={<CompareSplit state={checks.state} onClose={() => checks.compare.clear()} />}
      />
    </ShowOriginal>
  );
  // The player, or full screen: the player alone on black over the whole screen, its bar shown
  // while the screen is touched. The same tree either way, so that its players carry on.
  const room = (
    <View onTouchStart={fullscreen ? fullscreenBar.wake : undefined} style={{ flex: 1, minHeight: 0 }}>
      {player}
    </View>
  );
  const timeline = (
    <AdvancedTimeline
      duration={duration}
      playback={playback}
      fps={fps}
      snapPoints={edgesOf(edits, played, { hidden: tracks.hidden, moving: pick })}
      history={<HistoryTools history={history} />}
      tools={<ItemTools actions={actions} splitter={splits} freezer={freezes} playback={playback} paste={pasteHere} />}
      modes={<MagneticToggle />}
      adds={<AddTools onText={() => openAsset("text")} onAudio={() => openAsset("media", "audio")} />}
      onBand={(items, band, add) => select(bandPick(pick, items, band, add))}
      onClear={() => select(null)}
      toFit={(view) => zoomToFit({ pick, edits, played, duration }, view)}
      fitRef={fitTimeline}
      zoomStepRef={zoomTimeline}
      skimmable={false}
      loop={{ region, on: looping, onMarks: (next) => setMarks(ordered(next)) }}
      keyMarks={keyedRef && keyed ? { marks: keyMarks(keyed), onMove: moveKeys } : undefined}
    >
      {(geometry) => (
        <>
          <Tracks
            geometry={geometry}
            duration={duration}
            plan={preview?.plan ?? null}
            edits={edits}
            pick={pick}
            track={track}
            played={played}
            pending={pendingSpans(played, edits.segments, preview?.words_status)}
            failed={failedSegments(preview?.words_status)}
            captioned={job.options.captions}
            playback={playback}
            mediaById={mediaById}
            mediaCache={mediaCache}
            source={{ job: job.id, metadata: source.metadata }}
            changed={changed}
            picking={picking}
            tracks={tracks}
            handlers={{
              onSelect: select,
              onEdits: history.set,
              onText: updateText,
              onShape: updateShape,
              onAdjustment: updateAdjustment,
              onMusic: updateMusic,
              onOverlay: updateOverlay,
              onSegment: moveSegment,
              onMove: moveLayers,
              onVolume: (item, volume, group) => {
                // A Music Clip or Segment with volume Keyframes gets one at the playhead (auto-key).
                applyKeyed(writeItemKey({ ...scene, track }, item, "volume", volume, playback.time), group);
              },
              onFade: (id, fade, secs, heard, group) => {
                const outcome = setFade(scene, id, fade, secs, heard);
                if (outcome) history.set(outcome.edits, group);
              },
              onJoin: (after) => select({ kind: "join", after }),
              onCue: (key, range, group, from) => {
                const outcome = retimeCue({ edits, plan: preview?.plan ?? null, locked: tracks.locked }, key, range, from);
                if (outcome) history.set(outcome.edits, group);
                else refused("captions");
              },
              onTransition: (transition) => {
                if (!refused("video")) updateTransition(transition);
              },
              onDelete: actions ? (rippled) => (rippled ? actions.rippleRemove() : actions.remove()) : undefined,
            }}
          />
          <AgentCursor
            pps={geometry.pps}
            left={geometry.labelWidth}
            rowTop={(target) => (target.kind === "segments" || target.kind === "transitions" ? geometry.videoTop() : null)}
          />
          <AgentFollow view={geometry.view} pps={geometry.pps} playback={playback} />
        </>
      )}
    </AdvancedTimeline>
  );
  const inspector = (
    <KeyingContext.Provider value={keying}>
      <LibraryImages.Provider value={libraryImages}>
        <Inspector
          templates={templates}
          effectsPreparing={effectsPreparing}
          effectsElsewhere
          videoEffectsShown={false}
          matte={here}
          agent={{ ...here, stream: agentChat, threads: agentThreads, onUndo: onUndoTurn, current: { value: candidate, name: candidateName(candidate, index) }, others }}
          pick={pick}
          edits={edits}
          duration={duration}
          preview={preview}
          fonts={fonts}
          captionStyle={captionStyle}
          presetsError={presets.error}
          actions={actions}
          mediaById={mediaById}
          sourceLength={sourceLength}
          playback={playback}
          transition={transitionPanel}
          onEdits={history.set}
          onText={updateText}
          onShape={updateShape}
          onAdjustment={updateAdjustment}
          onMusic={updateMusic}
          onOverlay={updateOverlay}
          onSegment={updateSegment}
          onSpeed={setItemSpeed}
          onReverse={setItemReverse}
          copyOf={copyOf}
          onHold={setFreezeHold}
          cropMode={cropMode}
          locked={tracks.locked}
          onCue={applyCue}
          captionsOf={(segment, item) => (
            <MediaCaptionFields
              segment={segment}
              item={item}
              job={job.options}
              status={preview?.words_status[segment.id]}
              error={preview?.words_errors?.[segment.id]}
              onChange={updateSegment}
              onLanguage={(language) => setMediaLanguage(item, language)}
              onTranscribe={(again) => api.transcribeMediaWords(job.id, item.id, again).then(() => setReplan((n) => n + 1))}
            />
          )}
          detaching={detaching}
          // The desktop's context menu entry, here at the foot of the item's sheet.
          footer={
            savable ? (
              <View style={{ marginTop: 16, gap: 4, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 12 }}>
                <Button leading={Download} disabled={!!savable.silent || savingSound} onPress={() => void saveSound(savable)} style={{ alignSelf: "flex-start" }}>
                  Save sound as WAV
                </Button>
                {savable.silent ? (
                  <T size="sm" tone="muted">
                    {savable.silent}
                  </T>
                ) : null}
              </View>
            ) : undefined
          }
        />
      </LibraryImages.Provider>
    </KeyingContext.Provider>
  );
  // The picture the Filters and Effects cards show at `time` (ADR 0013).
  const lookFrameAt = (time: number) =>
    lookFrame({
      pick,
      segments: edits.segments,
      overlays: edits.overlays,
      played,
      time,
      jobId: job.id,
      sourceDuration: job.source?.metadata.duration ?? null,
      library: mediaById,
    });
  // Whether Filters and Adjust have Grades to change: the Pick's, or the Candidate's.
  const colorable = gradesOf({ edits, pick }).length > 0;
  // The Audio effects sheet: the Inspector's Audio Effects section's controls, for the Pick's items
  // with sound; null without any (a Freeze frame, an image), and then no toolbar button.
  const audioEffects = audioEffectChanges({ edits, pick }, (media) => mediaById.get(media)?.has_audio === true, history.set, effectsPreparing);
  // The Grade a Filters card's tap goes to first: the first picked Segment's, Overlay's or Adjustment
  // Layer's, else the Candidate's.
  const lookTarget =
    pick === null
      ? edits.grade
      : itemsOf(pick).flatMap(({ kind, id }): { grade?: Grade }[] =>
          kind === "segment" || kind === "overlay" || kind === "adjustment" ? (listOf(edits, kind) as { id: string; grade?: Grade }[]).filter((item) => item.id === id) : [],
        )[0]?.grade;
  const assets = (tab: AssetTab) => (
    <AssetPanel
      tab={tab}
      category={mediaCategory}
      fonts={fonts}
      library={library}
      transcript={job.transcript}
      near={edits.segments[0]}
      transitions={transitionPanel}
      templates={<TemplatesPanel phone onApply={applyTemplate} />}
      narrate={<NarratePanel flow={narrateFlow} language={job.options.language} atEnd={narrateAtEnd} title={narrated} />}
      filters={
        <LookPanel
          playback={playback}
          frameAt={lookFrameAt}
          current={lookTarget?.look ?? null}
          onPick={(look) => {
            const outcome = relook({ edits, pick }, { look });
            if (outcome) history.set(outcome.edits);
            else tellOnce(LOOK_GOES_ON);
          }}
          onAudition={setAudition}
        />
      }
      effects={
        <EffectsPanel
          playback={playback}
          frameAt={lookFrameAt}
          keys={keysPicked({ edits, pick })}
          onPick={(kind) => {
            const outcome = addVideoEffect({ edits, pick }, kind);
            if (outcome) history.set(outcome.edits);
            else if (!picturedItems({ edits, pick }).length) tellOnce(EFFECT_GOES_ON);
          }}
          onAudition={setEffectAudition}
        />
      }
      onAddText={(made) => addText(made)}
      onAddShape={(kind) => addNewShape(kind)}
      onAddMusic={(item) => addMusic(item)}
      onAddSource={(range) => addSegment({ id: newId(), ...range })}
      onAddVideo={(item) => addSegment(newMediaSegment(item, newId(), canvas))}
      onAddOverlay={(item) => addOverlay(item)}
      languages={{ job: job.options.language, set: setMediaLanguage }}
    />
  );
  const bar = (
    <TopBar
      title={`#${index + 1} ${candidateName(candidate, index)}`}
      status={
        <SaveStatus
          saving={saving > 0}
          saved={saved}
          error={saveError}
          offline={lost}
          action={
            stale.current ? (
              // The web reloads the page: here the editor is opened afresh from the server.
              <Pressable accessibilityRole="button" onPress={() => router.replace(`/jobs/${job.id}/candidates/${initial.id}/advanced`)} hitSlop={8}>
                <T size="xs" weight="500" style={{ textDecorationLine: "underline" }}>
                  Reload
                </T>
              </Pressable>
            ) : null
          }
        />
      }
      actions={
        <>
          {job.options.captions ? <Downloads jobId={job.id} candidateId={initial.id} title={candidate.title} saving={saving > 0} /> : null}
          <SaveFrameButton
            jobId={job.id}
            candidateId={candidate.id}
            title={candidateName(candidate, index)}
            draft={draft}
            at={() => playback.time}
            toLibrary={library.upload}
            compact
          />
          <RevisionHistory jobId={job.id} candidateId={initial.id} revision={candidate.revision} here="advanced-edit" onRestore={restore} />
          <Button variant="ghost" size="icon" onPress={() => setSavingTemplate(true)} accessibilityLabel="Save as Template…">
            <BookmarkPlus size={18} color={t.muted} />
          </Button>
        </>
      }
      primary={
        <RenderButton
          label="Export"
          icon={<Upload size={16} color={t.onAccent} />}
          variant="primary"
          presets={exportPresets}
          picked={exportPresets && pickedPreset(exportPresets, pickedExport)}
          onRender={(exportPresetId) => void exportClip(exportPresetId)}
          disabled={exporting || ended !== null}
          batch={{ parts: batchParts([candidate]), fps: job.source?.metadata.fps ?? 30 }}
        />
      }
      onClose={() => void close()}
    />
  );
  const dialogs = (
    <>
      <SaveTemplateDialog
        open={savingTemplate}
        jobId={job.id}
        candidateId={initial.id}
        draft={draft}
        at={() => playback.time}
        onClose={() => setSavingTemplate(false)}
        onSaved={(made, over) => {
          setSavingTemplate(false);
          setNotice({ id: Date.now(), text: [`${over ? "Saved over" : "Saved"} the Template “${made.name}”.`, ...made.notices].join(" ") });
        }}
      />
      <ConfirmDialog
        open={leaving !== null}
        title={leaving === "take" ? "Leave the Take?" : "Leave without saving?"}
        confirmLabel="Leave"
        busyLabel="Leaving…"
        onConfirm={() => {
          if (leaving === "take") take?.cancel();
          setLeaving(null);
          leave();
        }}
        onCancel={() => setLeaving(null)}
      >
        {leaving === "take"
          ? "A Take is under way or waiting to be saved: leaving drops it."
          : "This clip was changed elsewhere (another tab or the agent), so your latest changes weren't saved. Leaving drops them."}
      </ConfirmDialog>
      <WaitingTakeNotice flow={take} />
      <ChangeNotice notice={notice} onClose={closeNotice} />
    </>
  );
  const notes = previewError ? (
    <T size="sm" tone="danger" style={{ textAlign: "center" }}>
      {`Couldn't preview: ${previewError}`}
    </T>
  ) : null;
  // The player panel's header (ADR 0025): "Preview", the Canvas and frame rate, and the Canvas Aspect.
  const previewHeader = (
    <PreviewHeader format={previewFormat(canvas, fps)} picker={<AspectPicker value={candidate.aspect} onPick={(aspect) => void pickAspect(aspect)} busy={reshaping} />} />
  );

  if (ended) {
    return (
      <Ended
        title={ended === "deleted" ? "This Job was deleted" : "This clip is gone"}
        text={
          ended === "deleted"
            ? "It was deleted elsewhere, so there is nothing left to edit."
            : "It was removed from its Job elsewhere or by the agent, so there is nothing left to edit."
        }
      >
        {ended === "removed" ? <BackTo href={`/jobs/${job.id}`}>Back to the Job</BackTo> : null}
      </Ended>
    );
  }

  const hidden = fullscreen ? ({ display: "none" } as const) : null;
  return (
    <CanvasContext.Provider value={canvas}>
      <PresenceContext.Provider value={presence}>
        <StatusBar hidden={fullscreen} />
        <View style={{ flex: 1, overflow: "hidden", backgroundColor: t.bg }}>
          <View style={hidden}>{bar}</View>
          {/* The desktop's player panel, flat (ADR 0025), its header and deck Transport the same. */}
          <View
            accessibilityLabel="Player"
            style={
              fullscreen
                ? { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 50, backgroundColor: "#000", padding: 12, paddingTop: Math.max(12, insets.top), paddingBottom: Math.max(12, insets.bottom) }
                : { flex: 1, minHeight: 0, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 8 }
            }
          >
            <View style={fullscreen ? { flex: 1, minHeight: 0 } : [glass(t), { flex: 1, minHeight: 0, overflow: "hidden", borderRadius: RADIUS.panel }]}>
              <View style={hidden}>{previewHeader}</View>
              <View style={{ flex: 1, minHeight: 0, gap: 4, padding: fullscreen ? 0 : 8 }}>
                {room}
                {fullscreen ? null : notes}
              </View>
            </View>
          </View>
          <View
            accessibilityLabel="Timeline"
            style={[{ height: Math.max(screenHeight * TIMELINE_SHARE, TIMELINE_MIN), borderTopWidth: 1, borderTopColor: t.border }, hidden]}
          >
            {timeline}
          </View>
          <View style={hidden}>
            <Toolbar
              pick={pick}
              actions={actions}
              splitter={splits}
              freezer={freezes}
              playback={playback}
              onAsset={(tab) => setSheet(tab)}
              picking={picking}
              paste={pasteHere}
              mute={muting}
              onInspect={() => setSheet("inspector")}
              onTransform={() => setSheet("transform")}
              onSpeed={speedSheet && (() => setSheet("speed"))}
              onFilters={colorable ? () => setSheet("filters") : null}
              onAdjust={colorable ? () => setSheet("adjust") : null}
              onAudioEffects={audioEffects && (() => setSheet("effects"))}
              onCompare={() => setSheet("compare")}
              onMeters={() => setSheet("meters")}
              onTracks={() => setSheet("tracks")}
              onPlayback={() => setSheet("playback")}
              onPicking={() => setPickingMode(true)}
              onDeselect={() => {
                select(null);
                setPickingMode(false);
                setSheet(null);
              }}
            />
          </View>
          {sheet && !fullscreen ? (
            <Sheet title={sheetTitle(sheet)} onClose={() => setSheet(null)} fill={sheet === "inspector"}>
              {sheet === "inspector" ? (
                // The Keyframes pane is the desktop's: here, the Ease of the Keyframe at the playhead heads the sheet.
                <View style={{ flex: 1, minHeight: 0, gap: 12 }}>
                  <KeyingContext.Provider value={keying}>
                    <SheetEase mediaById={mediaById} />
                  </KeyingContext.Provider>
                  {inspector}
                </View>
              ) : sheet === "transform" ? (
                <KeyingContext.Provider value={keying}>
                  <View style={{ gap: 12 }}>
                    <SheetEase mediaById={mediaById} shown={PICTURE_KEYS} />
                    <TransformPanel
                      pick={pick}
                      edits={edits}
                      preview={preview}
                      mediaById={mediaById}
                      playback={playback}
                      onEdits={history.set}
                      onOverlay={updateOverlay}
                      onSegment={updateSegment}
                      cropMode={cropMode}
                    />
                  </View>
                </KeyingContext.Provider>
              ) : sheet === "speed" ? (
                speedSheet ? (
                  <SpeedPanel
                    item={speedSheet}
                    edits={edits}
                    mediaById={mediaById}
                    copyOf={copyOf}
                    onSpeed={setItemSpeed}
                    onReverse={setItemReverse}
                    onHold={setFreezeHold}
                    onSegment={updateSegment}
                    onOverlay={updateOverlay}
                    onMusic={updateMusic}
                  />
                ) : (
                  <T size="sm" tone="muted">
                    Pick a Segment, a video Overlay or a Music Clip to change its Speed.
                  </T>
                )
              ) : sheet === "filters" ? (
                <PhoneFilters playback={playback} frameAt={lookFrameAt} edits={edits} pick={pick} onEdits={history.set} onAddLayer={(look) => addAdjustment(look, playback.time)} />
              ) : sheet === "adjust" ? (
                <AdjustPanel edits={edits} pick={pick} onEdits={history.set} />
              ) : sheet === "effects" ? (
                audioEffects ? (
                  <AudioEffectsFields {...audioEffects} />
                ) : (
                  <T size="sm" tone="muted">
                    Pick a Segment, a video Overlay or a Music Clip with sound to change its Audio effects.
                  </T>
                )
              ) : sheet === "tracks" ? (
                <TracksPanel tracks={tracks} onTrack={toggleTrack} />
              ) : sheet === "playback" ? (
                <PlaybackPanel playback={playback} commands={commands} region={region} looping={looping} editPoints={points} fps={fps} />
              ) : sheet === "compare" ? (
                <View style={{ gap: 12 }}>
                  {compareButton}
                  <T size="sm" tone="muted">
                    Compare the paused preview with a server-rendered frame at the playhead.
                  </T>
                </View>
              ) : sheet === "meters" ? (
                <Meters playback={playback} />
              ) : sheet === "media" ? (
                <View style={{ gap: 12 }}>
                  <MediaCategories value={mediaCategory} onChange={setMediaCategory} />
                  {assets(sheet)}
                </View>
              ) : (
                assets(sheet)
              )}
            </Sheet>
          ) : null}
          {dialogs}
        </View>
      </PresenceContext.Provider>
    </CanvasContext.Provider>
  );
}

// No In or Out mark.
const NO_MARKS: LoopMarks = { in: null, out: null };

// The marks with In before Out: crossed marks swap.
function ordered(marks: LoopMarks): LoopMarks {
  return marks.in !== null && marks.out !== null && marks.in > marks.out ? { in: marks.out, out: marks.in } : marks;
}

/**
 * `time` (on the Source's timeline) where it is between Words; inside a Word, the middle of the
 * silence on the nearer side of it.
 */
function wordGap(words: { start: number; end: number }[], time: number): number {
  const at = words.findIndex((word) => word.end > time);
  const word = words[at];
  if (!word || time <= word.start) return time;
  const before = words[at - 1];
  const after = words[at + 1];
  return time - word.start < word.end - time ? ((before?.end ?? word.start) + word.start) / 2 : (word.end + (after?.start ?? word.end)) / 2;
}
