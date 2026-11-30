// Ported from frontend/src/pages/job/advanced/Transitions.tsx (keep in step with the web). Its knobs
// (TransitionKnobFields) and bounds were ported with the clip editor's Join Transition
// (features/editor/transitionKnobs.tsx) and are re-exported from here under the web's names.
import { Copy, Dices, Shuffle, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import type { Transition, TransitionKind } from "@/shared/api";
import { KINDS_BY_GROUP, TRANSITIONS } from "@/shared/pages/job/editor/transitions";
import { Button, raised, T } from "@/ui/components";
import { Hint, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { TRANSITION_BOUNDS, TransitionKnobFields } from "@/features/editor/transitionKnobs";
import { TransitionCard } from "./TransitionCard";

export { SOUNDS, TRANSITION_BOUNDS, TRANSITION_DEFAULT_SECS, TransitionKnobFields } from "@/features/editor/transitionKnobs";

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
 * The Transitions: a card per kind, by group under a heading, put by a tap on the selected join or
 * else the one nearest the playhead; and, when the join has one, its length, its strength and colour
 * where its kind reads them, its sound and a way to remove it. A Random card puts a kind picked at
 * random the same way; and while any join has one, actions on every join (from the picked join's:
 * Apply to all, Randomise all; and Remove from all), which a locked Video Track disables with the
 * Random card. (The web's headings stick while the cards scroll; here they scroll with them.)
 */
export function TransitionPanel({
  transition,
  joined,
  cuts = true,
  kinds = true,
  any = false,
  locked = false,
  onPick,
  onChange,
  onRemove,
  onRandom,
  onApplyAll,
  onRandomiseAll,
  onRemoveAll,
}: {
  // The selected join's, if it has one.
  transition: Transition | null;
  // Whether a join is selected.
  joined: boolean;
  // Whether the Clip has a join at all (more than one Segment); without one the cards are disabled.
  cuts?: boolean;
  // Whether to show the kinds to pick from (the desktop's inspector leaves them to the Transitions tab).
  kinds?: boolean;
  // A card tapped: its kind for the selected join, else the one nearest the playhead.
  onPick: (kind: TransitionKind) => void;
  onChange: (transition: Transition, group?: string) => void;
  onRemove: () => void;
  // Whether any join of the Clip has a Transition.
  any?: boolean;
  // Whether the Video Track is locked, which disables the Random card and the actions on every join.
  locked?: boolean;
  // The Random card tapped: a random kind for the join a card's tap goes to.
  onRandom?: () => void;
  onApplyAll?: () => void;
  onRandomiseAll?: () => void;
  onRemoveAll?: () => void;
}) {
  const t = useTokens();
  return (
    <View style={{ gap: 16 }}>
      {!kinds && !transition ? <Hint>Pick a transition in the Transitions tab.</Hint> : null}
      {kinds ? (
        <>
          {!cuts ? (
            <Hint more="Split the clip into Segments, and each join between two can have one.">A transition needs a cut.</Hint>
          ) : joined ? (
            <Hint more="The two Segments overlap for its length, so the clip gets that much shorter.">Pick how one Segment gives way to the next.</Hint>
          ) : (
            <Hint more="Or drag one onto a join (a diamond on the Video track).">A transition goes on the join nearest the playhead.</Hint>
          )}
          {onRandom ? (
            <TwoColumns>
              {[
                <Pressable
                  key="random"
                  accessibilityRole="button"
                  accessibilityLabel="Random"
                  disabled={!cuts || locked}
                  onPress={onRandom}
                  style={({ pressed }) => [raised(t), { gap: 6, borderRadius: 10, padding: 6, opacity: !cuts || locked ? 0.5 : 1 }, pressed && { backgroundColor: t.fill }]}
                >
                  <View style={{ aspectRatio: 16 / 9, width: "100%", borderRadius: 6, backgroundColor: t.fill, alignItems: "center", justifyContent: "center" }}>
                    <Dices size={24} color={t.muted} />
                  </View>
                  <T size="xs" weight="500" numberOfLines={1} style={{ paddingHorizontal: 2 }}>
                    Random
                  </T>
                </Pressable>,
              ]}
            </TwoColumns>
          ) : null}
          {KINDS_BY_GROUP.map(({ group, kinds }) => (
            <View key={group} accessibilityLabel={group} style={{ gap: 8 }}>
              <T size="xs" weight="600" tone="muted" role="header" style={{ paddingVertical: 4, letterSpacing: 0.3, textTransform: "uppercase" }}>
                {group}
              </T>
              <TwoColumns>
                {kinds.map((kind) => (
                  <TransitionCard key={kind} kind={kind} current={transition?.kind === kind} disabled={!cuts} onPick={() => onPick(kind)} />
                ))}
              </TwoColumns>
            </View>
          ))}
        </>
      ) : null}
      {transition ? (
        <View style={[{ gap: 12 }, kinds && { borderTopWidth: 1, borderTopColor: t.border, paddingTop: 16 }]}>
          {!kinds ? (
            <T size="sm" weight="500">
              {TRANSITIONS[transition.kind].label}
            </T>
          ) : null}
          <Slider
            label="Length"
            value={transition.secs}
            min={TRANSITION_BOUNDS.min}
            max={TRANSITION_BOUNDS.max}
            step={0.05}
            format={(v) => `${v.toFixed(2)} s`}
            onChange={(secs) => onChange({ ...transition, secs }, `transition:${transition.after}`)}
          />
          <TransitionKnobFields
            transition={transition}
            // A drag of a slider one step of undo; each choice of sound its own.
            onChange={(next, knob) => (knob ? onChange(next, `transition:${transition.after}:${knob}`) : onChange(next))}
          />
          <Button variant="ghost" onPress={onRemove} style={{ alignSelf: "flex-start" }} leading={Trash2}>
            Remove transition
          </Button>
        </View>
      ) : null}
      {any && onRemoveAll ? (
        <View style={{ alignItems: "flex-start", gap: 8, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 16 }}>
          {transition && onApplyAll ? (
            <Button variant="ghost" disabled={locked} onPress={onApplyAll} leading={Copy}>
              Apply to all joins
            </Button>
          ) : null}
          {transition && onRandomiseAll ? (
            <Button variant="ghost" disabled={locked} onPress={onRandomiseAll} leading={Shuffle}>
              Randomise all joins
            </Button>
          ) : null}
          <Button variant="ghost" disabled={locked} onPress={onRemoveAll} leading={Trash2}>
            Remove from all
          </Button>
        </View>
      ) : null}
    </View>
  );
}
