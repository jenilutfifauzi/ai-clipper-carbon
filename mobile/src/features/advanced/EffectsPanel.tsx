// Ported from frontend/src/pages/job/advanced/EffectsPanel.tsx (keep in step with the web).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import type { VideoEffectKind } from "@/shared/api";
import type { Playback } from "@/shared/pages/job/editor/playback";
import { usePlayback } from "@/shared/pages/job/editor/playback";
import { starredOnly, useStarredEffects } from "@/shared/starredEffects";
import { useVideoEffects, videoLibraryOf } from "@/shared/videoEffects";
import { raised, T } from "@/ui/components";
import { Hint } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { SearchField } from "./AudioEffectsFields";
import { FramePicture, type LookFrame } from "./LookPanel";
import { NO_STARRED, StarButton, StarredChip } from "./Stars";

/** What an effect goes on, told when a tap finds nothing it can go on. */
export const EFFECT_GOES_ON = "An effect goes on Segments, Overlays and Adjustment Layers: select some, or drag it onto the Timeline for an Adjustment Layer";

/**
 * The Effects tab (ADR 0014), as the Filters tab (LookPanel): its cards (`EffectCards`) showing the
 * picture `frameAt` gives at the playhead, to the second. An audition ends with the tab.
 */
export function EffectsPanel({
  frameAt,
  playback,
  ...cards
}: Omit<Parameters<typeof EffectCards>[0], "frame"> & {
  frameAt: (time: number) => LookFrame | null;
  playback: Playback;
}) {
  const second = usePlayback(playback, (time) => Math.round(time));
  // A card's audition ends with the tab.
  const audition = useRef(cards.onAudition);
  audition.current = cards.onAudition;
  useEffect(() => () => audition.current(null), []);
  return <EffectCards frame={frameAt(second)} {...cards} />;
}

// The web's `grid grid-cols-2 gap-2`.
function TwoColumns({ children }: { children: ReactNode[] }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4, rowGap: 8 }}>
      {children.map((child, i) => (
        <View key={i} style={{ width: "50%", paddingHorizontal: 4 }}>
          {child}
        </View>
      ))}
    </View>
  );
}

/**
 * The Effects tab's cards: the Video Effects catalogue by category under headings, searched as it is
 * typed (videoLibraryOf), each card the picture of `frame`. The keys (Cutout) are left out unless
 * `keys` (an Overlay is picked). A tap adds it to the Pick's stacks (`onPick`). Each card has a star,
 * and the Starred chip keeps the cards to the starred ones.
 *
 * The phone does not draw Video Effects (GradeFilters.tsx), so a card shows its picture without its
 * effect's imitation; the web's hover audition and drag onto the Timeline are a mouse's
 * (`onAudition` is only told null, as a tap ends one).
 */
export function EffectCards({
  frame,
  keys,
  onPick,
  onAudition,
  kinds: given,
  starred: givenStars,
}: {
  frame: LookFrame | null;
  keys: boolean;
  onPick: (kind: VideoEffectKind) => void;
  onAudition: (kind: VideoEffectKind | null) => void;
  // The catalogue's by default.
  kinds?: VideoEffectKind[] | null;
  // The starred ids, the server's by default.
  starred?: string[] | null;
}) {
  const listed = useVideoEffects();
  const listedStars = useStarredEffects();
  const kinds = given ?? listed;
  const stars = givenStars ?? listedStars;
  const [query, setQuery] = useState("");
  const [starredShown, setStarredShown] = useState(false);
  if (!kinds) return <Hint>Loading the effects…</Hint>;
  const categories = videoLibraryOf(starredOnly(kinds, stars, starredShown), query, keys);
  return (
    <View style={{ gap: 16 }}>
      <Hint more="Its settings, order and switch are in the Effects section of the inspector.">
        Hover to try an effect on the preview; click to add it to the selection; drag it onto the Timeline for an Adjustment Layer.
      </Hint>
      <StarredChip on={starredShown} onChange={setStarredShown} />
      <SearchField value={query} onChange={setQuery} placeholder="Search effects" label="Search effects" />
      {categories.length === 0 ? (
        <T size="sm" tone="muted">
          {starredShown && !query.trim() ? NO_STARRED : `No effect matches “${query.trim()}”.`}
        </T>
      ) : null}
      {categories.map(({ category, effects }) => (
        <View key={category} accessibilityLabel={category} style={{ gap: 8 }}>
          <T size="xs" weight="600" tone="muted" role="header" style={{ paddingVertical: 4, letterSpacing: 0.3, textTransform: "uppercase" }}>
            {category}
          </T>
          <TwoColumns>
            {effects.map((kind) => (
              <EffectCard key={kind.id} kind={kind} frame={frame} starred={!!stars?.includes(kind.id)} onPick={() => onPick(kind)} onAudition={onAudition} />
            ))}
          </TwoColumns>
        </View>
      ))}
    </View>
  );
}

// An effect's card: the picture, its name under it, and its star over the picture's corner.
function EffectCard({
  kind,
  frame,
  starred,
  onPick,
  onAudition,
}: {
  kind: VideoEffectKind;
  frame: LookFrame | null;
  starred: boolean;
  onPick: () => void;
  onAudition: (kind: VideoEffectKind | null) => void;
}) {
  const t = useTokens();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={kind.name}
        accessibilityHint={kind.description || undefined}
        onPress={() => {
          onAudition(null);
          onPick();
        }}
        style={({ pressed }) => [raised(t), { minHeight: 44, width: "100%", gap: 6, borderRadius: 10, padding: 6 }, pressed && { backgroundColor: t.fill }]}
      >
        <View style={{ aspectRatio: 16 / 9, width: "100%", overflow: "hidden", borderRadius: 6, backgroundColor: "#000" }}>
          <FramePicture frame={frame} />
        </View>
        <T size="xs" weight="500" numberOfLines={1} style={{ paddingHorizontal: 2 }}>
          {kind.name}
        </T>
      </Pressable>
      <StarButton id={kind.id} name={kind.name} starred={starred} onPicture style={{ position: "absolute", top: 10, right: 10 }} />
    </View>
  );
}
