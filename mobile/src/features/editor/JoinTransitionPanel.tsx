// Ported from frontend/src/pages/job/editor/JoinTransitionPanel.tsx (keep in step with the web).
import { View } from "react-native";

import type { TransitionKind } from "@/shared/api";
import { KINDS_BY_GROUP, TRANSITIONS } from "@/shared/pages/job/editor/transitions";
import type { StyleControls } from "@/shared/pages/job/editor/useStyleDraft";
import { Hint, SelectField, Slider } from "@/ui/fields";
import { TRANSITION_BOUNDS, TRANSITION_DEFAULT_SECS, TransitionKnobFields } from "./transitionKnobs";

/**
 * The Style Preset's Join Transition (GLOSSARY): none, or a kind, its length, its strength and colour
 * where its kind reads them, and its sound. Every new join of a clip using the Preset gets a copy.
 * Read-only on a built-in Preset, which has none; saved into the owner's by the Preset bar's Update.
 */
export function JoinTransitionPanel({ style }: { style: StyleControls }) {
  const { join, setJoin } = style;
  const builtin = style.preset.builtin;
  return (
    <View style={{ gap: 16 }}>
      {builtin ? (
        <Hint more="Save the look as a new preset to give its new joins a transition.">A built-in preset gives new joins none.</Hint>
      ) : (
        <Hint more="Split, insert, paste, freeze, delete or reorder: a join that wasn't there before gets a copy. Joins already there, and a transition you remove, stay as they are.">
          Every new join of a clip using this preset gets this transition.
        </Hint>
      )}
      <JoinKind
        value={join?.kind ?? "none"}
        disabled={builtin}
        onChange={(kind) => setJoin(kind === "none" ? null : { ...(join ?? { secs: TRANSITION_DEFAULT_SECS, sound: "linear" }), kind })}
      />
      {join && !builtin ? (
        <>
          <Slider
            label="Length"
            value={join.secs}
            min={TRANSITION_BOUNDS.min}
            max={TRANSITION_BOUNDS.max}
            step={0.05}
            format={(v) => `${v.toFixed(2)} s`}
            onChange={(secs) => setJoin({ ...join, secs })}
          />
          <TransitionKnobFields transition={join} onChange={(next) => setJoin(next)} />
        </>
      ) : null}
    </View>
  );
}

const GROUPS = KINDS_BY_GROUP.map(({ group, kinds }) => ({ group, options: kinds.map((kind) => ({ value: kind, label: TRANSITIONS[kind].label })) }));

/** The Join Transition's kind, by group, or None. */
export function JoinKind({
  value,
  disabled = false,
  onChange,
}: {
  value: TransitionKind | "none";
  disabled?: boolean;
  onChange: (kind: TransitionKind | "none") => void;
}) {
  return (
    <SelectField<TransitionKind | "none">
      label="Transition of new joins"
      value={value}
      options={[{ value: "none", label: "None" }]}
      groups={GROUPS}
      onChange={onChange}
      disabled={disabled}
      size="md"
      style={{ gap: 6 }}
    />
  );
}
