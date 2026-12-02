import { Link, router, useLocalSearchParams } from "expo-router";
import { ArrowLeft, Loader2 } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { ErrorNote, StoppedNote } from "@/features/job/JobStatusNotes";
import { useJobEvents } from "@/shared/hooks/useJobEvents";
import { api, type JobDetail } from "@/shared/api";
import { jobTitle } from "@/shared/format";
import { Panel, ProgressBar, Spin, T } from "@/ui/components";
import { Page } from "@/ui/Shell";
import { useTokens } from "@/ui/theme";

// Statuses in which a Project's Candidate can be opened in the Advanced Edit.
const OPENABLE = new Set(["review", "rendering"]);

// A Project as it is being opened (ProjectsPage.tsx's ProjectOpening): its main video stored and its
// preview copy made, it goes on to the Advanced Edit of its Candidate as soon as that is there.
export default function ProjectOpening() {
  const t = useTokens();
  const { jobId = "" } = useLocalSearchParams<{ jobId: string }>();
  const [job, setJob] = useState<JobDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const events = useJobEvents(jobId);

  const load = useCallback(() => api.getJob(jobId).then(setJob, (reason: Error) => setLoadError(reason.message)), [jobId]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (events.ended === "review") void load();
  }, [events.ended, load]);
  useEffect(() => {
    const candidate = job?.candidates?.[0];
    if (job && candidate && OPENABLE.has(job.status)) {
      router.replace(`/jobs/${job.id}/candidates/${candidate.id}/advanced`);
    }
  }, [job]);

  async function act(change: (id: string) => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await change(jobId);
      events.reconnect();
    } catch (reason) {
      setActionError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const progress = events.progress;
  return (
    <Page>
      <Link href="/projects" dismissTo asChild>
        <Pressable accessibilityRole="link" style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}>
          <ArrowLeft size={16} color={t.muted} />
          <T tone="muted">All Projects</T>
        </Pressable>
      </Link>
      {loadError ? (
        <Panel>
          <T size="xl" weight="600" role="header">
            Couldn't open the Project
          </T>
          <T tone="muted" style={{ marginTop: 8 }}>
            {loadError}
          </T>
        </Panel>
      ) : (
        <Panel style={{ gap: 12 }}>
          <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {progress?.status !== "error" && progress?.status !== "stopped" ? <Spin icon={Loader2} size={20} color={t.accentText} /> : null}
            <T size="xl" weight="600" role="header" style={{ flexShrink: 1 }}>
              {job ? jobTitle(job) : "Opening the Project"}
            </T>
          </View>
          {progress?.status === "queued" ? (
            <T size="sm" tone="muted">
              Queued: it starts when the Job ahead of it is done.
            </T>
          ) : null}
          {progress?.status === "downloading" ? (
            <>
              <T size="sm" tone="muted">
                {progress.message ?? "Preparing the main video…"}
              </T>
              <ProgressBar percent={progress.progress} label="Preparing progress" />
            </>
          ) : null}
          {progress && OPENABLE.has(progress.status) ? (
            <T size="sm" tone="muted">
              Opening the editor…
            </T>
          ) : null}
        </Panel>
      )}
      {progress?.status === "error" && job ? (
        <ErrorNote progress={progress} uploaded retrying={busy} retryError={actionError} onRetry={() => void act(api.retryJob)} />
      ) : null}
      {progress?.status === "stopped" ? (
        <StoppedNote progress={progress} uploaded continuing={busy} continueError={actionError} onContinue={() => void act(api.continueJob)} />
      ) : null}
    </Page>
  );
}
