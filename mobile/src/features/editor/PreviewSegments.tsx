import { useEffect, useMemo } from "react";
import { Image, StyleSheet, View } from "react-native";

import { mediaItemUrl, type RenderPlan, type ScenePlan, type SegmentPlan, type TransitionEvent } from "@/shared/api";
import { silencedForCopy } from "@/shared/pages/job/editor/effectedCopy";
import { follow } from "@/shared/pages/job/editor/follow";
import { changing, loudness, segmentSound } from "@/shared/pages/job/editor/loudness";
import { BLUR_BRIGHTNESS, BLUR_SIGMA, PANEL_SLOTS, slotView } from "@/shared/pages/job/editor/picture";
import { onOwnVideos, playable, useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { copyProgress, mediaPlay, segmentCopy, sourcePlay, useRetimedCopies, useRetimedCopy } from "@/shared/pages/job/editor/retimedCopy";
import { firstSceneOf, sceneAt } from "@/shared/pages/job/editor/ScenesTrack";
import { crossedBy } from "@/shared/pages/job/editor/transitionSound";
import { useApiSource } from "@/ui/ApiImage";
import { PanelView } from "./ClipPreview";
import { coversFrame } from "./covers";
import { Graded } from "./GradeLook";
import { useMediaSource, useNativeMedia } from "./nativeMedia";
import { PicturePanel } from "./PicturePanel";
import { BehindOverlays, CopyNote } from "./PreviewOverlays";
import { followCurve, setVolume } from "./PreviewMusic";
import { useStageScale, VideoSurface } from "./stageContext";
import { panelView } from "./stageStyle";

// Ported from frontend/src/pages/job/editor/PreviewSegments.tsx. A cut-out Segment (Background
// removal, ADR 0015) shows whole on a phone; Video Effects aren't drawn; Grades are approximated.

/**
 * The plan's Segments on videos of their own (`onOwnVideos`), over the Source's panels while they
 * play, in step with the playback: a Media Library video's, drawn as the Scene the plan gives it (its
 * picture over its Background), its sound at its volume; and one of the Source played from a Retimed
 * copy (reversed, or at a Speed a player won't play), its Scenes drawn from the copy.
 */
export function PreviewSegments({ plan, playback, src, jobId }: { plan: RenderPlan | null; playback: Playback; src: string; jobId: string }) {
  if (!plan || !plan.segments.some(onOwnVideos)) return null;
  const played = playable(plan.segments);
  const into = (i: number) => plan.transitions.find((transition) => Math.abs(transition.start - plan.segments[i].start) < 0.01);
  return (
    <>
      {plan.segments.map((segment, i) =>
        segment.media ? (
          <MediaSegment key={`${i}:${segment.start}`} plan={plan} segment={segment} end={played[i].end} scene={segmentScene(plan, i)} playback={playback} into={into(i)} />
        ) : onOwnVideos(segment) ? (
          <CopiedSourceSegment key={`${i}:${segment.start}`} plan={plan} index={i} end={played[i].end} playback={playback} src={src} jobId={jobId} into={into(i)} />
        ) : null,
      )}
    </>
  );
}

// Segment `index`'s (first) Scene.
export const segmentScene = (plan: RenderPlan, index: number): ScenePlan | undefined => plan.scenes[firstSceneOf(plan, index)];

/**
 * A video's Segment, shown until `end` (where it gives way); its sound brought in by `into` and taken
 * away by `fade`. Drawn from its `scene` (ADR 0007): the Background (its blurred cover panel, its
 * colour or its image), then the picture. Outside its span its video waits at its start.
 */
export function MediaSegment({
  plan,
  segment,
  end,
  scene,
  playback,
  fade,
  into,
}: {
  plan: RenderPlan;
  segment: SegmentPlan;
  end: number;
  scene: ScenePlan | undefined;
  playback: Playback;
  fade?: TransitionEvent;
  into?: TransitionEvent;
}) {
  const scale = useStageScale();
  const range = useMemo(() => segmentCopy(segment), [segment]);
  const copy = useRetimedCopy(segment.media, range);
  const { src, span } = useMemo(() => mediaPlay(segment, end, copy), [segment, end, copy]);
  const picture = scene?.picture;
  const cover = picture && scene.panels[0] ? panelView(scene.panels[0], picture.item_size, scale) : null;
  const [main, back] = useNativeMedia(useMediaSource(src), cover ? 2 : 1);
  const inside = useShown(playback, (time) => time >= span.start && time < span.end);

  useEffect(() => {
    if (!main) return;
    const sound = segmentSound(segment, 1, fade);
    const crossed = crossedBy(into);
    const sync = () => {
      follow(main.element, playback, span, true);
      if (back) {
        back.muted = true;
        follow(back.element, playback, span, true);
      }
      if (silencedForCopy({ kind: "segment", id: segment.id }, playback)) setVolume(main.element, 0);
      else if (!segment.silent && changing(sound)) followCurve(main.element, playback, sound, crossed);
      else setVolume(main.element, segment.silent ? 0 : loudness(sound, playback.shownTime, crossed));
    };
    sync();
    return playback.subscribe(sync);
  }, [playback, segment, end, fade, into, span, main, back]);

  const imageSource = useApiSource(scene?.image ? mediaItemUrl(scene.image) : null);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden", opacity: inside ? 1 : 0 }]}>
      <Graded grade={segment.grade} style={{ backgroundColor: scene?.colour ?? "#000" }}>
        {imageSource ? <Image source={imageSource} resizeMode="cover" style={StyleSheet.absoluteFill} /> : null}
        {cover ? (
          <View style={cover.box}>
            <VideoSurface media={back} style={[cover.inner, { filter: [{ blur: BLUR_SIGMA * scale }, { brightness: BLUR_BRIGHTNESS }] }]} />
          </View>
        ) : null}
        {!coversFrame(picture, plan) ? <BehindOverlays plan={plan} playback={playback} /> : null}
        {picture ? <PicturePanel picture={picture} frame={plan} playback={playback} media={<VideoSurface media={main} style={StyleSheet.absoluteFill} />} /> : null}
      </Graded>
      {range && copy && !copy.url ? <CopyNote text={copyProgress(range, copy, "video")} place={{ bottom: "8%" }} /> : null}
    </View>
  );
}

/**
 * Segment `index` of `plan`, of the Source played from a Retimed copy (reversed, or at a Speed a
 * player won't play), shown until `end`: its Scenes' panels drawn as the decks draw them, from a
 * master and followers of its own playing the copy, at the Clip's own volume times its own, through
 * its fades. Outside its span they wait at its start. Until the copy is made they hold the Source's
 * `src` at the frame the copy shows first, with its progress.
 */
export function CopiedSourceSegment({
  plan,
  index,
  end,
  playback,
  src,
  jobId,
  fade,
  into,
}: {
  plan: RenderPlan;
  index: number;
  end: number;
  playback: Playback;
  src: string;
  jobId: string;
  fade?: TransitionEvent;
  into?: TransitionEvent;
}) {
  const scale = useStageScale();
  const segment = plan.segments[index];
  const range = useMemo(() => segmentCopy(segment)!, [segment]);
  const [copy] = useRetimedCopies([{ job: jobId, range }]);
  const frame = 1 / (plan.fps > 0 ? plan.fps : 30);
  const { src: shown, span } = useMemo(() => sourcePlay(segment, end, range, copy, src, frame), [segment, end, range, copy, src, frame]);
  const first = firstSceneOf(plan, index);
  const own = plan.scenes.slice(first, first + segment.scenes);
  const slots = Math.min(PANEL_SLOTS, Math.max(1, ...own.map((scene) => (scene.layout === "manual" ? 2 : scene.panels.length))));
  const videos = useNativeMedia(useMediaSource(shown), slots);
  const sceneIndex = useShown(playback, (time) => sceneAt(plan, time, index));
  const scene = plan.scenes[sceneIndex];
  const inside = useShown(playback, (time) => time >= span.start && time < span.end);

  useEffect(() => {
    const [master, ...followers] = videos;
    if (!master) return;
    for (const follower of followers) follower.muted = true;
    const sound = segmentSound(segment, plan.source_volume, fade);
    const crossed = crossedBy(into);
    const sync = () => {
      follow(master.element, playback, span, true);
      for (const follower of followers) follow(follower.element, playback, span, true);
      if (silencedForCopy({ kind: "segment", id: segment.id }, playback)) setVolume(master.element, 0);
      else if (changing(sound)) followCurve(master.element, playback, sound, crossed);
      else setVolume(master.element, loudness(sound, playback.shownTime, crossed));
    };
    sync();
    return playback.subscribe(sync);
  }, [playback, segment, fade, into, span, plan.source_volume, videos]);

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden", opacity: inside ? 1 : 0 }]}>
      <Graded grade={segment.grade} style={{ backgroundColor: "#000" }}>
        {Array.from({ length: slots }, (_, slot) => (
          <PanelView key={slot} media={videos[slot]} plan={plan} {...slotView(scene, slot)} until={scene?.end} playback={playback} scale={scale} />
        ))}
      </Graded>
      {copy && !copy.url ? <CopyNote text={copyProgress(range, copy, "Segment")} place={{ bottom: "8%" }} /> : null}
    </View>
  );
}
