// Ported from frontend/src/pages/job/advanced/Shapes.tsx (keep in step with the web).
import { ClipboardCopy, Copy, Trash2 } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Svg, { Circle, Path, Polygon, Rect } from "react-native-svg";

import type { Shape, ShapeKind, ShapeStyle } from "@/shared/api";
import { shared } from "@/shared/pages/job/advanced/actions";
import { drawsSomething, NEW_FILL, NOTHING_TO_DRAW, SHAPE_KINDS, SHAPE_STROKE_MAX, withKind } from "@/shared/pages/job/advanced/shapeStyle";
import { allStroke, SHAPE_SIZE_RANGE } from "@/shared/pages/job/editor/picture";
import type { Size } from "@/shared/pages/job/editor/pictureGestures";
import { shadowControls, type ShadowAccess } from "@/features/editor/ShadowFields";
import { Group, Mixed } from "@/features/editor/StyleFields";
import { raised, Switch, T } from "@/ui/components";
import { ColorField, Hint, SelectField, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { cornersFormat } from "./DecorationFields";
import { Grid } from "./Grid";
import { FieldsHeading, IconAction, MotionFields, SeveralMotionFields } from "./TextLayers";
import { TimingFields } from "./TimingFields";
import { ShapeTransformFields } from "./TransformFields";

// Each Shape Kind's tile on the Stickers tab: what it is called, and its figure drawn on it, in a
// 36 px square (a rectangle as a square, an ellipse as a circle), in `fill`.
const TILES: Record<ShapeKind, { name: string; figure: (fill: string) => ReactNode }> = {
  rectangle: { name: "a rectangle", figure: (fill) => <Rect x="5" y="5" width="26" height="26" rx="2" fill={fill} /> },
  ellipse: { name: "an ellipse", figure: (fill) => <Circle cx="18" cy="18" r="14" fill={fill} /> },
  triangle: { name: "a triangle", figure: (fill) => <Polygon points="18,5 33,31 3,31" fill={fill} /> },
  parallelogram: { name: "a parallelogram", figure: (fill) => <Polygon points="10,8 34,8 26,28 2,28" fill={fill} /> },
  trapezoid: { name: "a trapezoid", figure: (fill) => <Polygon points="10,8 26,8 34,28 2,28" fill={fill} /> },
  line: { name: "a line", figure: (fill) => <Rect x="2" y="16" width="32" height="4" rx="2" fill={fill} /> },
  arrow: { name: "an arrow", figure: (fill) => <Path d="M4 16h20v-6l10 8-10 8v-6H4a2 2 0 0 1 0-4z" fill={fill} /> },
};

// The inspector's kind field's choices.
const KIND_OPTIONS = SHAPE_KINDS.map((kind) => ({ value: kind, label: kind[0].toUpperCase() + kind.slice(1) }));

/**
 * The Stickers tab (GLOSSARY.md): its one shelf, Shapes, with a tile per Shape Kind, each drawn as
 * the figure it adds (a rectangle as a square, an ellipse as a circle). A tap adds it at the playhead
 * (a phone has no drag onto the Timeline or the preview).
 */
export function ShapeAssets({ onAdd }: { onAdd: (kind: ShapeKind) => void }) {
  const t = useTokens();
  return (
    <View style={{ gap: 12 }}>
      <Hint more="On the video, drag it to place it; its corners scale it and the handle above turns it.">Tap a shape to add it at the playhead.</Hint>
      <View accessibilityLabel="Shapes" style={{ gap: 8 }}>
        <T size="sm" weight="500" tone="muted" role="header">
          Shapes
        </T>
        <Grid columns={3}>
          {SHAPE_KINDS.map((kind) => (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={`Add ${TILES[kind].name}`}
              onPress={() => onAdd(kind)}
              style={({ pressed }) => [raised(t), { minHeight: 64, alignItems: "center", justifyContent: "center", borderRadius: 10, padding: 8 }, pressed && { backgroundColor: t.fill }]}
            >
              <Svg width={36} height={36} viewBox="0 0 36 36">
                {TILES[kind].figure(t.text)}
              </Svg>
            </Pressable>
          ))}
        </Grid>
      </View>
    </View>
  );
}

// A Switch's label, as the web's `text-sm font-medium` span (with a Mixed marker beside it).
function SwitchLabel({ children, marker }: { children: string; marker?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <T size="sm" weight="500">
        {children}
      </T>
      {marker}
    </View>
  );
}

/**
 * The picked Shape's Shape Style (its kind, size, fill, stroke, corners and drop shadow), Transform,
 * motion and time. It is never left with neither fill nor stroke: with no stroke its fill can't be
 * turned off (which it says), and with no fill its stroke is at least 1 px. Its kind switches its
 * figure, its look kept (`withKind`). It shows only the fields its kind uses: corners a rectangle's
 * alone, and a line's or an arrow's its length, thickness and colour (its stroke's), at least 1 px
 * thick, with no height nor fill.
 */
export function ShapeFields({
  shape,
  duration,
  onChange,
  frame,
  onDuplicate,
  onDelete,
}: {
  shape: Shape;
  duration: number;
  // The Canvas, whose sides its size goes up to.
  frame: Size;
  // `group` names the field being changed, so that its changes are undone as one.
  onChange: (shape: Shape, group: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const restyle = (next: ShapeStyle, group: string) => {
    if (drawsSomething(next)) onChange({ ...shape, style: next }, `shape:${shape.id}:style.${group}`);
  };
  const setStyle = <K extends keyof ShapeStyle>(field: K, value: ShapeStyle[K], group: string = field) => restyle({ ...shape.style, [field]: value }, group);
  const { style } = shape;
  const filled = style.fill !== null;
  const line = allStroke(style.kind);
  const shadow: ShadowAccess = {
    shadow: style.shadow,
    mixed: () => false,
    any: (test) => test(style.shadow),
    change: (change, field) => setStyle("shadow", change(style.shadow), field ? `shadow.${field}` : "shadow"),
  };
  // Whole pixels, up to the Canvas's side (or more, where it is already larger).
  const size = (value: number, side: number) => ({ min: SHAPE_SIZE_RANGE[0], max: Math.max(side, value), format: (v: number) => `${Math.round(v)} px` });
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading title="Shape">
        <IconAction label="Duplicate shape" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Delete shape" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      <Group title="Look">
        <SelectField label="Figure" value={style.kind} options={KIND_OPTIONS} onChange={(kind) => restyle(withKind(style, kind), "kind")} />
        <Slider label={line ? "Length" : "Width"} value={style.width} {...size(style.width, frame.width)} onChange={(width) => setStyle("width", Math.round(width))} />
        {!line ? (
          <>
            <Slider label="Height" value={style.height} {...size(style.height, frame.height)} onChange={(height) => setStyle("height", Math.round(height))} />
            <Switch checked={filled} label="Fill" disabled={filled && !style.stroke_width} onChange={(on) => setStyle("fill", on ? NEW_FILL : null)}>
              <SwitchLabel>Fill</SwitchLabel>
            </Switch>
            {style.fill !== null ? <ColorField label="Fill colour" value={style.fill} onChange={(fill) => setStyle("fill", fill)} /> : null}
            {filled && !style.stroke_width ? <Hint>{NOTHING_TO_DRAW}</Hint> : null}
          </>
        ) : null}
        <Slider
          label={line ? "Thickness" : "Stroke"}
          value={style.stroke_width}
          min={filled && !line ? 0 : 1}
          max={Math.max(SHAPE_STROKE_MAX, style.stroke_width)}
          format={(v) => (v ? `${v} px` : "None")}
          onChange={(width) => setStyle("stroke_width", Math.round(width))}
        />
        {style.stroke_width > 0 ? (
          <ColorField label={line ? "Colour" : "Stroke colour"} value={style.stroke_colour} onChange={(colour) => setStyle("stroke_colour", colour)} />
        ) : null}
        {style.kind === "rectangle" ? (
          <Slider label="Corners" value={style.radius} min={0} max={0.5} step={0.01} format={cornersFormat} onChange={(radius) => setStyle("radius", radius)} />
        ) : null}
      </Group>
      <Group title="Shadow">{shadowControls(shadow, { inspector: true })}</Group>
      <ShapeTransformFields shape={shape} onChange={onChange} />
      <MotionFields item={shape} kind="shape" onChange={onChange} />
      <TimingFields item={shape} duration={duration} labels={{ start: "Comes on at", secs: "Stays for" }} onChange={onChange} />
    </View>
  );
}

// How the several-Shapes fields read each of their values off a Shape.
const READ = {
  kind: (shape: Shape) => shape.style.kind,
  width: (shape: Shape) => shape.style.width,
  height: (shape: Shape) => shape.style.height,
  fill: (shape: Shape) => shape.style.fill,
  stroke_width: (shape: Shape) => shape.style.stroke_width,
  stroke_colour: (shape: Shape) => shape.style.stroke_colour,
  radius: (shape: Shape) => shape.style.radius,
};
type Field = keyof typeof READ;

/**
 * Several picked Shapes' Shape Style and motion, set on every one of them at once, as TextLayersFields sets
 * several Text Layers'. A field they differ in shows the first one's value, marked Mixed, until it is
 * set. Their places and times stay their own. A field shows while one of them uses it, and is set on
 * those that do: height and fill on the filled figures, corners on the rectangles.
 */
export function ShapesFields({
  shapes,
  onChange,
  onDuplicate,
  frame,
  onCopy,
  onDelete,
}: {
  shapes: Shape[];
  // The Canvas, whose sides their size goes up to.
  frame: Size;
  // `change` made to them all; `group` names the field, so that its changes are undone as one.
  onChange: (change: (shape: Shape) => Shape, group: string) => void;
  onDuplicate: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const read = (field: Field) => READ[field] as (shape: Shape) => unknown;
  // Each read among `among` of them: all of them, or those that use the field.
  const value = <F extends Field>(field: F, among = shapes) => (shared(among, read(field)) ?? read(field)(among[0])) as ReturnType<(typeof READ)[F]>;
  const mixed = (field: Field, among = shapes) => shared(among, read(field)) === undefined;
  const marker = (field: Field, among = shapes) => (mixed(field, among) ? <Mixed /> : undefined);
  const figures = shapes.filter((shape) => !allStroke(shape.style.kind));
  const rectangles = shapes.filter((shape) => shape.style.kind === "rectangle");
  const lines = figures.length === 0;
  // `change` made to each one's style, but where it would leave one with nothing to draw.
  const restyle = (change: (style: ShapeStyle) => ShapeStyle, group: string) =>
    onChange((shape) => {
      const style = change(shape.style);
      return drawsSomething(style) ? { ...shape, style } : shape;
    }, `shapes:style.${group}`);
  const setStyle = <K extends keyof ShapeStyle>(field: K, next: ShapeStyle[K]) => restyle((style) => ({ ...style, [field]: next }), field);
  // `field` set on those of them that use it (`uses`).
  const setUsed = <K extends keyof ShapeStyle>(uses: (style: ShapeStyle) => boolean, field: K, next: ShapeStyle[K]) =>
    restyle((style) => (uses(style) ? { ...style, [field]: next } : style), field);
  const filled = !lines && value("fill", figures) !== null;
  // Turning the fill off would leave one with nothing to draw.
  const fillStays = figures.some((shape) => shape.style.fill !== null && !shape.style.stroke_width);
  const outline = shapes.some((shape) => allStroke(shape.style.kind) || shape.style.fill === null);
  const shadow: ShadowAccess = {
    shadow: shapes[0].style.shadow,
    mixed: (pick) => shared(shapes, (shape) => pick(shape.style.shadow)) === undefined,
    any: (test) => shapes.some((shape) => test(shape.style.shadow)),
    change: (change, field) => restyle((style) => ({ ...style, shadow: change(style.shadow) }), field ? `shadow.${field}` : "shadow"),
  };
  // Whole pixels, as ShapeFields' (or Mixed).
  const size = (field: "width" | "height", side: number, among = shapes) => ({
    min: SHAPE_SIZE_RANGE[0],
    max: Math.max(side, ...among.map(read(field) as (shape: Shape) => number)),
    format: (v: number) => (mixed(field, among) ? "Mixed" : `${Math.round(v)} px`),
  });
  return (
    <View style={{ gap: 16 }}>
      <FieldsHeading title={`Editing ${shapes.length} shapes`}>
        <IconAction label="Duplicate them" icon={Copy} onPress={onDuplicate} />
        <IconAction label="Copy them" icon={ClipboardCopy} onPress={onCopy} />
        <IconAction label="Delete them" icon={Trash2} onPress={onDelete} />
      </FieldsHeading>
      <Hint more="Their places and times stay each one's own: change those one at a time.">A change here applies to every picked shape.</Hint>
      <Group title="Look">
        <SelectField label="Figure" value={value("kind")} options={KIND_OPTIONS} onChange={(kind) => restyle((style) => withKind(style, kind), "kind")} marker={marker("kind")} />
        <Slider label={lines ? "Length" : "Width"} value={value("width")} {...size("width", frame.width)} onChange={(width) => setStyle("width", Math.round(width))} />
        {!lines ? (
          <>
            <Slider
              label="Height"
              value={value("height", figures)}
              {...size("height", frame.height, figures)}
              onChange={(height) => setUsed((style) => !allStroke(style.kind), "height", Math.round(height))}
            />
            <Switch
              checked={filled}
              label="Fill"
              disabled={filled && fillStays}
              onChange={(on) => restyle((style) => (!allStroke(style.kind) ? { ...style, fill: on ? (style.fill ?? NEW_FILL) : null } : style), "fill")}
            >
              <SwitchLabel marker={marker("fill", figures)}>Fill</SwitchLabel>
            </Switch>
            {figures.some((shape) => shape.style.fill !== null) ? (
              <ColorField
                label="Fill colour"
                value={figures.find((shape) => shape.style.fill !== null)?.style.fill ?? NEW_FILL}
                onChange={(fill) => restyle((style) => (style.fill === null || allStroke(style.kind) ? style : { ...style, fill }), "fill")}
                marker={marker("fill", figures)}
              />
            ) : null}
            {filled && fillStays ? <Hint>{NOTHING_TO_DRAW}</Hint> : null}
          </>
        ) : null}
        <Slider
          label={lines ? "Thickness" : "Stroke"}
          value={value("stroke_width")}
          min={outline ? 1 : 0}
          max={Math.max(SHAPE_STROKE_MAX, ...shapes.map((shape) => shape.style.stroke_width))}
          format={(v) => (mixed("stroke_width") ? "Mixed" : v ? `${v} px` : "None")}
          onChange={(width) => setStyle("stroke_width", Math.round(width))}
        />
        {shapes.some((shape) => shape.style.stroke_width > 0) ? (
          <ColorField label={lines ? "Colour" : "Stroke colour"} value={value("stroke_colour")} onChange={(colour) => setStyle("stroke_colour", colour)} marker={marker("stroke_colour")} />
        ) : null}
        {rectangles.length > 0 ? (
          <Slider
            label="Corners"
            value={value("radius", rectangles)}
            min={0}
            max={0.5}
            step={0.01}
            format={(v) => (mixed("radius", rectangles) ? "Mixed" : cornersFormat(v))}
            onChange={(radius) => setUsed((style) => style.kind === "rectangle", "radius", radius)}
          />
        ) : null}
      </Group>
      <Group title="Shadow">{shadowControls(shadow, { inspector: true })}</Group>
      <SeveralMotionFields items={shapes} prefix="shapes" onChange={onChange} />
    </View>
  );
}
