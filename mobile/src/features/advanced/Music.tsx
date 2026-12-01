// Ported from frontend/src/pages/job/advanced/Music.tsx (keep in step with the web).
import { Copy, Link2, Music as MusicIcon, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import type { MediaItem, MusicClip } from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { DEFAULT_DUCK, DUCK_MAX, DUCK_MIN, FADE_MAX_SECS, ITEM_MIN_SECS, newId, round } from "@/shared/pages/job/advanced/edits";
import type { Playback } from "@/shared/pages/job/editor/playback";
import type { RetimedAsk } from "@/shared/pages/job/editor/retimedCopy";
import { Group } from "@/features/editor/StyleFields";
import { Button, Switch, T } from "@/ui/components";
import { Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { KeyedVolume, MutedSwitch } from "./KeyCluster";
import { SpeedFields } from "./SpeedFields";
import { FieldsHeading, IconAction } from "./TextLayers";
import { TimingFields } from "./TimingFields";

/**
 * A Music Clip of `item` at `at` (the playhead), as long as the song or what is left of the Clip,
 * Ducked under speech at DEFAULT_DUCK (said so, rather than left to the server's default for a new
 * song, ADR 0016).
 */
export function newMusicClip(item: MediaItem, at: number, duration: number): MusicClip {
  const length = item.duration ?? 0;
  let start = Math.max(0, Math.min(at, duration - ITEM_MIN_SECS));
  // From the start, when the playhead is too near the end for much of it.
  if (duration - start < Math.min(length, 1)) start = 0;
  return { id: newId(), media: item.id, start: round(start), secs: round(Math.min(length, duration - start)), offset: 0, volume: 1, fade_in: 0, fade_out: 0, keys: {}, duck: DEFAULT_DUCK };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** What a Music Clip is called: a song's (or video's) name, or the episode's sound for a Music Clip of the Source. */
export const musicName = (clip: MusicClip, item: MediaItem | undefined) => (clip.media === null ? "The episode's sound" : (item?.name ?? "Music"));

// A Switch's label, as the web's `text-sm font-medium` span.
function SwitchText({ children }: { children: string }) {
  return (
    <T size="sm" weight="500">
      {children}
    </T>
  );
}

/**
 * The selected Music Clip's volume, Muted, fades, Speech and, while it isn't Speech, its Duck under
 * speech and its depth (neither for the Source's sound, whose Words are speech and never Ducked), Speed (the Overlay's fields), part of its song (or,
 * of the Source's sound, the time in the episode it plays from) and time. Its volume is shown at the
 * playhead, and keyed there (`onVolume` writes a Keyframe once it has some), with its ‹ ◆ ›.
 */
export function MusicFields({
  clip,
  item,
  sourceLength,
  duration,
  playback,
  copy,
  onChange,
  onVolume,
  onFade,
  onSpeed,
  onReverse,
  onDuck,
  onSpeech,
  onDuplicate,
  onDelete,
  detached,
  effects,
}: {
  clip: MusicClip;
  // Its song; undefined while the library loads, and for the Source's sound.
  item: MediaItem | undefined;
  // The Source's, which a Music Clip of the Source reads.
  sourceLength: number;
  duration: number;
  playback: Playback;
  // The Retimed copy the preview plays it from, if any.
  copy: RetimedAsk | null;
  onChange: (clip: MusicClip, group: string) => void;
  onVolume: (volume: number, group: string) => void;
  // A fade set, as its Fade Ramp's handle sets it.
  onFade: (fade: "fade_in" | "fade_out", secs: number, group: string) => void;
  // Its Speed set (actions.ts' setSpeed), a change of `group`.
  onSpeed: (speed: number, group: string) => void;
  // Its Reverse turned on or off (actions.ts' setReverse).
  onReverse: (reverse: boolean) => void;
  // Its Duck under speech set (actions.ts' setDuck): off with null, else a depth in dB.
  onDuck: (duck: number | null, group?: string) => void;
  // Marked Speech or not (actions.ts' setSpeech), its Duck cleared when on.
  onSpeech: (speech: boolean) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  // A Detached sound's Segment (its `index` on the Main Track), while it is there to Reattach it to.
  detached?: { index: number; onReattach: () => void };
  // Its Audio Effects section (AudioEffectsFields), after its volume and fades.
  effects?: ReactNode;
}) {
  const t = useTokens();
  const episode = clip.media === null;
  const length = episode ? sourceLength : (item?.duration ?? clip.offset + clip.secs);
  // Each fade as long as 10 s, or as what the other leaves of the clip.
  const most = (other: number) => Math.max(0, Math.min(FADE_MAX_SECS, clip.secs - other));
  const fade = (field: "fade_in" | "fade_out") => (secs: number) => onFade(field, secs, `music:${clip.id}:${field}`);
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading
        title={
          <View style={{ minWidth: 0, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <MusicIcon size={17} color={t.muted} />
            <T weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
              {musicName(clip, item)}
            </T>
          </View>
        }
      >
        <IconAction label="Duplicate music" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Delete music" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      {detached ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <T size="sm" tone="muted">{`Detached from Segment ${detached.index + 1}`}</T>
          <Button size="sm" onPress={detached.onReattach} accessibilityLabel="Reattach: delete every Music Clip Detached from that Segment, and unmute it" style={{ minHeight: 44 }}>
            <Link2 size={16} color={t.text} />
            <T size="sm" weight="500">
              Reattach
            </T>
          </Button>
        </View>
      ) : null}
      <Group title="Sound">
        <KeyedVolume
          item={{ kind: "music", id: clip.id }}
          span={clip}
          keys={clip.keys.volume ?? []}
          volume={clip.volume}
          label="Volume"
          format={percent}
          playback={playback}
          onChange={(volume) => onVolume(volume, `music:${clip.id}:volume`)}
        />
        <MutedSwitch muted={clip.muted ?? false} onChange={(muted) => onChange({ ...clip, muted }, `music:${clip.id}:muted`)} />
        <Slider
          label="Fade in"
          value={Math.min(clip.fade_in, most(clip.fade_out))}
          min={0}
          max={most(clip.fade_out)}
          step={0.1}
          format={(v) => `${v.toFixed(1)} s`}
          onChange={fade("fade_in")}
        />
        <Slider
          label="Fade out"
          value={Math.min(clip.fade_out, most(clip.fade_in))}
          min={0}
          max={most(clip.fade_in)}
          step={0.1}
          format={(v) => `${v.toFixed(1)} s`}
          onChange={fade("fade_out")}
        />
        <SpeechFields clip={clip} onSpeech={onSpeech} onDuck={onDuck} />
      </Group>
      {effects}
      <SpeedFields
        speed={clip.speed ?? 1}
        pitch={clip.pitch ?? false}
        reverse={clip.reverse ?? false}
        heard
        group={`music:${clip.id}:speed`}
        copy={copy}
        what={episode ? "sound" : item?.kind === "video" ? "video" : "song"}
        onSpeed={onSpeed}
        onPitch={(pitch) => onChange({ ...clip, pitch }, `music:${clip.id}:pitch`)}
        onReverse={onReverse}
      />
      <TimingFields
        item={clip}
        duration={duration}
        length={length}
        labels={{ start: "Comes in at", secs: "Plays for", offset: `${clip.reverse ? "Ends" : "Starts"} in the ${episode ? "episode" : "song"} at` }}
        // A time in the episode reads as the Transcript's do.
        offsetFormat={episode ? formatPrecise : undefined}
        onChange={onChange}
      />
    </View>
  );
}

/**
 * A Music Clip's Speech switch (GLOSSARY.md, Speech; ADR 0018) and, while it is off, its Duck under
 * speech (`DuckFields`), a Speech one never being Ducked. Neither for a Music Clip of the Source, whose
 * Words are its speech.
 */
export function SpeechFields({
  clip,
  onSpeech,
  onDuck,
}: {
  clip: MusicClip;
  onSpeech: (speech: boolean) => void;
  onDuck: (duck: number | null, group?: string) => void;
}) {
  if (clip.media === null) return null;
  return (
    <>
      <Switch checked={clip.speech ?? false} label="Speech" onChange={onSpeech}>
        <SwitchText>Speech</SwitchText>
      </Switch>
      {!clip.speech ? <DuckFields duck={clip.duck ?? null} group={`music:${clip.id}:duck`} onDuck={onDuck} /> : null}
    </>
  );
}

/**
 * A Music Clip's Duck under speech (GLOSSARY.md, Ducking): a switch, each turn of it one step of undo,
 * on at DEFAULT_DUCK; while on, its depth from DUCK_MIN to DUCK_MAX dB, a change of `group`.
 */
function DuckFields({ duck, group, onDuck }: { duck: number | null; group: string; onDuck: (duck: number | null, group?: string) => void }) {
  return (
    <>
      <Switch checked={duck !== null} label="Duck under speech" onChange={(on) => onDuck(on ? DEFAULT_DUCK : null)}>
        <SwitchText>Duck under speech</SwitchText>
      </Switch>
      {duck !== null ? (
        <Slider label="Depth" value={duck} min={DUCK_MIN} max={DUCK_MAX} step={1} format={(v) => `${v} dB`} onChange={(depth) => onDuck(depth, group)} />
      ) : null}
    </>
  );
}
