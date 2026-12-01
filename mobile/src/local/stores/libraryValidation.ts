// The local backend's request validation, as pydantic validates the server's bodies (backend/app/
// api.py, styles.py, encoding.py, candidates.py): a field left out takes its default, a value out of
// its range is refused, and the errors come back as FastAPI's 422 detail lists them ({type, loc, msg,
// input}), each `loc` starting with "body". Pure (no native module), so node's tests run it.

export type Loc = (string | number)[];

export interface ErrorDetail {
  type: string;
  loc: Loc;
  msg: string;
  input: unknown;
}

// A body that isn't valid: its errors, as FastAPI's RequestValidationError gives them.
export class Invalid extends Error {
  readonly errors: ErrorDetail[];

  constructor(errors: ErrorDetail[]) {
    super(errors.map((error) => `${error.loc.join(".")}: ${error.msg}`).join("; "));
    this.errors = errors;
  }
}

const BAD: unique symbol = Symbol("invalid");
type Bad = typeof BAD;

// A schema reads `value` at `loc`, giving the validated value, or BAD with its errors added.
export type Schema<T> = (value: unknown, loc: Loc, errors: ErrorDetail[]) => T | Bad;

// `value` validated by `schema`, at `loc` (["body"] for a request's body); Invalid when it isn't.
export function validate<T>(schema: Schema<T>, value: unknown, loc: Loc = ["body"]): T {
  const errors: ErrorDetail[] = [];
  const result = schema(value, loc, errors);
  if (result === BAD || errors.length) throw new Invalid(errors);
  return result;
}

function fail(errors: ErrorDetail[], type: string, loc: Loc, msg: string, input: unknown): Bad {
  errors.push({ type, loc, msg, input });
  return BAD;
}

// A number as Python prints it in a message: 0.5, 86400, -360.
function shown(value: number): string {
  return String(value);
}

// A float as Python's str() gives it: 31.0, 23.976.
export function pyFloat(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

// A string as Python's repr() gives it: 'x'.
export function pyRepr(value: string): string {
  return value.includes("'") && !value.includes('"') ? `"${value}"` : `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

interface Bounds {
  ge?: number;
  le?: number;
  gt?: number;
}

function bounded(value: number, bounds: Bounds, loc: Loc, errors: ErrorDetail[]): number | Bad {
  if (bounds.gt !== undefined && !(value > bounds.gt)) {
    return fail(errors, "greater_than", loc, `Input should be greater than ${shown(bounds.gt)}`, value);
  }
  if (bounds.ge !== undefined && !(value >= bounds.ge)) {
    return fail(errors, "greater_than_equal", loc, `Input should be greater than or equal to ${shown(bounds.ge)}`, value);
  }
  if (bounds.le !== undefined && !(value <= bounds.le)) {
    return fail(errors, "less_than_equal", loc, `Input should be less than or equal to ${shown(bounds.le)}`, value);
  }
  return value;
}

// A float (FiniteFloat: JSON has no other), within `bounds`.
export function float(bounds: Bounds = {}): Schema<number> {
  return (value, loc, errors) => {
    if (typeof value !== "number") return fail(errors, "float_type", loc, "Input should be a valid number", value);
    if (!Number.isFinite(value)) return fail(errors, "finite_number", loc, "Input should be a finite number", value);
    return bounded(value, bounds, loc, errors);
  };
}

// A whole number within `bounds`; a float with no fraction is taken, as pydantic takes 5.0.
export function int(bounds: Bounds = {}): Schema<number> {
  return (value, loc, errors) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fail(errors, "int_type", loc, "Input should be a valid integer", value);
    if (!Number.isInteger(value)) {
      return fail(errors, "int_from_float", loc, "Input should be a valid integer, got a number with a fractional part", value);
    }
    return bounded(value, bounds, loc, errors);
  };
}

export function bool(): Schema<boolean> {
  return (value, loc, errors) =>
    typeof value === "boolean" ? value : fail(errors, "bool_type", loc, "Input should be a valid boolean", value);
}

interface StringRules {
  min?: number;
  max?: number;
  pattern?: string;
  strip?: boolean;
  upper?: boolean;
}

function characters(n: number): string {
  return `${n} character${n === 1 ? "" : "s"}`;
}

export function str(rules: StringRules = {}): Schema<string> {
  const pattern = rules.pattern === undefined ? null : new RegExp(rules.pattern);
  return (value, loc, errors) => {
    if (typeof value !== "string") return fail(errors, "string_type", loc, "Input should be a valid string", value);
    let text = rules.strip ? value.trim() : value;
    if (rules.upper) text = text.toUpperCase();
    const length = [...text].length;
    if (rules.min !== undefined && length < rules.min) {
      return fail(errors, "string_too_short", loc, `String should have at least ${characters(rules.min)}`, value);
    }
    if (rules.max !== undefined && length > rules.max) {
      return fail(errors, "string_too_long", loc, `String should have at most ${characters(rules.max)}`, value);
    }
    if (pattern && !pattern.test(text)) {
      return fail(errors, "string_pattern_mismatch", loc, `String should match pattern '${rules.pattern}'`, value);
    }
    return text;
  };
}

function listed(values: readonly (string | number)[]): string {
  const shownValues = values.map((value) => (typeof value === "string" ? `'${value}'` : String(value)));
  return shownValues.length < 2 ? shownValues.join("") : `${shownValues.slice(0, -1).join(", ")} or ${shownValues.at(-1)}`;
}

// One of a StrEnum's values.
export function oneOf<T extends string>(values: readonly T[]): Schema<T> {
  return (value, loc, errors) =>
    (values as readonly unknown[]).includes(value) ? (value as T) : fail(errors, "enum", loc, `Input should be ${listed(values)}`, value);
}

// One of a Literal's numbers.
export function literal<T extends number>(values: readonly T[]): Schema<T> {
  return (value, loc, errors) =>
    (values as readonly unknown[]).includes(value) ? (value as T) : fail(errors, "literal_error", loc, `Input should be ${listed(values)}`, value);
}

export function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return (value, loc, errors) => (value === null ? null : schema(value, loc, errors));
}

// `schema`, then `check`, which throws an Error whose message is told as pydantic's "Value error, …".
export function checked<T>(schema: Schema<T>, check: (value: T) => T): Schema<T> {
  return (value, loc, errors) => {
    const result = schema(value, loc, errors);
    if (result === BAD) return BAD;
    try {
      return check(result);
    } catch (error) {
      return fail(errors, "value_error", loc, `Value error, ${error instanceof Error ? error.message : String(error)}`, value);
    }
  };
}

// `before` applied to the value first, as a BeforeValidator.
export function before<T>(change: (value: unknown) => unknown, schema: Schema<T>): Schema<T> {
  return (value, loc, errors) => schema(change(value), loc, errors);
}

export function list<T>(schema: Schema<T>, rules: { min?: number; max?: number } = {}): Schema<T[]> {
  return (value, loc, errors) => {
    if (!Array.isArray(value)) return fail(errors, "list_type", loc, "Input should be a valid list", value);
    const items: T[] = [];
    let bad = false;
    value.forEach((item, index) => {
      const result = schema(item, [...loc, index], errors);
      if (result === BAD) bad = true;
      else items.push(result);
    });
    if (bad) return BAD;
    if (rules.min !== undefined && items.length < rules.min) {
      const unit = rules.min === 1 ? "item" : "items";
      return fail(errors, "too_short", loc, `List should have at least ${rules.min} ${unit} after validation, not ${items.length}`, value);
    }
    if (rules.max !== undefined && items.length > rules.max) {
      const unit = rules.max === 1 ? "item" : "items";
      return fail(errors, "too_long", loc, `List should have at most ${rules.max} ${unit} after validation, not ${items.length}`, value);
    }
    return items;
  };
}

// A field: its schema, and its default when it may be left out (a function for a fresh object).
export interface Field<T> {
  schema: Schema<T>;
  default?: T | (() => T);
  required?: boolean;
}

export const required = <T>(schema: Schema<T>): Field<T> => ({ schema, required: true });
export const optional = <T>(schema: Schema<T>, value: T | (() => T)): Field<T> => ({ schema, default: value });

type Fields = Record<string, Field<unknown>>;
type Shape<F extends Fields> = { [K in keyof F]: F[K] extends Field<infer T> ? T : never };

interface ObjectRules {
  // "model" for a BaseModel, "dataclass" for a dataclass: what a value that isn't an object is told.
  kind?: "model" | "dataclass";
  // A BaseModel with extra="forbid"; others ignore fields they haven't got.
  forbid?: boolean;
}

// An object of `fields`, named `name` in the message for a value that isn't one.
export function object<F extends Fields>(name: string, fields: F, rules: ObjectRules = {}): Schema<Shape<F>> {
  return (value, loc, errors) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return rules.kind === "model"
        ? fail(errors, "model_type", loc, `Input should be a valid dictionary or instance of ${name}`, value)
        : fail(errors, "dataclass_type", loc, `Input should be a dictionary or an instance of ${name}`, value);
    }
    const given = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    let bad = false;
    for (const [key, field] of Object.entries(fields)) {
      if (!(key in given) || given[key] === undefined) {
        if (field.required || !("default" in field)) {
          fail(errors, "missing", [...loc, key], "Field required", value);
          bad = true;
        } else {
          result[key] = typeof field.default === "function" ? (field.default as () => unknown)() : field.default;
        }
        continue;
      }
      const checkedValue = field.schema(given[key], [...loc, key], errors);
      if (checkedValue === BAD) bad = true;
      else result[key] = checkedValue;
    }
    if (rules.forbid) {
      for (const key of Object.keys(given)) {
        if (!(key in fields)) {
          fail(errors, "extra_forbidden", [...loc, key], "Extra inputs are not permitted", given[key]);
          bad = true;
        }
      }
    }
    return bad ? BAD : (result as Shape<F>);
  };
}

// Any JSON value, as it is (a field the server keeps without looking into it).
export function anything(): Schema<unknown> {
  return (value) => value;
}

// ---- The library's types (backend/app/styles.py, candidates.py, encoding.py) ----

// The Face ids a style may name (app/fonts.py's registry): set by the fonts store.
let fontIds: () => string[] = () => [];

export function knowFonts(ids: () => string[]): void {
  fontIds = ids;
}

export const DEFAULT_FONT = "montserrat-extrabold";

const fontId: Schema<string> = checked(str(), (id) => {
  const ids = fontIds();
  if (!ids.includes(id)) throw new Error(`No font ${pyRepr(id)}; the fonts are ${ids.join(", ")}`);
  return id;
});

export const colour = (): Schema<string> => str({ pattern: "^#[0-9A-Fa-f]{6}$", upper: true });
export const name = (): Schema<string> => str({ strip: true, min: 1, max: 60 });
const tracking = () => float({ ge: -50, le: 200 });
const padding = () => float({ ge: 0, le: 200 });
const height = () => float({ ge: 0, le: 1920 });
const width = () => float({ ge: 0, le: 1080 });

export const HOOK_SHAPES = ["block", "strips", "none"] as const;
export const ANIMATIONS = ["none", "fade", "pop", "slide"] as const;

export const dropShadow = object(
  "DropShadow",
  {
    colour: optional(colour(), "#000000"),
    opacity: optional(float({ ge: 0, le: 1 }), 0.6),
    blur: optional(float({ ge: 0, le: 100 }), 0.0),
    distance: optional(float({ ge: 0, le: 100 }), 0.0),
    angle: optional(float({ ge: -360, le: 360 }), 45.0),
  },
);

const defaultShadow = () => ({ colour: "#000000", opacity: 0.6, blur: 0.0, distance: 0.0, angle: 45.0 });

export const plate = object("Plate", {
  shape: optional(oneOf(HOOK_SHAPES), "none"),
  colour: optional(colour(), "#000000"),
  opacity: optional(float({ ge: 0, le: 1 }), 0.7),
  radius: optional(padding(), 20.0),
  padding_x: optional(padding(), 28.0),
  padding_y: optional(padding(), 17.6),
});

// The smallest font size of a Text Style.
export const MIN_TEXT_SIZE = 16;

export const textStyle = object("TextStyle", {
  font: optional(fontId, DEFAULT_FONT),
  size: optional(float({ ge: MIN_TEXT_SIZE, le: 320 }), 80),
  colour: optional(colour(), "#FFFFFF"),
  stroke_width: optional(int({ ge: 0, le: 20 }), 0),
  stroke_colour: optional(colour(), "#000000"),
  shadow: optional(dropShadow, defaultShadow),
  plate: optional(plate, () => ({ shape: "none" as const, colour: "#000000", opacity: 0.7, radius: 20.0, padding_x: 28.0, padding_y: 17.6 })),
  line_height: optional(float({ ge: 0.5, le: 3 }), 1.1),
  tracking: optional(tracking(), 0.0),
  align: optional(oneOf(["center", "left", "right"] as const), "center"),
  wrap_width: optional(float({ ge: 0, le: 4096 }), 0.0),
  fixed_height: optional(float({ ge: 0, le: 4096 }), 0.0),
});

export type TextStyleValue = NonNullable<Exclude<ReturnType<typeof textStyle>, Bad>>;

// A Caption or Hook Style's fields saved before drop shadows, in today's shape (styles.py's
// migrated_shadow_fields): their `shadow` offset and `shadow_colour` become a hard shadow's fields.
export function migratedShadowFields(fields: unknown): unknown {
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) return fields;
  const given = fields as Record<string, unknown>;
  const old = "shadow_colour" in given || typeof given.shadow === "number";
  if (!old) return fields;
  const out: Record<string, unknown> = { ...given };
  let shadow: Record<string, unknown> = {};
  if (typeof out.shadow === "number") {
    const offset = out.shadow;
    delete out.shadow;
    // hard_shadow(offset) but its colour: opaque, unblurred, offset right and down.
    shadow = offset ? { opacity: 1.0, blur: 0.0, distance: offset * Math.SQRT2, angle: 45.0 } : { distance: 0.0, blur: 0.0 };
  } else if (out.shadow && typeof out.shadow === "object") {
    shadow = out.shadow as Record<string, unknown>;
    delete out.shadow;
  }
  if ("shadow_colour" in out) {
    shadow = { ...shadow, colour: out.shadow_colour };
    delete out.shadow_colour;
  }
  return { ...out, shadow };
}

export const captionStyle = before(
  migratedShadowFields,
  object("CaptionStyle", {
    font: optional(fontId, DEFAULT_FONT),
    size: optional(int({ ge: 40, le: 200 }), 110),
    colour: optional(colour(), "#FFFFFF"),
    active_colour: optional(colour(), "#FF9F0A"),
    outline: optional(int({ ge: 0, le: 20 }), 7),
    outline_colour: optional(colour(), "#000000"),
    shadow: optional(dropShadow, defaultShadow),
    tracking: optional(tracking(), 0.0),
    uppercase: optional(bool(), true),
    highlight: optional(oneOf(["colour", "box", "none"] as const), "colour"),
    padding_x: optional(nullable(padding()), null),
    padding_y: optional(nullable(padding()), null),
    radius: optional(nullable(padding()), null),
    position: optional(oneOf(["auto", "top", "middle", "bottom", "custom"] as const), "auto"),
    y: optional(height(), 1396),
    x: optional(nullable(width()), null),
    max_lines: optional(int({ ge: 1, le: 3 }), 1),
    max_chars: optional(int({ ge: 4, le: 60 }), 16),
    max_words: optional(nullable(int({ ge: 1, le: 12 })), null),
    max_secs: optional(float({ ge: 0.3, le: 10 }), 1.4),
    pause_secs: optional(float({ ge: 0.1, le: 5 }), 0.5),
  }),
);

export const hookStyle = before(
  migratedShadowFields,
  object("HookStyle", {
    shape: optional(oneOf(HOOK_SHAPES), "block"),
    font: optional(fontId, DEFAULT_FONT),
    size: optional(int({ ge: 40, le: 160 }), 88),
    max_lines: optional(int({ ge: 1, le: 4 }), 2),
    uppercase: optional(bool(), false),
    align: optional(oneOf(["center", "left"] as const), "center"),
    tracking: optional(tracking(), 0.0),
    line_height: optional(float({ ge: 0.5, le: 2.5 }), 0.82),
    colour: optional(colour(), "#FFFFFF"),
    emphasis_colour: optional(colour(), "#FFE600"),
    outline: optional(int({ ge: 0, le: 20 }), 0),
    outline_colour: optional(colour(), "#000000"),
    shadow: optional(dropShadow, defaultShadow),
    box_colour: optional(colour(), "#000000"),
    box_opacity: optional(float({ ge: 0, le: 1 }), 0.6),
    radius: optional(int({ ge: 0, le: 80 }), 24),
    border: optional(int({ ge: 0, le: 20 }), 0),
    border_colour: optional(colour(), "#FFFFFF"),
    panel: optional(bool(), false),
    padding_x: optional(nullable(padding()), null),
    padding_y: optional(nullable(padding()), null),
    quote: optional(bool(), false),
    quote_colour: optional(colour(), "#22C55E"),
    quote_place: optional(oneOf(["corner", "top"] as const), "corner"),
    kicker_colour: optional(colour(), "#000000"),
    kicker_box_colour: optional(colour(), "#FFE600"),
    position: optional(oneOf(["top", "middle", "bottom", "custom"] as const), "top"),
    y: optional(height(), 232),
    x: optional(nullable(width()), null),
    animation_in: optional(oneOf(ANIMATIONS), "none"),
    animation_out: optional(oneOf(ANIMATIONS), "fade"),
    animation_ms: optional(int({ ge: 50, le: 1000 }), 200),
  }),
);

export const WATERMARK_POSITIONS = [
  "top_left", "top", "top_right", "left", "middle", "right", "bottom_left", "bottom", "bottom_right", "custom",
] as const;

export const watermarkStyle = object("WatermarkStyle", {
  kind: optional(oneOf(["none", "text", "logo"] as const), "none"),
  text: optional(str({ max: 60 }), ""),
  font: optional(fontId, DEFAULT_FONT),
  colour: optional(colour(), "#FFFFFF"),
  outline: optional(bool(), true),
  logo: optional(nullable(str({ pattern: "^[0-9a-f]{8,32}$" })), null),
  position: optional(oneOf(WATERMARK_POSITIONS), "top_right"),
  x: optional(width(), 540),
  y: optional(height(), 960),
  size: optional(int({ ge: 24, le: 480 }), 64),
  opacity: optional(float({ ge: 0.05, le: 1 }), 0.8),
});

// app/transition_kinds.py.
export const TRANSITION_KINDS = [
  "fade", "fadeblack", "fadewhite", "fadegrays", "dipcolour", "dissolve", "blurdissolve", "slideleft", "slideright", "slideup",
  "slidedown", "coverleft", "coverright", "coverup", "coverdown", "whipleft", "whipright", "wipeleft", "wiperight", "wipeup",
  "wipedown", "radial", "circleopen", "circleclose", "circlecrop", "rectcrop", "vertopen", "horzopen", "zoomin", "squeezeh",
  "squeezev", "zoomblur", "spin", "filmburn", "lightleak", "glitch", "rgbsplit", "pixelize", "hblur", "distance", "hlslice",
] as const;

export const joinTransition = object("JoinTransition", {
  kind: optional(oneOf(TRANSITION_KINDS), "fade"),
  secs: optional(float({ ge: 0.1, le: 3.0 }), 0.5),
  sound: optional(oneOf(["linear", "equal_power", "cut"] as const), "linear"),
  strength: optional(nullable(float({ ge: 0, le: 1 })), null),
  colour: optional(nullable(colour()), null),
});

const defaultOf = <T>(schema: Schema<T>): (() => T) => () => validate(schema, {}, []);

export const presetBody = object(
  "PresetBody",
  {
    name: required(name()),
    caption: optional(captionStyle, defaultOf(captionStyle)),
    hook: optional(hookStyle, defaultOf(hookStyle)),
    watermark: optional(watermarkStyle, defaultOf(watermarkStyle)),
    join_transition: optional(nullable(joinTransition), null),
  },
  { kind: "model", forbid: true },
);

// ---- Export Settings (app/encoding.py) ----

export const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
export const CODECS = ["h264", "hevc", "av1"] as const;
export const ASPECTS = ["9:16", "4:5", "1:1", "16:9"] as const;

const frameRate = checked(float(), (fps) => {
  if (!(FRAME_RATES as readonly number[]).includes(fps)) {
    throw new Error(`The frame rate must be one of ${FRAME_RATES.join(", ")}, got ${pyFloat(fps)}`);
  }
  return fps;
});

export const exportSettings = object("ExportSettings", {
  codec: optional(oneOf(CODECS), "h264"),
  resolution: optional(literal([720, 1080, 1440, 2160] as const), 1080),
  fps: optional(nullable(frameRate), null),
  quality: optional(oneOf(["high", "recommended", "smallest"] as const), "recommended"),
  bitrate: optional(nullable(object("Bitrate", { mode: required(oneOf(["vbr", "cbr"] as const)), kbps: required(int({ ge: 100, le: 200_000 })) })), null),
  loudness: optional(nullable(literal([-14, -16] as const)), -14),
});

export type ExportSettingsValue = Exclude<ReturnType<typeof exportSettings>, Bad>;
export type AspectValue = (typeof ASPECTS)[number];

export const exportPresetBody = object(
  "ExportPresetBody",
  { name: required(name()), settings: required(exportSettings) },
  { kind: "model", forbid: true },
);

export const exportEstimate = object(
  "ExportEstimate",
  {
    settings: required(exportSettings),
    secs: required(float({ ge: 0, le: 86_400 })),
    fps: required(float({ gt: 0, le: 240 })),
    aspect: optional(oneOf(ASPECTS), "9:16"),
  },
  { kind: "model", forbid: true },
);

// Each Canvas Aspect's Canvas, short side 1080 (app/canvas.py's CANVASES).
export const CANVAS_SIZES: Record<AspectValue, [number, number]> = {
  "9:16": [1080, 1920],
  "4:5": [1080, 1350],
  "1:1": [1080, 1080],
  "16:9": [1920, 1080],
};

const AUDIO_KBPS = 192;
const REFERENCE = [1080, 1920];
const TIER_MBPS = { high: 16, recommended: 8, smallest: 4 } as const;
const CODEC_FACTORS = { h264: 1.0, hevc: 0.6, av1: 0.5 } as const;

// Python's round(): halves to the even neighbour.
export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const difference = value - floor;
  if (difference > 0.5) return floor + 1;
  if (difference < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

// The output's size for a Canvas `frame`: its shape, its short side the resolution, each side even.
export function outputSize(settings: ExportSettingsValue, frame: [number, number]): [number, number] {
  const [w, h] = frame;
  const k = settings.resolution / Math.min(w, h);
  return [pyRound((w * k) / 2) * 2, pyRound((h * k) / 2) * 2];
}

// The video bitrate the encoders aim for at `fps`, in kb/s (encoding.py's target_kbps).
export function targetKbps(settings: ExportSettingsValue, fps: number, frame: [number, number]): number {
  if (settings.bitrate !== null) return settings.bitrate.kbps;
  const [w, h] = outputSize(settings, frame);
  const mbps = ((((TIER_MBPS[settings.quality] * w * h) / (REFERENCE[0] * REFERENCE[1])) * Math.max(fps, 30)) / 30) * CODEC_FACTORS[settings.codec];
  return pyRound(mbps * 1000);
}

// The size of Clips `secs` long at `fps` on a Canvas `frame`: what the encoders aim for, video and sound.
export function estimatedBytes(settings: ExportSettingsValue, fps: number, secs: number, frame: [number, number]): number {
  return pyRound(((targetKbps(settings, fps, frame) + AUDIO_KBPS) * 1000 * secs) / 8);
}

// ---- Small bodies of api.py ----

// app/profile.py's ChannelProfile: free text, stripped.
const text = () => str({ strip: true });
export const channelProfile = object("ChannelProfile", {
  niche: optional(text(), ""),
  audience: optional(text(), ""),
  clip_style: optional(text(), ""),
  avoid: optional(text(), ""),
});

// app/starred_effects.py's Starred: catalogue ids, each at most once.
export const starred = checked(list(str({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", max: 64 }), { max: 200 }), (ids) => {
  if (new Set(ids).size !== ids.length) throw new Error("an effect is starred at most once");
  return ids;
});

export const textPresetBody = object("TextPresetBody", { name: required(name()), style: required(textStyle) }, { kind: "model", forbid: true });
export const textPresetChange = object(
  "TextPresetChange",
  { name: optional(nullable(name()), null), style: optional(nullable(textStyle), null) },
  { kind: "model", forbid: true },
);
export const textPresetChoice = object("TextPresetChoice", { id: required(str()) }, { kind: "model", forbid: true });
export const exportPresetChoice = object("ExportPresetChoice", { preset_id: required(str()) }, { kind: "model", forbid: true });
export const templateChoice = object("TemplateChoice", { template_id: required(nullable(str())) }, { kind: "model", forbid: true });
export const templateName = object("TemplateName", { name: required(name()) }, { kind: "model", forbid: true });

// app/transcript.py's Language.
export const language = () => str({ pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$" });
export const mediaChange = object("MediaChange", { language: required(nullable(language())) }, { kind: "model", forbid: true });

// app/templates.py's TemplateCapture and TemplateBody: the draft and the anchors are the Candidate's
// business (the jobs side's), kept here as they come.
const LAYER_KINDS = ["text_layers", "shapes", "music", "overlays", "adjustment_layers"] as const;
const anchorOverride = object("AnchorOverride", {
  kind: required(oneOf(LAYER_KINDS)),
  id: required(str({ pattern: "^[A-Za-z0-9_-]{1,32}$" })),
  anchor: required(oneOf(["start", "end", "span"] as const)),
});
// TEXT_LAYERS_MAX + SHAPES_MAX + MUSIC_MAX + OVERLAYS_MAX + ADJUSTMENT_LAYERS_MAX (app/candidates.py).
export const ANCHORS_MAX = 250;
const captureFields = {
  job_id: required(str()),
  candidate_id: required(str()),
  edits: optional(anything(), null),
  anchors: optional(list(anchorOverride, { max: ANCHORS_MAX }), () => []),
};
export const templateCapture = object("TemplateCapture", captureFields, { kind: "model", forbid: true });
export const templateBody = object(
  "TemplateBody",
  { ...captureFields, name: required(name()), poster_at: optional(nullable(float({ ge: 0 })), null) },
  { kind: "model", forbid: true },
);

// settings_api.py's SettingsUpdate.
// PUT /settings/whisper-model's body (the phone's only).
export const whisperModelUpdate = object("WhisperModelUpdate", { model: required(str({ min: 1, max: 80 })) }, { kind: "model" });

export const settingsUpdate = object(
  "SettingsUpdate",
  {
    provider: required(oneOf(["gemini", "openai-compatible"] as const)),
    model: required(str({ min: 1, max: 160 })),
    base_url: optional(nullable(str({ max: 2048 })), null),
    api_key: optional(nullable(str()), null),
    thinking: optional(bool(), false),
  },
  { kind: "model" },
);
