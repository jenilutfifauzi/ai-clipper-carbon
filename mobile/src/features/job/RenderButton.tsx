import { AudioLines, ChevronDown, Clapperboard, Loader2, SlidersHorizontal } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";

import { absoluteUrl, api, type Aspect, type AudioFormat, type ExportPresetList } from "@/shared/api";
import { downloadName, formatBytes } from "@/shared/format";
import { Button, Spin, T } from "@/ui/components";
import { MenuSheet } from "@/ui/extras";
import { download } from "@/ui/files";
import { useTokens } from "@/ui/theme";

/**
 * A Render button split in two (RenderButton.tsx): the main part renders with the Export Preset
 * `picked`, and its menu lists the Presets (the default marked), where choosing one renders with
 * it. The menu says how big the `batch` comes to with the picked Preset, and ends with "Export
 * Presets…" (`onManage`). Without the Presets, it renders with the default and has no menu.
 */
export function RenderButton({
  label,
  presets,
  picked,
  onRender,
  variant = "secondary",
  disabled,
  batch,
  onManage,
  icon,
}: {
  label: string;
  presets: ExportPresetList | null;
  picked: string | null;
  onRender: (exportPresetId?: string) => void;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  batch?: { parts: { aspect: Aspect; secs: number }[]; fps: number } | null;
  onManage?: () => void;
  icon?: ReactNode;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const chosen = presets?.presets.find((preset) => preset.id === picked);
  const name = chosen?.name;
  const [total, setTotal] = useState<number | null>(null);
  const settings = chosen && JSON.stringify(chosen.settings);
  const parts = batch && JSON.stringify(batch.parts.filter((part) => part.secs > 0));
  useEffect(() => {
    setTotal(null);
    const shapes: { aspect: Aspect; secs: number }[] = parts ? JSON.parse(parts) : [];
    if (!open || !settings || !batch || shapes.length === 0) return;
    let current = true;
    // One estimate per aspect in the batch, added up.
    Promise.all(shapes.map((part) => api.estimateExport(JSON.parse(settings), part.secs, batch.fps, part.aspect))).then(
      (sizes) => current && setTotal(sizes.reduce((sum, bytes) => sum + bytes, 0)),
      () => {},
    );
    return () => void (current = false);
  }, [open, settings, parts, batch?.fps]);

  const color = variant === "primary" ? t.onAccent : t.text;
  return (
    <View style={{ flexDirection: "row" }}>
      <Button
        variant={variant}
        size="sm"
        disabled={disabled}
        onPress={() => onRender(picked ?? undefined)}
        accessibilityLabel={name ? `${label}, with ${name}` : label}
        style={presets ? { borderTopRightRadius: 0, borderBottomRightRadius: 0, overflow: "hidden" } : undefined}
      >
        {icon ?? <Clapperboard size={16} color={color} />}
        <T size="sm" weight="500" style={{ color }}>
          {label}
        </T>
      </Button>
      {presets ? (
        <>
          <Button
            variant={variant}
            size="sm"
            disabled={disabled}
            accessibilityLabel={`Export Preset: ${name ?? "default"}`}
            onPress={() => setOpen(true)}
            style={{ marginLeft: 1, borderTopLeftRadius: 0, borderBottomLeftRadius: 0, overflow: "hidden" }}
          >
            <View style={{ marginHorizontal: -4 }}>
              <ChevronDown size={16} color={color} />
            </View>
          </Button>
          <MenuSheet
            open={open}
            onClose={() => setOpen(false)}
            title="Export Presets"
            header={
              total !== null ? (
                <T size="xs" tone="muted" tabular style={{ paddingHorizontal: 12, paddingBottom: 6 }}>
                  About {formatBytes(total)} with {name}
                </T>
              ) : null
            }
            items={[
              ...presets.presets.map((preset) => ({
                label: preset.name,
                hint: preset.id === presets.default ? "Default" : undefined,
                checked: preset.id === picked,
                onPress: () => onRender(preset.id),
              })),
              ...(onManage ? [null, { label: "Export Presets…", icon: SlidersHorizontal, onPress: onManage }] : []),
            ]}
          />
        </>
      ) : null}
    </View>
  );
}

export const AUDIO_FORMATS: { format: AudioFormat; label: string; hint: string }[] = [
  { format: "wav", label: "WAV", hint: "Lossless, 48 kHz 16-bit" },
  { format: "m4a", label: "M4A", hint: "AAC, small" },
];

/** Save the Candidate's sound alone as `format`, at the Export Preset's loudness (SaveAudio.tsx). */
export async function saveAudio(jobId: string, candidate: { id: string; title?: string }, format: AudioFormat, exportPresetId?: string): Promise<void> {
  const saved = await api.saveAudio(jobId, candidate.id, format, exportPresetId);
  await download(absoluteUrl(saved.url), downloadName(candidate.title, candidate.id, format));
}

// "Save audio": a menu of the formats the Candidate's sound is saved alone in.
export function SaveAudioButton({ jobId, candidate, exportPresetId }: { jobId: string; candidate: { id: string; title?: string }; exportPresetId?: string | null }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(format: AudioFormat) {
    setSaving(true);
    setError(null);
    try {
      await saveAudio(jobId, candidate, format, exportPresetId ?? undefined);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={{ gap: 4 }}>
      <Button size="sm" disabled={saving} onPress={() => setOpen(true)} accessibilityLabel="Save audio">
        {saving ? <Spin icon={Loader2} color={t.text} /> : <AudioLines size={16} color={t.text} />}
        <T size="sm" weight="500">
          {saving ? "Saving audio…" : "Save audio"}
        </T>
        <ChevronDown size={14} color={t.text} />
      </Button>
      <MenuSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Save audio as"
        items={AUDIO_FORMATS.map(({ format, label, hint }) => ({ label, hint, onPress: () => void save(format) }))}
      />
      {error ? (
        <T size="sm" tone="danger" role="alert">
          Couldn't save the audio: {error}
        </T>
      ) : null}
    </View>
  );
}
