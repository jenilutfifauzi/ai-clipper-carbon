// Ported from frontend/src/pages/job/advanced/ColorFields.tsx (keep in step with the web): the
// Advanced Edit's wiring of the Color section to its Pick (colorChanges) and the phone's Adjust sheet
// (AdjustPanel). The section and its dials themselves were ported with the clip editor
// (features/editor/ColorFields.tsx) and are re-exported from here under the web's names.
import { RotateCcw } from "lucide-react-native";
import { View } from "react-native";

import type { Adjust } from "@/shared/api";
import { gradesOf, regrade, relook } from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import type { Pick } from "@/shared/pages/job/advanced/pick";
import { gradeOf, isNeutral } from "@/shared/pages/job/editor/grading";
import { Button, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { AdjustDials } from "@/features/editor/ColorFields";

export { AdjustDials, ColorFields } from "@/features/editor/ColorFields";

/**
 * The Color controls of the Pick, or of the Candidate with nothing picked (actions.ts' `gradesOf`):
 * their Grades, and their changes as `onEdits` takes them, each one change, a change of a group joined
 * by the next of that group on the same items. The desktop Inspector's Color section and the phone's
 * Filters and Adjust sheets alike.
 */
export function colorChanges(scene: { edits: AdvancedEdits; pick: Pick }, onEdits: (edits: AdvancedEdits, group?: string) => void) {
  const graded = gradesOf(scene);
  const grouped = (group?: string) => group && `grade:${graded.map((item) => item.id).join(",")}:${group}`;
  const onDial = (change: Partial<Adjust> | "reset", group?: string) => {
    const outcome = regrade(scene, change);
    if (outcome) onEdits(outcome.edits, grouped(group));
  };
  return {
    grades: graded.map((item) => item.grade),
    onDial: onDial as (change: Partial<Adjust>, group?: string) => void,
    onReset: () => onDial("reset"),
    onLook: (change: { look?: string | null; intensity?: number }, group?: string) => {
      const outcome = relook(scene, change);
      if (outcome) onEdits(outcome.edits, grouped(group));
    },
  };
}

/**
 * The phone's Adjust sheet: the dials of the Pick's Grades, or the Candidate's with nothing picked, in
 * the desktop's groups, each with a reset, and Reset for them all. They change what the Inspector's
 * Color section changes (`colorChanges`), each one step of undo.
 */
export function AdjustPanel({ edits, pick, onEdits }: { edits: AdvancedEdits; pick: Pick; onEdits: (edits: AdvancedEdits, group?: string) => void }) {
  const t = useTokens();
  const { grades, onDial, onReset } = colorChanges({ edits, pick }, onEdits);
  if (!grades.length) {
    return (
      <T size="sm" tone="muted">
        Adjust grades Segments, Overlays and Adjustment Layers: select some, or nothing for the whole Clip.
      </T>
    );
  }
  const neutral = grades.every(isNeutral);
  return (
    <View style={{ gap: 12 }}>
      <T size="sm" tone="muted">
        {pick === null ? "The whole Clip's colour." : "The selection's colour."}
      </T>
      <Button size="md" variant="ghost" style={{ alignSelf: "flex-start" }} onPress={onReset} disabled={neutral}>
        <RotateCcw size={15} color={t.muted} />
        <T weight="500" tone="muted">
          Reset all
        </T>
      </Button>
      <AdjustDials adjusts={grades.map((grade) => gradeOf(grade).adjust)} onDial={onDial} resettable />
    </View>
  );
}
