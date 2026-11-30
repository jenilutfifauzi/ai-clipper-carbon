// Ported from frontend/src/pages/job/PreviewPlayer.tsx (keep in step with the web).
import { useVideoPlayer, VideoView, type VideoPlayer } from "expo-video";
import { Play, SkipForward } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { authToken } from "@/shared/api";
import { Button } from "@/ui/components";
import { RADIUS } from "@/ui/theme";

// How much of the ending "Play ending" plays.
const ENDING_SECS = 3;

/**
 * The Source, previewed between a Candidate's edges: "Play clip" plays it from its start and stops
 * at its end. Playback started anywhere inside the clip also stops at its end; outside it, the
 * player plays freely, to hear what comes before or after. When an edge moves, the player waits
 * at the new start, or just before the new end. `src` is a media URL of the API (`mediaUrl`),
 * fetched with the owner's token.
 */
export function PreviewPlayer({ src, start, end }: { src: string; start: number; end: number }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => void authToken().then(setToken, () => setToken(null)), []);
  if (token === undefined) return <Layout video={null} onPlay={null} onEnding={null} />;
  return <Player key={src} src={src} token={token} start={start} end={end} />;
}

function Player({ src, token, start, end }: { src: string; token: string | null; start: number; end: number }) {
  const player = useVideoPlayer({ uri: src, headers: token ? { Authorization: `Bearer ${token}` } : undefined }, (created) => {
    created.currentTime = start;
  });
  const range = useRef({ start, end });
  range.current = { start, end };
  const last = useRef<{ start: number; end: number } | null>(null);

  // Stop at the end, checked every frame (timeUpdate comes only every so often).
  useEffect(() => {
    let frame = 0;
    let armed = false;
    const tick = () => {
      if (armed && player.currentTime >= range.current.end) {
        player.pause();
        player.currentTime = range.current.end;
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    const subscription = player.addListener("playingChange", ({ isPlaying }) => {
      cancelAnimationFrame(frame);
      if (!isPlaying) return;
      const { start, end } = range.current;
      armed = player.currentTime >= start - 0.05 && player.currentTime < end;
      frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
      subscription.remove();
    };
  }, [player]);

  // An edge moved, while paused: wait at the new start, or just before the new end.
  useEffect(() => {
    const before = last.current;
    last.current = { start, end };
    if (player.playing) return;
    if (before && before.start === start && before.end !== end) seek(player, Math.max(start, end - ENDING_SECS));
    else seek(player, start);
  }, [player, start, end]);

  function play(from: number) {
    seek(player, from);
    player.play();
  }

  return (
    <Layout
      video={<VideoView player={player} nativeControls contentFit="contain" accessibilityLabel="Source preview" style={{ flex: 1 }} />}
      onPlay={() => play(start)}
      onEnding={() => play(Math.max(start, end - ENDING_SECS))}
    />
  );
}

function seek(player: VideoPlayer, time: number) {
  player.currentTime = time;
}

// The 16:9 black box (aspect-video rounded-control bg-black, a faint white edge) and the two buttons
// under it; until the player is made, the box is empty and the buttons wait.
function Layout({ video, onPlay, onEnding }: { video: ReactNode; onPlay: (() => void) | null; onEnding: (() => void) | null }) {
  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          width: "100%",
          aspectRatio: 16 / 9,
          borderRadius: RADIUS.control,
          overflow: "hidden",
          backgroundColor: "#000",
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.1)",
        }}
      >
        {video}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button variant="primary" leading={Play} onPress={onPlay ?? undefined} disabled={!onPlay}>
          Play clip
        </Button>
        <Button leading={SkipForward} onPress={onEnding ?? undefined} disabled={!onEnding}>
          Play ending
        </Button>
      </View>
    </View>
  );
}
