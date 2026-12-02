import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { RenderPlan, TransitionEvent } from "@/shared/api";
import { silencedForCopy } from "@/shared/pages/job/editor/effectedCopy";
import { MAX_DRIFT_SECS } from "@/shared/pages/job/editor/follow";
import { loudness, segmentSound } from "@/shared/pages/job/editor/loudness";
import { PANEL_SLOTS, slotView } from "@/shared/pages/job/editor/picture";
import { onOwnVideos, Playback, usePlayback, useShown } from "@/shared/pages/job/editor/playback";
import { sceneAt, firstSceneOf } from "@/shared/pages/job/editor/ScenesTrack";
import { TRANSITIONS, type LayerLook, type TransitionLook } from "@/shared/pages/job/editor/transitions";
import { PanelView } from "./ClipPreview";
import { coversFrame } from "./covers";
import { Graded } from "./GradeLook";
import { useMediaSource, useNativeMedia } from "./nativeMedia";
import { BehindOverlays } from "./PreviewOverlays";
import { setVolume } from "./PreviewMusic";
import { CopiedSourceSegment, MediaSegment, segmentScene } from "./PreviewSegments";
import { useStageScale } from "./stageContext";
import { layerStyle, type LookStore } from "./transitionStyle";

// Ported from frontend/src/pages/job/editor/PreviewTransitions.tsx. The looks are drawn as far as a
// phone's views can (transitionStyle.ts says what is left out); the ghost is a third set of players.

const READY_SECS = 2;
const UNSTYLED: TransitionLook = { outgoing: {}, incoming: {}, veil: {} };

/**
 * The plan's Transitions, imitated: the main playback goes on into the next Segment where a
 * Transition starts, and over it the Segment before keeps playing on a playback of its own (its
 * "ghost"), over exactly the Transition's time. The kind's look styles the ghost, the `incoming`
 * Segments' picture layer under it and a veil over both; the ghost's sound gives way to the incoming
 * one's along the Transition's sound.
 */
export function PreviewTransitions({
  plan,
  playback,
  src,
  jobId,
  incoming,
}: {
  plan: RenderPlan | null;
  playback: Playback;
  src: string;
  jobId: string;
  // The Segments' picture layer's look (ClipPreview's IncomingLayer reads it).
  incoming: LookStore;
}) {
  const transitions = plan?.transitions ?? [];
  const near = useShown(playback, (time) => transitions.findIndex((t) => time >= t.start - READY_SECS && time < t.end));
  if (!plan || near === -1) return null;
  const transition = transitions[near];
  const index = plan.segments.findIndex((segment) => segment.start < transition.start && Math.abs(segment.end - transition.end) < 0.01);
  if (index === -1) return null;
  return <Ghost key={`${near}:${transition.start}`} plan={plan} transition={transition} index={index} playback={playback} src={src} jobId={jobId} incoming={incoming} />;
}

function Ghost({
  plan,
  transition,
  index,
  playback,
  src,
  jobId,
  incoming,
}: {
  plan: RenderPlan;
  transition: TransitionEvent;
  index: number;
  playback: Playback;
  src: string;
  jobId: string;
  incoming: LookStore;
}) {
  const scale = useStageScale();
  const segment = plan.segments[index];
  const ghost = useMemo(() => new Playback(), []);
  ghost.setSegments([{ ...segment, media: segment.media ?? null }]);
  const sceneIndex = usePlayback(ghost, (time) => sceneAt(plan, time, index));
  const scene = plan.scenes[sceneIndex];
  const own = onOwnVideos(segment);
  const first = firstSceneOf(plan, index);
  const scenes = plan.scenes.slice(first, first + segment.scenes);
  const slots = own ? 0 : Math.min(PANEL_SLOTS, Math.max(1, ...scenes.map((each) => (each.layout === "manual" ? 2 : each.panels.length))));
  const videos = useNativeMedia(useMediaSource(own ? null : src), slots);
  const [looks, setLooks] = useState<{ outgoing: LayerLook; veil: LayerLook; inside: boolean }>({ outgoing: {}, veil: {}, inside: false });

  useEffect(() => {
    if (own || !videos[0]) return;
    ghost.attachDeck(0, videos[0].element, ...videos.slice(1).map((each) => each.element));
    return () => ghost.attachDeck(0, null);
  }, [ghost, own, videos]);

  useEffect(() => {
    const sync = () => {
      const time = playback.shownTime;
      const inside = time >= transition.start && time < transition.end;
      const share = (time - transition.start) / (transition.end - transition.start);
      const look = inside ? TRANSITIONS[transition.kind].look(Math.min(1, Math.max(0, share)), transition) : UNSTYLED;
      setLooks((old) =>
        old.inside === inside && JSON.stringify(old.outgoing) === JSON.stringify(look.outgoing) && JSON.stringify(old.veil) === JSON.stringify(look.veil)
          ? old
          : { outgoing: look.outgoing, veil: look.veil, inside },
      );
      incoming.set(look.incoming);
      if (own) return;
      ghost.setRate(playback.rate);
      const master = videos[0];
      const copied = silencedForCopy({ kind: "segment", id: segment.id }, playback);
      if (master) setVolume(master.element, inside && !copied ? loudness(segmentSound(segment, plan.source_volume, transition), time) : 0);
      if (!inside) {
        if (ghost.playing) ghost.pause();
        if (time < transition.start && Math.abs(ghost.time - transition.start) > MAX_DRIFT_SECS) ghost.seek(transition.start);
        return;
      }
      if (Math.abs(ghost.time - time) > MAX_DRIFT_SECS) ghost.seek(time);
      if (playback.playing && !ghost.playing) ghost.play();
      if (!playback.playing && ghost.playing) ghost.pause();
    };
    sync();
    const unsubscribe = playback.subscribe(sync);
    return () => {
      unsubscribe();
      incoming.set({});
    };
  }, [playback, ghost, transition, segment, own, plan.source_volume, incoming, videos]);

  const size = { width: plan.width * scale, height: plan.height * scale };
  const outgoing = layerStyle(looks.outgoing, size);
  const veil = layerStyle(looks.veil, size);
  return (
    <>
      <View pointerEvents="none" style={[outgoing.clip, { opacity: looks.inside ? (outgoing.clip.opacity ?? 1) : 0 }]}>
        <View style={outgoing.inner}>
          {segment.media ? (
            <MediaSegment plan={plan} segment={segment} end={segment.end} scene={segmentScene(plan, index)} playback={playback} fade={transition} />
          ) : own ? (
            <CopiedSourceSegment plan={plan} index={index} end={segment.end} playback={playback} src={src} jobId={jobId} fade={transition} />
          ) : (
            <Graded grade={segment.grade} style={{ backgroundColor: "#000" }}>
              <PanelView media={videos[0]} plan={plan} {...slotView(scene, 0)} until={scene?.end} playback={ghost} scale={scale} />
              {scene?.layout === "manual" && !coversFrame(scene.picture, plan) ? <BehindOverlays plan={plan} playback={playback} /> : null}
              {videos.slice(1).map((each, slot) => (
                <PanelView key={slot} media={each} plan={plan} {...slotView(scene, slot + 1)} until={scene?.end} playback={ghost} scale={scale} />
              ))}
            </Graded>
          )}
        </View>
      </View>
      {looks.inside ? (
        <View pointerEvents="none" style={veil.clip}>
          <View style={veil.inner} />
        </View>
      ) : null}
    </>
  );
}
