import { Pause, Play, Repeat } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { formatPrecise } from "@/shared/format";
import type { LoopControl } from "@/shared/pages/job/editor/ClipPreview";
import { RATES, usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import { Button, T } from "@/ui/components";
import { MenuSheet } from "@/ui/extras";
import { useTokens, hitSlopFor } from "@/ui/theme";

// Ported from frontend/src/pages/job/editor/DeckTransport.tsx: the player's transport parts shared
// beyond the clip editor's slider Transport (ClipPreview.tsx): the Advanced Edit's deck Transport,
// the Loop button and the rate menu.

/**
 * The Advanced Edit's deck Transport (ADR 0025): the timecode (the time over the Clip's length) in a
 * box; `before`, Play and `after` centred; `tools` on the right. No position slider: the Timeline is
 * where you scrub. A phone is the web's narrow player: the buttons take a row of their own above the
 * timecode and the tools. While `hidden`, faded out and not touchable.
 */
export function DeckTransport({
  playback,
  before,
  after,
  tools,
  hidden = false,
  onPlay,
}: {
  playback: Playback;
  before?: ReactNode;
  after?: ReactNode;
  tools?: ReactNode;
  hidden?: boolean;
  onPlay?: () => void;
}) {
  const t = useTokens();
  const playing = usePlayback(playback, (_, p) => p.playing);
  const tenths = usePlayback(playback, (time) => Math.round(time * 10));
  return (
    <View accessibilityRole="toolbar" accessibilityLabel="Transport" pointerEvents={hidden ? "none" : "auto"} style={{ gap: 4, opacity: hidden ? 0 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}>
        {before}
        <Button variant="secondary" size="icon" onPress={() => (onPlay ? onPlay() : playback.toggle())} accessibilityLabel={playing ? "Pause" : "Play"}>
          {playing ? <Pause size={18} color={t.text} /> : <Play size={18} color={t.text} />}
        </Button>
        {after}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ borderRadius: 6, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, paddingHorizontal: 8, paddingVertical: 4 }}>
          <T size="xs" tabular>
            {formatPrecise(Math.max(0, tenths / 10))}
            <T size="xs" tone="muted" tabular>{` / ${formatPrecise(playback.duration)}`}</T>
          </T>
        </View>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>{tools}</View>
      </View>
    </View>
  );
}

/** The Loop button: Loop on or off, lit while on. */
export function LoopButton({ loop }: { loop: LoopControl }) {
  const t = useTokens();
  return (
    <Button variant="ghost" size="icon" onPress={loop.onToggle} accessibilityLabel={loop.on ? "Loop on: playing repeats from In to Out" : "Loop: repeat from In to Out, or with no marks, the whole Clip"}>
      <Repeat size={18} color={loop.on ? t.accentText : t.muted} />
    </Button>
  );
}

// The playback rate, picked from RATES; marked in the accent whenever it isn't 1×, so that a fast
// preview isn't taken for a fast Clip. A phone has no <select>: a sheet of the rates.
export function RateMenu({ playback }: { playback: Playback }) {
  const t = useTokens();
  const rate = usePlayback(playback, (_, p) => p.rate);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable hitSlop={hitSlopFor(36)}
        accessibilityRole="button"
        accessibilityLabel={`Playback rate: ${rate}×`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({ minHeight: 36, minWidth: 40, alignItems: "center", justifyContent: "center", borderRadius: 10, paddingHorizontal: 8, backgroundColor: pressed ? t.fill : "transparent" })}
      >
        <T size="sm" weight="500" tabular tone={rate === 1 ? "muted" : "accent"}>
          {`${rate}×`}
        </T>
      </Pressable>
      <MenuSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Playback rate"
        items={RATES.map((each) => ({ label: `${each}×`, checked: each === rate, onPress: () => playback.setRate(each) }))}
      />
    </>
  );
}
