// Ported from frontend/src/pages/job/editor/HookStylePanel.tsx (keep in step with the web).
import type { FontInfo, StyleValue } from "@/shared/api";
import { type Canvas, hookBottom, PORTRAIT, REFERENCE, referenceSafeArea, toReference } from "@/shared/pages/job/editor/canvas";
import { hookPadding } from "@/shared/pages/job/editor/styleShape";
import type { StyleControls } from "@/shared/pages/job/editor/useStyleDraft";
import { ColorField, FieldGrid, Full, MoreOptions, SegmentedField, SelectField, Slider, SwitchField } from "@/ui/fields";
import { FacePicker } from "./FacePicker";
import { HookShapePicker } from "./HookShapePicker";
import { ShadowFields } from "./ShadowFields";
import { countChanged, Group, StyleMarker } from "./StyleFields";

const POSITIONS = [
  { value: "top", label: "Top" },
  { value: "middle", label: "Middle" },
  { value: "bottom", label: "Bottom" },
  { value: "custom", label: "Custom" },
] as const;

const LINES = [
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
  { value: "4", label: "4" },
] as const;

const ALIGNS = [
  { value: "center", label: "Centre" },
  { value: "left", label: "Left" },
] as const;

const QUOTE_PLACES = [
  { value: "corner", label: "Corner" },
  { value: "top", label: "Top middle" },
] as const;

const ANIMATIONS = [
  { value: "none", label: "None" },
  { value: "fade", label: "Fade" },
  { value: "pop", label: "Pop" },
  { value: "slide", label: "Slide" },
] as const;

// The fields behind More options.
const MORE = [
  "max_lines",
  "align",
  "uppercase",
  "line_height",
  "tracking",
  "box_opacity",
  "radius",
  "padding_x",
  "padding_y",
  "border",
  "border_colour",
  "panel",
  "outline",
  "outline_colour",
  "shadow",
  "quote",
  "quote_colour",
  "quote_place",
  "kicker_colour",
  "kicker_box_colour",
  "animation_in",
  "animation_out",
  "animation_ms",
] as const;

// Setting and marking the Hook Style's fields.
function hookFields(style: StyleControls) {
  return {
    hook: style.hook,
    set: (field: string, value: StyleValue) => style.set("hook", field, value),
    marker: (field: string, label: string) => <StyleMarker style={style} part="hook" field={field} label={label} />,
  };
}

/** The hook's Shape, font, size and colours: its look at a glance. */
export function HookLook({ style, fonts }: { style: StyleControls; fonts: FontInfo[] | null }) {
  const { hook, set, marker } = hookFields(style);
  return (
    <>
      <HookShapePicker style={hook} onChange={(v) => set("shape", v)} marker={marker("shape", "shape")} />
      <FieldGrid>
        <Full>
          <FacePicker value={hook.font} fonts={fonts} onChange={(v) => set("font", v)} marker={marker("font", "hook font")} />
        </Full>
        <Slider label="Size" value={hook.size} min={40} max={160} onChange={(v) => set("size", v)} marker={marker("size", "hook size")} />
        <ColorField label="Text colour" value={hook.colour} onChange={(v) => set("colour", v)} marker={marker("colour", "hook text colour")} />
        <ColorField
          label="Emphasis colour"
          value={hook.emphasis_colour}
          onChange={(v) => set("emphasis_colour", v)}
          marker={marker("emphasis_colour", "emphasis colour")}
        />
        {/* No box has no box colour; its value is kept for when a box comes back. */}
        {hook.shape !== "none" ? (
          <ColorField label="Box colour" value={hook.box_colour} onChange={(v) => set("box_colour", v)} marker={marker("box_colour", "box colour")} />
        ) : null}
      </FieldGrid>
    </>
  );
}

/**
 * Where on the frame the hook sits. A custom place's sliders end where the planner holds it on
 * `canvas`, its Candidate's (9:16's outside a Candidate).
 */
export function HookPosition({ style, canvas = PORTRAIT }: { style: StyleControls; canvas?: Canvas }) {
  const { hook, set, marker } = hookFields(style);
  const safe = referenceSafeArea(canvas);
  return (
    <>
      <SegmentedField
        legend="Position"
        options={POSITIONS}
        value={hook.position}
        // Top, Middle and Bottom are centred across; Custom keeps where it was dragged.
        onChange={(v) => (v === "custom" ? set("position", v) : style.setMany("hook", { position: v, x: null }))}
        marker={marker("position", "hook position")}
        maxWidth={448}
      />
      {/* In the Reference Space (canvas.ts), which every Canvas maps it from. */}
      {hook.position === "custom" ? (
        <>
          <Slider
            label="Height of the hook's top"
            value={hook.y}
            min={safe.y}
            max={toReference(canvas, { x: 0, y: hookBottom(canvas) }).y}
            format={(v) => `${Math.round(v)} px`}
            onChange={(v) => set("y", v)}
            marker={marker("y", "hook height")}
          />
          <Slider
            label="Hook's middle across"
            value={hook.x ?? REFERENCE.width / 2}
            min={0}
            max={REFERENCE.width}
            format={(v) => `${Math.round(v)} px`}
            onChange={(v) => set("x", v)}
            marker={marker("x", "hook middle across")}
          />
        </>
      ) : null}
    </>
  );
}

/** The Hook Style's fields used less often, behind More options. */
export function HookMoreOptions({ style, open, onToggle }: { style: StyleControls; open: boolean; onToggle: (open: boolean) => void }) {
  const { hook, set, marker } = hookFields(style);
  const box = hook.shape !== "none";
  // The padding drawn, the Shape's own until it is set.
  const [paddingX, paddingY] = hookPadding(hook);
  return (
    <MoreOptions
      open={open}
      onToggle={onToggle}
      contents="Lines, spacing, box, border, outline, shadow, Quote Mark, Kicker colours, animation"
      changed={countChanged(style, "hook", MORE)}
    >
      <Group title="Lines">
        <FieldGrid>
          <SegmentedField
            legend="Most lines"
            options={LINES}
            value={String(hook.max_lines) as (typeof LINES)[number]["value"]}
            onChange={(v) => set("max_lines", Number(v))}
            marker={marker("max_lines", "most lines")}
          />
          <SegmentedField legend="Align" options={ALIGNS} value={hook.align} onChange={(v) => set("align", v)} marker={marker("align", "alignment")} />
        </FieldGrid>
        <SwitchField checked={hook.uppercase} onChange={(v) => set("uppercase", v)} label="UPPERCASE" marker={marker("uppercase", "hook uppercase")} />
        <FieldGrid>
          <Slider
            label="Line height"
            value={hook.line_height}
            min={0.5}
            max={2.5}
            step={0.02}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => set("line_height", v)}
            marker={marker("line_height", "hook line height")}
          />
          <Slider
            label="Tracking"
            value={hook.tracking}
            min={-20}
            max={60}
            format={(v) => `${v} px`}
            onChange={(v) => set("tracking", v)}
            marker={marker("tracking", "hook tracking")}
          />
        </FieldGrid>
      </Group>

      <Group title={box ? "Box, outline and shadow" : "Outline and shadow"}>
        {box ? (
          <FieldGrid>
            <Slider
              label="Box opacity"
              value={hook.box_opacity}
              min={0}
              max={1}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => set("box_opacity", v)}
              marker={marker("box_opacity", "box opacity")}
            />
            <Slider label="Corner radius" value={hook.radius} min={0} max={80} format={(v) => `${v} px`} onChange={(v) => set("radius", v)} marker={marker("radius", "corner radius")} />
            <Slider
              label="Padding across"
              value={paddingX}
              min={0}
              max={200}
              format={(v) => `${Math.round(v)} px`}
              onChange={(v) => set("padding_x", v)}
              marker={marker("padding_x", "box padding across")}
            />
            <Slider
              label="Padding down"
              value={paddingY}
              min={0}
              max={200}
              format={(v) => `${Math.round(v)} px`}
              onChange={(v) => set("padding_y", v)}
              marker={marker("padding_y", "box padding down")}
            />
            <Slider label="Border" value={hook.border} min={0} max={20} format={(v) => `${v} px`} onChange={(v) => set("border", v)} marker={marker("border", "box border")} />
            <ColorField label="Border colour" value={hook.border_colour} onChange={(v) => set("border_colour", v)} marker={marker("border_colour", "box border colour")} />
          </FieldGrid>
        ) : null}
        {box ? <SwitchField checked={hook.panel} onChange={(v) => set("panel", v)} label="Panel down to the bottom" marker={marker("panel", "hook panel")} /> : null}
        <FieldGrid>
          <Slider label="Outline" value={hook.outline} min={0} max={20} format={(v) => `${v} px`} onChange={(v) => set("outline", v)} marker={marker("outline", "hook outline")} />
          <ColorField label="Outline colour" value={hook.outline_colour} onChange={(v) => set("outline_colour", v)} marker={marker("outline_colour", "hook outline colour")} />
        </FieldGrid>
        <ShadowFields shadow={hook.shadow} onChange={(v) => set("shadow", v)} marker={marker("shadow", "hook shadow")} />
      </Group>

      <Group title="Quote Mark">
        <FieldGrid alignEnd>
          <SwitchField checked={hook.quote} onChange={(v) => set("quote", v)} label="On the first line" marker={marker("quote", "quote mark")} />
          {hook.quote ? (
            <>
              <ColorField label="Badge colour" value={hook.quote_colour} onChange={(v) => set("quote_colour", v)} marker={marker("quote_colour", "quote mark colour")} />
              <SegmentedField
                legend="Place"
                options={QUOTE_PLACES}
                value={hook.quote_place}
                onChange={(v) => set("quote_place", v)}
                marker={marker("quote_place", "quote mark place")}
              />
            </>
          ) : null}
        </FieldGrid>
      </Group>

      <Group title="Kicker colours">
        <FieldGrid>
          <ColorField label="Text colour" value={hook.kicker_colour} onChange={(v) => set("kicker_colour", v)} marker={marker("kicker_colour", "kicker text colour")} />
          <ColorField label="Pill colour" value={hook.kicker_box_colour} onChange={(v) => set("kicker_box_colour", v)} marker={marker("kicker_box_colour", "kicker pill colour")} />
        </FieldGrid>
      </Group>

      <Group title="Animation">
        <FieldGrid columns={3}>
          <SelectField label="Comes on" value={hook.animation_in} options={ANIMATIONS} onChange={(v) => set("animation_in", v)} marker={marker("animation_in", "how it comes on")} />
          <SelectField label="Goes off" value={hook.animation_out} options={ANIMATIONS} onChange={(v) => set("animation_out", v)} marker={marker("animation_out", "how it goes off")} />
          <Slider
            label="Length"
            value={hook.animation_ms}
            min={50}
            max={1000}
            step={50}
            format={(v) => `${(v / 1000).toFixed(2)} s`}
            onChange={(v) => set("animation_ms", v)}
            marker={marker("animation_ms", "animation length")}
          />
        </FieldGrid>
      </Group>
    </MoreOptions>
  );
}
