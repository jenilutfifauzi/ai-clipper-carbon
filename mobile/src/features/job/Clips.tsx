import { useVideoPlayer, VideoView } from "expo-video";
import { AlertCircle, Download, Hourglass, Loader2, Play } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, View } from "react-native";

import { api, authToken, mediaUrl, type Aspect, type Candidate, type Clip, type ExportPresetList, type JobProgress, type RenderedClip, type StylePreset } from "@/shared/api";
import { downloadName, formatBytes, timeLeft } from "@/shared/format";
import { tallestAspect } from "@/shared/pages/job/editor/canvas";
import { same } from "@/shared/pages/job/editor/merge";
import { overridden } from "@/shared/pages/job/editor/useStyleDraft";
import { againPreset, batchParts, settingsLine } from "@/shared/pages/job/exportPresets";
import { useApiSource } from "@/ui/ApiImage";
import { Button, Panel, Skeleton, Spin, T } from "@/ui/components";
import { CopyButton, ScoreRing } from "@/ui/extras";
import { download } from "@/ui/files";
import { useTokens } from "@/ui/theme";
import { candidateName, ratio } from "./CandidateList";
import { RenderButton, SaveAudioButton } from "./RenderButton";

// How many more Clips are drawn each time "more" is reached.
const BATCH = 6;

// A Candidate's posting copy per platform, with its hashtags (CandidateEditor.tsx's postingCopy).
export function postingCopy(candidate: Candidate): { label: string; body: string; text: string }[] {
  const tags = candidate.hashtags.join(" ");
  const withTags = (body: string) => ({ body, text: [body, tags].filter(Boolean).join("\n\n") });
  return [
    { label: "TikTok", ...withTags(candidate.descriptions.tiktok) },
    { label: "Instagram", ...withTags(candidate.descriptions.instagram) },
    { label: "Shorts", ...withTags(candidate.descriptions.shorts) },
  ];
}

/**
 * The rendered Clips, in their Candidates' order (Clips.tsx): each with its player, the AI's
 * reasoning, what it was made with, its posting copy and a download. A Clip still rendering, or
 * whose Candidate has changed since it was rendered, says so.
 */
export function Clips({
  jobId,
  clips,
  candidates,
  progress,
  exportPresets,
  sourceFps,
  onRender,
  onManageExport,
  onNotice,
}: {
  jobId: string;
  clips: Clip[];
  candidates: Candidate[];
  progress: JobProgress;
  exportPresets: ExportPresetList | null;
  sourceFps: number;
  onRender: (candidateIds: string[], exportPresetId?: string) => Promise<void>;
  onManageExport: () => void;
  onNotice: (text: string) => void;
}) {
  const [presets, setPresets] = useState<StylePreset[] | null>(null);
  const [count, setCount] = useState(BATCH);
  useEffect(() => {
    if (clips.length > 0) api.listPresets().then(setPresets, () => {});
  }, [clips.length > 0]);
  const shapeOf = (clip: Clip): Aspect => clip.output?.aspect ?? candidates.find((candidate) => candidate.id === clip.candidate_id)?.aspect ?? "9:16";
  const slot = tallestAspect(clips.map(shapeOf));
  if (clips.length === 0) return null;
  const shown = Math.min(clips.length, count);
  const done = clips.filter((clip) => clip.output).length;
  const waiting = clips.filter((clip) => clip.status === "queued" || clip.status === "rendering").length;
  return (
    <Panel style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 16, rowGap: 4 }}>
        <T weight="600" role="header">
          Clips
        </T>
        <T size="sm" tone="muted" tabular>
          {done} rendered{waiting > 0 ? ` · ${waiting} in the render queue` : ""}
        </T>
      </View>
      <View style={{ gap: 40 }}>
        {clips.slice(0, shown).map((clip) => {
          const index = candidates.findIndex((candidate) => candidate.id === clip.candidate_id);
          return (
            <ClipCard
              key={clip.candidate_id}
              jobId={jobId}
              clip={clip}
              candidate={candidates[index] ?? null}
              shape={shapeOf(clip)}
              slot={slot}
              presets={presets}
              exportPresets={exportPresets}
              sourceFps={sourceFps}
              onManageExport={onManageExport}
              index={index}
              percent={clip.status === "rendering" ? progress.progress : null}
              onRender={(exportPresetId) => void onRender([clip.candidate_id], exportPresetId)}
              onNotice={onNotice}
            />
          );
        })}
        {shown < clips.length ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Show more Clips" onPress={() => setCount(shown + BATCH)} style={{ gap: 12 }}>
            <Skeleton style={{ width: "100%", aspectRatio: ratio(slot), maxHeight: 480, borderRadius: 20 }} />
            <Skeleton style={{ height: 16, width: "75%", borderRadius: 999 }} />
            <Skeleton style={{ height: 14, width: "50%", borderRadius: 999 }} />
          </Pressable>
        ) : null}
      </View>
    </Panel>
  );
}

// Whether the Candidate would render differently from its Clip (Clips.tsx's changedSince).
function changedSince(candidate: Candidate, output: RenderedClip, presets: StylePreset[] | null): boolean {
  if (output.revision != null) return candidate.revision !== output.revision || restyled(candidate, output, presets);
  if (
    candidate.start !== output.start ||
    candidate.end !== output.end ||
    candidate.hook_text !== output.hook_text ||
    candidate.hook_kicker !== output.hook_kicker ||
    candidate.layout !== output.layout
  )
    return true;
  if (output.preset_id === null) return false;
  const edits = ["preset_id", "style_overrides", "word_edits", "hook_start", "hook_secs", "layout_overrides", "text_layers", "shapes", "music", "source_volume", "segments", "overlays", "transitions"] as const;
  if (edits.some((field) => !same(candidate[field], output[field]))) return true;
  return restyled(candidate, output, presets);
}

function restyled(candidate: Candidate, output: RenderedClip, presets: StylePreset[] | null): boolean {
  const preset = presets?.find((p) => p.id === candidate.preset_id) ?? presets?.[0];
  if (!preset || !output.caption_style || !output.hook_style) return false;
  const watermark = overridden(preset.watermark, candidate.style_overrides.watermark);
  return (
    !same(overridden(preset.caption, candidate.style_overrides.caption), output.caption_style) ||
    !same(overridden(preset.hook, candidate.style_overrides.hook), output.hook_style) ||
    (output.watermark_style ? !same(watermark, output.watermark_style) : watermark.kind !== "none")
  );
}

// The Clip's player: its poster until played (the web's preload="none"), then the video with controls.
function ClipPlayer({ uri, poster, label, shape }: { uri: string; poster: string; label: string; shape: Aspect }) {
  const [playing, setPlaying] = useState(false);
  const posterSource = useApiSource(poster);
  return (
    <View style={{ width: "100%", aspectRatio: ratio(shape), borderRadius: 20, overflow: "hidden", backgroundColor: "#000", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" }}>
      {playing ? (
        <Player uri={uri} label={label} />
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel={`Play clip: ${label}`} onPress={() => setPlaying(true)} style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          {posterSource ? <Image source={posterSource} resizeMode="contain" style={{ position: "absolute", inset: 0 }} /> : null}
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" }}>
            <Play size={26} color="#fff" fill="#fff" />
          </View>
        </Pressable>
      )}
    </View>
  );
}

function Player({ uri, label }: { uri: string; label: string }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => void authToken().then(setToken), []);
  if (token === undefined) return null;
  return <AuthedPlayer uri={uri} token={token} label={label} />;
}

function AuthedPlayer({ uri, token, label }: { uri: string; token: string | null; label: string }) {
  const player = useVideoPlayer({ uri, headers: token ? { Authorization: `Bearer ${token}` } : undefined }, (created) => created.play());
  return <VideoView player={player} nativeControls contentFit="contain" accessibilityLabel={`Clip: ${label}`} style={{ flex: 1 }} />;
}

function ClipCard({
  jobId,
  clip,
  candidate,
  shape,
  slot,
  presets,
  exportPresets,
  sourceFps,
  onManageExport,
  index,
  percent,
  onRender,
  onNotice,
}: {
  jobId: string;
  clip: Clip;
  candidate: Candidate | null;
  shape: Aspect;
  slot: Aspect;
  presets: StylePreset[] | null;
  exportPresets: ExportPresetList | null;
  sourceFps: number;
  onManageExport: () => void;
  index: number;
  percent: number | null;
  onRender: (exportPresetId?: string) => void;
  onNotice: (text: string) => void;
}) {
  const t = useTokens();
  const output = clip.output;
  const name = candidate ? candidateName(candidate, index) : "Clip of a Candidate no longer listed";
  const changed = output && candidate && changedSince(candidate, output, presets);
  const busy = clip.status === "queued" || clip.status === "rendering";
  const [saving, setSaving] = useState<string | null>(null);

  async function save(url: string, file: string) {
    setSaving(file);
    try {
      onNotice(await download(url, file));
    } catch (reason) {
      onNotice(`Couldn't download ${file}: ${(reason as Error).message}`);
    } finally {
      setSaving(null);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={{ width: "100%", alignSelf: "center", alignItems: "center", justifyContent: "center", aspectRatio: ratio(slot), maxHeight: 560 }}>
        <View style={{ height: "100%", aspectRatio: ratio(shape), maxWidth: "100%" }}>
          {output ? (
            <ClipPlayer uri={mediaUrl(jobId, output.video, output.at)} poster={mediaUrl(jobId, output.poster, output.at)} label={name} shape={shape} />
          ) : (
            <View
              style={{ width: "100%", aspectRatio: ratio(shape), alignItems: "center", justifyContent: "center", borderRadius: 20, borderWidth: 1, borderStyle: "dashed", borderColor: t.border, backgroundColor: t.fill, padding: 16 }}
            >
              <T size="sm" tone="muted">
                {clip.status === "error" ? "Not rendered" : "Not rendered yet"}
              </T>
            </View>
          )}
        </View>
      </View>

      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <T weight="600" role="header" style={{ flex: 1, letterSpacing: -0.4 }}>
            {index >= 0 ? <T tone="muted" weight="600" tabular>{`#${index + 1} `}</T> : null}
            {name}
          </T>
          {candidate?.predicted_score != null ? <ScoreRing score={candidate.predicted_score} size={36} /> : null}
        </View>
        {output ? (
          <T size="sm" tone="muted" tabular>
            {output.duration.toFixed(1)} s · {formatBytes(output.size_bytes)}
          </T>
        ) : null}
        {output ? (
          <T size="sm" tone="muted" tabular>
            {settingsLine(output, exportPresets)}
            {output.bitrate_fallback ? <T size="sm" tone="accent">{" · CBR fell back to VBR"}</T> : null}
          </T>
        ) : null}
        <RenderState clip={clip} percent={percent} />
        {changed && !busy ? (
          <T size="sm" tone="accent">
            Changed since this render: render it again to update it.
          </T>
        ) : null}
      </View>

      {candidate?.reason ? (
        <T size="sm" tone="muted">
          {candidate.reason}
        </T>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {output ? (
          <Button
            variant="primary"
            size="sm"
            disabled={saving !== null}
            leading={Download}
            onPress={() => void save(mediaUrl(jobId, output.video, output.at), downloadName(candidate?.title, clip.candidate_id, "mp4"))}
          >
            Download
          </Button>
        ) : null}
        {output
          ? ([["srt", output.srt], ["vtt", output.vtt]] as const).map(([format, file]) =>
              file ? (
                <Button
                  key={format}
                  size="sm"
                  disabled={saving !== null}
                  leading={Download}
                  accessibilityLabel={`Download the captions as ${format.toUpperCase()}`}
                  onPress={() => void save(mediaUrl(jobId, file, output.at), downloadName(candidate?.title, clip.candidate_id, format))}
                >
                  {format.toUpperCase()}
                </Button>
              ) : null,
            )
          : null}
        {candidate && !busy ? (
          <RenderButton
            label={output ? "Render again" : "Try again"}
            presets={exportPresets}
            picked={exportPresets && againPreset(exportPresets, clip)}
            onRender={onRender}
            batch={{ parts: batchParts([candidate]), fps: sourceFps }}
            onManage={onManageExport}
          />
        ) : null}
        {candidate ? <SaveAudioButton jobId={jobId} candidate={candidate} exportPresetId={exportPresets && againPreset(exportPresets, clip)} /> : null}
      </View>

      {candidate && candidate.origin === "ai" ? (
        <View accessibilityLabel="Copy posting text" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <CopyButton text={candidate.title} label="Title" />
          {postingCopy(candidate).map(({ label, text }) => (
            <CopyButton key={label} text={text} label={label} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RenderState({ clip, percent }: { clip: Clip; percent: number | null }) {
  const t = useTokens();
  const left = useMemo(() => (clip.started_at ? timeLeft(clip.started_at, percent, Date.now()) : null), [clip.started_at, percent]);
  if (clip.status === "queued") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Hourglass size={14} color={t.muted} />
        <T size="sm" tone="muted">
          {clip.output ? "Queued to render again" : "Queued to render"}
        </T>
      </View>
    );
  }
  if (clip.status === "rendering") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Spin icon={Loader2} size={14} color={t.accentText} />
        <T size="sm" tone="accent" tabular>
          Rendering{percent !== null ? ` ${Math.round(percent)}%` : ""}
          {left ? <T size="sm" tone="muted">{` · ${left}`}</T> : null}
        </T>
      </View>
    );
  }
  if (clip.status === "error") {
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <AlertCircle size={14} color={t.danger} style={{ marginTop: 3 }} />
        <T size="sm" tone="danger" style={{ flex: 1 }}>
          {clip.output ? "Rendering again failed" : "Rendering failed"}: {clip.error}
        </T>
      </View>
    );
  }
  return null;
}

