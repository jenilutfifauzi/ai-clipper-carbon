import { useEffect, useMemo } from "react";

import { mediaItemUrl, type AudioEvent, type RenderPlan } from "@/shared/api";
import { silencedForCopy } from "@/shared/pages/job/editor/effectedCopy";
import { follow } from "@/shared/pages/job/editor/follow";
import { changing, eventSound, loudness, segmentSound, type Heard, type Share } from "@/shared/pages/job/editor/loudness";
import { onOwnVideos, type Playback, type PlayedSegment } from "@/shared/pages/job/editor/playback";
import { eventPlay, soundAsk, useRetimedCopies, type MediaPlay } from "@/shared/pages/job/editor/retimedCopy";
import { broughtIn } from "@/shared/pages/job/editor/transitionSound";
import { useMediaSource, useOneMedia, type NativeMedia } from "./nativeMedia";

// Ported from frontend/src/pages/job/editor/PreviewMusic.tsx. A phone has no Web Audio: each sound is
// an expo-video player (with no view), its volume set on every tick of the playback (so a keyed or
// faded sound follows its curve tick by tick, not as a scheduled curve), never louder than 1 (the web
// goes past it through a gain node, as the render does), and there is no master bus for Meters.

/** Sets how loud `element` plays: as loud as the player can, 0 to 1. */
export function setVolume(element: HTMLMediaElement, volume: number) {
  element.volume = Math.min(1, Math.max(0, volume));
}

/**
 * Sets how loud a keyed or faded sound's `element` plays at the playback's time (shown): its loudness
 * there, `crossed` by the Transition bringing it in; held at 0 while Muted. Called on every tick.
 */
export function followCurve(element: HTMLMediaElement, playback: Playback, event: Heard, crossed?: Share) {
  setVolume(element, loudness(event, playback.shownTime, crossed));
}

/**
 * The plan's music, heard in step with the preview's playback: a player per Music Clip (and Overlay
 * video's sound), playing its part of its song while the Clip's time is in it, at its volume through
 * its fades. A Music Clip of the Source plays the Source's `src` or its Retimed copy (of Job `jobId`).
 * The Clip's own sound (each deck's master, heard while its deck is live) is set to the plan's
 * `source_volume` times the Segment's own, through its fades, its share within a Transition, or 0
 * while Muted. An item heard from its Effected copy (PreviewEffected) is silent here while it plays.
 */
export function PreviewMusic({
  plan,
  playback,
  masters,
  src,
  jobId,
}: {
  plan: RenderPlan | null;
  playback: Playback;
  masters: (NativeMedia | null | undefined)[];
  src: string;
  jobId: string;
}) {
  const events = useMemo(() => plan?.audio ?? [], [plan]);
  const transitions = useMemo(() => plan?.transitions ?? [], [plan]);
  const brought = useMemo<Share>(() => (time) => broughtIn(transitions, time), [transitions]);
  const sourceVolume = plan?.source_volume ?? 1;
  const ducking = plan?.ducking;
  const sounds = useMemo(() => events.map((event) => eventSound(event, sourceVolume, ducking)), [events, sourceVolume, ducking]);
  const planned = useMemo(() => plan?.segments.map((segment) => segmentSound(segment, plan.source_volume)) ?? [], [plan]);
  const kinds = useMemo(() => events.map((event) => (plan?.overlays.some((overlay) => overlay.id === event.id) ? "overlay" : "music") as "overlay" | "music"), [events, plan]);
  const segmentIds = useMemo(() => plan?.segments.map((segment) => segment.id) ?? [], [plan]);
  const copies = useRetimedCopies(events.map((event) => soundAsk(event, jobId)));
  const played = events.map((event, i) => eventPlay(event, event.media ? mediaItemUrl(event.media) : src, copies[i]));

  useEffect(() => {
    const drafted = new WeakMap<PlayedSegment, Heard>();
    const soundOf = (shown: PlayedSegment) => drafted.get(shown) ?? drafted.set(shown, segmentSound(shown, sourceVolume)).get(shown)!;
    const sync = () => {
      const index = playback.shownSegmentIndex;
      const shown = playback.segments[index];
      const sound = onOwnVideos(shown) ? null : planned.length === playback.segments.length ? planned[index] : soundOf(shown);
      const volume = shown.muted ? 0 : sourceVolume * (shown.media ? 1 : (shown.volume ?? 1)) * brought(playback.shownTime);
      const id = segmentIds.length === playback.segments.length ? segmentIds[index] : (shown as { id?: string }).id;
      const copied = !!id && silencedForCopy({ kind: "segment", id }, playback);
      for (const media of masters) {
        if (!media) continue;
        if (copied) setVolume(media.element, 0);
        else if (sound && changing(sound)) followCurve(media.element, playback, sound, brought);
        else setVolume(media.element, volume);
      }
    };
    sync();
    return playback.subscribe(sync);
  }, [playback, masters, sourceVolume, planned, brought, segmentIds]);

  return (
    <>
      {events.map((event, i) => (
        <SoundPlayer key={key(event, i)} sound={sounds[i]} kind={kinds[i]} play={played[i]} playback={playback} />
      ))}
    </>
  );
}

// One sound's player: following the playback through its span, at its loudness.
function SoundPlayer({ sound, kind, play, playback }: { sound: Heard; kind: "overlay" | "music"; play: MediaPlay; playback: Playback }) {
  const media = useOneMedia(useMediaSource(play.src));
  const { span } = play;
  useEffect(() => {
    if (!media) return;
    const sync = () => {
      if (!follow(media.element, playback, span)) return;
      if (silencedForCopy({ kind, id: sound.id }, playback)) setVolume(media.element, 0);
      else if (changing(sound)) followCurve(media.element, playback, sound);
      else setVolume(media.element, loudness(sound, playback.shownTime));
    };
    sync();
    const unsubscribe = playback.subscribe(sync);
    return () => {
      unsubscribe();
      media.pause();
    };
  }, [media, playback, span, sound, kind]);
  return null;
}

const key = (event: AudioEvent, i: number) => `${i}:${event.media ?? "source"}`;
