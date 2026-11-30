import { useEffect, useMemo } from "react";

import type { RenderPlan } from "@/shared/api";
import { copySounds, effectedAsks, lostCopy, setHeardFromCopy, urlOf, useEffectedVersion, type CopySound } from "@/shared/pages/job/editor/effectedCopy";
import { follow } from "@/shared/pages/job/editor/follow";
import { changing, loudness } from "@/shared/pages/job/editor/loudness";
import type { Playback } from "@/shared/pages/job/editor/playback";
import { useMediaSource, useOneMedia } from "./nativeMedia";
import { followCurve, setVolume } from "./PreviewMusic";

// Ported from frontend/src/pages/job/editor/PreviewEffected.tsx, a player (no view) per copy in place
// of a hidden <audio>.

/**
 * The plan's items heard from their Effected copies (effectedCopy.ts, ADR 0017): a player per copy
 * made, playing it at 1× in its item's own time, as loud as its item's own sound. Once its player
 * can play, its item is heard from it (`setHeardFromCopy`): the item's own media is then silent
 * while playing. Until then the item is heard from its own media, plain.
 */
export function PreviewEffected({ plan, playback }: { plan: RenderPlan | null; playback: Playback }) {
  const version = useEffectedVersion();
  const sounds = useMemo(() => {
    if (!plan) return [];
    const ready = effectedAsks(plan).flatMap((ask) => {
      const url = urlOf(ask);
      return url ? [{ kind: ask.kind, id: ask.id, url }] : [];
    });
    return copySounds(plan, ready);
    // `version` changes as copies are made.
  }, [plan, version]);
  return (
    <>
      {sounds.map((sound) => (
        <CopyPlayer key={`${sound.item.kind}:${sound.item.id}:${sound.url}`} sound={sound} playback={playback} />
      ))}
    </>
  );
}

function CopyPlayer({ sound, playback }: { sound: CopySound; playback: Playback }) {
  const media = useOneMedia(useMediaSource(sound.url));
  const { item } = sound;

  useEffect(() => {
    if (!media) return;
    const audio = media.element;
    const ready = () => setHeardFromCopy(item, media.readyState >= 3);
    const sync = () => {
      follow(audio, playback, sound.span, true);
      if (changing(sound.sound)) followCurve(audio, playback, sound.sound, sound.crossed);
      else setVolume(audio, loudness(sound.sound, playback.shownTime, sound.crossed));
    };
    const gone = () => {
      setHeardFromCopy(item, false);
      lostCopy(sound.url);
    };
    ready();
    media.addEventListener("canplay", ready);
    media.addEventListener("error", gone);
    sync();
    const unsubscribe = playback.subscribe(sync);
    return () => {
      unsubscribe();
      media.removeEventListener("canplay", ready);
      media.removeEventListener("error", gone);
      setHeardFromCopy(item, false);
      media.pause();
    };
  }, [media, playback, sound, item]);

  return null;
}
