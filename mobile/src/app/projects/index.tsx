import { router } from "expo-router";
import { ArrowDown, ArrowRight, ArrowUp, FileVideo, Loader2, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { FileDrop } from "@/features/home/FileDrop";
import { RecentJobs, type RecentJobsHandle } from "@/features/home/RecentJobs";
import { api, uploadJob, uploadMedia, type Aspect, type NativeFile, type UploadProgress } from "@/shared/api";
import { formatBytes } from "@/shared/format";
import { Button, Label, Panel, ProgressBar, Segmented, Spin, T } from "@/ui/components";
import { Page } from "@/ui/Shell";
import { useTokens } from "@/ui/theme";

const ASPECTS = [
  { value: "9:16", label: "9:16" },
  { value: "4:5", label: "4:5" },
  { value: "1:1", label: "1:1" },
  { value: "16:9", label: "16:9" },
] as const satisfies readonly { value: Aspect; label: string }[];

// Projects (ProjectsPage.tsx; GLOSSARY.md): videos opened straight in the Advanced Edit, like a
// CapCut project, with no transcription nor AI analysis; and the ones made before.
export default function ProjectsScreen() {
  const list = useRef<RecentJobsHandle>(null);
  const [refreshing, setRefreshing] = useState(false);
  return (
    <Page
      refreshing={refreshing}
      onRefresh={() => {
        setRefreshing(true);
        void list.current?.refresh().finally(() => setRefreshing(false));
      }}
      onEndReached={() => list.current?.endReached()}
    >
      <NewProject />
      <RecentJobs ref={list} project />
    </Page>
  );
}

// Pick one or more videos and an aspect: the others go to the Media Library first, then the first is
// uploaded as the Project's main video, and the Project opens.
function NewProject() {
  const t = useTokens();
  const [files, setFiles] = useState<NativeFile[]>([]);
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [pending, setPending] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<(() => void) | null>(null);

  function move(from: number, to: number) {
    setFiles((list) => {
      const next = [...list];
      const [file] = next.splice(from, 1);
      next.splice(to, 0, file);
      return next;
    });
  }

  async function submit() {
    const [main, ...others] = files;
    if (!main) return;
    setPending(true);
    setError(null);
    try {
      const media: string[] = [];
      for (const [i, file] of others.entries()) {
        setStep(`Adding video ${i + 2} of ${files.length} to the Media Library: ${file.name}`);
        setUploaded({ loaded: 0, total: file.size });
        const upload = uploadMedia(file, setUploaded);
        cancel.current = upload.abort;
        media.push((await upload.done).id);
      }
      setStep(`Uploading the main video: ${main.name}`);
      // Asked first: the answer to the upload itself would only come once all of it was sent.
      await api.checkUpload(main.size);
      setUploaded({ loaded: 0, total: main.size });
      const upload = uploadJob(main, { aspect, captions: false, template: null }, setUploaded, { media });
      cancel.current = upload.abort;
      const job = await upload.done;
      router.push(`/projects/${job.id}`);
      setFiles([]);
    } catch (reason) {
      if ((reason as Error).name !== "AbortError") setError((reason as Error).message);
    } finally {
      setPending(false);
      setStep(null);
      setUploaded(null);
      cancel.current = null;
    }
  }

  return (
    <Panel>
      <T size="2xl" weight="600" role="header" style={{ letterSpacing: -0.6 }}>
        New Project
      </T>
      <T tone="muted" style={{ marginTop: 4 }}>
        Pick your videos and edit them straight away in the Advanced Edit. Nothing is transcribed or analyzed.
      </T>

      <View style={{ marginTop: 24, gap: 20 }}>
        <View style={{ gap: 6 }}>
          <Label>Videos</Label>
          <FileDrop file={null} onFiles={(picked) => setFiles((list) => [...list, ...picked])} disabled={pending} />
          {files.length > 0 ? (
            <View style={{ marginTop: 4 }}>
              {files.map((file, i) => (
                <View
                  key={`${file.uri}-${i}`}
                  style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.border }}
                >
                  <T size="sm" tone="muted" tabular style={{ width: 24, textAlign: "right" }}>
                    {i + 1}
                  </T>
                  <FileVideo size={18} color={t.muted} />
                  <T numberOfLines={1} style={{ flex: 1 }}>
                    {file.name}
                  </T>
                  <T size="sm" tone="muted" tabular>
                    {i === 0 ? "main · " : ""}
                    {formatBytes(file.size)}
                  </T>
                  <Button variant="ghost" size="icon-sm" accessibilityLabel={`Move ${file.name} up`} disabled={pending || i === 0} onPress={() => move(i, i - 1)}>
                    <ArrowUp size={16} color={t.muted} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    accessibilityLabel={`Move ${file.name} down`}
                    disabled={pending || i === files.length - 1}
                    onPress={() => move(i, i + 1)}
                  >
                    <ArrowDown size={16} color={t.muted} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    accessibilityLabel={`Remove ${file.name}`}
                    disabled={pending}
                    onPress={() => setFiles((list) => list.filter((_, j) => j !== i))}
                  >
                    <X size={16} color={t.muted} />
                  </Button>
                </View>
              ))}
            </View>
          ) : null}
          {files.length > 1 ? (
            <T size="sm" tone="muted">
              The videos after the first go to the Media Library, which takes videos of up to 3 minutes.
            </T>
          ) : null}
        </View>

        <Segmented legend="Shape" options={ASPECTS} value={aspect} onChange={setAspect} disabled={pending} />

        {step ? (
          <View style={{ gap: 8 }}>
            <T size="sm" tone="muted" numberOfLines={1}>
              {step}
            </T>
            {uploaded ? <ProgressBar percent={(100 * uploaded.loaded) / Math.max(uploaded.total, 1)} label="Upload progress" /> : null}
          </View>
        ) : null}
        {error ? (
          <T size="sm" tone="danger">
            {error}
          </T>
        ) : null}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button variant="primary" disabled={pending || files.length === 0} onPress={() => void submit()}>
            {pending ? <Spin icon={Loader2} size={18} color={t.onAccent} /> : <ArrowRight size={18} color={t.onAccent} />}
            <T weight="500" tone="onAccent">
              {pending ? "Creating…" : "Create Project"}
            </T>
          </Button>
          {pending ? <Button onPress={() => cancel.current?.()}>Cancel</Button> : null}
        </View>
      </View>
    </Panel>
  );
}
