import { Check, Film, Hand, PenLine } from "lucide-react-native";
import { useState } from "react";
import { Image, Pressable, View } from "react-native";

import { candidateThumbnailUrl, type Aspect, type Candidate } from "@/shared/api";
import { formatClock } from "@/shared/format";
import { aspectParts } from "@/shared/pages/job/editor/canvas";
import { useApiSource } from "@/ui/ApiImage";
import { raised, Skeleton, T } from "@/ui/components";
import { ScoreRing } from "@/ui/extras";
import { RADIUS, TAP, useTokens } from "@/ui/theme";

// How many more Candidates are drawn each time "more" is reached.
const BATCH = 12;

export const ratio = (aspect: Aspect) => aspectParts(aspect).width / aspectParts(aspect).height;

// The ranked Candidates, the AI's first and the manual ones after, each with a still of where it
// starts (CandidateList.tsx). Choosing a row opens it in the editor; its checkbox selects it for
// rendering. They're drawn a batch at a time, always down to the open one.
export function CandidateList({
  jobId,
  candidates,
  activeId,
  onActivate,
  onSelect,
}: {
  jobId: string;
  candidates: Candidate[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onSelect: (id: string, selected: boolean) => void;
}) {
  const t = useTokens();
  const [count, setCount] = useState(BATCH);
  const activeIndex = candidates.findIndex((candidate) => candidate.id === activeId);
  const shown = Math.min(candidates.length, Math.max(count, activeIndex + 1));
  if (candidates.length === 0) {
    return <T tone="muted">Selection found no Candidates in this episode. Add one from the transcript.</T>;
  }
  return (
    <View style={{ marginHorizontal: -8, gap: 4 }}>
      {candidates.slice(0, shown).map((candidate, i) => {
        const active = candidate.id === activeId;
        const name = candidateName(candidate, i);
        return (
          <View
            key={candidate.id}
            style={[
              { flexDirection: "row", alignItems: "flex-start", borderRadius: RADIUS.control },
              active && [raised(t), { borderColor: t.accent + "b3" }],
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`#${i + 1} ${name}`}
              onPress={() => onActivate(candidate.id)}
              style={({ pressed }) => ({
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                gap: 12,
                padding: 8,
                borderRadius: RADIUS.control,
                backgroundColor: pressed && !active ? t.fill : "transparent",
              })}
            >
              <Thumbnail jobId={jobId} candidate={candidate} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <CandidateSummary candidate={candidate} name={name} />
              </View>
            </Pressable>
            <Checkbox checked={candidate.selected} onChange={(value) => onSelect(candidate.id, value)} label={`Select ${name} for rendering`} />
          </View>
        );
      })}
      {shown < candidates.length ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Show more Candidates" onPress={() => setCount(shown + BATCH)} style={{ gap: 4 }}>
          {[0, 1].map((row) => (
            <View key={row} style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 8 }}>
              <Skeleton style={{ width: 80, aspectRatio: 16 / 9, borderRadius: RADIUS.control - 6 }} />
              <View style={{ flex: 1, gap: 8 }}>
                <Skeleton style={{ height: 16, width: "75%", borderRadius: 999 }} />
                <Skeleton style={{ height: 14, width: "50%", borderRadius: 999 }} />
              </View>
              <Skeleton style={{ marginHorizontal: 12, width: 20, height: 20, borderRadius: 5 }} />
            </View>
          ))}
        </Pressable>
      ) : null}
    </View>
  );
}

// A 20 px checkbox in a 44 px hit area, as the web's.
export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      onPress={() => onChange(!checked)}
      style={{ width: TAP, height: TAP, alignSelf: "center", alignItems: "center", justifyContent: "center" }}
    >
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: 5,
          borderWidth: checked ? 0 : 1.5,
          borderColor: t.muted,
          backgroundColor: checked ? t.accent : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked ? <Check size={14} strokeWidth={3} color={t.onAccent} /> : null}
      </View>
    </Pressable>
  );
}

export function candidateName(candidate: Candidate, index: number): string {
  return candidate.title || (candidate.origin === "manual" ? `Manual clip ${formatClock(candidate.start)}` : `Candidate ${index + 1}`);
}

// What a Candidate's row says beside its Thumbnail: its name, its range in the Source, whether it
// was edited, and for the AI's its emotion and hook strength.
export function CandidateSummary({ candidate, name }: { candidate: Candidate; name: string }) {
  const t = useTokens();
  return (
    <>
      <T weight="500">{name}</T>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <T size="sm" tone="muted" tabular>
          {formatClock(candidate.start)}–{formatClock(candidate.end)}
        </T>
        {candidate.edited ? <PenLine size={13} color={t.muted} accessibilityLabel="edited" /> : null}
      </View>
      {candidate.origin === "ai" ? (
        <T size="sm" tone="muted">
          {candidate.emotion ? `${candidate.emotion.charAt(0).toUpperCase()}${candidate.emotion.slice(1)} · ` : ""}hook {candidate.hook_strength}
        </T>
      ) : null}
    </>
  );
}

// A 16:9 still with the Candidate's shape framed in its middle, the score in its corner and the
// Clip's length in the other; a film icon while there's no still. `still`, a frame of the Clip
// itself (already its shape), replaces the Source's still, shown whole.
export function Thumbnail({ jobId, candidate, still }: { jobId: string; candidate: Candidate; still?: string }) {
  const t = useTokens();
  const src = still ?? candidateThumbnailUrl(jobId, candidate);
  const source = useApiSource(src);
  const [failed, setFailed] = useState<string | null>(null);
  const frame = !still && candidate.aspect !== "16:9";
  return (
    <View style={{ width: 80, aspectRatio: 16 / 9, borderRadius: RADIUS.control - 6, overflow: "hidden", backgroundColor: t.fill, borderWidth: 1, borderColor: t.border, alignItems: "center", justifyContent: "center" }}>
      {failed === src || !source ? (
        failed === src ? <Film size={18} color={t.muted} /> : null
      ) : (
        <Image source={source} onError={() => setFailed(src)} resizeMode={still ? "contain" : "cover"} style={{ position: "absolute", inset: 0 }} />
      )}
      {/* The Candidate's shape, framed on the still and the rest dimmed; a 16:9 one is the whole still. */}
      {frame ? (
        <View pointerEvents="none" style={{ position: "absolute", inset: 0, flexDirection: "row" }}>
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)" }} />
          <View style={{ height: "100%", aspectRatio: ratio(candidate.aspect), borderRadius: 2, borderWidth: 1, borderColor: "rgba(255,255,255,0.7)" }} />
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)" }} />
        </View>
      ) : null}
      <View style={{ position: "absolute", top: 4, left: 4, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.65)" }}>
        {candidate.predicted_score === null ? (
          <View accessibilityLabel="Manual" style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}>
            <Hand size={13} color="#fff" />
          </View>
        ) : (
          <ScoreRing score={candidate.predicted_score} size={24} track="rgba(255,255,255,0.25)" textColor="#fff" fontSize={10} />
        )}
      </View>
      <View style={{ position: "absolute", right: 4, bottom: 4, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.7)", paddingHorizontal: 4 }}>
        <T size="xs" weight="500" tabular style={{ color: "#fff" }}>
          {formatClock(Math.round(candidate.end - candidate.start))}
        </T>
      </View>
    </View>
  );
}
