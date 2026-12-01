// Ported from frontend/src/pages/job/editor/ClipColor.tsx (keep in step with the web).
import { View } from "react-native";

import type { Grade } from "@/shared/api";
import { adjusted, NEUTRAL_GRADE, relooked } from "@/shared/pages/job/editor/grading";
import { T } from "@/ui/components";
import { ColorFields } from "./ColorFields";

/**
 * The clip editor's Color section: the Candidate's own Grade (ADR 0013), the one the Advanced Edit's
 * Inspector shows with nothing picked, by the same Look, intensity, dials and reset. It grades the whole Main Track,
 * never the Overlays.
 */
export function ClipColor({ grade, onGrade }: { grade: Grade; onGrade: (grade: Grade) => void }) {
  return (
    <View style={{ gap: 8 }}>
      <ColorFields
        grades={[grade]}
        onDial={(change) => onGrade(adjusted(grade, change))}
        onReset={() => onGrade(NEUTRAL_GRADE)}
        onLook={(change) => onGrade(relooked(grade, change))}
      />
      <T size="sm" tone="muted">
        Grades the whole clip. Its Overlays keep their own colours.
      </T>
    </View>
  );
}
