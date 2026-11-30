// Ported from frontend/src/pages/job/advanced/CueFields.tsx (keep in step with the web).
import { Captions, Merge, RotateCcw, Scissors, Trash2 } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";

import type { CueEdit, CueKey, PreviewPlan } from "@/shared/api";
import type { Outcome } from "@/shared/pages/job/advanced/actions";
import {
  cueEditOf,
  cueOf,
  cueTimeGesture,
  deleteCue,
  mergeCue,
  nextCue,
  resetCueTiming,
  retypeCue,
  splitCue,
  splitPoint,
  wordsOfCue,
  type CueScene,
  type ShownCue,
} from "@/shared/pages/job/advanced/cueEdits";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import type { TrackKind } from "@/shared/pages/job/advanced/trackState";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import { sameKey } from "@/shared/pages/job/editor/timelineKey";
import { Button, T } from "@/ui/components";
import { Hint, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { CaptionTextEditor } from "@/features/editor/CaptionTextEditor";
import { Group } from "@/features/editor/StyleFields";
import { CuePlaceFields } from "./CuePlaceFields";

/**
 * A picked Cue: Split at the playhead, Merge with next and Delete; its Words as chips (the clip
 * editor's caption text editor) to retype, remove or start a line at; when it is shown, as fields
 * that move its edges; and Reset timing. Each is one step of undo, and refused while the Captions
 * Track is locked. Its edges and body are dragged on the Captions Track too.
 */
export function CueFields({
  cueKey,
  edits,
  preview,
  locked,
  playback,
  onCue,
}: {
  cueKey: CueKey;
  edits: AdvancedEdits;
  preview: PreviewPlan | null;
  locked: TrackKind[];
  playback: Playback;
  // An action's outcome applied: its edits as one change (of `group`, for a field's run of changes) and its Pick.
  onCue: (outcome: Outcome, group?: string) => void;
}) {
  const t = useTokens();
  const plan = preview?.plan ?? null;
  const scene: CueScene = { edits, plan, words: preview?.words, locked };
  // The fields' runs of changes, each from where the Cue was shown as it began.
  const [retime] = useState(cueTimeGesture);
  // The value last set in a field, shown while its Cue Edit is the one it wrote: the plan of it comes later.
  const [held, setHeld] = useState<{ edge: "start" | "end"; time: number; made: CueEdit | null } | null>(null);
  const splittable = usePlayback(playback, (time) => !!splitPoint(scene, cueKey, time));
  const cue = plan?.captions.find((other) => sameKey(other.key, cueKey));
  const shown = plan && cueOf(plan, cueKey);
  const reset = resetCueTiming(scene, cueKey);
  const merged = mergeCue(scene, cueKey);
  const deleted = deleteCue(scene, cueKey);
  const words = wordsOfCue(scene, cueKey);
  const run = (outcome: Outcome | null, group?: string) => outcome && onCue(outcome, group);
  const blocked = locked.includes("captions");
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
            <Captions size={17} color={t.muted} />
            <T weight="600" role="header">
              Caption
            </T>
          </View>
          <CueActionButtons
            canSplit={splittable}
            canMerge={!!merged}
            canDelete={!!deleted}
            onSplit={() => run(splitCue(scene, cueKey, playback.time))}
            onMerge={() => run(merged)}
            onDelete={() => run(deleted)}
            mergeNote={plan && !blocked && !merged && nextCue(plan, cueKey) ? "The next caption wouldn't fit its lines." : undefined}
          />
        </View>
        {cue ? <T size="sm">{`“${cue.plain.join(" ")}”`}</T> : null}
        <Hint more="Drag its edges to show it earlier or later at either end, or its middle to move it with its highlight. It stays between the captions either side of it.">
          Retime it on the Captions Track.
        </Hint>
      </View>
      {preview && !blocked ? (
        <CaptionTextEditor preview={preview} only={words} edits={edits.word_edits} playback={playback} onChange={(next) => run(retypeCue(scene, cueKey, next))} />
      ) : null}
      {shown ? (
        <CueTimeFields
          shown={held && plan && held.made === cueEditOf(edits.cue_edits, plan, cueKey) ? { ...shown, [held.edge]: held.time } : shown}
          disabled={blocked}
          onTime={(edge, time) => {
            const outcome = retime(scene, cueKey, edge, time);
            if (!outcome || !plan) return;
            run(outcome, `cue:${edge}`);
            setHeld({ edge, time, made: cueEditOf(outcome.edits.cue_edits, plan, cueKey) });
          }}
        />
      ) : null}
      <Button size="sm" style={{ alignSelf: "flex-start" }} disabled={!reset} onPress={() => run(reset)} leading={RotateCcw}>
        Reset timing
      </Button>
      {!blocked ? (
        <CuePlaceFields cueKey={cueKey} edits={edits} plan={plan} onEdits={(next, group) => onCue({ edits: next, pick: { kind: "cue", key: cueKey } }, group)} />
      ) : null}
    </View>
  );
}

/**
 * Split, Merge with next and Delete, as the Segment inspector's buttons are: each disabled when it
 * can't be done. A phone has no tooltip: `mergeNote` is the Merge button's accessibility hint.
 */
export function CueActionButtons({
  canSplit,
  canMerge,
  canDelete,
  onSplit,
  onMerge,
  onDelete,
  mergeNote,
}: {
  canSplit: boolean;
  canMerge: boolean;
  canDelete: boolean;
  onSplit: () => void;
  onMerge: () => void;
  onDelete: () => void;
  // Why Merge is disabled, when the next Cue doesn't fit.
  mergeNote?: string;
}) {
  return (
    <View style={{ flexDirection: "row", gap: 4 }}>
      <Button variant="ghost" size="icon" onPress={onSplit} disabled={!canSplit} accessibilityLabel="Split at the playhead" icon={Scissors} />
      <Button variant="ghost" size="icon" onPress={onMerge} disabled={!canMerge} accessibilityLabel={mergeNote ? `Merge with next: ${mergeNote}` : "Merge with next"} icon={Merge} />
      <Button variant="ghost" size="icon" onPress={onDelete} disabled={!canDelete} accessibilityLabel="Delete its words" icon={Trash2} />
    </View>
  );
}

/**
 * A shown Cue's start and end as fields: each kept as the planner keeps it (from `low`, to `high`,
 * `minSecs` long at least), and set by `onTime` (which writes that edge's delta).
 */
export function CueTimeFields({
  shown,
  disabled,
  onTime,
}: {
  shown: ShownCue;
  disabled?: boolean;
  onTime: (edge: "start" | "end", time: number) => void;
}) {
  const seconds = (value: number) => `${value.toFixed(2)} s`;
  return (
    <Group title="Time">
      <Slider
        label="Starts"
        value={shown.start}
        min={Math.min(shown.low, shown.start)}
        max={Math.max(shown.start, shown.end - shown.minSecs)}
        step={0.01}
        format={seconds}
        disabled={disabled}
        onChange={(time) => onTime("start", time)}
      />
      <Slider
        label="Ends"
        value={shown.end}
        min={Math.min(shown.end, shown.start + shown.minSecs)}
        max={Math.max(shown.end, shown.high)}
        step={0.01}
        format={seconds}
        disabled={disabled}
        onChange={(time) => onTime("end", time)}
      />
    </Group>
  );
}
