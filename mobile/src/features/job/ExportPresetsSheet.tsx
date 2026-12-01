import { ChevronRight, X } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";

import { api, type Codec, type ExportPresetList, type ExportSettings } from "@/shared/api";
import { CODECS, QUALITIES } from "@/shared/pages/job/exportPresets";
import { Button, ConfirmDialog, ErrorNote, Field, glass, Label, Segmented, Select, T } from "@/ui/components";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";

const CODEC_NOTES: Record<Codec, string> = { h264: "plays everywhere", hevc: "half the size", av1: "smallest, slower" };
const RESOLUTIONS = [720, 1080, 1440, 2160] as const;
const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
const TIERS = ["high", "recommended", "smallest"] as const;
const MINUTE = 60;
const SAME_AS_SOURCE_FPS = 30;
const START_KBPS = 8000;
const MIN_KBPS = 100;
const MAX_KBPS = 200_000;
const AUDIO_KBPS = 192;

interface Draft {
  name: string;
  settings: ExportSettings;
}

/**
 * The Export Presets sheet (ExportPresetsSheet.tsx): on a phone, the Presets above the picked one's
 * form. A built-in Preset's form is read-only, with "Duplicate" (and "Make default"); the owner's
 * have Save, Delete and "Make default" too. Each quality tier shows its size per minute.
 */
export function ExportPresetsSheet({
  open,
  list,
  initial,
  sourceHeight,
  onClose,
  onChange,
}: {
  open: boolean;
  list: ExportPresetList;
  initial: string;
  sourceHeight: number | null;
  onClose: () => void;
  onChange: (list: ExportPresetList) => void;
}) {
  const t = useTokens();
  const [selectedId, setSelectedId] = useState(initial);
  const selected = list.presets.find((preset) => preset.id === selectedId) ?? list.presets[0];
  const [draft, setDraft] = useState<Draft>({ name: selected.name, settings: selected.settings });
  const [advanced, setAdvanced] = useState(selected.settings.bitrate !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [perMinute, setPerMinute] = useState<Partial<Record<ExportSettings["quality"], number>>>({});

  useEffect(() => {
    if (open) setSelectedId(initial);
  }, [open, initial]);
  useEffect(() => {
    setDraft({ name: selected.name, settings: selected.settings });
    setAdvanced(selected.settings.bitrate !== null);
    setError(null);
  }, [selected]);

  const { codec, resolution, fps } = draft.settings;
  useEffect(() => {
    if (!open) return;
    let current = true;
    setPerMinute({});
    for (const quality of TIERS) {
      const settings: ExportSettings = { ...draft.settings, quality, bitrate: null };
      api.estimateExport(settings, MINUTE, SAME_AS_SOURCE_FPS).then(
        (bytes) => current && setPerMinute((old) => ({ ...old, [quality]: bytes })),
        () => {},
      );
    }
    return () => void (current = false);
  }, [open, codec, resolution, fps]);

  const set = (change: Partial<ExportSettings>) => setDraft((old) => ({ ...old, settings: { ...old.settings, ...change } }));
  const changed = draft.name !== selected.name || JSON.stringify(draft.settings) !== JSON.stringify(selected.settings);

  async function act(change: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    try {
      const pick = await change();
      const after = await api.listExportPresets();
      onChange(after);
      if (pick) setSelectedId(pick);
      else if (!after.presets.some((preset) => preset.id === selected.id)) setSelectedId(after.default);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const duplicate = () => act(async () => (await api.createExportPreset(`${draft.name} copy`.slice(0, 60), draft.settings)).id);
  const save = () => act(async () => void (await api.changeExportPreset(selected.id, draft.name.trim(), draft.settings)));
  const makeDefault = () => act(async () => void (await api.useExportPresetAsDefault(selected.id)));
  const remove = () =>
    act(async () => {
      await api.deleteExportPreset(selected.id);
      setDeleting(false);
    });

  const tierKbps = perMinute[draft.settings.quality];
  const startKbps = tierKbps ? Math.round((tierKbps * 8) / MINUTE / 1000 - AUDIO_KBPS) : START_KBPS;
  const rate = draft.settings.bitrate?.mode ?? "tier";
  const locked = selected.builtin || busy;

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!busy) onClose();
      }}
    >
      <View style={{ flex: 1, backgroundColor: t.scrim, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <View accessibilityViewIsModal style={[glass(t), { backgroundColor: t.dialog, width: "100%", maxWidth: 832, maxHeight: "90%", borderRadius: RADIUS.panel }]}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12 }}>
            <T size="lg" weight="600" role="header">
              Export Presets
            </T>
            <Button variant="ghost" size="icon" onPress={onClose} disabled={busy} accessibilityLabel="Close">
              <X size={18} color={t.muted} />
            </Button>
          </View>
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 16, paddingHorizontal: 24, paddingBottom: 24 }}>
            <View accessibilityLabel="Export Presets" style={{ gap: 2 }}>
              {list.presets.map((preset) => (
                <Pressable hitSlop={hitSlopFor(40)}
                  key={preset.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: preset.id === selected.id }}
                  disabled={busy}
                  onPress={() => setSelectedId(preset.id)}
                  style={({ pressed }) => ({
                    minHeight: 40,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    backgroundColor: preset.id === selected.id || pressed ? t.fill : "transparent",
                  })}
                >
                  <T size="sm" weight={preset.id === selected.id ? "500" : "400"} numberOfLines={1} style={{ flex: 1 }}>
                    {preset.name}
                  </T>
                  {preset.id === list.default ? (
                    <T size="xs" tone="muted">
                      Default
                    </T>
                  ) : null}
                </Pressable>
              ))}
            </View>

            <View style={{ gap: 20, opacity: locked ? 0.85 : 1 }} pointerEvents={locked ? "none" : "auto"}>
              {selected.builtin ? (
                <T size="sm" tone="muted">
                  Built-in Presets can't be changed: duplicate one to make your own.
                </T>
              ) : null}
              <View style={{ gap: 4 }}>
                <Label>Name</Label>
                <Field
                  accessibilityLabel="Name"
                  value={draft.name}
                  maxLength={60}
                  editable={!locked}
                  onChangeText={(name) => setDraft((old) => ({ ...old, name }))}
                  style={{ borderRadius: 10, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, opacity: locked ? 0.6 : 1 }}
                />
              </View>

              <Choices
                legend="Codec"
                value={codec}
                onChange={(value) => set({ codec: value })}
                options={(["h264", "hevc", "av1"] as const).map((value) => {
                  const here = list.available.includes(value);
                  return { value, label: CODECS[value], note: here ? CODEC_NOTES[value] : "not on this machine", unavailable: !here };
                })}
              />

              <Choices
                legend="Resolution"
                value={resolution}
                onChange={(value) => set({ resolution: value })}
                options={RESOLUTIONS.map((value) => ({
                  value,
                  label: value === 2160 ? "4K" : `${value}p`,
                  note: sourceHeight !== null && value > sourceHeight ? "Larger than the Source" : undefined,
                }))}
              />

              <Select
                label="Frame rate"
                value={fps === null ? "source" : String(fps)}
                onChange={(value) => set({ fps: value === "source" ? null : Number(value) })}
                options={[{ value: "source", label: "Same as Source" }, ...FRAME_RATES.map((frames) => ({ value: String(frames), label: `${frames} fps` }))]}
                disabled={locked}
              />

              <Choices
                legend="Quality"
                value={draft.settings.quality}
                onChange={(value) => set({ quality: value })}
                options={TIERS.map((value) => ({
                  value,
                  label: QUALITIES[value],
                  note: perMinute[value] !== undefined ? `${Math.round(perMinute[value] / 1e6)} MB per minute` : undefined,
                }))}
                hint={draft.settings.bitrate ? "A bitrate of its own (in Advanced) replaces the quality." : fps === null ? "Sizes at 30 fps." : undefined}
              />

              <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: advanced }}
                  onPress={() => setAdvanced(!advanced)}
                  style={({ pressed }) => ({ marginHorizontal: -8, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, paddingHorizontal: 8, backgroundColor: pressed ? t.fill : "transparent" })}
                >
                  <View style={{ transform: [{ rotate: advanced ? "90deg" : "0deg" }] }}>
                    <ChevronRight size={16} color={t.muted} />
                  </View>
                  <T weight="600">Advanced</T>
                  <T size="sm" tone="muted" tabular numberOfLines={1} style={{ flex: 1 }}>
                    {draft.settings.bitrate ? `${draft.settings.bitrate.mode.toUpperCase()} ${draft.settings.bitrate.kbps} kb/s` : "Bitrate from the quality"}
                  </T>
                </Pressable>
                {advanced ? (
                  <View style={{ gap: 16, paddingTop: 12, paddingBottom: 4 }}>
                    <Segmented
                      legend="Bitrate"
                      value={rate}
                      onChange={(mode) => set({ bitrate: mode === "tier" ? null : { mode, kbps: draft.settings.bitrate?.kbps ?? startKbps } })}
                      options={[
                        { value: "tier", label: "From the quality" },
                        { value: "vbr", label: "VBR" },
                        { value: "cbr", label: "CBR" },
                      ]}
                    />
                    {draft.settings.bitrate ? (
                      <View style={{ gap: 4 }}>
                        <Label>kb/s</Label>
                        <Field
                          accessibilityLabel="kb/s"
                          keyboardType="number-pad"
                          value={String(draft.settings.bitrate.kbps)}
                          onChangeText={(text) => set({ bitrate: { mode: draft.settings.bitrate!.mode, kbps: Math.min(MAX_KBPS, Math.max(MIN_KBPS, Number(text) || MIN_KBPS)) } })}
                          style={{ width: 160, borderRadius: 10, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, fontVariant: ["tabular-nums"] }}
                        />
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>

              <Segmented
                legend="Loudness"
                value={draft.settings.loudness === null ? "off" : String(draft.settings.loudness)}
                onChange={(value) => set({ loudness: value === "off" ? null : (Number(value) as -14 | -16) })}
                options={[
                  { value: "-14", label: "−14 LUFS" },
                  { value: "-16", label: "−16 LUFS" },
                  { value: "off", label: "Off" },
                ]}
              />
            </View>

            {error ? <ErrorNote>{error}</ErrorNote> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
              {!selected.builtin ? (
                <Button size="sm" variant="ghost" style={{ marginRight: "auto" }} onPress={() => setDeleting(true)} disabled={busy}>
                  Delete
                </Button>
              ) : null}
              {selected.id !== list.default ? (
                <Button size="sm" onPress={() => void makeDefault()} disabled={busy}>
                  Make default
                </Button>
              ) : null}
              <Button size="sm" onPress={() => void duplicate()} disabled={busy}>
                Duplicate
              </Button>
              {!selected.builtin ? (
                <Button size="sm" variant="primary" disabled={busy || !changed || !draft.name.trim()} onPress={() => void save()}>
                  Save
                </Button>
              ) : null}
            </View>
          </ScrollView>
        </View>
      </View>
      <ConfirmDialog
        open={deleting}
        title={`Delete the Export Preset “${selected.name}”?`}
        confirmLabel="Delete preset"
        busyLabel="Deleting…"
        busy={busy}
        error={error}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(false)}
      >
        {`${selected.id === list.default ? "“Shorts / TikTok / Reels” becomes the default. " : ""}Its Clips stay as they are, and render again with the default.`}
      </ConfirmDialog>
    </Modal>
  );
}

/** One choice of a few, each with a note beside it; one the server can't make is disabled. */
function Choices<V extends string | number>({
  legend,
  value,
  options,
  onChange,
  hint,
}: {
  legend: string;
  value: V;
  options: { value: V; label: string; note?: string; unavailable?: boolean }[];
  onChange: (value: V) => void;
  hint?: ReactNode;
}) {
  const t = useTokens();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={legend} style={{ gap: 6 }}>
      <T size="sm" weight="500" style={{ marginBottom: 6 }}>
        {legend}
      </T>
      <View style={{ gap: 4 }}>
        {options.map((option) => {
          const checked = value === option.value;
          return (
            <Pressable hitSlop={hitSlopFor(40)}
              key={String(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: option.unavailable }}
              disabled={option.unavailable}
              onPress={() => onChange(option.value)}
              style={({ pressed }) => ({
                minHeight: 40,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: checked ? t.accent : t.border,
                backgroundColor: checked || pressed ? t.fill : "transparent",
                paddingHorizontal: 12,
                opacity: option.unavailable ? 0.6 : 1,
              })}
            >
              <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: checked ? 5 : 1.5, borderColor: checked ? t.accent : t.muted }} />
              <T size="sm" weight="500">
                {option.label}
              </T>
              {option.note ? (
                <T size="xs" tone="muted" tabular style={{ marginLeft: "auto", textAlign: "right", flexShrink: 1 }}>
                  {option.note}
                </T>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      {hint ? (
        <T size="xs" tone="muted">
          {hint}
        </T>
      ) : null}
    </View>
  );
}
