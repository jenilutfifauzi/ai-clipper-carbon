import { Pause, Play, SkipForward } from "lucide-react-native";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, StyleSheet, View, type ImageStyle, type LayoutChangeEvent, type ViewStyle } from "react-native";
import Svg, { ClipPath, Defs, FeGaussianBlur, Filter, G, Path, Rect, Text as SvgText } from "react-native-svg";

import {
  CUE_MAX_SCALE,
  CUE_MIN_SCALE,
  logoUrl,
  mediaItemUrl,
  type Aspect,
  type Box,
  type CaptionStyle,
  type Cue,
  type DropShadow,
  type FontInfo,
  type HookEvent,
  type HookStyle,
  type OverlayEvent,
  type Panel,
  type Picture,
  type PictureLayerEvent,
  type PreviewPlan,
  type RenderPlan,
  type WatermarkEvent,
} from "@/shared/api";
import { fontMetrics, hasMetrics } from "@/local/render/fonts";
import { cssFontSize } from "@/shared/fonts";
import { formatPrecise } from "@/shared/format";
import { useLooks } from "@/shared/looks";
import { hookEnds, hookLook } from "@/shared/pages/job/editor/animation";
import { segmentShows } from "@/shared/pages/job/editor/behindStage";
import { CAPTION_HEIGHT, fittedStage, hookBottom, useCanvasOf } from "@/shared/pages/job/editor/canvas";
import type { PickedOnStage, StageControls } from "@/shared/pages/job/editor/ClipPreview";
import { cueLineMiddle, cueStageId, cueWordAt, cueWords } from "@/shared/pages/job/editor/cues";
import type { Editing } from "@/shared/pages/job/editor/InlineText";
import { needsLoading, pictureToShow, placedLayer, wantedPicture, type Loaded, type PlacedLayer, type ShownPicture, type WantedPicture } from "@/shared/pages/job/editor/layerPicture";
import { heldLayerEvent, layerEventAt, layersAt, layerStagePicture } from "@/shared/pages/job/editor/layerStage";
import { BLUR_BRIGHTNESS, BLUR_SIGMA, hasKeyedPictures, isKeyed, overlaysAt, PANEL_SLOTS, pictureAt, pictureLayers, scenesAt, slotView } from "@/shared/pages/job/editor/picture";
import type { Point } from "@/shared/pages/job/editor/pictureGestures";
import { usePlayback, useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { sceneAt, segmentOfScene } from "@/shared/pages/job/editor/ScenesTrack";
import { picturesAt } from "@/shared/pages/job/editor/smartGuides";
import { behindId, stagePictures } from "@/shared/pages/job/editor/stagePictures";
import type { StageItem } from "@/shared/pages/job/editor/StageEdit";
import { drawnShadow, highlightShape, hookBorder } from "@/shared/pages/job/editor/styleShape";
import { trackedWidth, trackedX, wordSpan } from "@/shared/pages/job/editor/tracking";
import { colourSpans, cssWidth, letterXs, lineOf } from "./runLayout";
import { useApiSource } from "@/ui/ApiImage";
import { Button, T } from "@/ui/components";
import { logEvent } from "@/ui/playbackLog";
import { RADIUS, useTokens } from "@/ui/theme";
import { familyIn, useClipFonts, useLoadedFaces, type LoadedFaces } from "./clipFonts";
import { coversFrame } from "./covers";
import { DeckTransport, LoopButton, RateMenu } from "./DeckTransport";
import { Graded } from "./GradeLook";
import { InlineText } from "./InlineText";
import { MeasureHost, useMeasured, widthOf, type Measured } from "./measure";
import { useMediaSource, useNativeMedia, type NativeMedia } from "./nativeMedia";
import { useMovingTick } from "./PicturePanel";
import { PreviewAdjusted } from "./PreviewAdjustments";
import { PreviewEffected } from "./PreviewEffected";
import { PreviewMusic } from "./PreviewMusic";
import { BehindOverlays, PreviewOverlays } from "./PreviewOverlays";
import { PreviewSegments } from "./PreviewSegments";
import { PreviewTransitions } from "./PreviewTransitions";
import { StageHandles, useStageEdit, type StageEdit } from "./StageEdit";
import { StageScale, VideoSurface } from "./stageContext";
import { boxStyle, FILL, pictureView } from "./stageStyle";
import { stillPoint } from "./stillCrop";
import { touchProps, unturned } from "./touch";
import { layerStyle, LookStore } from "./transitionStyle";

export type { LoopControl, PickedOnStage, PictureTarget, StageControls, StageId } from "@/shared/pages/job/editor/ClipPreview";
export { BLUR_BRIGHTNESS, BLUR_SIGMA } from "@/shared/pages/job/editor/picture";

// Ported from frontend/src/pages/job/editor/ClipPreview.tsx: the same plan drawn natively. The Source
// plays on the shared Playback's two decks (ADR 0006), each deck a master and its followers, as
// expo-video players (NativeMedia) shown in TextureViews; the captions, hook and Watermark are drawn
// from the plan with react-native-svg, where and when the web draws them; the stage's gestures are by
// touch (StageEdit.tsx). What a phone leaves out or approximates is said where it is drawn: Grades
// (GradeLook.tsx), Video Effects and Background removal (not drawn), Transitions (transitionStyle.ts),
// sound (PreviewMusic.tsx), the eyedropper and drops from the asset panel (not ported).

const HOOK_STAGGER_SECS = 0.08;
const QUOTE_RADIUS = 0.22;
const QUOTE_DOT_RADIUS = 11;
const QUOTE_DOTS = [
  [35, 58.8],
  [65, 58.8],
];
// How much of the ending "Play ending" plays.
const ENDING_SECS = 3;
// The clip editor's stage is at most this wide (the web's max-w-[22rem]).
const MAX_STAGE_DP = 352;

/**
 * The Candidate as its Clip will look: the Source framed by the Preview Plan's Scenes (each panel a
 * crop of the video, following its path), with the plan's caption lines and hook drawn over it
 * where, when and how large the render will draw them, at its Canvas's aspect, scaled to fit. See the
 * web's ClipPreview for the whole story; the props are the web's.
 */
export function ClipPreview({
  src,
  jobId,
  preview,
  fonts,
  playback,
  onWatermarkMove,
  stage: controls,
  fit = false,
  rates = false,
  loop,
  blank = false,
  tools,
  hideBar = false,
  over,
  onPlay,
  deck,
  aspect,
}: {
  src: string;
  jobId: string;
  preview: PreviewPlan | null;
  fonts: FontInfo[] | null;
  playback: Playback;
  onWatermarkMove?: (x: number, y: number) => void;
  stage?: StageControls;
  fit?: boolean;
  rates?: boolean;
  loop?: import("@/shared/pages/job/editor/ClipPreview").LoopControl;
  blank?: boolean;
  tools?: ReactNode;
  hideBar?: boolean;
  over?: ReactNode;
  onPlay?: () => void;
  deck?: { before: ReactNode; after: ReactNode };
  aspect?: Aspect;
}) {
  const plan = preview?.plan ?? null;
  const canvas = useCanvasOf(plan, aspect);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const size = fit
    ? fittedStage(room, canvas)
    : (() => {
        const width = Math.min(room.width, MAX_STAGE_DP);
        return { width, height: (width * canvas.height) / canvas.width };
      })();
  const scale = size.width > 0 ? size.width / canvas.width : 1 / 3;

  // The decks: as many videos each as the plan's Scenes need panels (a Split's three, Blur's two, a
  // Manual Scene's Background and picture), the master first. Fewer than the web's three each, as a
  // phone decodes every video it holds.
  const slots = deckSlots(plan);
  const source = useMediaSource(src);
  const media = useNativeMedia(source, 2 * slots);
  const decks = useMemo(() => [0, 1].map((deck) => media.slice(deck * slots, (deck + 1) * slots)), [media, slots]);
  const masters = useMemo(() => decks.map(([master]) => master), [decks]);
  useEffect(() => {
    if (!decks[0].length) return;
    const pair = [0, 1] as const;
    for (const slot of pair) playback.attachDeck(slot, decks[slot][0]?.element ?? null, ...decks[slot].slice(1).map((each) => each.element));
    return () => {
      for (const slot of pair) playback.attachDeck(slot, null);
    };
  }, [playback, decks]);
  const shownDeck = usePlayback(playback, (_, p) => p.shownDeck);
  const shownSegment = usePlayback(playback, (_, p) => p.shownSegmentIndex);

  const sceneIndex = useShown(playback, (time, p) => (plan ? sceneAt(plan, time, p.shownSegmentIndex) : 0));
  const fontById = useMemo(() => new Map((fonts ?? []).map((font) => [font.id, font])), [fonts]);
  const textFonts = plan ? [plan.caption_style.font, plan.hook_style.font, plan.watermark_style.font, ...plan.texts.map((event) => event.layer.style.font)] : [];
  const faces = useClipFonts(fonts, textFonts);
  const measured = useMeasured();
  const watermark = useWatermarkDrag(plan, scale, onWatermarkMove);
  const [editing, setEditing] = useState<Editing | null>(null);
  const retype = controls?.retype;
  const startEditing = retype
    ? (next: Editing) => {
        playback.pause();
        setEditing(next);
      }
    : undefined;
  const items = plan && fonts && controls ? stageItems(plan, fontById, controls, startEditing, () => playback.time, faces, measured) : [];
  const behind = plan && !blank && controls?.pictureAt ? controls.pictureAt(segmentOfScene(plan, sceneIndex), sceneIndex) : null;
  const keyedAt = useKeyedTime(plan, playback);
  // Whether the Segment's picture under the playhead shows at `point`. A phone draws no cut (Background
  // removal), so where it is cut out isn't known: only off its picture.
  const segmentShowsAt = (point: Point) => {
    if (!plan || blank) return false;
    const time = playback.time;
    const index = sceneAt(plan, time, playback.shownSegmentIndex);
    const scene = plan.scenes[index];
    if (!scene) return false;
    return segmentShows(scene, point, time, { width: plan.source_width, height: plan.source_height }, () => null, plan);
  };
  const pictures =
    plan && controls
      ? stagePictures(
          keyedAt === null
            ? plan
            : { ...plan, overlays: overlaysAt(plan, keyedAt), behind: plan.behind && overlaysAt(plan, keyedAt, plan.behind), scenes: scenesAt(plan, keyedAt), ...layersAt(plan, keyedAt) },
          controls,
          behind,
          sceneIndex,
          keyedAt ?? playback.time,
          startEditing,
          { shows: segmentShowsAt, now: () => playback.time },
        )
      : [];
  const picked: string[] = [...(controls?.selected ?? []), ...(behind?.picked ? [behindId(sceneIndex)] : [])];
  const edit = useStageEdit(
    plan,
    scale,
    items,
    pictures,
    picked,
    (id, toggle) => (id.startsWith("picture:") ? behind?.onPick(toggle) : controls?.onSelect(id as PickedOnStage, toggle)),
    () => (plan ? picturesAt(plan, playback.time, blank ? null : sceneAt(plan, playback.time, playback.shownSegmentIndex)) : []),
    { asked: controls?.cropAsked, onOpen: () => playback.pause() },
  );
  const drawn = plan && edit.moving ? drawnPlan(plan, edit, sceneIndex, keyedAt) : plan;
  useLooks();
  const scene = drawn?.scenes[sceneIndex];
  const incoming = useMemo(() => new LookStore(), []);

  const deckPanel = (each: NativeMedia | undefined, deck: number, slot: number) => (
    <PanelView key={`${deck}:${slot}`} media={each} plan={drawn} {...slotView(scene, slot)} until={scene?.end} playback={playback} hidden={deck !== shownDeck} scale={scale} />
  );

  const stageFrame = (
    <View
      accessibilityLabel="Clip preview"
      style={[
        styles.stage,
        { width: size.width, height: size.height, borderRadius: RADIUS.control },
        !fit && { alignSelf: "center" },
      ]}
    >
      {size.width > 0 ? (
        <StageScale.Provider value={scale}>
          <PreviewAdjusted plan={drawn} playback={playback}>
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, blank && { opacity: 0 }]}>
              <Graded grade={drawn?.grade}>
                <IncomingLayer look={incoming} size={size}>
                  <Graded grade={drawn?.segments[shownSegment]?.grade} style={{ backgroundColor: "#000" }}>
                    {decks.map((refs, deck) => deckPanel(refs[0], deck, 0))}
                    {drawn && scene?.layout === "manual" && !coversFrame(scene.picture, drawn) ? <BehindOverlays plan={drawn} playback={playback} /> : null}
                    {decks.flatMap((refs, deck) => refs.slice(1).map((each, slot) => deckPanel(each, deck, slot + 1)))}
                  </Graded>
                  <PreviewSegments plan={drawn} playback={playback} src={src} jobId={jobId} />
                </IncomingLayer>
                <PreviewTransitions plan={drawn} playback={playback} src={src} jobId={jobId} incoming={incoming} />
              </Graded>
            </View>
            <PreviewOverlays plan={drawn} playback={playback} selected={(controls?.selected ?? []).flatMap((id) => (id.startsWith("overlay:") ? [id.slice("overlay:".length)] : []))} />
          </PreviewAdjusted>
          {plan && fonts ? (
            <>
              {watermark.event?.kind === "logo" && watermark.event.logo ? <WatermarkLogo event={watermark.event} scale={scale} /> : null}
              <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox={`0 0 ${plan.width} ${plan.height}`}>
                {watermark.event && watermark.event.kind !== "logo" ? <WatermarkText plan={plan} event={watermark.event} font={fontById.get(plan.watermark_style.font)} /> : null}
                {editing?.kind !== "captions" ? <Captions plan={plan} font={fontById.get(plan.caption_style.font)} playback={playback} edit={edit} /> : null}
              </Svg>
              {pictureLayers(drawn ?? plan).map(({ id, event }) =>
                editing?.kind === "text" && id === `text:${editing.id}` ? null : (
                  <PictureLayerView key={id} event={event} jobId={jobId} playback={playback} still={controls?.selected.includes(id as PickedOnStage)} frame={plan} scale={scale} />
                ),
              )}
              {plan.hook && editing?.kind !== "hook" && editing?.kind !== "kicker" ? (
                <Svg pointerEvents="none" style={StyleSheet.absoluteFill} viewBox={`0 0 ${plan.width} ${plan.height}`}>
                  <Hook plan={plan} hook={plan.hook} font={fontById.get(plan.hook_style.font)} playback={playback} moving={edit.transform("hook", plan.hook.area)} still={controls?.selected.includes("hook")} />
                </Svg>
              ) : null}
            </>
          ) : null}
          {plan && watermark.event && onWatermarkMove ? (
            <View
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel="Watermark: drag to move it"
              {...watermark.handlers}
              style={[boxStyle(watermark.event.area, scale), styles.watermark, watermark.dragging && { borderColor: "#ffffff" }]}
            />
          ) : null}
          {plan && controls ? <StageHandles plan={plan} playback={playback} edit={edit} /> : null}
          {preview && editing && retype ? (
            <InlineText
              preview={keyedAt === null ? preview : { ...preview, plan: { ...preview.plan, ...layersAt(preview.plan, keyedAt) } }}
              fontById={fontById}
              editing={editing}
              retype={retype}
              scale={scale}
              onClose={() => setEditing(null)}
            />
          ) : null}
          {over}
          <PreviewMusic plan={plan} playback={playback} masters={masters} src={src} jobId={jobId} />
          <PreviewEffected plan={plan} playback={playback} />
          <MeasureHost />
        </StageScale.Provider>
      ) : null}
    </View>
  );

  const onRoom = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setRoom((old) => (old.width === width && old.height === height ? old : { width, height }));
  };
  if (fit) {
    return (
      <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
        <View onLayout={onRoom} style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center" }}>
          {stageFrame}
        </View>
        {deck ? (
          <DeckTransport playback={playback} before={deck.before} after={deck.after} tools={tools} hidden={hideBar} onPlay={onPlay} />
        ) : (
          <Transport playback={playback} compact rates={rates} loop={loop} tools={tools} hidden={hideBar} onPlay={onPlay} />
        )}
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <View onLayout={onRoom}>{stageFrame}</View>
      <Transport playback={playback} />
    </View>
  );
}

// How many videos each deck needs: the most panels any Scene of the plan shows (a Manual Scene its
// Background and its picture), one at least and PANEL_SLOTS at most.
function deckSlots(plan: RenderPlan | null): number {
  let most = 1;
  for (const scene of plan?.scenes ?? []) most = Math.max(most, scene.layout === "manual" ? 2 : scene.panels.length);
  return Math.min(most, PANEL_SLOTS);
}

/** The Segments' picture layer, styled by a Transition's look as its incoming side (LookStore). */
function IncomingLayer({ look, size, children }: { look: LookStore; size: { width: number; height: number }; children: ReactNode }) {
  const current = useSyncExternalStore(look.subscribe, () => look.look);
  const { clip, inner } = layerStyle(current, size);
  return (
    <View pointerEvents="box-none" style={clip}>
      <View pointerEvents="box-none" style={inner}>
        {children}
      </View>
    </View>
  );
}

/**
 * The time a plan with keyed pictures has them sampled at for the stage: the playhead's while paused,
 * and the last one paused at while playing; null without any.
 */
function useKeyedTime(plan: RenderPlan | null, playback: Playback): number | null {
  const keyed = !!plan && hasKeyedPictures(plan);
  const paused = useRef(playback.time);
  const time = usePlayback(playback, (now, p) => (keyed && !p.playing ? now : null));
  if (time !== null) paused.current = time;
  return keyed ? paused.current : null;
}

// The plan with its Overlays, picture layers and the Scene `scene`'s picture drawn where the stage holds them.
function drawnPlan(plan: RenderPlan, edit: StageEdit, scene: number, keyedAt: number | null): RenderPlan {
  const shownOverlay = (event: OverlayEvent) => {
    const picture = edit.shownPicture(`overlay:${event.id}`, event.picture);
    return picture === event.picture ? event : { ...event, picture };
  };
  const overlays = plan.overlays.map(shownOverlay);
  const behind = plan.behind?.map(shownOverlay);
  const scenes = plan.scenes.map((each, index) => {
    const picture = index === scene && each.picture ? edit.shownPicture(behindId(scene), each.picture) : each.picture;
    return picture === each.picture ? each : { ...each, picture };
  });
  const held = <Event extends PictureLayerEvent>(event: Event, id: string): Event => {
    const at = keyedAt === null ? event : layerEventAt(event, keyedAt, plan);
    const { picture } = layerStagePicture(at);
    const shown = edit.shownPicture(id, picture);
    return shown === picture ? event : heldLayerEvent(at, picture, shown);
  };
  const shapes = plan.shapes.map((event) => held(event, `shape:${event.layer.id}`));
  const texts = plan.texts.map((event) => held(event, `text:${event.layer.id}`));
  return { ...plan, overlays, ...(behind && { behind }), scenes, shapes, texts };
}

/**
 * The Watermark as drawn, and the touch handlers that move it: while dragged, and until a plan of
 * another Watermark Style comes, it is drawn where it is being put.
 */
function useWatermarkDrag(plan: RenderPlan | null, scale: number, onMove: ((x: number, y: number) => void) | undefined) {
  const event = plan?.watermark ?? null;
  const [held, setHeld] = useState<{ x: number; y: number; from: string } | null>(null);
  const drag = useRef<{ pointer: number; dx: number; dy: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const from = event && plan ? `${JSON.stringify(plan.watermark_style)}@${boxKey(event.area)}` : "";
  const centre = held && held.from === from ? held : event && { x: event.area.x + event.area.width / 2, y: event.area.y + event.area.height / 2 };

  function place(x: number, y: number) {
    if (!event || !plan) return { x, y };
    const { width, height } = event.area;
    return {
      x: Math.round(Math.min(Math.max(x, width / 2), plan.width - width / 2)),
      y: Math.round(Math.min(Math.max(y, height / 2), plan.height - height / 2)),
    };
  }

  const shown: WatermarkEvent | null =
    event && centre ? { ...event, area: { ...event.area, x: Math.round(centre.x - event.area.width / 2), y: Math.round(centre.y - event.area.height / 2) } } : null;
  const handlers = shown
    ? touchProps("watermark", unturned(shown.area), scale, {
        down: (finger) => {
          if (!centre) return;
          drag.current = { pointer: finger.id, dx: centre.x - finger.point.x, dy: centre.y - finger.point.y, moved: false };
          setDragging(true);
        },
        move: (fingers) => {
          const current = drag.current;
          const finger = fingers.find((each) => each.id === current?.pointer);
          if (!current || !finger) return;
          current.moved = true;
          setHeld({ ...place(finger.point.x + current.dx, finger.point.y + current.dy), from });
        },
        up: (finger) => {
          const current = drag.current;
          if (!current || current.pointer !== finger.id) return;
          drag.current = null;
          setDragging(false);
          if (!current.moved) return;
          const placed = place(finger.point.x + current.dx, finger.point.y + current.dy);
          setHeld({ ...placed, from });
          onMove?.(placed.x, placed.y);
        },
        cancel: () => {
          drag.current = null;
          setDragging(false);
          setHeld(null);
        },
      })
    : {};
  return { event: shown, handlers, dragging };
}

const HOOK_SIZES = { min: 40, max: 160 };
const CAPTION_SIZES = { min: 40, max: 200 };
const CAPTION_GRAB_PAD = 12;
const captionCentres = ({ y, height }: Box): [number, number] => [y + CAPTION_HEIGHT / 2, y + height - CAPTION_HEIGHT / 2];

/** What of the plan `controls` can move on the stage, in the order they are drawn (the web's stageItems). */
function stageItems(
  plan: RenderPlan,
  fontById: Map<string, FontInfo>,
  controls: StageControls,
  edit: ((editing: Editing) => void) | undefined,
  now: () => number,
  faces: LoadedFaces,
  measured: Measured,
): StageItem[] {
  const items: StageItem[] = [];
  const middle = (area: Box) => ({ x: Math.round(area.x + area.width / 2), y: Math.round(area.y + area.height / 2) });
  const captionFont = fontById.get(plan.caption_style.font);
  const cues = controls.cues;
  if (plan.captions.length && captionFont && !controls.fixed?.includes("captions") && cues && !controls.selected.includes("captions")) {
    const style = plan.caption_style;
    const ids = plan.captions.map((cue) => cueStageId(cue.key));
    plan.captions.forEach((cue, index) => {
      if (index > 0 && ids[index - 1] === ids[index]) return;
      const set = cue.size;
      items.push({
        id: ids[index],
        label: `Caption: ${cue.plain.join(" ")}`,
        shows: plan.captions.flatMap((other, i) => (ids[i] === ids[index] ? [{ start: other.start, end: other.end, area: captionGrab(other, captionFont, style, faces, measured) }] : [])),
        size: { now: set, min: Math.min(set, style.size * CUE_MIN_SCALE), max: Math.max(set, style.size * CUE_MAX_SCALE) },
        centreY: captionCentres(plan.safe_area),
        onPlace: (area, size, group) => cues.onPlace(cue.key, { ...middle(area), size }, group),
        onEdit:
          edit &&
          (() => {
            const shown = plan.captions.findIndex((other, i) => ids[i] === ids[index] && other.start <= now() && now() < other.end);
            edit({ kind: "captions", line: shown === -1 ? index : shown });
          }),
      });
    });
  } else if (plan.captions.length && captionFont && !controls.fixed?.includes("captions")) {
    const style = plan.caption_style;
    items.push({
      id: "captions",
      label: "Captions (every line moves together)",
      shows: plan.captions.map((cue) => ({ start: cue.start, end: cue.end, area: captionGrab(cue, captionFont, style, faces, measured) })),
      size: { now: style.size, ...CAPTION_SIZES },
      centreY: captionCentres(plan.safe_area),
      onPlace: (area, size, group) => controls.onPlace("captions", { ...middle(area), size }, group),
      onEdit:
        edit &&
        (() => {
          const line = plan.captions.findIndex((cue) => cue.start <= now() && now() < cue.end);
          if (line !== -1) edit({ kind: "captions", line });
        }),
    });
  }
  if (plan.hook && !controls.fixed?.includes("hook")) {
    const hook = plan.hook;
    items.push({
      id: "hook",
      label: "Hook",
      shows: [{ start: hook.start, end: hook.end, area: hook.area }],
      size: { now: plan.hook_style.size, ...HOOK_SIZES },
      centreY: [plan.safe_area.y + hook.area.height / 2, hookBottom(plan) - hook.area.height / 2],
      onPlace: (area, size, group) => controls.onPlace("hook", { x: middle(area).x, y: Math.round(area.y), size }, group),
      onEdit:
        edit &&
        ((point) => {
          const pill = hook.kicker?.box;
          const onPill = point && pill && point.x >= pill.x && point.x < pill.x + pill.width && point.y >= pill.y && point.y < pill.y + pill.height;
          edit(onPill ? { kind: "kicker" } : { kind: "hook" });
        }),
    });
  }
  return items;
}

// What can be grabbed of a Cue: its lines' letters (and outline and tracking) as set, padded, around its middle.
function captionGrab(cue: Cue, font: FontInfo, style: CaptionStyle, faces: LoadedFaces, measured: Measured): Box {
  const family = familyIn(faces, font);
  const size = cssFontSize(font, cue.size);
  const lines = cue.lines.map((line) => line.map((word) => word.text).join(" "));
  const measure = widthOf(measured, font, family, size);
  const letters = Math.max(...lines.map((line) => trackedWidth(line, measure, style.tracking)));
  const width = Math.min(letters + 2 * style.outline + 2 * CAPTION_GRAB_PAD, cue.area.width);
  const height = cue.lines.length * cue.size + 2 * CAPTION_GRAB_PAD;
  const { x, y } = { x: cue.area.x + cue.area.width / 2, y: cue.area.y + cue.area.height / 2 };
  return { x: Math.round(x - width / 2), y: Math.round(y - height / 2), width: Math.round(width), height: Math.round(height) };
}

// The largest picture of each key loaded in this app run (layerPicture.ts' `largest`: the web's
// loader uses new Image(), which a phone hasn't).
const largest = new Map<string, Loaded>();
const loadedPicture = (key: string) => largest.get(key);

/**
 * The picture a picture layer draws now (layerPicture.ts' useLayerPicture), and the unseen <Image>
 * that loads the one it wants when it needs to.
 */
function useNativeLayerPicture(wanted: WantedPicture): [ShownPicture | null, ReactNode] {
  const [shown, setShown] = useState<ShownPicture | null>(() => pictureToShow(null, wanted, loadedPicture));
  const source = useApiSource(needsLoading(wanted, loadedPicture) ? wanted.url : null);
  const { url, key, made } = wanted;
  const loader = source ? (
    <Image
      source={source}
      style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
      onLoad={() => {
        if (needsLoading(wanted, loadedPicture)) largest.set(key, { url, made });
        setShown(pictureToShow(null, wanted, loadedPicture));
      }}
    />
  ) : null;
  return [pictureToShow(shown, wanted, loadedPicture), loader];
}

/**
 * A picture layer (a Text Layer, a Shape) while it is on screen: the picture the backend made of it
 * (ADR 0010), placed, scaled, turned and faded as its plan's `picture` says, animated on and off as
 * the hook is. While a changed look's picture loads, the last one stays. A `still` one (picked) is
 * shown whole while paused in its time. A keyed one moves with the playback.
 */
function PictureLayerView({ event, jobId, playback, still = false, frame, scale }: { event: PictureLayerEvent; jobId: string; playback: Playback; still?: boolean; frame: { width: number; height: number }; scale: number }) {
  const [shown, loader] = useNativeLayerPicture(wantedPicture(jobId, event));
  const look = useShown(playback, (time, p) => layerLook(event, still, time, p)?.map((value) => value.toFixed(3)).join(" ") ?? null);
  useMovingTick(isKeyed(event.picture) ? playback : undefined);
  const source = useApiSource(shown?.url ?? null);
  if (!look || !shown) return <>{loader}</>;
  const placed = placedLayer(event.picture, playback.shownTime, look.split(" ").map(Number) as [number, number, number], frame);
  return (
    <>
      {loader}
      {source ? <Image source={source} resizeMode="stretch" style={[layerBox(placed, scale), { opacity: placed.opacity }]} /> : null}
    </>
  );
}

function layerLook(event: PictureLayerEvent, still: boolean, time: number, playback: Playback): [number, number, number] | null {
  if (still && !playback.playing && event.start <= time && time < event.end) return [1, 1, 0];
  return hookLook(time, event, event.layer, 0);
}

const layerBox = (placed: PlacedLayer, scale: number): ImageStyle => ({
  position: "absolute",
  left: (placed.x - placed.width / 2) * scale,
  top: (placed.y - placed.height / 2) * scale,
  width: placed.width * scale,
  height: placed.height * scale,
  transform: placed.rotation ? [{ rotate: `${placed.rotation}deg` }] : undefined,
});

const boxKey = (box: Box) => `${box.x},${box.y},${box.width},${box.height}`;

/** The Watermark's Logo, filling its area. */
function WatermarkLogo({ event, scale }: { event: WatermarkEvent; scale: number }) {
  const source = useApiSource(logoUrl(event.logo!));
  return source ? <Image pointerEvents="none" source={source} resizeMode="stretch" style={[boxStyle(event.area, scale) as ImageStyle, { opacity: event.opacity }]} /> : null;
}

/** The Watermark's text, centred in its area, with an outline of a twentieth of its size (as the renderer). */
function WatermarkText({ plan, event, font }: { plan: RenderPlan; event: WatermarkEvent; font: FontInfo | undefined }) {
  const faces = useLoadedFaces();
  if (!font) return null;
  const style = plan.watermark_style;
  const { area } = event;
  const baseline = area.y + area.height / 2 - event.size / 2 + (font.ascent / font.units) * event.size;
  const outline = style.outline ? Math.max(1, Math.round(style.size / 20)) : 0;
  const family = familyIn(faces, font) ?? undefined;
  const fontSize = cssFontSize(font, event.size);
  const common = { ...centred(font, family, event.text, area.x + area.width / 2, fontSize), y: baseline, fontFamily: family, fontSize };
  return (
    <G opacity={event.opacity}>
      {outline ? (
        <SvgText {...common} fill="#000000" stroke="#000000" strokeWidth={2 * outline} strokeLinejoin="round">
          {event.text}
        </SvgText>
      ) : null}
      <SvgText {...common} fill={style.colour}>
        {event.text}
      </SvgText>
    </G>
  );
}

/**
 * One panel slot: its video, always mounted (so that it keeps playing across Scenes), shown in the
 * current Scene's panel for the slot (hidden when the Scene has none), cropped where its path rests (stillCrop.ts: a phone
 * doesn't follow the face, as the render does);
 * or, in a Manual Scene (`slotView`), its picture placed as PicturePanel places one, or its
 * Background's colour or image. A `hidden` one (its deck parked) is still drawn, transparent, so that
 * its frame is ready. A keyed Manual picture moves with the playback. Blur's background panel is
 * blurred by the view's filter (Android 12 and later; plain, only darkened, before).
 */
export function PanelView({
  media,
  plan,
  panel,
  picture = null,
  colour = null,
  image = null,
  playback,
  hidden = false,
  scale,
  until,
}: {
  media: NativeMedia | undefined;
  plan: RenderPlan | null;
  panel: Panel | null;
  picture?: Picture | null;
  colour?: string | null;
  image?: string | null;
  playback: Playback;
  // A phone's decks set their own masters' sound (playback.ts, PreviewMusic): kept for the web's props.
  muted?: boolean;
  hidden?: boolean;
  scale: number;
  // Its Scene's end: until when the last point of its panel's path lasts (stillCrop.ts).
  until?: number;
}) {
  const moving = plan && picture && isKeyed(picture) ? picture : null;
  useMovingTick(moving ? playback : undefined);
  const imageSource = useApiSource(image ? mediaItemUrl(image) : null);
  const parked: ViewStyle = hidden ? { opacity: 0 } : {};
  let box: ViewStyle;
  let layer: ViewStyle = FILL;
  let video: ViewStyle;
  let fill: { colour: string | null; image: boolean } | null = null;
  if (plan && picture) {
    const view = pictureView(moving ? pictureAt(moving, playback.shownTime, plan) : picture, scale);
    box = { ...view.box, ...parked };
    layer = { ...FILL, overflow: "hidden", opacity: view.opacity, borderRadius: view.radius };
    video = view.inner;
  } else {
    const point = panel ? stillPoint(panel, until) : undefined;
    if (!plan || !panel || !point) {
      const filled = !!colour || !!image;
      box = { ...FILL, ...(filled ? { backgroundColor: colour ?? undefined } : {}), ...parked };
      video = { ...FILL, opacity: 0 };
      fill = filled ? { colour, image: !!image } : null;
    } else {
      box = { ...boxStyle(panel.area, scale), overflow: "hidden", ...parked };
      const width = panel.area.width * scale;
      const height = panel.area.height * scale;
      video = {
        position: "absolute",
        left: (-point.x / panel.crop_width) * width,
        top: (-point.y / panel.crop_height) * height,
        width: (plan.source_width / panel.crop_width) * width,
        height: (plan.source_height / panel.crop_height) * height,
        filter: panel.blur ? [{ blur: BLUR_SIGMA * scale }, { brightness: BLUR_BRIGHTNESS }] : undefined,
      };
    }
  }
  return (
    <View pointerEvents="none" style={[{ position: "absolute" }, box]}>
      {fill?.image && imageSource ? <Image key="image" source={imageSource} resizeMode="cover" style={StyleSheet.absoluteFill} /> : null}
      <View key="layer" style={layer}>
        <VideoSurface media={media} style={video} />
      </View>
    </View>
  );
}

/** The Cue on screen, with its spoken Word highlighted as the Caption Style says, moved while it is. */
function Captions({ plan, font, playback, edit }: { plan: RenderPlan; font: FontInfo | undefined; playback: Playback; edit: StageEdit }) {
  const key = useShown(playback, (time) => {
    const index = plan.captions.findIndex((cue) => cue.start <= time && time < cue.end);
    if (index === -1) return "";
    const word = cueWords(plan.captions[index]).findIndex((w) => w.start <= time && time < w.end);
    return `${index}:${word}`;
  });
  if (!key || !font) return null;
  const [index, word] = key.split(":").map(Number);
  const cue = plan.captions[index];
  return (
    <G transform={edit.transform(cueStageId(cue.key), cue.area) ?? edit.transform("captions", cue.area)}>
      <CaptionLines cue={cue} active={word} plan={plan} font={font} />
    </G>
  );
}

function CaptionLines({ cue, active, plan, font }: { cue: Cue; active: number; plan: RenderPlan; font: FontInfo }) {
  const [row, index] = cueWordAt(cue, active);
  return (
    <>
      {cue.lines.map((_, i) => (
        <CaptionLine key={i} cue={cue} row={i} active={i === row ? index : -1} plan={plan} font={font} />
      ))}
    </>
  );
}

// The lines whose measures were written to the playback log, so that each is written once.
const loggedLines = new Set<string>();

/**
 * What sets `text` centred on `centreX` in an <SvgText>. When the Face's own widths are known, each
 * letter is put where they say, as the export's planner places it: a phone's text engine may space
 * letters its own way (Xiaomi's sets them closer than the Face says, and starts the line where a line
 * of the Face's width would), and the line then came out narrower than its box, off its centre, with
 * its colours ending inside words. Without them, the line is anchored in its middle and the phone
 * spaces it.
 */
function centred(font: FontInfo, family: string | undefined, text: string, centreX: number, fontSize: number, tracking = 0) {
  if (!family || !hasMetrics(font.id)) return { x: trackedX(centreX, tracking), textAnchor: "middle" as const, letterSpacing: tracking || undefined };
  const metrics = fontMetrics(font.id);
  const width = (part: string) => cssWidth(metrics, part, fontSize);
  return { x: letterXs(text, centreX - trackedWidth(text, width, tracking) / 2, width, tracking), textAnchor: "start" as const };
}

/**
 * A line of text in parts that differ in colour (the spoken Word, an emphasised run), centred on `centreX`.
 * With the Face's widths known, each part is a text of its own whose letters are put where the Face
 * says (letterXs), so that the parts can't come out on top of each other however the phone spaces
 * text. Without them the line is one text, spaced by the phone, and a part with a colour of its own
 * is the same line drawn again in that colour over it, cut to the part's span (colourSpans).
 */
function Runs({
  parts,
  centreX,
  baseline,
  font,
  family,
  fontSize,
  tracking,
  fill,
  stroke,
  strokeWidth,
  transform,
}: {
  parts: { text: string; fill?: string }[];
  centreX: number;
  baseline: number;
  font: FontInfo;
  family: string | undefined;
  fontSize: number;
  tracking: number;
  fill: string;
  stroke?: string;
  strokeWidth?: number;
  transform?: string;
}) {
  const measured = useMeasured();
  const id = `run${useId().replace(/[^\w-]/g, "")}`;
  const line = lineOf(parts);
  const placed = !!family && hasMetrics(font.id);
  const width = widthOf(measured, font, family ?? null, fontSize);
  const lineWidth = trackedWidth(line, width, tracking);
  useEffect(() => {
    const key = `${font.id}|${family ?? ""}|${fontSize.toFixed(1)}|${line}`;
    if (!line || loggedLines.has(key) || loggedLines.size > 200) return;
    loggedLines.add(key);
    logEvent("text", `${font.id} ${family ? "loaded" : "not loaded"}, ${placed ? "letters placed from its file" : "spaced by the phone"}, size ${fontSize.toFixed(1)}, ${Math.round(lineWidth)} wide: ${line.slice(0, 40)}`);
  }, [font.id, family, fontSize, line, lineWidth, placed]);
  if (!line) return null;
  const text = { y: baseline, fontFamily: family, fontSize, stroke, strokeWidth, strokeLinejoin: "round" as const };
  if (placed) {
    const joined = parts.map((part) => part.text).join("");
    const lead = joined.length - joined.trimStart().length;
    const xs = letterXs(line, centreX - lineWidth / 2, width, tracking);
    let at = -lead;
    return (
      <G transform={transform}>
        {parts.map((part, index) => {
          const from = Math.max(at, 0);
          at += part.text.length;
          const shown = line.slice(from, Math.max(at, 0)).trimEnd();
          return shown ? (
            <SvgText key={index} {...text} x={xs.slice(from, from + shown.length)} textAnchor="start" fill={part.fill ?? fill}>
              {shown}
            </SvgText>
          ) : null;
        })}
      </G>
    );
  }
  const spans = colourSpans(
    parts.map((part) => (part.fill && part.fill !== fill ? part : { text: part.text })),
    centreX,
    width,
    tracking,
  );
  const anchored = { ...text, x: trackedX(centreX, tracking), textAnchor: "middle" as const, letterSpacing: tracking || undefined };
  // Tall enough for any letter of the line, its outline and its growing.
  const band = { y: baseline - 3 * fontSize, height: 5 * fontSize };
  return (
    <G transform={transform}>
      {spans.length ? (
        <Defs>
          {spans.map((span) => (
            <ClipPath key={span.index} id={`${id}p${span.index}`}>
              <Rect x={span.x0} y={band.y} width={Math.max(0, span.x1 - span.x0)} height={band.height} />
            </ClipPath>
          ))}
        </Defs>
      ) : null}
      <SvgText {...anchored} fill={fill}>
        {line}
      </SvgText>
      {spans.map((span) => (
        <SvgText key={span.index} {...anchored} fill={parts[span.index].fill} clipPath={`url(#${id}p${span.index})`}>
          {line}
        </SvgText>
      ))}
    </G>
  );
}

function CaptionLine({ cue, row, active, plan, font }: { cue: Cue; row: number; active: number; plan: RenderPlan; font: FontInfo }) {
  const style = plan.caption_style;
  const { area, size } = cue;
  const centreX = area.x + area.width / 2;
  const baseline = cueLineMiddle(cue, row) - size / 2 + (font.ascent / font.units) * size;
  const fontSize = cssFontSize(font, size);
  const family = familyIn(useLoadedFaces(), font) ?? undefined;
  const words = cue.lines[row].map((word) => word.text);
  const parts = (colours: boolean) =>
    words.map((text, i) => ({
      text: i < words.length - 1 ? `${text} ` : text,
      fill: colours && i === active && style.highlight === "colour" ? style.active_colour : undefined,
    }));
  const common = { parts: [] as { text: string; fill?: string }[], centreX, baseline, font, family, fontSize, tracking: style.tracking };
  const shadow = style.shadow.colour;
  return (
    <G>
      {style.highlight === "box" && active >= 0 ? <HighlightBox words={words} active={active} centreX={centreX} baseline={baseline} size={size} font={font} style={style} /> : null}
      <Shadow shadow={style.shadow}>
        <Runs {...common} parts={parts(false)} fill={shadow} stroke={style.outline > 0 ? shadow : undefined} strokeWidth={2 * style.outline} />
      </Shadow>
      {/* The outline under the letters (the web's paint-order: stroke), then the letters over it. */}
      {style.outline > 0 ? <Runs {...common} parts={parts(false)} fill={style.outline_colour} stroke={style.outline_colour} strokeWidth={2 * style.outline} /> : null}
      <Runs {...common} parts={parts(true)} fill={style.colour} />
    </G>
  );
}

/** A line's drop `shadow` under it, as the renderer draws it: moved, faded and blurred. Nothing when off. */
function Shadow({ shadow, children }: { shadow: DropShadow; children: ReactNode }) {
  const id = `shadow${useId().replace(/[^\w-]/g, "")}`;
  const drawn = drawnShadow(shadow);
  if (!drawn) return null;
  return (
    <G transform={`translate(${drawn.x} ${drawn.y})`} opacity={drawn.opacity} filter={drawn.sigma ? `url(#${id})` : undefined}>
      {drawn.sigma > 0 ? (
        <Defs>
          <Filter id={id} filterUnits="userSpaceOnUse" x={-10000} y={-10000} width={30000} height={30000}>
            <FeGaussianBlur stdDeviation={drawn.sigma} />
          </Filter>
        </Defs>
      ) : null}
      {children}
    </G>
  );
}

/** The box of the active colour behind the spoken Word, as the renderer draws it (_highlight_box). */
function HighlightBox({ words, active, centreX, baseline, size, font, style }: { words: string[]; active: number; centreX: number; baseline: number; size: number; font: FontInfo; style: CaptionStyle }) {
  const family = familyIn(useLoadedFaces(), font);
  const measured = useMeasured();
  const fontSize = cssFontSize(font, size);
  const { before, word, line } = wordSpan(words, active, widthOf(measured, font, family, fontSize), style.tracking);
  const { padX, padY, radius } = highlightShape(style, size);
  const cap = (font.cap_height / font.units) * size;
  const height = cap + 2 * padY;
  return (
    <Rect
      x={centreX - line / 2 + before - padX}
      y={baseline - cap - padY}
      width={word + 2 * padX}
      height={height}
      rx={Math.min(Math.round(radius), Math.floor(height / 2))}
      fill={style.active_colour}
    />
  );
}

function stagger(hook: HookEvent, style: HookStyle, steps: number): number {
  if (style.animation_in === "none" || !steps) return 0;
  const [on, off] = hookEnds(hook, style);
  return Math.max(0, Math.min(HOOK_STAGGER_SECS, (hook.end - hook.start - on - off) / steps));
}

// A transform growing what is drawn about (`x`, `y`) by `scale` (the web's transform-box: fill-box).
const grownAbout = (scale: number, x: number, y: number) => (scale === 1 ? undefined : `translate(${x} ${y}) scale(${scale}) translate(${-x} ${-y})`);

/**
 * The hook's boxes, lines, Kicker and Quote Mark while it is on screen, animated on and off as its
 * style says: the Kicker first, then the lines one by one; moved by `moving` while it is. A `still`
 * one (selected) is shown whole while paused in its time.
 */
function Hook({ plan, hook, font, playback, moving, still = false }: { plan: RenderPlan; hook: HookEvent; font: FontInfo | undefined; playback: Playback; moving: string | undefined; still?: boolean }) {
  const style = plan.hook_style;
  const first = hook.kicker ? 1 : 0;
  const steps = first + hook.lines.length - 1;
  const step = stagger(hook, style, steps);
  const key = useShown(playback, (time, p) => {
    if (still && !p.playing && hook.start <= time && time < hook.end) return Array.from({ length: steps + 1 }, () => "1 1 0").join("|");
    const looks = Array.from({ length: steps + 1 }, (_, rank) => hookLook(time, hook, style, rank * step));
    if (looks.every((look) => look === null)) return null;
    return looks.map((look) => (look ?? [0, 1, 0]).map((value) => value.toFixed(3)).join(" ")).join("|");
  });
  const faces = useLoadedFaces();
  if (!key || !font) return null;
  const looks = key.split("|").map((look) => look.split(" ").map(Number));
  const family = familyIn(faces, font) ?? undefined;
  const moved = (rank: number, children: ReactNode, k?: number) => {
    const [opacity, , below] = looks[rank];
    return (
      <G key={k} opacity={opacity} transform={below ? `translate(0 ${below})` : undefined}>
        {children}
      </G>
    );
  };
  const outline = style.outline > 0;
  const text = (i: number, fill: string, emphasis: string, stroke?: string) => {
    const [x, baseline] = hook.anchors[i];
    const grown = grownAbout(looks[first + i][1], x, baseline - hook.size * 0.35);
    return (
      <Runs
        parts={runs(hook.lines[i], hook.emphasis[i]).map(([part, emphasised]) => ({ text: part, fill: emphasised ? emphasis : undefined }))}
        centreX={x}
        baseline={baseline}
        font={font}
        family={family}
        fontSize={cssFontSize(font, hook.size)}
        tracking={style.tracking}
        fill={fill}
        stroke={stroke}
        strokeWidth={stroke ? 2 * style.outline : undefined}
        transform={grown}
      />
    );
  };
  const strips = hook.boxes.length > 1;
  const border = hookBorder(style);
  const kicker = hook.kicker;
  const quote = hook.quote;
  const panel = hook.panel;
  return (
    <G transform={moving}>
      {panel ? (
        <G opacity={looks[0][0]}>
          <Rect x={panel.x} y={panel.y} width={panel.width} height={panel.height} fill={style.box_colour} fillOpacity={style.box_opacity} />
          {border > 0 ? <Rect x={panel.x} y={panel.y} width={panel.width} height={border} fill={style.border_colour} /> : null}
        </G>
      ) : null}
      {style.box_opacity > 0
        ? hook.boxes.map((box, i) => {
            const rank = strips ? first + i : first;
            const radius = Math.min(style.radius, Math.floor(box.height / 2));
            return moved(
              rank,
              <G transform={grownAbout(looks[rank][1], box.x + box.width / 2, box.y + box.height / 2)}>
                <Rect
                  x={box.x + border}
                  y={box.y + border}
                  width={box.width - 2 * border}
                  height={box.height - 2 * border}
                  rx={Math.max(radius - border, 0)}
                  fill={style.box_colour}
                  fillOpacity={style.box_opacity}
                />
                {border > 0 ? (
                  <Rect
                    x={box.x + border / 2}
                    y={box.y + border / 2}
                    width={box.width - border}
                    height={box.height - border}
                    rx={Math.max(radius - border / 2, 0)}
                    fill="none"
                    stroke={style.border_colour}
                    strokeWidth={border}
                  />
                ) : null}
              </G>,
              i,
            );
          })
        : null}
      {kicker
        ? moved(
            0,
            <G transform={grownAbout(looks[0][1], kicker.box.x + kicker.box.width / 2, kicker.box.y + kicker.box.height / 2)}>
              <Rect x={kicker.box.x} y={kicker.box.y} width={kicker.box.width} height={kicker.box.height} rx={Math.floor(kicker.box.height / 2)} fill={style.kicker_box_colour} />
              <SvgText {...centred(font, family, kicker.text, kicker.anchor[0], cssFontSize(font, kicker.size))} y={kicker.anchor[1]} fontFamily={family} fontSize={cssFontSize(font, kicker.size)} fill={style.kicker_colour}>
                {kicker.text}
              </SvgText>
            </G>,
          )
        : null}
      {hook.lines.map((_, i) =>
        moved(
          first + i,
          <>
            <Shadow shadow={style.shadow}>{text(i, style.shadow.colour, style.shadow.colour, outline ? style.shadow.colour : undefined)}</Shadow>
            {outline ? text(i, style.outline_colour, style.outline_colour, style.outline_colour) : null}
            {text(i, style.colour, style.emphasis_colour)}
          </>,
          i,
        ),
      )}
      {quote
        ? moved(
            first,
            <G transform={`translate(${quote.x} ${quote.y})${looks[first][1] === 1 ? "" : ` scale(${looks[first][1]})`}`}>
              <Rect width={quote.width} height={quote.height} rx={Math.round(QUOTE_RADIUS * quote.width)} fill={style.quote_colour} />
              <Path d={quoteMarks(quote.width)} fill="#FFFFFF" />
            </G>,
          )
        : null}
    </G>
  );
}

function quoteMarks(width: number): string {
  const scale = width / 100;
  const r = QUOTE_DOT_RADIUS;
  const c = 0.5523 * r;
  const at = (x: number, y: number) => `${(x * scale).toFixed(1)} ${(y * scale).toFixed(1)}`;
  return QUOTE_DOTS.map(
    ([x, y]) =>
      `M ${at(x + r, y)} C ${at(x + r, y + c)} ${at(x + c, y + r)} ${at(x, y + r)} ` +
      `C ${at(x - c, y + r)} ${at(x - r, y + c)} ${at(x - r, y)} C ${at(x - r, y - c)} ${at(x - c, y - r)} ${at(x, y - r)} ` +
      `C ${at(x + c, y - r)} ${at(x + r, y - c)} ${at(x + r, y)} Z ` +
      `M ${at(x - r, y)} C ${at(x - r, y - 1.5 * r)} ${at(x - 0.4 * r, y - 2.3 * r)} ${at(x + 0.8 * r, y - 2.6 * r)} ` +
      `L ${at(x + 0.8 * r, y - 1.9 * r)} C ${at(x + 0.1 * r, y - 1.7 * r)} ${at(x - 0.1 * r, y - 1.3 * r)} ${at(x - 0.1 * r, y - r)} Z`,
  ).join(" ");
}

// A line cut into its plain and emphasised parts, counting characters as Python does (code points).
function runs(line: string, spans: [number, number][]): [string, boolean][] {
  const chars = Array.from(line);
  const parts: [string, boolean][] = [];
  let at = 0;
  for (const [start, end] of spans) {
    if (start > at) parts.push([chars.slice(at, start).join(""), false]);
    parts.push([chars.slice(start, end).join(""), true]);
    at = end;
  }
  if (at < chars.length) parts.push([chars.slice(at).join(""), false]);
  return parts;
}

/**
 * Play and pause, a scrubber over the Clip, the time, with `rates` the playback rate, with `loop` the
 * loop button, and `tools`, and "Play clip" and "Play ending" (not when `compact`). While `hidden`,
 * faded out and not touchable.
 */
function Transport({
  playback,
  compact = false,
  rates = false,
  tools,
  hidden = false,
  loop,
  onPlay,
}: {
  playback: Playback;
  compact?: boolean;
  rates?: boolean;
  tools?: ReactNode;
  hidden?: boolean;
  loop?: import("@/shared/pages/job/editor/ClipPreview").LoopControl;
  onPlay?: () => void;
}) {
  const t = useTokens();
  const playing = usePlayback(playback, (_, p) => p.playing);
  const tenths = usePlayback(playback, (time) => Math.round(time * 10));
  const duration = playback.duration;
  return (
    <View pointerEvents={hidden ? "none" : "auto"} style={{ gap: 8, opacity: hidden ? 0 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 8 : 12 }}>
        <Button variant="secondary" size="icon" onPress={() => (onPlay ? onPlay() : playback.toggle())} accessibilityLabel={playing ? "Pause" : "Play"}>
          {playing ? <Pause size={18} color={t.text} /> : <Play size={18} color={t.text} />}
        </Button>
        <Scrubber value={Math.min(tenths / 10, duration)} max={Math.max(duration, 0.1)} onSeek={(time) => playback.seek(time)} />
        <T size={compact ? "xs" : "sm"} tone="muted" tabular>
          {`${formatPrecise(Math.max(0, tenths / 10))} / ${formatPrecise(duration)}`}
        </T>
        {loop ? <LoopButton loop={loop} /> : null}
        {rates ? <RateMenu playback={playback} /> : null}
        {tools}
      </View>
      {!compact ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button variant="primary" size="sm" onPress={() => playback.play(0)} leading={Play}>
            Play clip
          </Button>
          <Button size="sm" onPress={() => playback.play(Math.max(0, duration - ENDING_SECS))} leading={SkipForward}>
            Play ending
          </Button>
        </View>
      ) : null}
    </View>
  );
}

/** The web's range input over the Clip, by touch: a tap or a drag along it seeks there, in 0.1 s steps. */
function Scrubber({ value, max, onSeek }: { value: number; max: number; onSeek: (time: number) => void }) {
  const t = useTokens();
  const [width, setWidth] = useState(0);
  const at = (x: number) => Math.round(Math.min(Math.max(x / Math.max(width, 1), 0), 1) * max * 10) / 10;
  const handlers = touchProps("scrubber", { x: width / 2, y: 22, width, height: 44, rotation: 0 }, 1, {
    down: (finger) => onSeek(at(finger.point.x)),
    move: (fingers) => onSeek(at(fingers[0].point.x)),
    up: () => {},
    cancel: () => {},
  });
  const share = max > 0 ? value / max : 0;
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Position in the clip"
      accessibilityValue={{ min: 0, max: Math.round(max * 10), now: Math.round(value * 10), text: formatPrecise(value) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => onSeek(Math.min(max, Math.max(0, value + (event.nativeEvent.actionName === "increment" ? 1 : -1))))}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      {...handlers}
      style={{ flex: 1, minWidth: 0, height: 44, justifyContent: "center" }}
    >
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: t.fill }}>
        <View style={{ width: `${share * 100}%`, height: 4, borderRadius: 2, backgroundColor: t.accent }} />
      </View>
      <View pointerEvents="none" style={{ position: "absolute", left: share * width - 10, width: 20, height: 20, borderRadius: 10, backgroundColor: "#fff", shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 3, elevation: 2 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { overflow: "hidden", backgroundColor: "#000", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  watermark: { borderWidth: 1, borderColor: "rgba(255,255,255,0.7)", borderStyle: "dashed", borderRadius: 4 },
});
