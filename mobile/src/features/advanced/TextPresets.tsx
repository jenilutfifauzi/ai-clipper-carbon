// Ported from frontend/src/pages/job/advanced/TextPresets.tsx (keep in step with the web).
import { Check, MoreHorizontal, Plus, Save, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, Text, View, type TextStyle as NativeTextStyle } from "react-native";

import type { FontInfo, TextPreset, TextStyle } from "@/shared/api";
import { useFontFamily } from "@/shared/fonts";
import { useCanvas } from "@/shared/pages/job/editor/canvas";
import { identity } from "@/shared/pages/job/editor/picture";
import type { Size } from "@/shared/pages/job/editor/pictureGestures";
import { shadowOffset, shadowOn } from "@/shared/pages/job/editor/shadow";
import { chooseForNewTitles, deleteTextPreset, forNewTitles, renameTextPreset, saveTextPreset, shelvesOf, useTextPresets } from "@/shared/textPresets";
import { ImportFont } from "@/features/editor/ImportFont";
import { Button, ConfirmDialog, Field, raised, T, TYPE } from "@/ui/components";
import { MenuSheet, type MenuItem } from "@/ui/extras";
import { Hint, SelectField, withAlpha } from "@/ui/fields";
import { useTokens, hitSlopFor } from "@/ui/theme";
import { Grid } from "./Grid";
import type { UntimedTextLayer } from "./TextLayers";

/** What a Text Layer made from `preset` is: its sample text in its Text Style, a copy, at the centre of the Canvas `frame` and without animations. */
export function fromPreset(preset: TextPreset, frame: Size): UntimedTextLayer {
  return { text: preset.sample, transform: identity(frame), style: preset.style, animation_in: "none", animation_out: "none", animation_ms: 300 };
}

/**
 * The Text tab: Add text, in the Preset used for new titles; the Presets on their shelves ("Mine",
 * then the built-in ones by kind), each drawn in its Text Style and adding a Text Layer at the playhead
 * when tapped; and Import font, whose Faces every font picker then lists. (A phone has no drag onto
 * the timeline.)
 */
export function TextAssets({ fonts, onAdd }: { fonts: FontInfo[] | null; onAdd: (made: UntimedTextLayer) => void }) {
  const t = useTokens();
  const presets = useTextPresets();
  const canvas = useCanvas();
  const forNew = presets && forNewTitles(presets);
  return (
    <View style={{ gap: 12 }}>
      <Button variant="primary" size="sm" disabled={!forNew} onPress={() => forNew && onAdd(fromPreset(forNew, canvas))} style={{ alignSelf: "flex-start" }}>
        <Plus size={16} color={t.onAccent} />
        <T size="sm" weight="500" tone="onAccent">
          Add text
        </T>
      </Button>
      <Hint more="Drag a text on the video to place it. A preset's menu sets the one Add text uses.">Tap a look to add it at the playhead.</Hint>
      {presets === null ? (
        <T size="sm" tone="muted">
          Loading the looks…
        </T>
      ) : null}
      {presets
        ? shelvesOf(presets).map((shelf) => (
            <View key={shelf.category} accessibilityLabel={shelf.category} style={{ gap: 8 }}>
              <T size="sm" weight="500" tone="muted" role="header">
                {shelf.category}
              </T>
              <Grid columns={2}>
                {shelf.presets.map((preset) => (
                  <PresetTile key={preset.id} preset={preset} fonts={fonts} onAdd={() => onAdd(fromPreset(preset, canvas))} />
                ))}
              </Grid>
            </View>
          ))
        : null}
      <ImportFont />
    </View>
  );
}

// The size a tile draws its sample at (text-base), in pixels.
const TILE_SIZE = 16;

// How a Preset's sample is drawn on its tile: its Face, colours, shadow, tracking and plate (its radius
// and padding too), scaled to the tile's size. React Native has no text stroke: a stroke is drawn as a
// 1 px shadow of its colour while the style has no shadow of its own.
function sampleStyle(style: TextStyle, family: string | undefined): NativeTextStyle {
  const by = TILE_SIZE / style.size;
  const { shadow, plate } = style;
  const offset = shadowOffset(shadow);
  const px = (value: number) => Math.round(value * by * 10) / 10;
  const plated = plate.shape !== "none" && plate.opacity > 0;
  const shadowed = shadowOn(shadow);
  return {
    fontFamily: family,
    color: style.colour,
    letterSpacing: style.tracking ? px(style.tracking) : undefined,
    backgroundColor: plated ? withAlpha(plate.colour, plate.opacity) : undefined,
    borderRadius: plated ? px(plate.radius) : undefined,
    paddingVertical: plated ? px(plate.padding_y) : undefined,
    paddingHorizontal: plated ? px(plate.padding_x) : 6,
    overflow: "hidden",
    ...(shadowed
      ? { textShadowColor: withAlpha(shadow.colour, shadow.opacity), textShadowOffset: { width: px(offset.x), height: px(offset.y) }, textShadowRadius: px(shadow.blur) }
      : style.stroke_width
        ? { textShadowColor: style.stroke_colour, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 1 }
        : null),
  };
}

/** One Preset on its shelf: a button that adds it, and its menu (Use for new titles; Rename and Delete for the owner's). */
function PresetTile({ preset, fonts, onAdd }: { preset: TextPreset; fonts: FontInfo[] | null; onAdd: () => void }) {
  const t = useTokens();
  const face = fonts?.find((font) => font.id === preset.style.font);
  const family = useFontFamily(face);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setRenaming(false);
      setDeleting(false);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (renaming) {
    return (
      <View style={{ gap: 4 }}>
        <NameForm label={`Rename “${preset.name}”`} initial={preset.name} busy={busy} onSave={(name) => void run(() => renameTextPreset(preset.id, name))} onCancel={() => setRenaming(false)} />
        {error ? (
          <T size="sm" tone="danger">
            {error}
          </T>
        ) : null}
      </View>
    );
  }
  const items: MenuItem[] = [
    {
      label: preset.default ? "Used for new titles" : "Use for new titles",
      checked: preset.default,
      onPress: () => {
        if (!busy && !preset.default) void run(() => chooseForNewTitles(preset.id));
      },
    },
    ...(!preset.builtin
      ? [
          { label: "Rename", onPress: () => !busy && setRenaming(true) },
          { label: "Delete", danger: true, onPress: () => !busy && setDeleting(true) },
        ]
      : []),
  ];
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${preset.name}${preset.default ? " (used for new titles)" : ""}`}
        onPress={onAdd}
        style={({ pressed }) => [raised(t), { minHeight: 80, alignItems: "center", justifyContent: "center", gap: 4, borderRadius: 10, padding: 8 }, pressed && { backgroundColor: t.fill }]}
      >
        {/* Its plate round at most two lines of it, so that a card's sample shows as a card. */}
        <Text numberOfLines={2} style={[TYPE.base, { lineHeight: 20, maxWidth: "100%", textAlign: "center", borderRadius: 6 }, sampleStyle(preset.style, family)]}>
          {preset.sample}
        </Text>
        {preset.sample !== preset.name ? (
          <T size="xs" tone="muted" numberOfLines={1} style={{ maxWidth: "100%" }}>
            {preset.name}
          </T>
        ) : null}
      </Pressable>
      {preset.default ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 6, left: 6 }}>
          <Check size={14} color={t.accentText} />
        </View>
      ) : null}
      <Pressable hitSlop={hitSlopFor(36)}
        accessibilityRole="button"
        accessibilityLabel={`More for ${preset.name}`}
        onPress={() => setMenu(true)}
        style={({ pressed }) => ({ position: "absolute", top: -6, right: -6, width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.fill : "transparent" })}
      >
        <MoreHorizontal size={16} color={t.muted} />
      </Pressable>
      {error && !deleting ? (
        <T size="sm" tone="danger" style={{ paddingTop: 4 }}>
          {error}
        </T>
      ) : null}
      <MenuSheet open={menu} onClose={() => setMenu(false)} title={preset.name} items={items} />
      <ConfirmDialog
        open={deleting}
        title={`Delete the look “${preset.name}”?`}
        confirmLabel="Delete look"
        busyLabel="Deleting…"
        busy={busy}
        error={error}
        onConfirm={() => void run(() => deleteTextPreset(preset.id))}
        onCancel={() => setDeleting(false)}
      >
        {`Texts already made in it keep their look.${preset.default ? " New titles go back to Text." : ""}`}
      </ConfirmDialog>
    </View>
  );
}

/** A name to save or rename a Preset under. */
function NameForm({ label, initial = "", busy, onSave, onCancel }: { label: string; initial?: string; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const t = useTokens();
  const [name, setName] = useState(initial);
  const submit = () => {
    if (name.trim()) onSave(name.trim());
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ gap: 4 }}>
        <T size="sm" weight="500">
          {label}
        </T>
        <Field accessibilityLabel={label} value={name} maxLength={60} autoFocus onChangeText={setName} onSubmitEditing={submit} returnKeyType="done" style={{ minHeight: 40 }} />
      </View>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Button size="sm" variant="primary" disabled={busy || !name.trim()} onPress={submit}>
          {busy ? "Saving…" : "Save"}
        </Button>
        <Button size="sm" variant="ghost" onPress={onCancel} accessibilityLabel="Cancel">
          <X size={15} color={t.muted} />
        </Button>
      </View>
    </View>
  );
}

/** Save as Text Preset: a Text Layer's Text Style kept under Mine in the Text tab, by a name. */
export function SaveAsTextPreset({ style }: { style: TextStyle }) {
  const t = useTokens();
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(name: string) {
    setBusy(true);
    setError(null);
    try {
      await saveTextPreset(name, style);
      setSaved(name);
      setNaming(false);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      {naming ? (
        <NameForm label="Text preset's name" busy={busy} onSave={(name) => void save(name)} onCancel={() => setNaming(false)} />
      ) : (
        <Button
          size="xs"
          onPress={() => {
            setNaming(true);
            setSaved(null);
          }}
          style={{ alignSelf: "flex-start" }}
        >
          <Save size={15} color={t.text} />
          <T size="sm" weight="500">
            Save as Text Preset
          </T>
        </Button>
      )}
      {saved ? (
        <View accessibilityLiveRegion="polite">
          <T size="sm" tone="muted">{`Saved “${saved}” under Mine in the Text tab.`}</T>
        </View>
      ) : null}
      {error ? (
        <T size="sm" tone="danger">
          {error}
        </T>
      ) : null}
    </View>
  );
}

/** Apply look (in the owner's words): the picked Text Layers given a Preset's Text Style, their words, places and Keyframes kept. */
export function ApplyTextPreset({ onApply }: { onApply: (style: TextStyle) => void }) {
  const presets = useTextPresets();
  const options = [{ value: "", label: "Choose a look…" }, ...(presets ?? []).map((preset) => ({ value: preset.id, label: preset.builtin ? preset.name : `${preset.name} (yours)` }))];
  return (
    <SelectField
      label="Apply look"
      value=""
      options={options}
      disabled={!presets?.length}
      onChange={(id) => {
        const preset = presets?.find((p) => p.id === id);
        if (preset) onApply(preset.style);
      }}
    />
  );
}
