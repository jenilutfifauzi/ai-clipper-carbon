import { Link, router, useLocalSearchParams } from "expo-router";
import { ArrowLeft, SlidersHorizontal } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable } from "react-native";

import { Clips } from "@/features/job/Clips";
import { ExportPresetsSheet } from "@/features/job/ExportPresetsSheet";
import { progressOf } from "@/features/job/progressOf";
import { JobSkeleton } from "@/features/job/StageProgress";
import { api, ApiError, type Clip, type ExportPresetList, type JobDetail } from "@/shared/api";
import { jobTitle } from "@/shared/format";
import { useJobEvents } from "@/shared/hooks/useJobEvents";
import { pickedPreset, sourceHeight } from "@/shared/pages/job/exportPresets";
import { Button, Panel, T } from "@/ui/components";
import { ChangeNotice, type Notice } from "@/ui/extras";
import { Page } from "@/ui/Shell";
import { useTokens } from "@/ui/theme";

export default function ProjectClipsScreen() {
  const { jobId = "" } = useLocalSearchParams<{ jobId: string }>();
  return <ProjectClips key={jobId} jobId={jobId} />;
}

// A Project's exports (ProjectClipsPage.tsx): its Clips, to watch, download or render again, and a
// way back to its editor.
function ProjectClips({ jobId }: { jobId: string }) {
  const t = useTokens();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [exportPresets, setExportPresets] = useState<ExportPresetList | null>(null);
  const [managingExport, setManagingExport] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  const events = useJobEvents(jobId);
  useEffect(() => void api.listExportPresets().then(setExportPresets, () => {}), []);

  useEffect(
    () =>
      void api.getJob(jobId).then(
        (loaded) => {
          setJob(loaded);
          setClips(loaded.clips);
        },
        (reason: ApiError) => setLoadError(reason),
      ),
    [jobId],
  );
  const loadClips = useCallback(() => api.listClips(jobId).then(setClips, () => {}), [jobId]);
  const renderMessage = events.progress?.status === "rendering" ? events.progress.message : null;
  useEffect(() => {
    if (renderMessage || events.ended) void loadClips();
  }, [renderMessage, events.ended, loadClips]);

  async function render(candidateIds: string[], exportPresetId?: string) {
    setClips(await api.render(jobId, candidateIds, exportPresetId));
    events.reconnect();
  }

  const back = (
    <Link href="/projects" dismissTo asChild>
      <Pressable accessibilityRole="link" style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
        <ArrowLeft size={16} color={t.muted} />
        <T tone="muted">All Projects</T>
      </Pressable>
    </Link>
  );
  if (loadError) {
    return (
      <Page>
        {back}
        <Panel>
          <T size="xl" weight="600" role="header">
            {loadError.status === 404 ? "No such Project" : "Couldn't load the Project"}
          </T>
          <T tone="muted" style={{ marginTop: 8 }}>
            {loadError.message}
          </T>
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

  const candidate = job.candidates?.[0];
  return (
    <Page overlay={<ChangeNotice notice={notice} onClose={closeNotice} />}>
      {back}
      <Panel style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 16, rowGap: 12 }}>
        <T size="xl" weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
          {jobTitle(job)}
        </T>
        {candidate ? (
          <Button size="sm" leading={SlidersHorizontal} onPress={() => router.push(`/jobs/${job.id}/candidates/${candidate.id}/advanced`)}>
            Open in the editor
          </Button>
        ) : null}
      </Panel>
      {clips.length === 0 ? (
        <Panel>
          <T tone="muted">Nothing exported yet. Export from the editor, and the video shows here to download.</T>
        </Panel>
      ) : (
        <Clips
          jobId={job.id}
          clips={clips}
          candidates={job.candidates ?? []}
          progress={events.progress ?? progressOf(job)}
          exportPresets={exportPresets}
          sourceFps={job.source?.metadata.fps ?? 30}
          onRender={render}
          onManageExport={() => setManagingExport(true)}
          onNotice={(text) => setNotice({ id: Date.now(), text })}
        />
      )}
      {exportPresets ? (
        <ExportPresetsSheet
          open={managingExport}
          list={exportPresets}
          initial={pickedPreset(exportPresets, null)}
          sourceHeight={job.source ? sourceHeight(job.source.metadata) : null}
          onClose={() => setManagingExport(false)}
          onChange={setExportPresets}
        />
      ) : null}
    </Page>
  );
}
