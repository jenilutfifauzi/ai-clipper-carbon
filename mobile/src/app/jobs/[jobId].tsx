import { useLocalSearchParams } from "expo-router";
import { ExternalLink, FileVideo, Square } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";

import { ExportPresetsSheet } from "@/features/job/ExportPresetsSheet";
import { ElsewhereNote, ErrorNote, StoppedNote, WaitingNote, Warnings } from "@/features/job/JobStatusNotes";
import { progressOf } from "@/features/job/progressOf";
import { Review } from "@/features/job/Review";
import { BackLink, JobSkeleton, StageProgress } from "@/features/job/StageProgress";
import { api, ApiError, type Clip, type ExportPresetList, type JobDetail } from "@/shared/api";
import { formatBytes, formatRelative } from "@/shared/format";
import { useJobEvents } from "@/shared/hooks/useJobEvents";
import { elsewhere, useMachine } from "@/shared/machine";
import { pickedPreset, sourceHeight } from "@/shared/pages/job/exportPresets";
import { stageIndex, STOPPABLE } from "@/shared/stages";
import { Button, Panel, StatusBadge, T } from "@/ui/components";
import { ChangeNotice, type Notice } from "@/ui/extras";
import { Page } from "@/ui/Shell";
import { useTokens } from "@/ui/theme";

export default function JobScreen() {
  const { jobId = "" } = useLocalSearchParams<{ jobId: string }>();
  return <JobView key={jobId} jobId={jobId} />;
}


// A Job's live progress, then (in review) the review of its Candidates and its Clips (JobPage.tsx).
function JobView({ jobId }: { jobId: string }) {
  const t = useTokens();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const events = useJobEvents(jobId);
  const machine = useMachine();
  const reviewing = useRef(false);
  const [exportPresets, setExportPresets] = useState<ExportPresetList | null>(null);
  const [pickedExport, setPickedExport] = useState<string | null>(null);
  const [managingExport, setManagingExport] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  useEffect(() => void api.listExportPresets().then(setExportPresets, () => {}), []);

  const load = useCallback(
    () =>
      api.getJob(jobId).then(
        (loaded) => {
          reviewing.current = loaded.status === "review" || loaded.status === "rendering";
          setJob(loaded);
          setClips(loaded.clips);
        },
        (reason: ApiError) => setLoadError(reason),
      ),
    [jobId],
  );
  const loadClips = useCallback(() => api.listClips(jobId).then(setClips, () => {}), [jobId]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (events.ended !== "review" && events.ended !== "error") return;
    void (reviewing.current ? loadClips() : load());
  }, [events.ended, load, loadClips]);
  const renderMessage = events.progress?.status === "rendering" ? events.progress.message : null;
  useEffect(() => {
    if (renderMessage) void loadClips();
  }, [renderMessage, loadClips]);

  if (loadError) {
    return (
      <Page>
        <Panel>
          <T size="xl" weight="600" role="header">
            {loadError.status === 404 ? "No such Job" : "Couldn't load the Job"}
          </T>
          <T tone="muted" style={{ marginTop: 8 }}>
            {loadError.message}
          </T>
          <BackLink />
        </Panel>
      </Page>
    );
  }
  if (!job) {
    return (
      <Page>
        <JobSkeleton />
      </Page>
    );
  }

  const progress = events.progress ?? progressOf(job);
  const onMachine = elsewhere(job, machine);
  const reached = Math.max(-1, ...job.history.map((change) => stageIndex(change.status)), stageIndex(progress.status), clips.length > 0 ? stageIndex("rendering") : -1);

  async function render(candidateIds?: string[], exportPresetId?: string) {
    setClips(await api.render(jobId, candidateIds, exportPresetId));
    events.reconnect();
  }

  async function prepare(candidateId: string) {
    await api.prepareCandidate(jobId, candidateId);
    events.reconnect();
  }

  async function retry() {
    setRetrying(true);
    setRetryError(null);
    try {
      const queued = await api.retryJob(jobId);
      setJob((old) => old && { ...old, ...queued });
      events.reconnect();
    } catch (reason) {
      setRetryError((reason as Error).message);
    } finally {
      setRetrying(false);
    }
  }

  async function toggle(change: (id: string) => Promise<unknown>) {
    setToggling(true);
    setToggleError(null);
    try {
      await change(jobId);
      events.reconnect();
    } catch (reason) {
      setToggleError((reason as Error).message);
    } finally {
      setToggling(false);
    }
  }

  const stopping = progress.message === "Stopping…";
  const uploaded = job.upload !== null;

  return (
    <Page overlay={<ChangeNotice notice={notice} onClose={closeNotice} />}>
      <BackLink />
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 16, rowGap: 4 }}>
          <T size="2xl" weight="600" role="header" style={{ letterSpacing: -0.6 }}>
            Job
          </T>
          <StatusBadge status={progress.status} uploaded={uploaded} />
        </View>
        {job.upload ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}>
            <FileVideo size={16} color={t.muted} />
            <T numberOfLines={1} style={{ flexShrink: 1 }}>
              {job.upload.name}
            </T>
            <T size="sm" tone="muted" tabular>
              · uploaded, {formatBytes(job.upload.size)}
            </T>
          </View>
        ) : (
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(job.url)} style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%" }}>
            <T tone="accent" numberOfLines={1} style={{ flexShrink: 1 }}>
              {job.url}
            </T>
            <ExternalLink size={14} color={t.accentText} />
          </Pressable>
        )}
        <T size="sm" tone="muted">
          Started {formatRelative(job.created_at)} · clips {job.options.min_secs}–{job.options.max_secs} s · captions {job.options.captions ? "on" : "off"} · language{" "}
          {job.options.language}
        </T>
        {job.options.brief ? <T size="sm">Brief: {job.options.brief}</T> : null}
      </View>

      <Panel style={{ gap: 12 }}>
        {progress.status === "queued" ? (
          <T size="sm" tone="muted">
            Queued: it starts when the Job ahead of it is done.
          </T>
        ) : null}
        <StageProgress progress={progress} reached={reached} uploaded={uploaded} />
        {events.lost ? (
          <T size="sm" tone="muted">
            Reconnecting to live progress…
          </T>
        ) : null}
        {STOPPABLE.has(progress.status) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 12 }}>
            <Button size="sm" onPress={() => void toggle(api.stopJob)} disabled={toggling || stopping}>
              <Square size={14} color={t.text} fill={t.text} />
              <T size="sm" weight="500">
                {toggling || stopping ? "Stopping…" : "Stop"}
              </T>
            </Button>
            <T size="sm" tone="muted">
              Continue later from where it stops.
            </T>
            {toggleError ? (
              <T size="sm" tone="danger">
                {toggleError}
              </T>
            ) : null}
          </View>
        ) : null}
      </Panel>

      {onMachine ? <ElsewhereNote name={onMachine} /> : null}
      {progress.status === "waiting_quota" ? <WaitingNote progress={progress} /> : null}
      {progress.status === "stopped" ? (
        <StoppedNote progress={progress} uploaded={uploaded} continuing={toggling} continueError={toggleError} onContinue={() => void toggle(api.continueJob)} />
      ) : null}
      {progress.status === "error" ? <ErrorNote progress={progress} uploaded={uploaded} retrying={retrying} retryError={retryError} onRetry={() => void retry()} /> : null}
      {progress.warnings.length > 0 ? <Warnings warnings={progress.warnings} uploaded={uploaded} /> : null}

      {(progress.status === "review" || progress.status === "rendering") && job.candidates ? (
        <Review
          key={job.updated_at}
          job={job}
          clips={clips}
          progress={progress}
          exportPresets={exportPresets}
          pickedExport={pickedExport}
          onPickExport={setPickedExport}
          onRender={render}
          onPrepare={prepare}
          onManageExport={() => setManagingExport(true)}
          onNotice={setNotice}
        />
      ) : null}
      {exportPresets ? (
        <ExportPresetsSheet
          open={managingExport}
          list={exportPresets}
          initial={pickedPreset(exportPresets, pickedExport)}
          sourceHeight={job.source ? sourceHeight(job.source.metadata) : null}
          onClose={() => setManagingExport(false)}
          onChange={setExportPresets}
        />
      ) : null}
    </Page>
  );
}
