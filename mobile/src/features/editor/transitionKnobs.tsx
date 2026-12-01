// Ported from frontend/src/pages/job/advanced/Transitions.tsx (keep in step with the web): the knobs the
// Style Preset's Join Transition shares with the Advanced Edit's Transitions panel.
import type { JoinTransition, TransitionSound } from "@/shared/api";
import { TRANSITIONS } from "@/shared/pages/job/editor/transitions";
import { ColorField, SegmentedField, Slider } from "@/ui/fields";

// How long a Transition can be, and a new one's length (TRANSITION_SECS and TRANSITION_DEFAULT_SECS in
// backend/app/transition_kinds.py).
export const TRANSITION_BOUNDS = { min: 0.1, max: 3 };
export const TRANSITION_DEFAULT_SECS = 0.5;

// How a Transition's sound crosses (TransitionSound in backend/app/transition_kinds.py).
export const SOUNDS = [
  { value: "linear", label: "Linear" },
  { value: "equal_power", label: "Equal power" },
  { value: "cut", label: "Cut" },
] as const;

/**
 * A Transition's strength and colour, where its kind reads them (each shown at its kind's own while
 * unset), and its sound: the Transitions panel's and the Style Preset's Join Transition's. `onChange`
 * says which knob moved, `strength` or `colour`, so a drag can be one step of undo; a sound, none.
 */
export function TransitionKnobFields<T extends JoinTransition>({
  transition,
  onChange,
}: {
  transition: T;
  onChange: (transition: T, knob?: "strength" | "colour") => void;
}) {
  // Its kind's knobs, each with its own value.
  const own = TRANSITIONS[transition.kind];
  return (
    <>
      {own.strength !== undefined ? (
        <Slider
          label="Strength"
          value={transition.strength ?? own.strength}
          min={0}
          max={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(strength) => onChange({ ...transition, strength }, "strength")}
        />
      ) : null}
      {own.colour !== undefined ? (
        <ColorField label="Colour" value={transition.colour ?? own.colour} onChange={(colour) => onChange({ ...transition, colour }, "colour")} />
      ) : null}
      <SegmentedField
        legend="Sound"
        options={SOUNDS}
        value={transition.sound ?? "linear"}
        onChange={(sound: TransitionSound) => onChange({ ...transition, sound })}
      />
    </>
  );
}
