// Ported from frontend/src/pages/job/editor/PresetBar.tsx (keep in step with the web).
import { Check, ChevronDown, RotateCcw, Save, Trash2, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { api } from "@/shared/api";
import { savedLook, type StyleControls } from "@/shared/pages/job/editor/useStyleDraft";
import { Button, ConfirmDialog, Label, Sheet, Skeleton, T, TYPE } from "@/ui/components";
import { RADIUS, TAP, useTokens } from "@/ui/theme";

/**
 * The Style Preset picker and its actions, above the editor's tabs: a Preset sets the captions, the
 * hook and the Watermark together. Reset the overrides, save the look as a new Preset, save it into the Preset
 * (the owner's only), or delete the Preset (the owner's only).
 */
export function PresetBar({ style, error: loadError }: { style: StyleControls | null; error: string | null }) {
  const t = useTokens();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [focused, setFocused] = useState(false);

  if (!style) {
    if (loadError) return <T size="sm" tone="muted">{`Couldn't load the presets: ${loadError}`}</T>;
    // The picker's label and field, and its hint, so nothing shifts when the Presets arrive.
    return (
      <View style={{ gap: 8 }}>
        <Skeleton style={{ height: 44, width: "100%" }} />
        <Skeleton style={{ height: 16, width: "75%", borderRadius: 999 }} />
        <Skeleton style={{ height: 36, width: 112 }} />
      </View>
    );
  }
  const { presets, preset } = style;
  const overridden = Object.values(style.overrides).some((fields) => Object.keys(fields).length > 0) || style.joinChanged;
  const presetLabel = (p: typeof preset) => (p.builtin ? p.name : `${p.name} (yours)`);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const saveNew = (controls: StyleControls) =>
    run(async () => {
      const made = await api.createPreset({ name, ...savedLook(controls) });
      setNaming(false);
      setName("");
      controls.saved(made, [...presets, made]);
    });
  const saveInto = (controls: StyleControls) =>
    run(async () => {
      const updated = await api.updatePreset(preset.id, { name: preset.name, ...savedLook(controls) });
      controls.saved(updated, presets.map((p) => (p.id === updated.id ? updated : p)));
    });
  const remove = (controls: StyleControls) =>
    run(async () => {
      await api.deletePreset(preset.id);
      setDeleting(false);
      controls.deleted(presets.filter((p) => p.id !== preset.id));
    });
  const submit = () => {
    if (name.trim() && !busy) void saveNew(style);
  };

  return (
    <View style={{ gap: 8 }}>
      {/* The picker, its label inside it so it lines up with the preview's Clip/Source bar (both
          44 px), with Delete beside it (away from the saves) for the owner's Presets. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Style preset: ${presetLabel(preset)}`}
          onPress={() => setPicking(true)}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 44,
            justifyContent: "center",
            borderRadius: RADIUS.control,
            borderWidth: 1,
            borderColor: t.border,
            backgroundColor: t.fill,
            paddingVertical: 8,
            paddingRight: 36,
            paddingLeft: 112,
          }}
        >
          <T size="sm" tone="muted" style={{ position: "absolute", left: 14 }}>
            Style preset
          </T>
          <Text numberOfLines={1} style={[TYPE.base, { color: t.text, fontWeight: "500" }]}>
            {presetLabel(preset)}
          </Text>
          <View pointerEvents="none" style={{ position: "absolute", right: 12 }}>
            <ChevronDown size={16} color={t.muted} />
          </View>
        </Pressable>
        {!preset.builtin ? (
          <Button size="icon" variant="ghost" onPress={() => setDeleting(true)} disabled={busy} accessibilityLabel={`Delete preset ${preset.name}`}>
            <Trash2 size={16} color={t.muted} />
          </Button>
        ) : null}
      </View>
      <T size="sm" tone="muted">
        Sets the captions, the hook, the watermark and the transition of new joins together.
      </T>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button size="xs" onPress={() => setNaming((open) => !open)} disabled={busy}>
          <Save size={15} color={t.text} />
          <T size="sm" weight="500">
            Save as new
          </T>
        </Button>
        {overridden && !preset.builtin ? (
          <Button size="xs" onPress={() => void saveInto(style)} disabled={busy} accessibilityLabel={`Update preset ${preset.name}`}>
            <Save size={15} color={t.text} />
            <T size="sm" weight="500">
              Update
            </T>
          </Button>
        ) : null}
        {overridden ? (
          <Button size="xs" variant="ghost" onPress={style.resetAll} disabled={busy}>
            <RotateCcw size={15} color={t.muted} />
            <T size="sm" weight="500" tone="muted">
              Reset all
            </T>
          </Button>
        ) : null}
      </View>
      {naming ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 8 }}>
          <View style={{ minWidth: 192, flex: 1, gap: 4 }}>
            <Label>New preset's name</Label>
            <TextInput
              accessibilityLabel="New preset's name"
              value={name}
              maxLength={60}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={submit}
              onChangeText={setName}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholderTextColor={t.muted}
              selectionColor={t.accent}
              cursorColor={t.accent}
              style={[
                TYPE.base,
                {
                  minHeight: 40,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: focused ? t.focus : t.border,
                  backgroundColor: t.fill,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  color: t.text,
                },
              ]}
            />
          </View>
          <Button size="sm" variant="primary" onPress={submit} disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Save preset"}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setNaming(false)} accessibilityLabel="Cancel">
            <X size={15} color={t.muted} />
          </Button>
        </View>
      ) : null}
      {error ? (
        <T size="sm" tone="danger" role="alert">
          {error}
        </T>
      ) : null}
      <Sheet open={picking} onClose={() => setPicking(false)} title="Style preset">
        {presets.map((p) => (
          <Pressable
            key={p.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: p.id === preset.id }}
            onPress={() => {
              setPicking(false);
              if (p.id !== preset.id) style.pick(p.id);
            }}
            style={({ pressed }) => [
              { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: RADIUS.control },
              pressed && { backgroundColor: t.fill },
            ]}
          >
            <Text style={[TYPE.base, { flex: 1, color: t.text }]}>{presetLabel(p)}</Text>
            {p.id === preset.id ? <Check size={18} color={t.accentText} /> : null}
          </Pressable>
        ))}
      </Sheet>
      <ConfirmDialog
        open={deleting}
        title={`Delete the preset “${preset.name}”?`}
        confirmLabel="Delete preset"
        busyLabel="Deleting…"
        busy={busy}
        error={error}
        onConfirm={() => void remove(style)}
        onCancel={() => setDeleting(false)}
      >
        Clips using it will use Default from their next render.
      </ConfirmDialog>
    </View>
  );
}
