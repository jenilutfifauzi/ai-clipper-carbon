import { useEffect, useMemo } from "react";
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { mediaItemUrl, mediaProxyUrl, type OverlayEvent, type Picture, type RenderPlan } from "@/shared/api";
import { isAnimated, overlayLook, type Look } from "@/shared/pages/job/editor/animation";
import { follow } from "@/shared/pages/job/editor/follow";
import { useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { copyProgress, eventCopy, eventPlay, useRetimedCopy } from "@/shared/pages/job/editor/retimedCopy";
import { useApiSource } from "@/ui/ApiImage";
import { useMediaSource, useOneMedia } from "./nativeMedia";
import { PicturePanel } from "./PicturePanel";
import { useStageScale, VideoSurface } from "./stageContext";

export { coversFrame } from "./covers";

// Ported from frontend/src/pages/job/editor/PreviewOverlays.tsx. Background removal (ADR 0015)
// isn't drawn on a phone (the web cuts each frame on a canvas by its Matte): a cut-out Overlay shows
// whole. Video Effects aren't drawn; Grades are approximated (GradeLook.tsx).

/**
 * The plan's Overlays while they show, over the Source's (and videos') pictures and under the
 * captions, each drawn as its Picture: an image, or a video's small copy playing in step with the
 * playback at its Speed (muted: its sound plays with the music); in Reverse or at a Speed a player
 * won't play, from a Retimed copy. The `selected` ones show faintly outside their time too, and
 * whole while paused in their time.
 */
export function PreviewOverlays({
  plan,
  playback,
  selected,
  events = plan?.overlays ?? [],
}: {
  plan: RenderPlan | null;
  playback: Playback;
  selected: string[];
  events?: OverlayEvent[];
}) {
  if (!plan || !events.length) return null;
  return (
    <>
      {events.map((event, i) => (
        <OverlayView key={`${i}:${event.media}`} plan={plan} event={event} picture={event.picture} playback={playback} selected={selected.includes(event.id)} />
      ))}
    </>
  );
}

/** The plan's Overlays Behind the Main Track (ADR 0015), drawn as PreviewOverlays draws the others. */
export function BehindOverlays({ plan, playback, style }: { plan: RenderPlan; playback: Playback; style?: StyleProp<ViewStyle> }) {
  if (!plan.behind?.length) return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }, style]}>
      <PreviewOverlays plan={plan} playback={playback} selected={[]} events={plan.behind} />
    </View>
  );
}

const WHOLE: Look = [1, 1, 0];

function OverlayView({ plan, event, picture, playback, selected }: { plan: RenderPlan; event: OverlayEvent; picture: Picture; playback: Playback; selected: boolean }) {
  const shown = useShown(playback, (time) => time >= event.start && time < event.end);
  const { start, end, offset, speed, pitch, reverse, media, image, animation_in, animation_out, animation_ms } = event;
  const look = useMemo(() => {
    const animated = { start, end, animation_in, animation_out, animation_ms };
    if (!isAnimated(animated)) return undefined;
    return (time: number): Look => {
      if (selected && !playback.playing && start <= time && time < end) return WHOLE;
      return overlayLook(animated, time) ?? WHOLE;
    };
  }, [animation_in, animation_out, animation_ms, start, end, selected, playback]);
  const range = useMemo(() => (image ? null : eventCopy({ start, end, offset, speed, pitch, reverse })), [image, start, end, offset, speed, pitch, reverse]);
  const copy = useRetimedCopy(media, range);
  const { src, span } = useMemo(
    () => eventPlay({ start, end, offset, speed, pitch, reverse }, mediaProxyUrl(media), copy),
    [start, end, offset, speed, pitch, reverse, media, copy],
  );
  return (
    <>
      <PicturePanel
        picture={picture}
        frame={plan}
        playback={playback}
        hidden={!shown && !selected}
        faded={shown ? undefined : 0.25}
        look={look}
        grade={event.grade}
        blend={event.blend}
        media={image ? <OverlayImage media={media} /> : <OverlayVideo src={src} span={span} playback={playback} />}
      />
      {shown && range && copy && !copy.url ? <CopyNote text={copyProgress(range, copy)} place={{ top: "8%" }} /> : null}
    </>
  );
}

function OverlayImage({ media }: { media: string }) {
  const source = useApiSource(mediaItemUrl(media));
  return source ? <Image source={source} resizeMode="stretch" style={StyleSheet.absoluteFill} /> : null;
}

// An Overlay video, muted (its sound, when turned up, plays with the music), following the playback.
function OverlayVideo({ src, span, playback }: { src: string; span: Parameters<typeof follow>[2]; playback: Playback }) {
  const media = useOneMedia(useMediaSource(src));
  useEffect(() => {
    if (!media) return;
    media.muted = true;
    const sync = () => void follow(media.element, playback, span);
    sync();
    return playback.subscribe(sync);
  }, [media, playback, span]);
  return <VideoSurface media={media} style={StyleSheet.absoluteFill} />;
}

/** A Retimed copy's progress while it is made, over the stage. */
export function CopyNote({ text, place }: { text: string; place: ViewStyle }) {
  const scale = useStageScale();
  return (
    <View accessibilityLiveRegion="polite" pointerEvents="none" style={[{ position: "absolute", left: 0, right: 0, alignItems: "center" }, place]}>
      <Text style={{ borderRadius: 999, backgroundColor: "rgba(0,0,0,0.7)", paddingHorizontal: 12, paddingVertical: 4, color: "#fff", fontVariant: ["tabular-nums"], fontSize: Math.max(12, scale * 36), overflow: "hidden" }}>{text}</Text>
    </View>
  );
}
