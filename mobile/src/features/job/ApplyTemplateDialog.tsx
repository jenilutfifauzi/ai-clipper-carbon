import { Check, Info, Loader2, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";

import { api, NO_TEMPLATE, type AppliedTemplate, type Candidate, type TemplateInfo } from "@/shared/api";
import { formatClock } from "@/shared/format";
import { applyToTicked, firstPick, pickChoices, ticked, ticksOf } from "@/shared/pages/job/applyTemplate";
import { Button, ErrorNote, glass, Select, Spin, T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";
import { candidateName } from "./CandidateList";

// How long the ticks and pick must rest before the dry run is asked for again.
const DRY_RUN_MS = 250;

/**
 * Apply Template on the Review page (ApplyTemplateDialog.tsx): a Template, or "No Template", and the
 * Job's Candidates as a checklist, those selected for rendering ticked. Each ticked one shows what
 * applying it would tell (a dry run); Apply sends one request for all of them, all changed or none.
 */
export function ApplyTemplateDialog({
  open,
  jobId,
  candidates,
  onClose,
  onApplied,
}: {
  open: boolean;
  jobId: string;
  candidates: Candidate[];
  onClose: () => void;
  onApplied: (name: string | null, applied: AppliedTemplate[]) => void;
}) {
  const t = useTokens();
  const [templates, setTemplates] = useState<TemplateInfo[] | null>(null);
  const [pick, setPick] = useState(NO_TEMPLATE);
  const [ticks, setTicks] = useState(() => ticksOf(candidates));
  const [preview, setPreview] = useState<Record<string, string[]>>({});
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTicks(ticksOf(candidates));
    setError(null);
    setPreview({});
    let current = true;
    api.listTemplates().then(
      (listed) => {
        if (!current) return;
        setTemplates(listed);
        setPick(firstPick(listed));
      },
      (reason) => current && setError(`Templates not loaded: ${(reason as Error).message}`),
    );
    return () => void (current = false);
  }, [open]);

  useEffect(() => {
    if (!open || templates === null || ticks.size === 0) {
      setPreview({});
      setChecking(false);
      return;
    }
    let current = true;
    setChecking(true);
    const timer = setTimeout(() => {
      applyToTicked(jobId, pick, candidates, ticks, true).then(
        (answer) => {
          if (!current) return;
          setPreview(Object.fromEntries(answer.candidates.map((applied) => [applied.candidate_id, applied.notices])));
          setChecking(false);
        },
        (reason) => {
          if (!current) return;
          setPreview({});
          setChecking(false);
          setError((reason as Error).message);
        },
      );
    }, DRY_RUN_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, templates, pick, ticks]);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const answer = await applyToTicked(jobId, pick, candidates, ticks);
      onApplied(templates?.find((template) => template.id === pick)?.name ?? null, answer.candidates);
      onClose();
    } catch (reason) {
      setError(`Not applied: ${(reason as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const count = ticks.size;
  const disabled = busy || templates === null;
  const all = candidates.length > 0 && candidates.every((candidate) => ticks.has(candidate.id));
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {
      if (!busy) onClose();
    }}>
      <View style={{ flex: 1, backgroundColor: t.scrim, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <View accessibilityViewIsModal style={[glass(t), { backgroundColor: t.dialog, width: "100%", maxWidth: 576, maxHeight: "90%", borderRadius: RADIUS.panel }]}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12 }}>
            <T size="lg" weight="600" role="header">
              Apply Template
            </T>
            <Button variant="ghost" size="icon" onPress={onClose} disabled={busy} accessibilityLabel="Close">
              <X size={18} color={t.muted} />
            </Button>
          </View>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 16, paddingHorizontal: 24, paddingBottom: 16 }}>
            <Select label="Template" value={pick} options={pickChoices(templates ?? [])} onChange={setPick} disabled={disabled} />
            {pick === NO_TEMPLATE ? (
              <T size="sm" tone="muted">
                Takes the Template items off the ticked clips; what you made by hand stays.
              </T>
            ) : null}
            <View style={{ gap: 6, opacity: disabled ? 0.6 : 1 }} pointerEvents={disabled ? "none" : "auto"}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 6 }}>
                <T size="sm" weight="500">
                  Clips
                </T>
                <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {checking ? <Spin icon={Loader2} size={14} color={t.muted} /> : null}
                  <T size="sm" tone="muted" tabular>
                    {checking ? "Checking…" : `${ticks.size} of ${candidates.length} ticked`}
                  </T>
                </View>
              </View>
              {candidates.length > 1 ? (
                <Button size="xs" variant="ghost" style={{ alignSelf: "flex-start" }} onPress={() => candidates.forEach((candidate) => setTicks((old) => ticked(old, candidate.id, !all)))}>
                  {all ? "Untick all" : "Tick all"}
                </Button>
              ) : null}
              <View style={{ gap: 4 }}>
                {candidates.map((candidate, i) => {
                  const name = candidateName(candidate, i);
                  const on = ticks.has(candidate.id);
                  const notices = on ? (preview[candidate.id] ?? []) : [];
                  return (
                    <Pressable
                      key={candidate.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      accessibilityLabel={`Apply to ${name}`}
                      onPress={() => setTicks((old) => ticked(old, candidate.id, !on))}
                      style={({ pressed }) => ({
                        minHeight: 44,
                        flexDirection: "row",
                        alignItems: "flex-start",
                        gap: 12,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: on ? t.accent + "99" : t.border,
                        backgroundColor: on || pressed ? t.fill : "transparent",
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                      })}
                    >
                      <View
                        style={{
                          marginTop: 2,
                          width: 20,
                          height: 20,
                          borderRadius: 5,
                          borderWidth: on ? 0 : 1.5,
                          borderColor: t.muted,
                          backgroundColor: on ? t.accent : "transparent",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {on ? <Check size={14} strokeWidth={3} color={t.onAccent} /> : null}
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12 }}>
                          <T size="sm" weight="500">
                            {name}
                          </T>
                          <T size="sm" tone="muted" tabular>
                            {formatClock(candidate.start)}–{formatClock(candidate.end)}
                          </T>
                        </View>
                        {notices.map((notice) => (
                          <View key={notice} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                            <Info size={14} color={t.muted} style={{ marginTop: 3 }} />
                            <T size="sm" tone="muted" style={{ flex: 1 }}>
                              {notice}
                            </T>
                          </View>
                        ))}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            {error ? <ErrorNote>{error}</ErrorNote> : null}
          </ScrollView>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: 24, paddingVertical: 16 }}>
            <Button onPress={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || count === 0 || templates === null} onPress={() => void apply()}>
              {busy ? "Applying…" : `Apply to ${count} ${count === 1 ? "clip" : "clips"}`}
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}
