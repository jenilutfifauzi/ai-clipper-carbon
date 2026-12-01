// Ported from frontend/src/pages/job/advanced/VideoEffectsFields.tsx (keep in step with the web).
import { Pipette, Plus, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import type { AudioEffectSetting, ColourSetting, VideoEffect, VideoEffectKind } from "@/shared/api";
import {
  addVideoEffect,
  moveVideoEffect,
  picturedItems,
  removeAllVideoEffects,
  removeVideoEffect,
  setKeyColour,
  setVideoEffectColour,
  setVideoEffectEnabled,
  setVideoEffectSetting,
  sharedVideoStack,
  type Outcome,
} from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import type { Pick } from "@/shared/pages/job/advanced/pick";
import { eyedropper, useEyedropper, type EyedropperRequest } from "@/shared/pages/job/editor/eyedropper";
import { starredOnly, useStarredEffects } from "@/shared/starredEffects";
import { useVideoEffects, videoLibraryOf } from "@/shared/videoEffects";
import { Button, Sheet, T } from "@/ui/components";
import { ColorField } from "@/ui/fields";
import { TAP, useTokens } from "@/ui/theme";
import { Mixed } from "@/features/editor/StyleFields";
import { EffectRow, ROW_BUTTON, SearchField } from "./AudioEffectsFields";
import { NO_STARRED, StarButton, StarredChip } from "./Stars";

/** What the Video Effects section shows and does (VideoEffectsFields' props but the catalogue). */
export interface VideoEffectControls {
  // The picked stack, or "mixed" when the picked pictures' stacks differ.
  stack: VideoEffect[] | "mixed";
  onAdd: (kind: VideoEffectKind) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onEnabled: (index: number, enabled: boolean) => void;
  onRemove: (index: number) => void;
  // A setting's slider, each drag one change of its group.
  onSetting: (index: number, setting: AudioEffectSetting, value: number) => void;
  // A colour setting (a key's colour), `#RRGGBB`; a drag of its swatch one change of its group.
  onColour: (index: number, setting: ColourSetting, value: string) => void;
  // The eyedropper's colour for effect `effect`'s colour setting on the Overlays `overlays`, set on
  // the edits as they are when it is picked (setKeyColour).
  onPicked: (overlays: string[], effect: string, setting: ColourSetting, value: string) => void;
  onRemoveAll: () => void;
  // The picked Overlays: whether the library offers keys (Cutout, an Overlay's only), and what the
  // key colour's eyedropper picks from.
  overlays: string[];
}

/**
 * The Video Effects section's controls for the Pick's pictures (actions.ts' picturedItems: its
 * Segments, Overlays and Adjustment Layers), each change one step of undo (a slider's drag one, by its group); null when none is picked.
 */
export function videoEffectChanges(scene: { edits: AdvancedEdits; pick: Pick }, onEdits: (edits: AdvancedEdits, group?: string) => void): VideoEffectControls | null {
  const stack = sharedVideoStack(scene);
  if (stack === null) return null;
  const apply = (outcome: Outcome | null, group?: string) => {
    if (outcome) onEdits(outcome.edits, group);
  };
  const ids = picturedItems(scene)
    .map((item) => `${item.kind}:${item.id}`)
    .join(",");
  return {
    stack,
    onAdd: (kind) => apply(addVideoEffect(scene, kind)),
    onMove: (index, delta) => apply(moveVideoEffect(scene, index, delta)),
    onEnabled: (index, enabled) => apply(setVideoEffectEnabled(scene, index, enabled)),
    onRemove: (index) => apply(removeVideoEffect(scene, index)),
    onSetting: (index, setting, value) => apply(setVideoEffectSetting(scene, index, setting, value), `video-effects:${ids}:${index}:${setting.key}`),
    onColour: (index, setting, value) => apply(setVideoEffectColour(scene, index, setting.key, value), `video-effects:${ids}:${index}:${setting.key}`),
    onPicked: (overlays, effect, setting, value) => {
      const edits = setKeyColour(scene.edits, overlays, effect, setting.key, value);
      if (edits) onEdits(edits);
    },
    onRemoveAll: () => apply(removeAllVideoEffects(scene)),
    overlays: picturedItems(scene).flatMap((item) => (item.kind === "overlay" ? [item.id] : [])),
  };
}

/**
 * The Effects section (ADR 0014), after a picture's Color section: its stack of Video Effects, one row
 * per effect in the order they are drawn (as an Audio Effect's: AudioEffectsFields' EffectRow), Remove
 * all, and Add effect, opening the library. With several pictures picked whose stacks differ, it says
 * Mixed and offers Remove all effects. `kinds` is the catalogue's by default. Desktop only on the web
 * (the phone's Inspector is given `videoEffectsShown={false}`); ported for parity.
 */
export function VideoEffectsFields({ kinds: given, ...controls }: VideoEffectControls & { kinds?: VideoEffectKind[] | null }) {
  const t = useTokens();
  const listed = useVideoEffects();
  const kinds = given ?? listed;
  const { stack, onAdd, onRemoveAll, onColour, onPicked, overlays } = controls;
  const applied = stack === "mixed" ? [] : stack;
  const removeAll = (label: string) => (
    <Button size="sm" variant="ghost" style={{ alignSelf: "flex-start" }} onPress={onRemoveAll}>
      <X size={15} color={t.muted} />
      <T size="sm" weight="500" tone="muted">
        {label}
      </T>
    </Button>
  );
  return (
    <View accessibilityLabel="Effects" style={{ minWidth: 0, gap: 12, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T weight="600" role="header">
          Effects
        </T>
        <AddVideoEffect kinds={kinds} applied={applied} keys={overlays.length > 0} onAdd={onAdd} />
      </View>
      {stack === "mixed" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
            <Mixed />
            <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
              The selected items have different effects.
            </T>
          </View>
          {removeAll("Remove all effects")}
        </View>
      ) : stack.length === 0 ? (
        <T size="sm" tone="muted">
          No effects. Add one to change how this picture looks.
        </T>
      ) : (
        <>
          <View accessibilityRole="list" style={{ gap: 8 }}>
            {stack.map((entry, index) => (
              <EffectRow
                key={`${index}:${entry.id}`}
                entry={entry}
                kind={kinds?.find((kind) => kind.id === entry.id)}
                index={index}
                first={index === 0}
                last={index === stack.length - 1}
                {...controls}
                colourField={(setting, value) => (
                  <KeyColourField
                    setting={setting}
                    value={value}
                    overlays={overlays}
                    onChange={(colour) => onColour(index, setting, colour)}
                    onPicked={(colour) => onPicked(overlays, entry.id, setting, colour)}
                  />
                )}
              />
            ))}
          </View>
          {removeAll("Remove all")}
        </>
      )}
    </View>
  );
}

/**
 * A key's colour (Chroma key's): a swatch, its hex code and an eyedropper, which, pressed, waits for
 * a tap on the paused preview over one of the picked `overlays` and takes the colour of its graded
 * picture there to `onPicked`, the latest one given, so the edits made while it waited stay; pressed
 * again, another Pick or the field gone, it stops waiting. (It arms the shared eyedropper store; the
 * stage's picking layer is the player's, not yet drawn on the phone.)
 */
function KeyColourField({
  setting,
  value,
  overlays,
  onChange,
  onPicked,
}: {
  setting: ColourSetting;
  value: string;
  overlays: string[];
  onChange: (colour: string) => void;
  onPicked: (colour: string) => void;
}) {
  const t = useTokens();
  const armed = useEyedropper();
  const picking = armed !== null && armed.overlays.join() === overlays.join();
  const picked = useRef(onPicked);
  useEffect(() => {
    picked.current = onPicked;
  });
  const request = useRef<EyedropperRequest | null>(null);
  const pickedIds = overlays.join();
  useEffect(
    () => () => {
      if (request.current && eyedropper.current === request.current) eyedropper.cancel();
    },
    [pickedIds],
  );
  const arm = () => {
    request.current = { overlays, onPick: (colour) => picked.current(colour) };
    eyedropper.arm(request.current);
  };
  return (
    <ColorField
      label={setting.label}
      value={value}
      onChange={onChange}
      after={
        <Button
          variant="ghost"
          size="xs"
          style={ROW_BUTTON}
          accessibilityLabel={picking ? "Stop picking the key colour" : "Pick the key colour from the preview"}
          disabled={!overlays.length}
          onPress={() => (picking ? eyedropper.cancel() : arm())}
        >
          <Pipette size={16} color={picking ? t.accentText : t.muted} />
        </Button>
      }
    />
  );
}

// Add effect: a sheet of the library by category (videoLibraryOf), searched as it is typed; an
// effect already in the stack is greyed out, and the keys (Cutout) are left out unless an Overlay is
// picked (`keys`). A tap on another adds it at the bottom of the stack and closes the sheet. Each
// has a star, and the Starred chip keeps the library to the starred ones.
function AddVideoEffect({
  kinds,
  applied,
  keys,
  onAdd,
}: {
  kinds: VideoEffectKind[] | null;
  applied: VideoEffect[];
  keys: boolean;
  onAdd: (kind: VideoEffectKind) => void;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const stars = useStarredEffects();
  const [starredShown, setStarredShown] = useState(false);
  const categories = kinds ? videoLibraryOf(starredOnly(kinds, stars, starredShown), query, keys) : [];
  return (
    <>
      <Button size="sm" variant="ghost" onPress={() => setOpen(true)} accessibilityLabel="Add effect">
        <Plus size={15} color={t.muted} />
        <T size="sm" weight="500" tone="muted">
          Add effect
        </T>
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Add a video effect">
        <View style={{ gap: 8, paddingHorizontal: 8, paddingBottom: 8 }}>
          <StarredChip on={starredShown} onChange={setStarredShown} />
          <SearchField value={query} onChange={setQuery} placeholder="Search effects" label="Search effects" />
          {kinds === null ? (
            <T size="sm" tone="muted" style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              Loading the effects…
            </T>
          ) : categories.length === 0 ? (
            <T size="sm" tone="muted" style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              {starredShown && !query.trim() ? NO_STARRED : `No effect matches “${query.trim()}”.`}
            </T>
          ) : (
            categories.map(({ category, effects }) => (
              <View key={category} accessibilityLabel={category}>
                <T size="xs" weight="600" tone="muted" style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 2 }}>
                  {category}
                </T>
                {effects.map((kind) => {
                  const added = applied.some((entry) => entry.id === kind.id);
                  return (
                    <View key={kind.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ disabled: added }}
                        disabled={added}
                        onPress={() => {
                          onAdd(kind);
                          setOpen(false);
                        }}
                        style={({ pressed }) => ({
                          flex: 1,
                          minHeight: TAP,
                          justifyContent: "center",
                          borderRadius: 6,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          opacity: added ? 0.5 : 1,
                          backgroundColor: pressed && !added ? t.fill : "transparent",
                        })}
                      >
                        <T size="sm">
                          {kind.name}
                          {added ? <T size="sm" tone="muted">{" · added"}</T> : null}
                        </T>
                        {kind.description ? (
                          <T size="xs" tone="muted">
                            {kind.description}
                          </T>
                        ) : null}
                      </Pressable>
                      <StarButton id={kind.id} name={kind.name} starred={!!stars?.includes(kind.id)} />
                    </View>
                  );
                })}
              </View>
            ))
          )}
        </View>
      </Sheet>
    </>
  );
}
