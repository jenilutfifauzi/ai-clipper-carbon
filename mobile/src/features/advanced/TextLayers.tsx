// Ported from frontend/src/pages/job/advanced/TextLayers.tsx (keep in step with the web).
import { ClipboardCopy, Copy, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import type { Animation, FontInfo, TextAlign, TextLayer, TextStyle } from "@/shared/api";
import { shared } from "@/shared/pages/job/advanced/actions";
import { newId, newTiming } from "@/shared/pages/job/advanced/edits";
import type { PictureLayerKind } from "@/shared/pages/job/advanced/pick";
import { styled } from "@/shared/pages/job/advanced/textStyle";
import { isAnimated, movesOf, type Moves } from "@/shared/pages/job/editor/animation";
import { useCanvas } from "@/shared/pages/job/editor/canvas";
import { FacePicker } from "@/features/editor/FacePicker";
import { Group, Mixed } from "@/features/editor/StyleFields";
import { Button, Field, T } from "@/ui/components";
import { ColorField, Hint, SegmentedField, SelectField, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { ApplyTextPreset, SaveAsTextPreset } from "./TextPresets";
import { layersStyle, layerStyle, PlateGroup, ShadowGroup, SpacingGroup } from "./TextStyleGroups";
import { TimingFields } from "./TimingFields";
import { TextTransformFields } from "./TransformFields";

// The backend's limit (TEXT_LAYER_MAX_CHARS in app/candidates.py).
const TEXT_MAX_CHARS = 300;

// What a new Text Layer is made of: all of it but its id, its time and its Keyframes (it has none):
// a Text Preset's sample in its Text Style (TextPresets.tsx' fromPreset).
export type UntimedTextLayer = Omit<TextLayer, "id" | "start" | "secs" | "keys">;

/** A Text Layer of `made` at `at` (the playhead), for NEW_LAYER_SECS or to the Clip's end. */
export function newTextLayer(made: UntimedTextLayer, at: number, duration: number): TextLayer {
  return { ...made, id: newId(), ...newTiming(at, duration), keys: {} };
}

const ALIGNS = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
  { value: "right", label: "Right" },
] as const;

const ANIMATIONS = [
  { value: "none", label: "None" },
  { value: "fade", label: "Fade" },
  { value: "pop", label: "Pop" },
  { value: "slide", label: "Slide" },
] as const;

// An item's heading with its icon buttons (Duplicate, Copy, Delete), as each item's fields open.
export function FieldsHeading({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      {typeof title === "string" ? (
        <T weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
          {title}
        </T>
      ) : (
        title
      )}
      <View style={{ flexDirection: "row", gap: 4 }}>{children}</View>
    </View>
  );
}

// A ghost icon button of a heading.
export function IconAction({ label, icon: Icon, onPress }: { label: string; icon: typeof Copy; onPress: () => void }) {
  const t = useTokens();
  return (
    <Button variant="ghost" size="icon" onPress={onPress} accessibilityLabel={label}>
      <Icon size={17} color={t.muted} />
    </Button>
  );
}

/** The selected Text Layer's words, Text Style, Transform, motion and time. */
export function TextLayerFields({
  layer,
  duration,
  fonts,
  onChange,
  onApplyTextStyle,
  onDuplicate,
  onDelete,
}: {
  layer: TextLayer;
  duration: number;
  fonts: FontInfo[] | null;
  // `group` names the field being changed, so that its changes are undone as one.
  onChange: (layer: TextLayer, group: string) => void;
  // A Text Preset's Text Style given to it (actions.ts' applyTextStyle), as one change.
  onApplyTextStyle: (style: TextStyle) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const canvas = useCanvas();
  const set = <K extends keyof TextLayer>(field: K, value: TextLayer[K]) => onChange({ ...layer, [field]: value }, `text:${layer.id}:${field}`);
  const setStyle = <K extends keyof TextStyle>(field: K, value: TextStyle[K]) =>
    onChange({ ...layer, style: styled(layer.style, field, value) }, `text:${layer.id}:style.${field}`);
  const { style } = layer;
  const access = layerStyle(layer, onChange);
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading title="Text">
        <IconAction label="Duplicate text" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Delete text" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      <View style={{ gap: 4 }}>
        <T size="sm" weight="500">
          Words
        </T>
        <Field
          accessibilityLabel="Words"
          value={layer.text}
          maxLength={TEXT_MAX_CHARS}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
          onChangeText={(text) => set("text", text)}
          style={{ minHeight: 80, borderRadius: 10 }}
        />
      </View>
      <Group title="Look">
        <ApplyTextPreset onApply={onApplyTextStyle} />
        <FacePicker value={style.font} fonts={fonts} onChange={(font) => setStyle("font", font)} />
        <Slider label="Size" value={style.size} min={16} max={320} onChange={(size) => setStyle("size", size)} />
        <ColorField label="Colour" value={style.colour} onChange={(colour) => setStyle("colour", colour)} />
        <Slider label="Stroke" value={style.stroke_width} min={0} max={20} format={(v) => (v ? `${v} px` : "None")} onChange={(width) => setStyle("stroke_width", width)} />
        {style.stroke_width > 0 ? <ColorField label="Stroke colour" value={style.stroke_colour} onChange={(colour) => setStyle("stroke_colour", colour)} /> : null}
        <SegmentedField legend="Lines" options={ALIGNS} value={style.align} onChange={(align: TextAlign) => setStyle("align", align)} />
        <SaveAsTextPreset style={style} />
      </Group>
      <ShadowGroup style={access} />
      <PlateGroup style={access} />
      <SpacingGroup style={access} />
      <Group title="Box">
        <BoxField label="Wrap width" value={style.wrap_width} most={canvas.width} onChange={(width) => setStyle("wrap_width", width)} />
        <BoxField label="Fixed height" value={style.fixed_height} most={canvas.height} onChange={(height) => setStyle("fixed_height", height)} />
      </Group>
      <TextTransformFields layer={layer} onChange={onChange} />
      <MotionFields item={layer} kind="text" onChange={onChange} />
      <TimingFields item={layer} duration={duration} labels={{ start: "Comes on at", secs: "Stays for" }} onChange={onChange} />
    </View>
  );
}

// What comes on and goes off as the hook does: a Text Layer, a Shape.
type Animated = Pick<TextLayer, "id" | "animation_in" | "animation_out" | "animation_ms">;

/**
 * The Motion fields of a Text Layer, a Shape or an Overlay (`kind`; an Overlay's may be left out,
 * read as none): how it comes on and goes off (Fade, Pop, Slide), stacked on its Keyframes, and, once
 * it does, for how long. Each field's changes are a step of their own.
 */
export function MotionFields<T extends Partial<Animated> & { id: string }>({
  item,
  kind,
  onChange,
}: {
  item: T;
  kind: PictureLayerKind | "overlay";
  onChange: (item: T, group: string) => void;
}) {
  const set = <K extends keyof Moves>(field: K, value: Moves[K]) => onChange({ ...item, [field]: value }, `${kind}:${item.id}:${field}`);
  const moves = movesOf(item);
  return (
    <Group title="Motion">
      <View style={{ gap: 10 }}>
        <SelectField label="Comes on" value={moves.animation_in} options={ANIMATIONS} onChange={(value: Animation) => set("animation_in", value)} />
        <SelectField label="Goes off" value={moves.animation_out} options={ANIMATIONS} onChange={(value: Animation) => set("animation_out", value)} />
      </View>
      {isAnimated(item) ? (
        <Slider
          label="Animation length"
          value={moves.animation_ms}
          min={100}
          max={2000}
          step={50}
          format={(v) => `${(v / 1000).toFixed(2)} s`}
          onChange={(ms) => set("animation_ms", ms)}
        />
      ) : null}
    </Group>
  );
}

// The Motion fields, by name.
type Motion = Exclude<keyof Animated, "id">;

/**
 * Several picked Text Layers' or Shapes' Motion fields, each set on every one of them at once, as
 * one change named after its `prefix` and field ("texts:animation_in"). A field they differ in
 * shows the first one's value, marked Mixed, until it is set.
 */
export function SeveralMotionFields<T extends Animated>({
  items,
  prefix,
  onChange,
}: {
  items: T[];
  prefix: "texts" | "shapes";
  onChange: (change: (item: T) => T, group: string) => void;
}) {
  const onSet = <K extends Motion>(field: K, value: Animated[K]) => onChange((item) => ({ ...item, [field]: value }), `${prefix}:${field}`);
  const mixed = (field: Motion) => shared(items, (item) => item[field]) === undefined;
  const value = <K extends Motion>(field: K) => (shared(items, (item) => item[field]) ?? items[0][field]) as Animated[K];
  const marker = (field: Motion) => (mixed(field) ? <Mixed /> : undefined);
  return (
    <Group title="Motion">
      <View style={{ gap: 10 }}>
        <SelectField label="Comes on" value={value("animation_in")} options={ANIMATIONS} onChange={(next: Animation) => onSet("animation_in", next)} marker={marker("animation_in")} />
        <SelectField label="Goes off" value={value("animation_out")} options={ANIMATIONS} onChange={(next: Animation) => onSet("animation_out", next)} marker={marker("animation_out")} />
      </View>
      {items.some((item) => item.animation_in !== "none" || item.animation_out !== "none") ? (
        <Slider
          label="Animation length"
          value={value("animation_ms")}
          min={100}
          max={2000}
          step={50}
          format={(v) => (mixed("animation_ms") ? "Mixed" : `${(v / 1000).toFixed(2)} s`)}
          onChange={(ms) => onSet("animation_ms", ms)}
        />
      ) : null}
    </Group>
  );
}

/**
 * A Text Layer's wrap width or fixed height: Auto at 0 (the frame less a margin, or the words' own
 * height), or in output pixels, with Auto to go back to it. Its slider reaches across the frame
 * (`most`), the field itself takes more (4096 px). Its box Grips on the stage set it too.
 */
export function BoxField({ label, value, most, onChange }: { label: string; value: number; most: number; onChange: (value: number) => void }) {
  return (
    <Slider
      label={label}
      value={value}
      min={0}
      max={Math.max(most, value)}
      format={(v) => (v ? `${Math.round(v)} px` : "Auto")}
      onChange={onChange}
      after={
        value > 0 ? (
          <Button variant="ghost" size="xs" onPress={() => onChange(0)} accessibilityLabel={`${label}: back to Auto`}>
            Auto
          </Button>
        ) : undefined
      }
    />
  );
}

// How the multi-layer fields read each of their values off a Text Layer.
const READ = {
  font: (layer: TextLayer) => layer.style.font,
  size: (layer: TextLayer) => layer.style.size,
  colour: (layer: TextLayer) => layer.style.colour,
  stroke_width: (layer: TextLayer) => layer.style.stroke_width,
  stroke_colour: (layer: TextLayer) => layer.style.stroke_colour,
  align: (layer: TextLayer) => layer.style.align,
};
type Field = keyof typeof READ;

/**
 * Several picked Text Layers' Text Style and motion, set on every one of them at once. A field they differ
 * in shows the first one's value, marked Mixed, until it is set. Their words and places stay their own.
 */
export function TextLayersFields({
  layers,
  fonts,
  onChange,
  onApplyTextStyle,
  onDuplicate,
  onCopy,
  onDelete,
}: {
  layers: TextLayer[];
  fonts: FontInfo[] | null;
  // `change` made to them all; `group` names the field, so that its changes are undone as one.
  onChange: (change: (layer: TextLayer) => TextLayer, group: string) => void;
  // A Text Preset's Text Style given to them all (actions.ts' applyTextStyle), as one change.
  onApplyTextStyle: (style: TextStyle) => void;
  onDuplicate: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const read = (field: Field) => READ[field] as (layer: TextLayer) => unknown;
  const value = <F extends Field>(field: F) => (shared(layers, read(field)) ?? read(field)(layers[0])) as ReturnType<(typeof READ)[F]>;
  const mixed = (field: Field) => shared(layers, read(field)) === undefined;
  const marker = (field: Field) => (mixed(field) ? <Mixed /> : undefined);
  const setStyle = <K extends keyof TextStyle>(field: K, next: TextStyle[K]) =>
    onChange((layer) => ({ ...layer, style: styled(layer.style, field, next) }), `texts:style.${field}`);
  const access = layersStyle(layers, onChange);
  // A number as its slider shows it, or Mixed.
  const shown = (field: Field, format: (v: number) => string) => (v: number) => (mixed(field) ? "Mixed" : format(v));
  const any = (test: (layer: TextLayer) => boolean) => layers.some(test);
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading title={`Editing ${layers.length} layers`}>
        <IconAction label="Duplicate them" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Copy them" icon={ClipboardCopy} onPress={onCopy} />
        <IconAction label="Delete them" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      <Hint more="Their words, places and times stay each one's own: change those one at a time.">A change here applies to every picked text.</Hint>
      <Group title="Look">
        <ApplyTextPreset onApply={onApplyTextStyle} />
        <FacePicker value={value("font")} fonts={fonts} onChange={(font) => setStyle("font", font)} marker={marker("font")} />
        <Slider label="Size" value={value("size")} min={16} max={320} format={shown("size", String)} onChange={(size) => setStyle("size", size)} />
        <ColorField label="Colour" value={value("colour")} onChange={(colour) => setStyle("colour", colour)} marker={marker("colour")} />
        <Slider
          label="Stroke"
          value={value("stroke_width")}
          min={0}
          max={20}
          format={shown("stroke_width", (v) => (v ? `${v} px` : "None"))}
          onChange={(width) => setStyle("stroke_width", width)}
        />
        {any((layer) => layer.style.stroke_width > 0) ? (
          <ColorField label="Stroke colour" value={value("stroke_colour")} onChange={(colour) => setStyle("stroke_colour", colour)} marker={marker("stroke_colour")} />
        ) : null}
        <SegmentedField legend="Lines" options={ALIGNS} value={value("align")} onChange={(align: TextAlign) => setStyle("align", align)} marker={marker("align")} />
      </Group>
      <ShadowGroup style={access} />
      <PlateGroup style={access} />
      <SpacingGroup style={access} />
      <SeveralMotionFields items={layers} prefix="texts" onChange={onChange} />
    </View>
  );
}
