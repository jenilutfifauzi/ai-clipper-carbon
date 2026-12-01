// Styles (backend/app/styles.py): how captions, the hook, the Watermark and new joins look, as Style
// Presets and a Candidate's Style Overrides. A Candidate's styles are its Preset's (Default's when it
// has been deleted) with its overrides laid over them, validated as a whole (`presetStyles`). The
// Presets are given as data (the built-in ones of assets/backend/style-presets.json and the owner's,
// stores/styles.ts), so that this stays pure. Validation is libraryValidation.ts's, the port of the
// same pydantic models.

import {
  captionStyle as captionSchema,
  hookStyle as hookSchema,
  Invalid,
  migratedShadowFields as migrated,
  pyRepr,
  validate,
  watermarkStyle as watermarkSchema,
  type Schema,
} from "../stores/libraryValidation.ts";
import { pyRound } from "./py.ts";

export const PRESETS_FILE = "presets.json";
export const DEFAULT_PRESET = "default";

export const HIGHLIGHT = { COLOUR: "colour", BOX: "box", NONE: "none" } as const;
export type Highlight = (typeof HIGHLIGHT)[keyof typeof HIGHLIGHT];
export const CAPTION_POSITION = { AUTO: "auto", TOP: "top", MIDDLE: "middle", BOTTOM: "bottom", CUSTOM: "custom" } as const;
export type CaptionPosition = (typeof CAPTION_POSITION)[keyof typeof CAPTION_POSITION];
export const ANIMATION = { NONE: "none", FADE: "fade", POP: "pop", SLIDE: "slide" } as const;
export type Animation = (typeof ANIMATION)[keyof typeof ANIMATION];
export const HOOK_SHAPE = { BLOCK: "block", STRIPS: "strips", NONE: "none" } as const;
export type HookShape = (typeof HOOK_SHAPE)[keyof typeof HOOK_SHAPE];
export const QUOTE_PLACE = { CORNER: "corner", TOP: "top" } as const;
export type QuotePlace = (typeof QUOTE_PLACE)[keyof typeof QUOTE_PLACE];
export const HOOK_ALIGN = { CENTER: "center", LEFT: "left" } as const;
export type HookAlign = (typeof HOOK_ALIGN)[keyof typeof HOOK_ALIGN];
export const HOOK_POSITION = { TOP: "top", MIDDLE: "middle", BOTTOM: "bottom", CUSTOM: "custom" } as const;
export type HookPosition = (typeof HOOK_POSITION)[keyof typeof HOOK_POSITION];
export const WATERMARK_KIND = { NONE: "none", TEXT: "text", LOGO: "logo" } as const;
export type WatermarkKind = (typeof WATERMARK_KIND)[keyof typeof WATERMARK_KIND];
export type WatermarkPosition =
  | "top_left" | "top" | "top_right" | "left" | "middle" | "right" | "bottom_left" | "bottom" | "bottom_right" | "custom";

// A drop shadow under text. All floats.
export interface DropShadow {
  colour: string;
  opacity: number;
  blur: number;
  distance: number;
  angle: number;
}

export const DROP_SHADOW: DropShadow = { colour: "#000000", opacity: 0.6, blur: 0.0, distance: 0.0, angle: 45.0 };

// DropShadow.on: off when its opacity is 0 or its distance and blur both are.
export const dropShadowOn = (shadow: DropShadow): boolean => shadow.opacity > 0 && (shadow.distance > 0 || shadow.blur > 0);

// DropShadow.offset: how far it is moved right and down, in output pixels (floats).
export function dropShadowOffset(shadow: DropShadow): [number, number] {
  const angle = (shadow.angle * Math.PI) / 180;
  return [pyRound(shadow.distance * Math.cos(angle), 4), pyRound(shadow.distance * Math.sin(angle), 4)];
}

// DropShadow.reach: how far past its text it can fall (an int), none when it is off.
export const dropShadowReach = (shadow: DropShadow): number => (dropShadowOn(shadow) ? Math.ceil(1.5 * shadow.blur + shadow.distance) : 0);

// The shadow the Caption and Hook Styles had before drop shadows: opaque, unblurred, `offset` right and down.
export const hardShadow = (offset: number, colour = "#000000"): DropShadow => ({ ...DROP_SHADOW, colour, opacity: 1.0, distance: offset * Math.SQRT2 });

export const migratedShadowFields = (fields: Record<string, unknown>): Record<string, unknown> => migrated(fields) as Record<string, unknown>;

// Numbers: `size`, `outline`, `max_lines`, `max_chars`, `max_words` ints; `y` and `x` an int or a
// float as given; the rest floats.
export interface CaptionStyle {
  font: string;
  size: number;
  colour: string;
  active_colour: string;
  outline: number;
  outline_colour: string;
  shadow: DropShadow;
  tracking: number;
  uppercase: boolean;
  highlight: Highlight;
  padding_x: number | null;
  padding_y: number | null;
  radius: number | null;
  position: CaptionPosition;
  y: number;
  x: number | null;
  max_lines: number;
  max_chars: number;
  max_words: number | null;
  max_secs: number;
  pause_secs: number;
}

// Numbers: `size`, `max_lines`, `outline`, `radius`, `border`, `animation_ms` ints; `y` and `x` an int
// or a float as given; the rest floats.
export interface HookStyle {
  shape: HookShape;
  font: string;
  size: number;
  max_lines: number;
  uppercase: boolean;
  align: HookAlign;
  tracking: number;
  line_height: number;
  colour: string;
  emphasis_colour: string;
  outline: number;
  outline_colour: string;
  shadow: DropShadow;
  box_colour: string;
  box_opacity: number;
  radius: number;
  border: number;
  border_colour: string;
  panel: boolean;
  padding_x: number | null;
  padding_y: number | null;
  quote: boolean;
  quote_colour: string;
  quote_place: QuotePlace;
  kicker_colour: string;
  kicker_box_colour: string;
  position: HookPosition;
  y: number;
  x: number | null;
  animation_in: Animation;
  animation_out: Animation;
  animation_ms: number;
}

// Numbers: `size` an int; `x` and `y` an int or a float as given; `opacity` a float.
export interface WatermarkStyle {
  kind: WatermarkKind;
  text: string;
  font: string;
  colour: string;
  outline: boolean;
  logo: string | null;
  position: WatermarkPosition;
  x: number;
  y: number;
  size: number;
  opacity: number;
}

export interface JoinTransition {
  kind: string;
  secs: number;
  sound: string;
  strength: number | null;
  colour: string | null;
}

export interface StylePreset {
  id: string;
  name: string;
  caption: CaptionStyle;
  hook: HookStyle;
  builtin: boolean;
  watermark: WatermarkStyle;
  join_transition: JoinTransition | null;
}

// A Preset as stored: its styles as JSON (stores/styles.ts's StylePreset).
export interface StoredPreset {
  id: string;
  caption: Record<string, unknown>;
  hook: Record<string, unknown>;
  watermark: Record<string, unknown>;
  join_transition?: Record<string, unknown> | null;
}

export type StyleValue = boolean | number | string | null | Record<string, number | string>;

export interface StyleOverrides {
  caption: Record<string, StyleValue>;
  hook: Record<string, StyleValue>;
  watermark: Record<string, StyleValue>;
}

export interface Styles {
  caption: CaptionStyle;
  hook: HookStyle;
  watermark: WatermarkStyle;
}

export const LINE_LIMITS: Record<string, Record<string, number | null>> = {
  phrase: { max_lines: 1, max_chars: 16, max_words: null, max_secs: 1.4, pause_secs: 0.5 },
  sentence: { max_lines: 2, max_chars: 24, max_words: null, max_secs: 5, pause_secs: 0.7 },
};

export class InvalidStyle extends Error {}
export class PresetNotFound extends Error {}

// The styles' defaults (CaptionStyle(), HookStyle(), WatermarkStyle()). Their fonts are DEFAULT_FONT,
// which is always known.
export const CAPTION_STYLE: CaptionStyle = {
  font: "montserrat-extrabold", size: 110, colour: "#FFFFFF", active_colour: "#FF9F0A", outline: 7, outline_colour: "#000000",
  shadow: DROP_SHADOW, tracking: 0.0, uppercase: true, highlight: "colour", padding_x: null, padding_y: null, radius: null,
  position: "auto", y: 1396, x: null, max_lines: 1, max_chars: 16, max_words: null, max_secs: 1.4, pause_secs: 0.5,
};

export const HOOK_STYLE: HookStyle = {
  shape: "block", font: "montserrat-extrabold", size: 88, max_lines: 2, uppercase: false, align: "center", tracking: 0.0,
  line_height: 0.82, colour: "#FFFFFF", emphasis_colour: "#FFE600", outline: 0, outline_colour: "#000000", shadow: DROP_SHADOW,
  box_colour: "#000000", box_opacity: 0.6, radius: 24, border: 0, border_colour: "#FFFFFF", panel: false, padding_x: null,
  padding_y: null, quote: false, quote_colour: "#22C55E", quote_place: "corner", kicker_colour: "#000000",
  kicker_box_colour: "#FFE600", position: "top", y: 232, x: null, animation_in: "none", animation_out: "fade", animation_ms: 200,
};

export const WATERMARK_STYLE: WatermarkStyle = {
  kind: "none", text: "", font: "montserrat-extrabold", colour: "#FFFFFF", outline: true, logo: null, position: "top_right",
  x: 540, y: 960, size: 64, opacity: 0.8,
};

// `given`'s fields over a style's `defaults` (its fields, as JSON), a field that is several (a shadow)
// field by field (styles.laid_over). InvalidStyle for a field `defaults` hasn't got, or several values
// given for one; `at` names where `given` is, for the message.
export function laidOver(defaults: Record<string, unknown>, given: Record<string, unknown>, at = ""): Record<string, unknown> {
  const unknown = Object.keys(given)
    .filter((name) => !(name in defaults))
    .sort();
  if (unknown.length) {
    const fields = Object.keys(defaults).sort();
    throw new InvalidStyle(`No style field ${unknown.map((name) => pyRepr(at + name)).join(", ")}; the fields are ${fields.join(", ")}`);
  }
  const laid: Record<string, unknown> = { ...defaults };
  for (const [name, value] of Object.entries(given)) {
    let next = value;
    if (isDict(value)) {
      if (!isDict(defaults[name])) throw new InvalidStyle(`${at}${name}: is one value, not several`);
      next = laidOver(defaults[name] as Record<string, unknown>, value as Record<string, unknown>, `${at}${name}.`);
    }
    laid[name] = next;
  }
  return laid;
}

const isDict = (value: unknown): boolean => value !== null && typeof value === "object" && !Array.isArray(value);

function apply<T>(style: Record<string, unknown>, changes: Record<string, unknown>, schema: Schema<T>): T {
  const values = laidOver(style, migratedShadowFields(changes ?? {}));
  try {
    return validate(schema, values, []);
  } catch (error) {
    if (error instanceof Invalid) throw new InvalidStyle(error.errors.map((each) => `${each.loc.join(".")}: ${each.msg}`).join("; "));
    throw error;
  }
}

// The Preset's styles with `overrides` applied (styles.resolve); InvalidStyle for an unknown field or
// a bad value.
export function resolve(preset: StoredPreset | StylePreset, overrides: Partial<StyleOverrides> | null | undefined): Styles {
  const given = overrides ?? {};
  return {
    caption: apply(preset.caption as unknown as Record<string, unknown>, given.caption ?? {}, captionSchema) as unknown as CaptionStyle,
    hook: apply(preset.hook as unknown as Record<string, unknown>, given.hook ?? {}, hookSchema) as unknown as HookStyle,
    watermark: apply(preset.watermark as unknown as Record<string, unknown>, given.watermark ?? {}, watermarkSchema) as unknown as WatermarkStyle,
  };
}

// The Default Preset's styles, the defaults: what a Candidate whose Preset was deleted uses.
const DEFAULT: StoredPreset = {
  id: DEFAULT_PRESET,
  caption: CAPTION_STYLE as unknown as Record<string, unknown>,
  hook: HOOK_STYLE as unknown as Record<string, unknown>,
  watermark: WATERMARK_STYLE as unknown as Record<string, unknown>,
  join_transition: null,
};

// A Candidate's styles (PresetStore.styles): its Preset's of `presets` (the built-in ones, then the
// owner's), Default's when it has been deleted, with its overrides.
export function presetStyles(presets: readonly (StoredPreset | StylePreset)[], presetId: string, overrides: Partial<StyleOverrides> | null | undefined): Styles {
  const preset = presets.find((each) => each.id === presetId) ?? DEFAULT;
  return resolve(preset, overrides);
}

// The Join Transition of a Candidate's Preset (PresetStore.join_transition): none for Default's.
export function presetJoinTransition(presets: readonly (StoredPreset | StylePreset)[], presetId: string): JoinTransition | null {
  const preset = presets.find((each) => each.id === presetId) ?? DEFAULT;
  return (preset.join_transition ?? null) as JoinTransition | null;
}

// PresetStore.styles as a tuple (caption, hook, watermark): `presetId` null is Default's.
export function resolvedStyles(
  presets: readonly (StoredPreset | StylePreset)[],
  presetId: string | null,
  overrides: Partial<StyleOverrides> | null | undefined,
): [CaptionStyle, HookStyle, WatermarkStyle] {
  const styles = presetStyles(presets, presetId ?? DEFAULT_PRESET, overrides);
  return [styles.caption, styles.hook, styles.watermark];
}
