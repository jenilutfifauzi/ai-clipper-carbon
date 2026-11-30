import { router, useLocalSearchParams } from "expo-router";
import { AlertCircle, ArrowLeft, Check, Loader2, Stamp } from "lucide-react-native";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { api, staleCandidate, type Candidate, type CandidateChange, type Clip, type ExportPresetList, type JobDetail, type JobProgress, type SavedBy } from "@/shared/api";
import { appliedText } from "@/shared/pages/job/applyTemplate";
import { collidedParts, fieldsOf, mergeEdits, type Collision } from "@/shared/pages/job/editor/merge";
import { changedText, useCandidateEvents } from "@/shared/pages/job/editor/useCandidateEvents";
import { batchParts, pickedPreset } from "@/shared/pages/job/exportPresets";
import { Button, Panel, Spin, T } from "@/ui/components";
import type { Notice } from "@/ui/extras";
import { useScrollIntoView, type ViewHandle } from "@/ui/Shell";
import { RADIUS, useTokens } from "@/ui/theme";
import { ApplyTemplateDialog } from "./ApplyTemplateDialog";
import { CandidateEditor } from "./CandidateEditor";
import { CandidateList } from "./CandidateList";
import { Clips } from "./Clips";
import { RenderButton } from "./RenderButton";

// The Revision History's entry to restore (RevisionHistory.tsx's entryToRestore).
async function entryToRestore(jobId: string, candidateId: string, which: "before" | "theirs", revision: number): Promise<number | null> {
  const entries = await api.listRevisions(jobId, candidateId);
  const found = which === "before" ? entries.find((entry) => entry.revision < revision) : entries.findLast((entry) => entry.revision >= revision);
  return found?.revision ?? null;
}

/**
 * Review of a Job's Candidates (Review.tsx): the ranked list, then the open Candidate's editor
 * under it (a phone's one column), then the rendered Clips. Each change is saved as it is made,
 * also while Clips render; the open Candidate is kept in the route (?candidate=…).
 */
export function Review({
  job,
  clips,
  progress,
  exportPresets,
  pickedExport,
  onPickExport,
  onRender,
  onPrepare,
  onManageExport,
  onNotice,
}: {
  job: JobDetail;
  clips: Clip[];
  progress: JobProgress;
  exportPresets: ExportPresetList | null;
  pickedExport: string | null;
  onPickExport: (exportPresetId: string) => void;
  onRender: (candidateIds?: string[], exportPresetId?: string) => Promise<void>;
  onPrepare: (candidateId: string) => Promise<void>;
  onManageExport: () => void;
  // The page's notice: set from here, shown over the page.
  onNotice: (notice: Notice | null) => void;
}) {
  const t = useTokens();
  const [candidates, setCandidates] = useState<Candidate[]>(job.candidates ?? []);
  const params = useLocalSearchParams<{ candidate?: string }>();
  const [saving, setSaving] = useState(0);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queueing, setQueueing] = useState(false);
  const inFlight = useRef(new Map<string, number>());
  const server = useRef(new Map((job.candidates ?? []).map((candidate) => [candidate.id, candidate])));
  const sending = useRef(new Map<string, Promise<unknown>>());
  const elsewhere = useRef(new Map<string, number>());
  const untold = useRef(new Map<string, { source: SavedBy; parts: string[]; revision: number }>());
  const [synced, setSynced] = useState<Record<string, number>>({});
  const [deleted, setDeleted] = useState(false);
  const [applying, setApplying] = useState(false);
  const appliedHere = useRef(new Map<string, number>());
  const editor = useRef<ViewHandle>(null);
  const scrollIntoView = useScrollIntoView();
  const setNotice = onNotice;

  const wanted = params.candidate ?? null;
  const index = Math.max(0, candidates.findIndex((candidate) => candidate.id === wanted));
  const active = candidates[index] ?? null;
  const selected = candidates.filter((candidate) => candidate.selected).length;
  const sourceFps = job.source?.metadata.fps ?? 30;

  function fromElsewhere(next: Candidate, source: SavedBy, parts: string[]) {
    const known = server.current.get(next.id)?.revision;
    if (known === undefined) {
      server.current.set(next.id, next);
      setCandidates((old) => [...old, next]);
      return;
    }
    if (next.revision <= known) return;
    elsewhere.current.set(next.id, next.revision);
    if ((inFlight.current.get(next.id) ?? 0) > 0) {
      server.current.set(next.id, next);
      untold.current.set(next.id, { source, parts, revision: next.revision });
      return;
    }
    taken(next);
    if (appliedHere.current.get(next.id) === next.revision) appliedHere.current.delete(next.id);
    else tell(next.id, source, parts, next.revision);
  }

  function tell(id: string, source: SavedBy, parts: string[], revision: number) {
    if (id !== active?.id) return;
    setNotice({ id: Date.now(), text: changedText(source, parts, "clip-editor"), action: restoreButton(id, "before", revision) });
  }

  function taken(next: Candidate) {
    server.current.set(next.id, next);
    replaceCandidate(next.id, () => next);
    setSynced((old) => ({ ...old, [next.id]: (old[next.id] ?? 0) + 1 }));
  }

  async function restore(id: string, entry: number): Promise<string | null> {
    await sending.current.get(id);
    try {
      taken(await api.restoreRevision(job.id, id, entry, server.current.get(id)?.revision ?? 1, "clip-editor"));
      setError(null);
      return null;
    } catch (reason) {
      return staleCandidate(reason) ? "This clip changed meanwhile (another tab or the agent): look again, then restore." : (reason as Error).message;
    }
  }

  function restoreButton(id: string, which: "before" | "theirs", revision: number): ReactNode {
    async function click() {
      const entry = await entryToRestore(job.id, id, which, revision).catch(() => null);
      const failed = entry === null ? "That version isn't in the Revision History." : await restore(id, entry);
      setNotice({ id: Date.now(), text: failed ?? "Restored the clip as it was" });
    }
    return (
      <Button size="xs" onPress={() => void click()}>
        Restore
      </Button>
    );
  }

  function removed(id: string) {
    server.current.delete(id);
    setCandidates((old) => old.filter((candidate) => candidate.id !== id));
    if (id === active?.id) setNotice({ id: Date.now(), text: "This clip was removed elsewhere" });
  }

  const { lost } = useCandidateEvents(job.id, {
    onReady: (stored) => {
      for (const candidate of stored) fromElsewhere(candidate, "unknown", []);
      const ids = new Set(stored.map((candidate) => candidate.id));
      for (const id of [...server.current.keys()]) if (!ids.has(id)) removed(id);
    },
    onCandidate: (event) => fromElsewhere(event.candidate, event.source, event.parts),
    onRemoved: removed,
    onDeleted: () => setDeleted(true),
  });

  function activate(id: string) {
    router.setParams({ candidate: id });
  }

  // On a phone the editor sits under the list: bring it into view.
  function openFromList(id: string) {
    activate(id);
    requestAnimationFrame(() => scrollIntoView(editor));
  }

  function replaceCandidate(id: string, change: (candidate: Candidate) => Candidate) {
    setCandidates((old) => old.map((candidate) => (candidate.id === id ? change(candidate) : candidate)));
  }

  async function sendMerged(
    id: string,
    change: CandidateChange,
    base: Candidate | undefined,
    retried = false,
  ): Promise<{ answer: Candidate; collisions: Collision[]; theirs: number | null }> {
    if (Object.keys(change).every((key) => key === "selected")) {
      return { answer: await api.updateCandidate(job.id, id, change, "clip-editor"), collisions: [], theirs: null };
    }
    const now = server.current.get(id);
    const theirs = base && (elsewhere.current.get(id) ?? 0) > base.revision ? now : undefined;
    let body = change;
    let collisions: Collision[] = [];
    if (base && theirs) ({ merged: body, collisions } = mergeEdits(fieldsOf(base, change), change, fieldsOf(theirs, change)));
    try {
      const answer = await api.updateCandidate(job.id, id, { ...body, revision: now?.revision }, "clip-editor");
      return { answer, collisions, theirs: theirs?.revision ?? null };
    } catch (reason) {
      const latest = staleCandidate(reason);
      if (!latest || retried) throw reason;
      server.current.set(id, latest);
      elsewhere.current.set(id, latest.revision);
      return sendMerged(id, change, base, true);
    }
  }

  async function save(id: string, change: CandidateChange): Promise<boolean> {
    const { start: _start, end: _end, ...shown } = change;
    replaceCandidate(id, (candidate) => ({ ...candidate, ...shown }));
    inFlight.current.set(id, (inFlight.current.get(id) ?? 0) + 1);
    setSaving((n) => n + 1);
    setError(null);
    const base = server.current.get(id);
    const send = (sending.current.get(id) ?? Promise.resolve()).then(() => sendMerged(id, change, base));
    sending.current.set(id, send.catch(() => {}));
    try {
      const { answer, collisions, theirs } = await send;
      server.current.set(id, answer);
      if (inFlight.current.get(id) === 1) replaceCandidate(id, () => answer);
      const told = untold.current.get(id);
      untold.current.delete(id);
      if (collisions.length && theirs && id === active?.id) {
        setNotice({ id: Date.now(), text: `Your changes to ${collidedParts(collisions)} replaced a change made elsewhere`, action: restoreButton(id, "theirs", theirs) });
      } else if (told) {
        tell(id, told.source, told.parts, told.revision);
      }
      setSaved(true);
      return true;
    } catch (reason) {
      const latest = staleCandidate(reason) ?? server.current.get(id);
      setError(
        staleCandidate(reason)
          ? "Not saved: this clip kept changing elsewhere (another tab or the agent). Showing it as it is now."
          : `Not saved: ${(reason as Error).message}. Showing the clip as it is now.`,
      );
      if (latest) taken(latest);
      return false;
    } finally {
      inFlight.current.set(id, (inFlight.current.get(id) ?? 1) - 1);
      setSaving((n) => n - 1);
    }
  }

  async function add(range: { start: number; end: number }): Promise<boolean> {
    setError(null);
    try {
      const added = await api.addCandidate(job.id, range);
      server.current.set(added.id, added);
      setCandidates((old) => [...old, added]);
      activate(added.id);
      setSaved(true);
      return true;
    } catch (reason) {
      setError(`Not added: ${(reason as Error).message}`);
      return false;
    }
  }

  async function render(candidateIds?: string[], exportPresetId?: string) {
    setQueueing(true);
    setError(null);
    try {
      await onRender(candidateIds, exportPresetId);
    } catch (reason) {
      setError(`Not queued: ${(reason as Error).message}`);
    } finally {
      setQueueing(false);
    }
  }

  if (deleted) {
    return (
      <Panel style={{ gap: 12 }}>
        <T size="lg" weight="600" role="header">
          This Job was deleted
        </T>
        <T tone="muted">It was deleted elsewhere, so there is nothing left to edit.</T>
        <Pressable accessibilityRole="link" onPress={() => router.replace("/")} style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
          <ArrowLeft size={16} color={t.accentText} />
          <T tone="accent">All Jobs</T>
        </Pressable>
      </Panel>
    );
  }

  return (
    <View style={{ gap: 20 }}>
      <Panel>
        <View style={{ marginBottom: 12, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12, rowGap: 8 }}>
          <T weight="600" role="header">
            Candidates
          </T>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <T size="sm" tone="muted" tabular>
              {selected} selected
            </T>
            <RenderButton
              label="Render selected"
              variant="primary"
              presets={exportPresets}
              picked={exportPresets && pickedPreset(exportPresets, pickedExport)}
              onRender={(exportPresetId) => {
                if (exportPresetId) onPickExport(exportPresetId);
                void render(undefined, exportPresetId);
              }}
              disabled={selected === 0 || queueing}
              batch={{ parts: batchParts(candidates.filter((candidate) => candidate.selected)), fps: sourceFps }}
              onManage={onManageExport}
            />
          </View>
        </View>
        {candidates.length > 0 ? (
          <Button size="sm" leading={Stamp} onPress={() => setApplying(true)} style={{ marginBottom: 12, alignSelf: "flex-start" }}>
            Apply Template…
          </Button>
        ) : null}
        <CandidateList jobId={job.id} candidates={candidates} activeId={active?.id ?? null} onActivate={openFromList} onSelect={(id, value) => void save(id, { selected: value })} />
      </Panel>

      <View ref={editor} collapsable={false}>
        <Panel style={{ gap: 16 }}>
          <View accessibilityLiveRegion="polite" style={{ minHeight: 20, flexDirection: "row", alignItems: "center", gap: 6 }}>
            {lost ? (
              <>
                <Spin icon={Loader2} size={15} color={t.muted} />
                <T size="sm" tone="muted">
                  Reconnecting…
                </T>
              </>
            ) : saving > 0 ? (
              <>
                <Spin icon={Loader2} size={15} color={t.muted} />
                <T size="sm" tone="muted">
                  Saving…
                </T>
              </>
            ) : saved && !error ? (
              <>
                <Check size={15} color={t.success} />
                <T size="sm" tone="muted">
                  All changes saved
                </T>
              </>
            ) : null}
          </View>
          {error ? (
            <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: RADIUS.control, backgroundColor: t.dangerSurface, padding: 12 }}>
              <AlertCircle size={16} color={t.danger} style={{ marginTop: 2 }} />
              <T size="sm" tone="danger" style={{ flex: 1 }}>
                {error}
              </T>
            </View>
          ) : null}
          {active && job.transcript ? (
            <CandidateEditor
              job={job}
              transcript={job.transcript}
              candidate={active}
              synced={synced[active.id] ?? 0}
              onRestore={(entry) => restore(active.id, entry)}
              index={index}
              progress={progress}
              onSave={(change) => save(active.id, change)}
              onAdd={add}
              onPrepare={onPrepare}
              exportPresetId={exportPresets && pickedPreset(exportPresets, pickedExport)}
            />
          ) : (
            <T tone="muted">Nothing to review yet.</T>
          )}
        </Panel>
      </View>
      <Clips
        jobId={job.id}
        clips={clips}
        candidates={candidates}
        progress={progress}
        exportPresets={exportPresets}
        sourceFps={sourceFps}
        onRender={(candidateIds, exportPresetId) => render(candidateIds, exportPresetId)}
        onManageExport={onManageExport}
        onNotice={(text) => setNotice({ id: Date.now(), text })}
      />
      <ApplyTemplateDialog
        open={applying}
        jobId={job.id}
        candidates={candidates}
        onClose={() => setApplying(false)}
        onApplied={(name, applied) => {
          for (const { candidate_id, revision } of applied) appliedHere.current.set(candidate_id, revision);
          setNotice({ id: Date.now(), text: appliedText(name, applied.length) });
        }}
      />
    </View>
  );
}


